import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import example from "./handoff.example.json" with { type: "json" };
import { execute, plan } from "./release.mjs";

const sha = "b".repeat(40);
const pins = {
  project: "example-events",
  region: "asia-southeast1",
  stack: example.SERVICE,
  commit: sha,
  nonce: "a".repeat(64),
  digest: "sha256:" + "a".repeat(64),
  app_version: 2,
  migration_version: 3,
};
const h = {
  ...example,
  RELEASE_COMMIT: sha,
  IMAGE_DIGEST: pins.digest,
  PROJECT_ID: "example-events",
  REGION: "asia-southeast1",
  DEPLOYER: "ev-hill-top-stg-deployer@example-events.iam.gserviceaccount.com",
  WORKLOAD_IDENTITY_PROVIDER:
    "projects/123/locations/global/workloadIdentityPools/event-releases/providers/github",
  IMAGE: "asia-southeast1-docker.pkg.dev/example-events/ev-hill-top-stg/event-service",
  APP_SECRET_ID: "ev-hill-top-stg-app-secrets",
  MIGRATION_SECRET_ID: "ev-hill-top-stg-migration-database-url",
  database: "ev_hill_top_stg",
  migration_login: "ev_hill_top_stg_mig",
  SECRETS: "APP_SECRETS=ev-hill-top-stg-app-secrets:2",
  MIGRATION_SECRET: "ev-hill-top-stg-migration-database-url:3",
};
function privatePlan(value) {
  const RELEASE = JSON.stringify(value);
  return { RELEASE, PLAN_HASH: createHash("sha256").update(RELEASE).digest("hex") };
}
const env = {
  PHASE: "screens",
  TARGET: "staging",
  EVENT_STACK: h.SERVICE,
  CONFIRM_STACK: h.SERVICE,
  GITHUB_SHA: sha,
  HANDOFF: JSON.stringify(h),
  ...privatePlan(pins),
};
const pkg =
  "projects/example-events/locations/asia-southeast1/repositories/ev-hill-top-stg/packages/event-service";
const version = pkg + "/versions/" + pins.digest;
const tagUrl = "https://artifactregistry.googleapis.com/v1/" + pkg + "/tags/" + sha;
const json = (body) => Response.json(body);
const unexpected = () => assert.fail("Unexpected provider or subprocess");

test("reject cross-stack handoffs, unsafe pins and bootstrap screens", () => {
  for (const change of [
    { TARGET: "production" },
    { EVENT_STACK: "" },
    { CONFIRM_STACK: "other" },
    { PHASE: "deploy" },
    { GITHUB_SHA: "main" },
    { PLAN_HASH: "0".repeat(64) },
    { HANDOFF: JSON.stringify({ ...h, RELEASE_COMMIT: "c".repeat(40) }) },
    { HANDOFF: JSON.stringify({ ...h, IMAGE_DIGEST: "sha256:" + "d".repeat(64) }) },
  ])
    assert.throws(() => plan({ ...env, ...change }));
  for (const key of [
    "RELEASE_COMMIT",
    "IMAGE_DIGEST",
    "DEPLOYER",
    "IMAGE",
    "WORKLOAD_IDENTITY_PROVIDER",
    "MIGRATION_SECRET_ID",
    "APP_SECRET_ID",
    "database",
    "migration_login",
    "web",
    "SECRETS",
    "MIGRATION_SECRET",
  ]) {
    assert.throws(() => plan({ ...env, HANDOFF: JSON.stringify({ ...h, [key]: undefined }) }));
  }
  for (const change of [
    { project: "other" },
    { region: "other" },
    { stack: "other" },
    { commit: "c".repeat(40) },
    { nonce: "abc" },
    { digest: "latest" },
    { migration_version: 0 },
    { app_version: "2" },
    { app_version: 3 },
  ])
    assert.throws(() => plan({ ...env, ...privatePlan({ ...pins, ...change }) }));
});

test("publish bootstrap image by commit and report registry digest", async () => {
  const p = plan({
    ...env,
    HANDOFF: JSON.stringify({ ...h, web: undefined }),
    PHASE: "publish",
    RELEASE: "",
  });
  const calls = [];
  const result = await execute(
    p,
    (file, args) => {
      assert.equal(file, "docker");
      calls.push(args.slice(2));
      return "tag: digest: " + pins.digest + " size: 123";
    },
    unexpected,
  );
  assert.deepEqual(calls, [
    ["login", "-u", "oauth2accesstoken", "--password-stdin", "asia-southeast1-docker.pkg.dev"],
    ["push", h.IMAGE + ":" + sha],
  ]);
  assert.equal(result, h.IMAGE + "@" + pins.digest);
});

test("verify tag before secret access and isolate the pinned migration login", async () => {
  const p = plan({
    ...env,
    PHASE: "migrate",
    HANDOFF: JSON.stringify({
      ...h,
      MIGRATION_SECRET: undefined,
      RELEASE_COMMIT: undefined,
      IMAGE_DIGEST: undefined,
    }),
  });
  await assert.rejects(
    execute(p, unexpected, (url) => {
      assert.equal(url, tagUrl);
      return json({ version: "other" });
    }),
    /digest/,
  );
  let login = "mysql://cluster.ev_hill_top_stg_mig:fake@db.example.org/other";
  const request = (url) => {
    if (url === tagUrl) return json({ version });
    assert.equal(
      url,
      "https://secretmanager.googleapis.com/v1/projects/example-events/secrets/ev-hill-top-stg-migration-database-url/versions/3:access",
    );
    return json({ payload: { data: Buffer.from(login).toString("base64") } });
  };
  await assert.rejects(execute(p, unexpected, request), /login/);
  login = login.replace("/other", "/ev_hill_top_stg");
  let migrated = false;
  await execute(
    p,
    (file, args, { env }) => {
      assert.equal(file, process.execPath);
      assert.deepEqual(args, ["apps/event-service/scripts/migrate.ts"]);
      assert.deepEqual(env, { PATH: process.env.PATH, TIDB_MIGRATION_URL: login });
      migrated = true;
    },
    request,
  );
  assert.ok(migrated);
});

test("require the ready revision, pinned app secret, full traffic and healthy API", async () => {
  const container = {
    image: h.IMAGE + "@" + pins.digest,
    env: [
      { name: "APP_SECRETS", valueFrom: { secretKeyRef: { name: h.APP_SECRET_ID, key: "2" } } },
    ],
  };
  const status = {
    conditions: [{ type: "Ready", status: "True" }],
    observedGeneration: 2,
    latestReadyRevisionName: "r2",
    latestCreatedRevisionName: "r2",
    traffic: [{ percent: 100, revisionName: "r1" }],
  };
  let code = 503;
  const request = (url, options) => {
    if (url === tagUrl) return json({ version });
    if (
      url ===
      "https://asia-southeast1-run.googleapis.com/apis/serving.knative.dev/v1/namespaces/example-events/services/ev-hill-top-stg"
    )
      return json({
        metadata: { generation: 2 },
        spec: { template: { spec: { containers: [container] } } },
        status,
      });
    assert.equal(url, h.web.EVENT_API_URL + "/api/health");
    assert.equal(options.headers, undefined);
    return { status: code };
  };
  const verify = () => execute(plan(env), unexpected, request);
  await assert.rejects(verify(), /rollout/);
  status.traffic[0].revisionName = "r2";
  await assert.rejects(verify(), /health/);
  code = 200;
  await verify();
  container.image = "different";
  await assert.rejects(verify(), /rollout/);
});
