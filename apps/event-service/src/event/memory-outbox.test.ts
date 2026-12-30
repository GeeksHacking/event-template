import { randomUUID } from "node:crypto";
import { drizzle } from "drizzle-orm/mysql2";
import { createConnection, createPool } from "mysql2/promise";
import { expect, test } from "vitest";
import { createBaseApp } from "../base-app.ts";
import type { AppEnv } from "../app.ts";
import { migrate } from "../db/migrate.ts";
import { handoffRoutes } from "./handoff-routes.ts";
import {
  deliverNextMemory,
  enqueueMemories,
  reconcileMemory,
  type MemoryPolicy,
} from "./memory-outbox.ts";
import { memoryOutbox, stations, taps, users } from "./schema.ts";
import { TapPipeline } from "./tap-pipeline.ts";

test("only qualifying actions with verified evidence become deliverable", async () => {
  const inserted: (typeof memoryOutbox.$inferInsert)[] = [];
  const tx = {
    insert: () => ({ values: (rows: typeof inserted) => inserted.push(...rows) }),
  } as unknown as Parameters<typeof enqueueMemories>[0];
  const policy: MemoryPolicy = {
    environment: "test",
    eventId: "demo_26",
    releaseId: "first",
    qualify: ({ game }) => (game === "qualified" ? { type: "activate", item_ids: [] } : null),
  };
  const action = { stationId: "one", clientTapId: "local", game: "qualified" };
  const evidenceRef = "X".repeat(32);
  await enqueueMemories(
    tx,
    policy,
    [
      action,
      { ...action, stationId: "two", evidenceRef },
      { ...action, stationId: "three", game: "ordinary", evidenceRef },
    ],
    new Date().toISOString(),
  );
  expect(inserted).toMatchObject([
    { stationId: "one", state: "unverified" },
    { stationId: "two", state: "pending", evidenceRef },
  ]);
  expect(inserted[0].operationId).not.toBe(inserted[1].operationId);
});

const port = Number(process.env.MEMORY_TEST_TIDB_PORT);
test.skipIf(!port)(
  "qualifying taps and memory grants commit and recover together",
  async () => {
    const options = { host: "127.0.0.1", port, user: "root" };
    const database = "memory_test_" + randomUUID().replaceAll("-", "");
    const root = await createConnection(options);
    const pool = createPool({ ...options, database });
    const db = drizzle({ client: pool });
    const rows = () => db.select().from(memoryOutbox);
    try {
      await root.query("CREATE DATABASE ??", [database]);
      await migrate({ ...options, database });
      await db
        .insert(stations)
        .values(["one", "two"].map((id) => ({ id, label: id, apiKeyHash: id })));
      await db.insert(users).values({ id: "registered", displayName: "Test" });
      expect(await rows()).toEqual([]);
      const scope = { environment: "test", eventId: "demo_26" };
      const policy: MemoryPolicy = {
        ...scope,
        releaseId: "first",
        qualify: ({ clientTapId }) =>
          clientTapId === "ordinary"
            ? null
            : clientTapId === "award"
              ? { type: "award", item_ids: ["arm"] }
              : { type: "activate", item_ids: [] },
      };
      let time = Date.now();
      const now = () => new Date(time);
      const pipelineOptions = {
        now,
        cooldownSeconds: 0,
        memories: policy,
        games: [
          {
            stations: "all" as const,
            game: {
              id: "demo",
              async judge(batch: readonly { clientTapId: string }[]) {
                return batch.map(({ clientTapId }) =>
                  clientTapId === "cooldown"
                    ? ("cooldown" as const)
                    : clientTapId === "none"
                      ? ("no_game" as const)
                      : ("accepted" as const),
                );
              },
            },
          },
        ],
      };
      const key = "test-key";
      const route = (memories?: MemoryPolicy) =>
        createBaseApp<AppEnv>()
          .use(async (c, next) => {
            c.set("db", db);
            c.set("config", { tapCooldownSeconds: 0 } as AppEnv["Variables"]["config"]);
            await next();
          })
          .route(
            "/",
            handoffRoutes({
              ...pipelineOptions,
              memories,
              key,
              avatars: false,
              kindOf: () => null,
              connections: null,
              answers: null,
            }),
          );
      const app = route(policy);
      const proof = "A".repeat(32);
      const tap = {
        client_tap_id: "original",
        user_id: "alice",
        tapped_at: null,
        evidence_ref: proof,
      };
      const post = (station_id: string, batch: unknown[], target = app) =>
        target.request("/taps", {
          method: "POST",
          headers: { authorization: "Bearer " + key, "content-type": "application/json" },
          body: JSON.stringify({ station_id, taps: batch }),
        });
      expect((await post("one", [{ ...tap, evidence_ref: "bad" }])).status).toBe(400);
      expect((await post("one", [{ ...tap, client_tap_id: "legacy" }], route())).status).toBe(200);
      await new TapPipeline(db, pipelineOptions).ingest(
        "one",
        [{ clientTapId: "qr", userId: "alice", evidenceRef: proof }],
        "qr_fallback",
      );
      expect(
        (
          await post(
            "one",
            ["ordinary", "cooldown", "none"].map((client_tap_id) => ({ ...tap, client_tap_id })),
          )
        ).status,
      ).toBe(200);
      expect(await rows()).toEqual([]);
      expect(await (await post("one", [tap, tap])).json()).toEqual({
        results: [
          { client_tap_id: "original", status: "accepted" },
          { client_tap_id: "original", status: "duplicate" },
        ],
      });
      const [original] = await rows();
      expect(original).toMatchObject({ state: "pending", evidenceRef: proof });
      // Reusing evidence fails the queue insert and rolls the tap back.
      expect((await post("one", [{ ...tap, client_tap_id: "rollback" }])).status).toBe(500);
      expect((await db.select().from(taps)).some((t) => t.clientTapId === "rollback")).toBe(false);

      // Only the fake GeekyKey peer knows the Portal owner. No claims service.
      const bindings = new Map([[proof, { issuer: "https://portal.invalid", subject: "Alice" }]]);
      const receiptId = randomUUID();
      const requests: string[] = [];
      const committed = new Map<string, unknown>();
      const peer = {
        ...scope,
        origin: "https://peer.invalid",
        key,
        now,
        send: async (url: Parameters<typeof fetch>[0], init?: RequestInit) => {
          if (
            String(url) !== "https://peer.invalid/api/v1/memory-grants" ||
            new Headers(init?.headers).get("authorization") !== "Bearer " + key
          )
            return new Response(null, { status: 403 });
          requests.push(String(init?.body));
          const incoming = JSON.parse(String(init?.body));
          if (!committed.has(incoming.operation_id))
            committed.set(incoming.operation_id, bindings.get(incoming.evidence_ref));
          if (requests.length === 1) throw new Error("ack lost after commit");
          const request = JSON.parse(requests[0]);
          return Response.json({
            version: 1,
            event_id: scope.eventId,
            release_id: "first",
            operation_id: request.operation_id,
            receipt_id: receiptId,
          });
        },
      };
      expect(await deliverNextMemory(db, { ...peer, environment: "other" })).toBe(false);
      expect(
        await Promise.all([deliverNextMemory(db, peer), deliverNextMemory(db, peer)]),
      ).toContain(false);
      expect(requests).toHaveLength(1);
      await post("one", [{ ...tap, user_id: "bob", evidence_ref: "B".repeat(32) }]);
      time += 2000;
      expect(await deliverNextMemory(db, peer)).toBe(true);
      expect(requests).toEqual([requests[0], requests[0]]);
      const request = JSON.parse(requests[0]);
      expect(request).toEqual({
        version: 1,
        event_id: scope.eventId,
        release_id: "first",
        operation_id: original.operationId,
        evidence_ref: proof,
        grant: original.grant,
      });
      expect(committed.get(original.operationId)).toEqual({
        issuer: "https://portal.invalid",
        subject: "Alice",
      });
      expect(await rows()).toMatchObject([{ state: "delivered", receiptId, attempts: 2 }]);

      const offline = {
        ...tap,
        user_id: "bob",
        tapped_at: new Date(time - 3600000).toISOString(),
        evidence_ref: undefined,
      };
      await post("two", [offline, { ...offline, client_tap_id: "reject" }]);
      await post("two", [tap]);
      expect(await deliverNextMemory(db, peer)).toBe(false);
      const held = (await rows()).filter((r) => r.state === "unverified");
      expect(held).toHaveLength(2);
      for (const row of held) {
        expect(
          await reconcileMemory(db, row, row.clientTapId === "reject" ? null : "C".repeat(32)),
        ).toBe(true);
        expect(await reconcileMemory(db, row, "D".repeat(32))).toBe(false);
      }
      await deliverNextMemory(db, {
        ...peer,
        send: async () => new Response(null, { status: 429 }),
      });
      time += 59000;
      expect(await deliverNextMemory(db, peer)).toBe(false);
      time += 1000;
      await deliverNextMemory(db, peer); // Wrong operation echoed.
      expect((await rows()).map((r) => r.state).sort()).toEqual(["delivered", "held", "rejected"]);
      // Alice already has a receipt. Bob's award still needs Bob's activation.
      const awardTap = {
        ...tap,
        user_id: "bob",
        client_tap_id: "award",
        evidence_ref: "E".repeat(32),
      };
      const activation = { ...awardTap, client_tap_id: "activate", evidence_ref: "F".repeat(32) };
      await post("two", [awardTap]);
      const awardBodies: string[] = [];
      let activated = false;
      const bobPeer = {
        ...peer,
        send: async (_url: Parameters<typeof fetch>[0], init?: RequestInit) => {
          const body = String(init?.body);
          const grant = JSON.parse(body);
          if (grant.evidence_ref === activation.evidence_ref && grant.grant.type === "activate")
            activated = true;
          else {
            awardBodies.push(body);
            if (!activated) return Response.json({ error: "collection_inactive" }, { status: 409 });
          }
          return Response.json({
            version: 1,
            event_id: scope.eventId,
            release_id: "first",
            operation_id: grant.operation_id,
            receipt_id: randomUUID(),
          });
        },
      };
      await deliverNextMemory(db, bobPeer);
      const award = (await rows()).find((r) => r.state === "inactive")!;
      expect(award.evidenceRef).toBe(awardTap.evidence_ref);
      await post("two", [{ ...awardTap, user_id: "alice", evidence_ref: "G".repeat(32) }]);
      time += 14999;
      expect(await deliverNextMemory(db, bobPeer)).toBe(false);
      time += 1;
      await deliverNextMemory(db, bobPeer);
      expect((await rows()).find((r) => r.operationId === award.operationId)?.state).toBe(
        "inactive",
      );
      await post("two", [activation]);
      await deliverNextMemory(db, bobPeer);
      expect((await rows()).find((r) => r.clientTapId === "activate")?.state).toBe("delivered");
      time += 15000;
      await deliverNextMemory(db, bobPeer);
      expect(awardBodies).toEqual([awardBodies[0], awardBodies[0], awardBodies[0]]);
      expect((await rows()).find((r) => r.operationId === award.operationId)).toMatchObject({
        state: "delivered",
        attempts: 3,
      });
      await post("one", [{ ...awardTap, evidence_ref: "H".repeat(32) }]);
      const other = (await rows()).find((r) => r.stationId === "one" && r.clientTapId === "award")!;
      time += 60000;
      await deliverNextMemory(db, {
        ...peer,
        send: async () => new Response(null, { status: 503 }),
      });
      expect((await rows()).find((r) => r.operationId === other.operationId)).toMatchObject({
        state: "pending",
        attempts: 1,
      });
      time += 5000;
      await deliverNextMemory(db, {
        ...peer,
        send: async () => new Response(null, { status: 403 }),
      });
      expect((await rows()).find((r) => r.operationId === other.operationId)).toMatchObject({
        state: "held",
        attempts: 2,
      });
    } finally {
      await pool.end();
      await root.query("DROP DATABASE IF EXISTS ??", [database]);
      await root.end();
    }
  },
  30000,
);
