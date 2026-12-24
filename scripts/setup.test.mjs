import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { parseEnv } from "node:util";

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "event-setup-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const service = "apps/event-service/.env";
  const web = "apps/event-web/.env";
  const script = "scripts/setup.mjs";
  for (const file of [script, service + ".example", web + ".example"]) {
    cpSync(new URL("../" + file, import.meta.url), join(root, file));
  }
  return {
    service: join(root, service),
    web: join(root, web),
    run: (...args) =>
      spawnSync(process.execPath, [join(root, script), ...args], {
        cwd: join(root, "scripts"),
        encoding: "utf8",
      }),
  };
}

test("rejects invalid Pulumi IDs before creating files", (t) => {
  const { run, service, web } = fixture(t);
  for (const args of [
    [],
    [""],
    ["1a"],
    ["_a"],
    ["A"],
    ["a-b"],
    ["showcase"],
    ["a\n"],
    ["abcdefghijklm"],
    ["a", "b"],
  ]) {
    const result = run(...args);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Usage/);
  }
  assert.ok(!existsSync(service) && !existsSync(web));
});

test("creates local settings without activating Portal or sharing secrets", (t) => {
  const { run, service, web } = fixture(t);
  const result = run("demo_1234567");
  assert.equal(result.status, 0, result.stderr);
  const api = readFileSync(service, "utf8");
  assert.match(api, /^# EVENT_ID=demo_1234567$/m);
  assert.deepEqual(
    { ...parseEnv(api) },
    {
      DATABASE_URL: "mysql://local@127.0.0.1:4000/demo_1234567",
      GEEKYKEY_SERVICE_URL: "",
    },
  );
  assert.deepEqual(
    { ...parseEnv(readFileSync(web, "utf8")) },
    {
      VITE_GEEKYKEY_PUBLIC_URL: "https://key.example.org",
    },
  );
});

test("fills missing files and preserves edits even with a different ID", (t) => {
  const { run, service, web } = fixture(t);
  writeFileSync(service, "PRIVATE=keep-me\n");
  assert.equal(run("a").status, 0);
  assert.ok(existsSync(web));
  writeFileSync(web, "CUSTOM=edited\n");
  const result = run("b");
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stdout + result.stderr, /keep-me/);
  assert.equal(readFileSync(service, "utf8"), "PRIVATE=keep-me\n");
  assert.equal(readFileSync(web, "utf8"), "CUSTOM=edited\n");
});
