# Event template

Start one event with its own Event Service, web screens and database. GeekyKey handles sign-in and sends station taps to the registered service.

## Start a new event

Generate a repository from this template, clone your copy with
`git clone --recurse-submodules <event-url>` and open its root.
Run `bash scripts/shared.sh bootstrap` before setup and after pulling changes.
It checks the packages gitlink against the reviewed commit in `.gitmodules`.
If GitHub omitted the gitlink, the script stages it. Review `git diff --cached`,
run the checks below and commit the restored pointer. CI and release jobs
reject missing or mismatched pins. If the files disagree, compare both with
the source template before making changes.

Use Node 24 and pnpm 12.10.0. No database, Docker or GeekyKey account is
needed for the first checks.

Pick a local event ID such as `demo_26`. Pulumi requires 1 to 12 characters,
starting with a lowercase ASCII letter and continuing with lowercase letters,
digits or underscores. The corresponding stacks would be `ev-demo-26-stg`
and `ev-demo-26-prod`. The ID `showcase` is reserved. Confirm the ID with the shared owner before release.

```sh
node scripts/setup.mjs demo_26
```

Setup copies the [service](apps/event-service/.env.example) and
[web](apps/event-web/.env.example) examples into each app's ignored `.env`.
It uses the ID for the local database name and a commented registration example.
Reruns only fill missing files. Edit existing files yourself to change settings.
Setup creates no database or registration. Keep secrets out of web settings
and tracked files.

## Check a fresh copy

Run in order. The first build generates the route tree for TypeScript.

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm typecheck
pnpm test
pnpm lint
pnpm format:check
```

[CI](.github/workflows/ci.yml) runs these checks on pull requests and pushes to `main`. It then pulls the Docker base image and runs the [blank event smoke test](deploy/README.md#check-a-blank-event). This checks the API container and bundles the Worker in dry-run mode without a database or deployment credentials.

## Verify the local apps

Use a clean shell since exported variables override the examples. The service
listens on all interfaces and [dev.env](apps/event-service/dev.env) enables
development login with stand-in keys. Keep it on an isolated development machine.

Run `pnpm --dir apps/event-service dev` and `pnpm --dir apps/event-web dev`
in separate terminals. Open [the screens](http://localhost:5173/) and run
`curl -fsS http://localhost:5173/api/health`. Expect `"status":"ok"`.
This checks Vite's proxy to the API on port 8001. Data-backed screens need
a database and the example GeekyKey link is a placeholder.

1. For persistence, follow the [local database instructions](deploy/README.md#local-development)
   with a fresh disposable TiDB database. Give only the migration command
   `TIDB_MIGRATION_URL`. Set the runtime `DATABASE_URL` in `apps/event-service/.env`.
2. For the first participant, ask the GeekyKey test owner to register the event
   ID, API and screen origins and coordinate the matching `EVENT_SERVICE_KEY`
   privately. Set it with `EVENT_ID` and `GEEKYKEY_PUBLIC_URL` on the service.
   Match `VITE_GEEKYKEY_PUBLIC_URL` to the GeekyKey public origin in `apps/event-web/.env`.
   Restart both apps and sign in through the screens. Development login only
   works for existing users. Station traffic also requires coordination with
   the shared owner.

## Adapt an event

- Set card text, logos and the venue plan in [the web profile](apps/event-web/src/starter/profile.ts).
- Select available modules in [the service entry point](apps/event-service/src/starter.ts). Check [the module definitions](apps/event-service/src/event-modules.ts) before enabling features.
- Keep event artwork, sponsor catalogues and challenges in the event copy.

## Shared packages

The [shared repository](https://github.com/GeeksHacking/geekykey-shared)
provides `@geekshacking/handoff` and `@geekshacking/login-link` through
`workspace:*`. Both packages use the same commit. To upgrade, check out the
reviewed commit in `packages`, then run the following commands.

```sh
git config -f .gitmodules submodule.packages.pin "$(git -C packages rev-parse HEAD)"
git add .gitmodules packages
bash scripts/shared.sh
pnpm install --lockfile-only
```

Repeat the fresh-copy checks and commit the lockfile with the pin.
To roll back, revert the upgrade and rerun bootstrap and the frozen install.

## Test memory grants locally

The starter leaves draft GeekyKey §11.15 disabled. It supplies no memory policy,
delivery schedule or reconciliation endpoint. Registration and QR fallback
cannot enqueue grants. Keep the feature off until both peers opt in, the
release is published and the owners approve qualifying actions, reader proof,
offline reconciliation, retention and recovery after deletion.

For an isolated test, use a disposable local TiDB server with a passwordless
root login on loopback. The test creates and drops a random database and
uses a fake GeekyKey peer with no claims service. Substitute the local port.

```sh
MEMORY_TEST_TIDB_PORT=4000 pnpm --dir apps/event-service test memory-outbox
```

An event can inject a [memory policy](apps/event-service/src/event/memory-outbox.ts)
through `createApp` dependencies. Match the event and environment to the
credential. Return a grant only for an approved game action and return
`null` otherwise. The authenticated handoff supplies an opaque reference
to GeekyKey's verified Portal issuer and subject at interaction time.
Treat it as private. A timestamp or current user ID cannot replace it.

A separate scheduled worker can call `deliverNextMemory` with the same
scope, trusted HTTPS origin and Event Service key until it returns false
or the job reaches its time budget. Never wait for delivery in a station
request. A crashed worker's lease expires after 30 seconds. Preserve the
outbox across participant resets so accepted operations retain their IDs.
Use a separate disposable database for trial runs.

- Use `reconcileMemory` once for an unverified tap, only with GeekyKey
  evidence for the original interaction, or pass `null` to reject it.
- An inactive award retries automatically with the same evidence and operation
  ID. Backoff starts at 15 seconds and caps at 1,024 seconds. Only GeekyKey
  can confirm that the original owner's activation has committed. A different
  account's receipt cannot release the award.
- Investigate held failures privately. Never replace an operation ID or
  evidence to force a retry. Keep delivery paused after a restore until
  GeekyKey confirms deletion and replay safeguards.
