import { randomUUID } from "node:crypto";
import {
  evidenceRef,
  memoryGrantRequest,
  memoryGrantReceiptMatching,
  type MemoryGrantRequest,
} from "@geekshacking/handoff";
import { and, eq, lte } from "drizzle-orm";
import type { Db } from "../db/pool.ts";
import type { Tx } from "./games.ts";
import { memoryOutbox as queue } from "./schema.ts";

interface Scope {
  environment: string;
  eventId: string;
}

export interface MemoryPolicy extends Scope {
  releaseId: string;
  qualify(action: {
    stationId: string;
    game: string;
    clientTapId: string;
  }): MemoryGrantRequest["grant"] | null;
}

type Candidate = { stationId: string; clientTapId: string; game: string; evidenceRef?: string };

// Only GeekyKey knows the exact Portal issuer and subject. Its immutable
// evidence reference binds both to this interaction, even after reassignment.
export async function enqueueMemories(
  tx: Tx,
  policy: MemoryPolicy,
  actions: Candidate[],
  dueAt: string,
) {
  const rows: (typeof queue.$inferInsert)[] = [];
  for (const { evidenceRef: proof, ...action } of actions) {
    const grant = policy.qualify(action);
    if (!grant) continue;
    const operationId = randomUUID();
    rows.push({
      operationId,
      environment: policy.environment,
      eventId: policy.eventId,
      releaseId: policy.releaseId,
      stationId: action.stationId,
      clientTapId: action.clientTapId,
      grant,
      evidenceRef: proof,
      state: proof ? "pending" : "unverified",
      dueAt,
    });
  }
  if (rows.length) await tx.insert(queue).values(rows);
}

function scoped(scope: Scope) {
  return and(eq(queue.environment, scope.environment), eq(queue.eventId, scope.eventId));
}

// Trusted reconciliation only. A new station handoff cannot amend a previous tap.
export async function reconcileMemory(
  db: Db,
  tap: Scope & { stationId: string; clientTapId: string; operationId: string },
  verifiedEvidence: string | null,
) {
  const [result] = await db
    .update(queue)
    .set(
      verifiedEvidence === null
        ? { state: "rejected" }
        : { state: "pending", evidenceRef: evidenceRef.parse(verifiedEvidence) },
    )
    .where(
      and(
        scoped(tap),
        eq(queue.operationId, tap.operationId),
        eq(queue.stationId, tap.stationId),
        eq(queue.clientTapId, tap.clientTapId),
        eq(queue.state, "unverified"),
      ),
    );
  return result.affectedRows === 1;
}

interface Delivery extends Scope {
  origin: string;
  key: string;
  send?: typeof fetch;
  now?: () => Date;
}

type Result =
  | { state: "delivered"; receiptId: string }
  | { state: "held" | "inactive" }
  | { state: "pending"; dueAt: string };

async function deliver(
  row: typeof queue.$inferSelect,
  peer: Delivery,
  now: () => Date,
): Promise<Result> {
  const parsed = memoryGrantRequest.safeParse({
    version: 1,
    event_id: row.eventId,
    release_id: row.releaseId,
    operation_id: row.operationId,
    evidence_ref: row.evidenceRef,
    grant: row.grant,
  });
  if (!parsed.success) return { state: "held" };
  const request = parsed.data;
  const endpoint = new URL("/api/v1/memory-grants", peer.origin);
  if (endpoint.protocol !== "https:" || endpoint.username || endpoint.password || !peer.key) {
    return { state: "held" };
  }
  const retry = (minimum = 0): Result => ({
    state: "pending",
    dueAt: new Date(
      now().getTime() + 1000 * Math.max(minimum, 2 ** Math.min(row.attempts, 10)),
    ).toISOString(),
  });
  try {
    const response = await (peer.send ?? fetch)(endpoint, {
      method: "POST",
      headers: { authorization: "Bearer " + peer.key, "content-type": "application/json" },
      body: JSON.stringify(request),
      redirect: "manual",
      signal: AbortSignal.timeout(5000),
    });
    if (response.status === 429) {
      const seconds = Number(response.headers.get("retry-after"));
      return retry(Number.isSafeInteger(seconds) && seconds <= 86400 ? Math.max(60, seconds) : 60);
    }
    if (response.status === 408 || response.status >= 500) return retry();
    if (response.status === 409 && request.grant.type === "award") {
      const body: unknown = await response.json();
      if (
        body &&
        typeof body === "object" &&
        "error" in body &&
        body.error === "collection_inactive"
      )
        return { state: "inactive" };
    }
    if (response.status !== 200) return { state: "held" };
    const receipt = memoryGrantReceiptMatching(request).safeParse(await response.json());
    return receipt.success
      ? { state: "delivered", receiptId: receipt.data.receipt_id }
      : { state: "held" };
  } catch (error) {
    return error instanceof SyntaxError ? { state: "held" } : retry();
  }
}

// A scheduled job calls this outside the station request. Lease one operation
// in a short transaction. A crash leaves it due again with the same UUID.
export async function deliverNextMemory(db: Db, peer: Delivery) {
  const now = peer.now ?? (() => new Date());
  const row = await db.transaction(async (tx) => {
    const time = now();
    const [next] = await tx
      .select()
      .from(queue)
      .where(and(scoped(peer), eq(queue.state, "pending"), lte(queue.dueAt, time.toISOString())))
      .orderBy(queue.dueAt, queue.operationId)
      .limit(1)
      .for("update");
    if (!next) return;
    await tx
      .update(queue)
      .set({ attempts: next.attempts + 1, dueAt: new Date(time.getTime() + 30000).toISOString() })
      .where(eq(queue.operationId, next.operationId));
    return next;
  });
  if (!row) return false;
  const result = await deliver(row, peer, now);
  // Fence late workers after their lease was reclaimed.
  await db
    .update(queue)
    .set(result)
    .where(
      and(
        eq(queue.operationId, row.operationId),
        eq(queue.attempts, row.attempts + 1),
        eq(queue.state, "pending"),
      ),
    );
  return true;
}

// Only a trusted reconciler can establish that two opaque references
// belong to the same account. Check the activation receipt before resuming.
export async function resumeAward(db: Db, scope: Scope, awardId: string, activationId: string) {
  const [activation] = await db
    .select()
    .from(queue)
    .where(and(scoped(scope), eq(queue.operationId, activationId), eq(queue.state, "delivered")));
  if (!activation?.receiptId || activation.grant.type !== "activate") return false;
  const [result] = await db
    .update(queue)
    .set({ state: "pending", dueAt: new Date().toISOString() })
    .where(
      and(
        scoped(scope),
        eq(queue.operationId, awardId),
        eq(queue.releaseId, activation.releaseId),
        eq(queue.state, "inactive"),
      ),
    );
  return result.affectedRows === 1;
}
