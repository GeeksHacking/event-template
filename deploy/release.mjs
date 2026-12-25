import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { workerConfig } from "./web.mjs";

function requireValue(ok, message) {
  if (!ok) throw new Error(message);
}

export function plan(env) {
  const h = JSON.parse(env.HANDOFF);
  const { SERVICE: stack, PROJECT_ID: project, REGION: region } = h;
  const suffix = { staging: "stg", production: "prod" }[env.TARGET];
  requireValue(
    suffix &&
      typeof stack === "string" &&
      /^ev-[a-z][a-z0-9-]{0,11}-(stg|prod)$/.test(stack) &&
      stack.endsWith("-" + suffix) &&
      stack === env.EVENT_STACK &&
      stack === env.CONFIRM_STACK,
    "Wrong event stack or environment",
  );
  const database = stack.replaceAll("-", "_");
  requireValue(
    typeof project === "string" &&
      /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(project) &&
      typeof region === "string" &&
      /^[a-z]+-[a-z]+[0-9]+$/.test(region) &&
      typeof h.WORKLOAD_IDENTITY_PROVIDER === "string" &&
      /^projects\/[1-9][0-9]*\/locations\/global\/workloadIdentityPools\/event-releases\/providers\/github$/.test(
        h.WORKLOAD_IDENTITY_PROVIDER,
      ) &&
      h.DEPLOYER === stack + "-deployer@" + project + ".iam.gserviceaccount.com" &&
      h.IMAGE === region + "-docker.pkg.dev/" + project + "/" + stack + "/event-service" &&
      h.APP_SECRET_ID === stack + "-app-secrets" &&
      h.MIGRATION_SECRET_ID === stack + "-migration-database-url" &&
      h.database === database &&
      h.migration_login === database + "_mig",
    "Inconsistent stack handoff",
  );
  const phase = env.PHASE;
  requireValue(
    ["publish", "migrate", "screens"].includes(phase) && /^[a-f0-9]{40}$/.test(env.GITHUB_SHA),
    "Invalid release phase or commit",
  );
  const tag = h.IMAGE + ":" + env.GITHUB_SHA;
  if (phase === "publish") {
    requireValue(!env.RELEASE, "Publish before choosing release pins");
    return { h, phase, tag };
  }
  requireValue(
    createHash("sha256").update(env.RELEASE).digest("hex") === env.PLAN_HASH,
    "Release plan changed since dispatch",
  );
  const pins = JSON.parse(env.RELEASE);
  requireValue(
    JSON.stringify(pins) === env.RELEASE &&
      pins.commit === env.GITHUB_SHA &&
      pins.project === project &&
      pins.region === region &&
      pins.stack === stack &&
      typeof pins.nonce === "string" &&
      /^[a-f0-9]{64}$/.test(pins.nonce),
    "Wrong plan scope, commit or nonce",
  );
  requireValue(
    typeof pins.digest === "string" &&
      /^sha256:[a-f0-9]{64}$/.test(pins.digest) &&
      [pins.app_version, pins.migration_version].every((n) => Number.isSafeInteger(n) && n > 0),
    "Expected digest and two positive version numbers",
  );
  if (phase === "screens") {
    workerConfig(h);
    requireValue(
      h.RELEASE_COMMIT === pins.commit &&
        h.IMAGE_DIGEST === pins.digest &&
        h.SECRETS === "APP_SECRETS=" + h.APP_SECRET_ID + ":" + pins.app_version &&
        h.MIGRATION_SECRET === h.MIGRATION_SECRET_ID + ":" + pins.migration_version,
      "Released handoff does not match reviewed versions",
    );
  }
  return { h, phase, tag, pins };
}

function command(file, args, options) {
  return execFileSync(file, args, { encoding: "utf8", stdio: "pipe", ...options }).trim();
}

export async function execute({ h, phase, tag, pins }, run = command, request = fetch) {
  const project = "projects/" + h.PROJECT_ID;
  async function google(url) {
    const response = await request(url, {
      headers: { Authorization: "Bearer " + process.env.GOOGLE_ACCESS_TOKEN },
      redirect: "error",
      signal: AbortSignal.timeout(30000),
    });
    requireValue(response.ok, "Google API request failed");
    return response.json();
  }
  if (phase === "publish") {
    const dir = mkdtempSync(join(tmpdir(), "event-docker-"));
    try {
      const docker = (...args) => ["--config", dir, ...args];
      run(
        "docker",
        docker("login", "-u", "oauth2accesstoken", "--password-stdin", h.IMAGE.split("/")[0]),
        { input: process.env.GOOGLE_ACCESS_TOKEN },
      );
      const output = run("docker", docker("push", tag));
      const digest = output.match(/digest: (sha256:[0-9a-f]{64})\b/)?.[1];
      requireValue(digest, "Missing registry digest");
      return h.IMAGE + "@" + digest;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  const pkg =
    project + "/locations/" + h.REGION + "/repositories/" + h.SERVICE + "/packages/event-service";
  const artifact = await google(
    "https://artifactregistry.googleapis.com/v1/" + pkg + "/tags/" + tag.split(":")[1],
  );
  const digest = pins.digest;
  requireValue(
    artifact.version === pkg + "/versions/" + digest,
    "Commit tag does not resolve to reviewed digest",
  );
  if (phase === "migrate") {
    const secret = await google(
      "https://secretmanager.googleapis.com/v1/" +
        project +
        "/secrets/" +
        h.MIGRATION_SECRET_ID +
        "/versions/" +
        pins.migration_version +
        ":access",
    );
    const url = Buffer.from(secret.payload.data, "base64").toString("utf8").trim();
    const login = new URL(url);
    requireValue(
      login.protocol === "mysql:" &&
        login.password &&
        decodeURIComponent(login.pathname) === "/" + h.database &&
        decodeURIComponent(login.username).split(".").at(-1) === h.migration_login,
      "Unexpected migration login",
    );
    // Never forward the cloud token or log driver errors containing the login.
    run(process.execPath, ["apps/event-service/scripts/migrate.ts"], {
      env: { PATH: process.env.PATH, TIDB_MIGRATION_URL: url },
    });
  } else {
    const service = await google(
      "https://" +
        h.REGION +
        "-run.googleapis.com/apis/serving.knative.dev/v1/namespaces/" +
        h.PROJECT_ID +
        "/services/" +
        h.SERVICE,
    );
    const { status, spec, metadata } = service;
    const container = spec.template.spec.containers[0];
    const app = container.env.find((e) => e.name === "APP_SECRETS")?.valueFrom?.secretKeyRef;
    requireValue(
      container.image === h.IMAGE + "@" + digest &&
        app?.name === h.APP_SECRET_ID &&
        app.key === String(pins.app_version) &&
        status.conditions.some((c) => c.type === "Ready" && c.status === "True") &&
        status.observedGeneration === metadata.generation &&
        status.latestReadyRevisionName &&
        status.latestReadyRevisionName === status.latestCreatedRevisionName &&
        status.traffic.some(
          (t) => t.percent === 100 && t.revisionName === status.latestReadyRevisionName,
        ),
      "Cloud Run has not completed the reviewed rollout",
    );
    const health = await request(h.web.EVENT_API_URL + "/api/health", {
      redirect: "error",
      signal: AbortSignal.timeout(15000),
    });
    requireValue(health.status === 200, "API mapping failed health check");
  }
  return (
    h.IMAGE + "@" + digest + " app=" + pins.app_version + " migration=" + pins.migration_version
  );
}

if (import.meta.main) {
  let p;
  try {
    p = plan(process.env);
  } catch {
    // JSON parse errors can include excerpts from the private plan.
    console.error("Invalid handoff, plan hash or release pins");
    process.exit(1);
  }
  if (process.argv[2] === "plan") {
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      "provider=" +
        p.h.WORKLOAD_IDENTITY_PROVIDER +
        "\ndeployer=" +
        p.h.DEPLOYER +
        "\ntag=" +
        p.tag +
        "\n",
    );
  } else if (process.argv[2] === "execute" && process.env.GOOGLE_ACCESS_TOKEN) {
    try {
      await execute(p);
    } catch (error) {
      // Child errors and URL parse errors can carry secret material.
      console.error(
        "Release stopped during " +
          p.phase +
          " (" +
          error.name +
          "). Check pins, grants and provider logs.",
      );
      process.exit(1);
    }
  } else {
    throw new Error("Expected plan or authenticated execute");
  }
}
