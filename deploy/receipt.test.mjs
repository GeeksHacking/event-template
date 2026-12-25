import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { receipt } from "./receipt.mjs";

const fixture = readFileSync(new URL("./fixtures/migration-v1.json", import.meta.url));
const workflow = readFileSync(new URL("../.github/workflows/release.yml", import.meta.url), "utf8");
const signer = workflow.split("\n  attest:\n")[1];
const python = signer
  .split("python3 -I - <<'PY'\n")[1]
  .split("\n          PY")[0]
  .replace(/^          /gm, "");
const digest = (input) => createHash("sha256").update(input).digest("hex");
const plan = {
  project: "example-events",
  region: "asia-southeast1",
  stack: "ev-alpha-prod",
  commit: "b".repeat(40),
  digest: "sha256:" + "a".repeat(64),
  app_version: 2,
  migration_version: 3,
  nonce: "a".repeat(64),
};
const job = {
  name: "release",
  run_id: 123,
  run_attempt: 1,
  head_sha: plan.commit,
  conclusion: "success",
  completed_at: new Date(1999999940000).toISOString(),
};

test("operator reproduces GeekyKey 8254d07 statement() byte for byte", () => {
  assert.deepEqual(receipt(plan, "100", "101", "123", "1999999940", "1999999990"), fixture);
  assert.equal(digest(fixture), "c5cfbca6e56bd616f1d3e5a0bcdf5b1ab7b0bc40b60dd01ace3bde8b4ed56099");
});

test("actual isolated workflow emits only the receipt hash and public times", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "receipt-"));
  t.after(() => rmSync(cwd, { recursive: true }));
  const PLAN = JSON.stringify(plan);
  function invoke(change = {}, env = {}, now = 1999999990) {
    writeFileSync(join(cwd, "jobs.json"), JSON.stringify({ jobs: [{ ...job, ...change }] }));
    const result = spawnSync("python3", ["-I", "-"], {
      cwd,
      encoding: "utf8",
      input: "import time\ntime.time = lambda: " + now + "\n" + python,
      env: {
        PATH: process.env.PATH,
        PLAN,
        PLAN_HASH: digest(PLAN),
        STACK: plan.stack,
        TARGET: "production",
        OWNER_ID: "100",
        REPO_ID: "101",
        GITHUB_RUN_ID: "123",
        GITHUB_RUN_ATTEMPT: "1",
        GITHUB_SHA: plan.commit,
        GITHUB_OUTPUT: "output",
        GITHUB_STEP_SUMMARY: "summary",
        ...env,
      },
    });
    assert.equal(result.stdout, "");
    assert.ok(!result.stderr.includes(plan.nonce));
    return result.status;
  }
  assert.equal(invoke(), 0);
  for (const change of [
    { conclusion: "failure" },
    { run_id: 124 },
    { run_attempt: 2 },
    { head_sha: "other" },
    { name: "review" },
  ]) {
    assert.equal(invoke(change), 1);
  }
  assert.equal(invoke({}, { STACK: "ev-other-prod" }), 1);
  assert.equal(invoke({ head_sha: "other" }, { GITHUB_SHA: "other" }), 1);
  assert.equal(invoke({}, { PLAN_HASH: "0".repeat(64) }), 1);
  assert.equal(invoke({}, {}, 1999999939), 1);
  assert.equal(invoke({}, {}, 1999999940 + 1800), 1);
  assert.equal(
    readFileSync(join(cwd, "output"), "utf8"),
    "digest=sha256:" + digest(fixture) + "\n",
  );
  assert.equal(
    readFileSync(join(cwd, "summary"), "utf8"),
    "Receipt times (Unix seconds) completed_at=1999999940 issued_at=1999999990\n",
  );
});

test("attestation remains migration-only, isolated and pinned", () => {
  assert.ok(workflow.includes('test "$APPROVED_RUN" = "$GITHUB_RUN_ID"'));
  assert.ok(workflow.includes("github.workflow_sha == github.sha"));
  assert.equal(workflow.match(/attestations: write/g)?.length, 1);
  assert.match(signer, /inputs.phase == 'migrate' && needs.release.result == 'success'/);
  assert.match(signer, /github.run_attempt == '1'/);
  assert.doesNotMatch(
    signer,
    /uses: (?!actions\/attest@[a-f0-9]{40} )|pnpm|needs\.release\.outputs/,
  );
  assert.match(signer, /subject-name: migration-receipt\.json/);
  assert.ok(
    signer.includes(
      "predicate-type: https://github.com/GeeksHacking/event-template/attestations/migration/v1",
    ),
  );
  assert.ok(signer.includes("predicate: '{\"version\":1}'"));
});
