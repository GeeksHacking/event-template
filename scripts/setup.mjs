import { readFileSync, writeFileSync } from "node:fs";

const [id, ...extra] = process.argv.slice(2);
// Match GeekyKey infra/event/catalog.py, including the stack name length limit.
if (!id || id === "showcase" || extra.length || !/^[a-z][a-z0-9_]{0,11}$/.test(id)) {
  console.error("Usage: node scripts/setup.mjs <event_id>");
  console.error("Use 1 to 12 lowercase letters, digits or underscores, starting with a letter. The ID showcase is reserved.");
  process.exit(1);
}

for (const app of ["event-service", "event-web"]) {
  const path = `apps/${app}/.env`;
  const target = new URL("../" + path, import.meta.url);
  const example = readFileSync(new URL(target.href + ".example"), "utf8");
  try {
    writeFileSync(target, example.replaceAll("example_event", id), { flag: "wx", mode: 0o600 });
    console.log("Created", path);
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    console.log("Kept existing", path);
  }
}
console.log("Next: run the fresh-copy checks in README.md. GeekyKey registration is separate.");
