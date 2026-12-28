# Prepare one event release

Run these commands from the extracted event root. Use Node 24, the pinned
pnpm version and Docker with a cached `node:24.23.0-slim` image.

## Local development

Run `bash scripts/shared.sh bootstrap` before installation.
Run `pnpm install --frozen-lockfile`, then `pnpm build` before `pnpm typecheck`.
The first build generates the route tree. Run `pnpm test` for the starter tests.

Create an empty TiDB database for this event. Supply its migration login as
a MySQL URL in `TIDB_MIGRATION_URL` and run
`pnpm --dir apps/event-service db:migrate`. Use this journal only for fresh
events and their subsequent upgrades. Never point it at an existing shared
database. Set `DATABASE_URL` to the event's runtime login in your shell or
`apps/event-service/.env`. Start each app with `pnpm --dir apps/event-service dev`
and `pnpm --dir apps/event-web dev` in separate terminals.

The migration creates empty tables. You can build and run smoke tests immediately.
Development login returns 404 for unknown users. To create the first participant,
register the event and its screens with a test GeekyKey instance. Set `EVENT_ID`,
`GEEKYKEY_PUBLIC_URL` and the matching `EVENT_SERVICE_KEY` on the service.
Set `VITE_GEEKYKEY_PUBLIC_URL` to the same public origin for the screens.
Complete a GeekyKey sign-in through the event screens to create the local user.
Keep `DEV_AUTH_ENABLED` off outside local development.

## Check a blank event

With the pnpm store populated, run these commands in a disposable copy.

```sh
pnpm install --offline --frozen-lockfile
bash deploy/check.sh
```

On Linux with unprivileged user namespaces, use
`unshare -Urn bash deploy/check.sh` to isolate the build tools from the network.
The test starts a read-only container without network access, checks its
health and two absent shared routes, then removes the container and image tag.
It builds the screens with fictional origins and runs Wrangler in dry-run
mode. It leaves the compiled files in the disposable checkout. It needs
no database, provider login or Pulumi state.

## Build the API image

```sh
bash deploy/build-image.sh event-api:review
```

The script compiles the starter locally. Docker receives only its bundle.
Use a Linux amd64 builder for Cloud Run. The release operator supplies
`handoff.IMAGE` as the destination for the approved image and records its
registry digest and both secret versions in the stack's release entry.
Pulumi owns the service revision, settings and traffic.

Cloud Run supplies `PORT`. The runtime reads `APP_SECRETS` as JSON with
`DATABASE_URL`, `SESSION_SECRET` and `EVENT_SERVICE_KEY`. The migration
job alone receives `TIDB_MIGRATION_URL` from the separate migration secret.
Apply the event's reviewed migration baseline before moving traffic.
Keep credentials out of build inputs and the web handoff.

## Prepare the screens

Use the released stack's private `handoff` object as JSON on standard input.
The bootstrap output lacks the web settings. The example contains the
minimum fields for a local review.

```sh
node deploy/web.mjs < deploy/handoff.example.json
pnpm --dir apps/event-web exec wrangler deploy --dry-run --config ../../deploy/worker.json
```

The generator names the Worker after `SERVICE` with a `-web` suffix and
checks the event ID against the stack name. It uses
`proposed_registration.public_url` for the custom domain and checks
`proposed_registration.url` against `web.EVENT_API_URL`. Only the Worker
receives the API origin. The screens use same-origin requests and build
with `web.VITE_LIVE_API` set to `1` and `web.VITE_GEEKYKEY_PUBLIC_URL`
for links to GeekyKey.

Review the generated `deploy/worker.json` and assets together. The operator
still needs to confirm domain ownership, DNS, the API mapping and the
Worker release. The shared owner reviews registration and coordinates
the matching event key separately. Keep Portal sign-in off until ready.

## Enable manual releases in a downstream event

[Event release](../.github/workflows/release.yml) runs only by manual dispatch.
It skips the template, forks and unprotected refs. Leave the repository variable
`EVENT_RELEASE_REPOSITORY` unset to keep it disabled. No push deploys anything.
This workflow never reads Pulumi state, applies infrastructure, changes Run
traffic or updates the shared registration.

### Activation checklist

1. Approve a public, non-fork downstream event repository and its numeric owner and repository
   IDs with the infrastructure owner. Reserve names and distinct API and screen
   hosts in the [GeekyKey event catalog](https://github.com/GeeksHacking/geekykey/tree/main/infra/event).
   Keep the existing showcase infrastructure and GitHub pool untouched.
2. Protect `main` with review and required CI, including workflow, dependencies,
   migrations and deployment scripts. Pre-create GitHub environments `staging`
   and `production`, plus `staging-evidence` and `production-evidence`,
   with deployment restricted to the main **branch** only,
   required named reviewer, no self-review and no bypass. If these controls
   are unavailable, leave releases disabled. A job with OIDC can act as the
   event deployer in the two release environments. Exclude both evidence
   environments from cloud trust and give them only the private plan.
   Treat approval as granting access to that event's data.
3. Have the shared operator provision the separate `event-releases` GitHub
   provider. Require the approved numeric owner/repo pair, protected
   `refs/heads/main`, manual dispatch, this workflow path on main and the
   matching environment. Map verified claims to `attribute.release` as
   `<owner_id>_<repository_id>_<environment>_main`. Reject missing claims,
   forks, other repos, refs, workflows and environments. Test rejection before
   enabling. The stack grants impersonation of its own deployer. Use no Google
   key files. Keep state, provisioning access and the stack lock with the operator.
4. Review and approve the operator's bootstrap preview without `release`.
   Expect two accounts, a repository, two empty secrets, five grants and
   no Run service. Set each release environment's `EVENT_STACK` to its exact stack
   name and environment **secret** `EVENT_HANDOFF` to the JSON object from
   `pulumi stack output handoff --json --show-secrets` in that stack. Pipe it
   directly into the environment secret from the private operator session.
   Keep it out of logs and shell history. Use the complete output,
   never a state export or the abbreviated local example. Check project,
   region, provider and resource names independently against the catalog.
5. Create the indicated empty TiDB database and separate runtime DML and
   migration DDL/DML logins. Confirm runner connectivity with checked TLS
   without opening database access generally. The credential contact versions
   the two secrets described above. Verify the migration URL's host, database
   and login (a TiDB cluster prefix on the username is supported). Keep the
   app bundle out of Actions. Agree on backup, restore and retention first.
6. Confirm Cloudflare account, domain ownership, DNS and API mapping. Set
   environment variable `CLOUDFLARE_ACCOUNT_ID` and environment secret
   `CLOUDFLARE_API_TOKEN` for screens only. Use a short-expiry token restricted
   to the event Worker and affected zone. Review [Worker permissions](https://developers.cloudflare.com/workers/authorization/workers/)
   for Worker editing and Workers Routes Write for custom domain changes.
   Have the owner pre-provision the Worker/domain if needed for narrow scope.
   Never use a global key or shared Worker credentials.
7. Configure the verifier separately per stack with the exact GitHub owner,
   repository, numeric IDs, workflow path and protected ref. External owners
   must meet the same controls. Confirm support for public GitHub attestations
   and the custom predicate below. The reserved template URI identifies the
   schema only. Never use it to select the trusted signer.
8. Only after approval, set repository Actions variable `EVENT_RELEASE_REPOSITORY`
   to the literal numeric pair `<owner_id>/<repository_id>` (for example
   `100/101`). Enable staging first by configuring only that stack's trust
   and handoff. Remove the variable to block new runs, cancel pending runs
   and revoke provider trust separately during an incident.

### Trial and release order

First run the fresh-copy checks, `actionlint`, `node --test deploy/*.test.mjs`
and the blank event check above. The release tests mock provider calls and
migration execution. Trial a disposable staging stack with fictional data,
an empty disposable database, test domains and Portal sign-in off. Check
negative trust cases, migrations, API mapping, Worker proxy and rollback
before separately authorizing production.

Hold one operator release lock per stack across **all** steps. GitHub concurrency
serializes individual jobs only. Freeze main for the sequence, record the
reviewed green commit and save the current catalog pins, private handoff,
Worker version, domain settings and backup reference. At each dispatch select
main, target environment, phase and exact stack name. Review the dispatch
inputs and SHA before approving each job. If main advances or the image tag
changes, stop and review a new release.

1. Dispatch `publish` with the release input blank. It pushes
   `IMAGE:<commit SHA>` on Linux amd64. Read the digest privately from
   Artifact Registry, verify the tag and retain the digest for rollback.
   Rebuilding the same commit can move the tag.
2. Follow the [private plan and receipt procedure](#private-plan-and-receipt)
   below. Dispatch `migrate` **before** applying the catalog. The handoff can
   still be bootstrap or point to older pins. The job verifies the commit tag,
   accesses only the proposed migration version, checks the database and runs
   the journal. Inspect partial DDL with the database owner on failure.
3. Require successful verification against the locked stack and reviewed
   catalog before separately approving the Pulumi preview and update. Only
   Pulumi rolls out the pinned Cloud Run revision and moves traffic. Verify
   readiness and API DNS, then replace the environment secret `EVENT_HANDOFF`
   with the released output. Review both origins and assets at the same commit.
4. Dispatch `screens` with the same plan hash. It requires `RELEASE_COMMIT`,
   `IMAGE_DIGEST` and both secret references to match before bundling. It
   checks the tag, ready Run revision, full traffic and health before publishing.
   Verify the custom domain, static assets and same-origin `/api/health`.
   Record the Worker version. Send `proposed_registration` to the shared
   owner for separate review. Coordinate `worker_key_name` out of band with
   Adam for staging or Julian for production. Enable Portal only after
   registration and both key copies agree. Retire superseded credentials
   after the rollback window.

### Private plan and receipt

The dispatch, stack, environment, commit, run, timestamps, hashes and
[GitHub attestation](https://github.com/actions/attest/tree/v4.2.2) are public.
Never put the receipt, nonce, release JSON, versions or credentials in inputs,
summaries or artifacts. Keep debug logging off. The trusted release code has
access to the plan. Review it and its dependencies before approval.

In a new private directory outside the checkout, set `umask 077`. Prepare
`reviewed.json` with exactly the following fields from the locked catalog
and journal review (fictional example). Use the complete lowercase commit.

```json
{
  "project": "example-events",
  "region": "asia-southeast1",
  "stack": "ev-alpha-prod",
  "commit": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
  "digest": "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "app_version": 2,
  "migration_version": 3
}
```

Set `REPO` to the approved owner/repository and `TARGET` to the environment.
Create a fresh 32-byte nonce and compact plan with Node 24. Keep the exact
bytes without a trailing newline. Install the same secret in both protected
environments. Record the printed hash alongside the reviewed pins privately.

```sh
umask 077
node -e 'const p = JSON.parse(require("fs").readFileSync("reviewed.json"))
p.nonce = require("crypto").randomBytes(32).toString("hex")
require("fs").writeFileSync("event-release-plan.json", JSON.stringify(p), {flag:"wx"})'
sha256sum event-release-plan.json
gh secret set EVENT_RELEASE_PLAN -R "$REPO" --env "$TARGET" < event-release-plan.json
gh secret set EVENT_RELEASE_PLAN -R "$REPO" --env "$TARGET-evidence" < event-release-plan.json
```

Dispatch `migrate` with the 64 hex digits as `release`. While waiting for
environment review, check the SHA, hash, target, stack, workflow path and
attempt 1. Set `RUN_ID` from this dispatch and bind only that run before
approval. [GitHub reads environment secrets when the job starts](https://docs.github.com/en/actions/reference/security/secrets#when-github-actions-reads-secrets).

```sh
printf %s "$RUN_ID" | gh secret set EVENT_MIGRATION_RUN_ID -R "$REPO" --env "$TARGET"
```

After migration success, check the same run and approve the evidence job
promptly. It checks main and the [attempt's completed job](https://docs.github.com/en/rest/actions/workflow-jobs#list-jobs-for-a-workflow-run-attempt),
then signs only the SHA256 of the canonical receipt on a fresh hosted runner.
It has no checkout, cloud environment or migration outputs. Wait for the
entire run to succeed. Copy the summary's Unix seconds to `COMPLETED_AT` and
`ISSUED_AT`. Set `OWNER_ID`, `REPOSITORY_ID` and `COMMIT` from the independent
approval and `CHECKOUT` to the reviewed local checkout. Reconstruct the
private file locally and retrieve its [signed attestation](https://cli.github.com/manual/gh_attestation_verify).

```sh
node "$CHECKOUT/deploy/receipt.mjs" "$OWNER_ID" "$REPOSITORY_ID" "$RUN_ID" \
  "$COMPLETED_AT" "$ISSUED_AT" < event-release-plan.json
gh attestation verify migration-receipt.json --repo "$REPO" \
  --signer-workflow "$REPO/.github/workflows/release.yml" \
  --source-ref refs/heads/main --source-digest "$COMMIT" --signer-digest "$COMMIT" \
  --deny-self-hosted-runners \
  --predicate-type https://github.com/GeeksHacking/event-template/attestations/migration/v1 \
  --format json > verified.json
```

Compare the printed digest with the signed subject named `migration-receipt.json`.
Require exactly `{"version":1}` as predicate. The CLI check alone cannot
authorize rollout. Give the receipt and approval privately to the stack
verifier. Require the certificate's run/attempt, signer, numeric identities,
approved successful jobs, protected manual main dispatch, nonce and all pins
to match. Refuse any change or reuse across releases. Keep the stack lock
through preview, update, screens and checks. Finish evidence-gated operations
within 30 minutes of migration completion. Record consumption in the operator
ledger and clear the run ID and both plan secrets after use. GitHub job
concurrency cannot enforce that lock or one-time consumption. On expiry,
cancellation or signing failure, stop for operator and database review.
The migration may already have run. Reruns are blocked.

### Roll back or maintain

This workflow issues only fresh `release` evidence. It cannot reauthorize a
previous digest, mint `rollback` or `maintain` receipts, or deploy screens
from an older commit. Never rerun migrations to obtain rollback or maintenance
authorization. Require the infrastructure owner's separate approved procedure
for those operations. If unavailable, keep the operation blocked.

Pause releases and drain affected traffic if needed. Restore the previous
compatible Worker version and assets through Cloudflare and check domain
settings separately. The current Pulumi verifier blocks rollback to prior pins.
Keep traffic paused until the operator approves a recovery procedure or
ships a forward repair. Refresh the private handoff after recovery and
verify health and proxy routing. Coordinate both key copies if rotating.
Keep migrations backward-compatible. Never reverse DDL automatically. For an
incompatible change, keep traffic stopped and agree on a forward repair or
a separately approved database restore. For a first release with no previous
version, keep registration disabled and have the owners isolate the failed
service and routes. Do not destroy the stack as a rollback.
