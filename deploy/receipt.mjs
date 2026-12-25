// Operator-side reconstruction. Keep stdin and the output directory private.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

export function receipt(plan, owner_id, repository_id, run_id, completed_at, issued_at) {
  const { project, region, stack, commit, digest, app_version, migration_version, nonce } = plan;
  const claims = {
    type: "geekykey.event.migration.v1",
    project,
    region,
    stack,
    environment: stack.endsWith("-prod") ? "production" : "staging",
    owner_id,
    repository_id,
    workflow: ".github/workflows/release.yml",
    ref: "refs/heads/main",
    trigger: "workflow_dispatch",
    phase: "migrate",
    conclusion: "success",
    commit,
    digest,
    app_version: String(app_version),
    migration_version: String(migration_version),
    nonce,
    purpose: "release",
    run_id,
    run_attempt: "1",
    completed_at,
    issued_at,
  };
  return Buffer.from(JSON.stringify(claims, Object.keys(claims).sort()));
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args.length !== 5 || args.some((s) => !/^[1-9][0-9]*$/.test(s))) {
    throw new Error("Expected owner_id repository_id run_id completed_at issued_at");
  }
  const now = Math.floor(Date.now() / 1000);
  if (
    !(Number(args[3]) <= Number(args[4]) && Number(args[4]) <= now && now < Number(args[3]) + 1800)
  ) {
    throw new Error("Expired or inconsistent receipt times");
  }
  const bytes = receipt(JSON.parse(readFileSync(0, "utf8")), ...args);
  writeFileSync("migration-receipt.json", bytes, { flag: "wx", mode: 0o600 });
  console.log("sha256:" + createHash("sha256").update(bytes).digest("hex"));
}
