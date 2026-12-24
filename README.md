# Event template

Start one event with its own Event Service, web screens and database. GeekyKey handles sign-in and sends station taps to the registered service.

## Check a fresh copy

Use Node 24 and pnpm 12.10.0. The first build generates the route tree for TypeScript.

```sh
pnpm install --frozen-lockfile
VITE_GEEKYKEY_PUBLIC_URL=https://key.example.org pnpm build
pnpm typecheck
pnpm test
pnpm lint
pnpm format:check
```

The example URL is for local builds. Follow the [deployment guide](deploy/README.md) to create a fresh database and run the apps. Keep development login local. Give each event its own secrets and register its URLs with GeekyKey before testing real sign-in.

[CI](.github/workflows/ci.yml) runs these checks on pull requests and pushes to `main`. It then pulls the Docker base image and runs the [blank event smoke test](deploy/README.md#check-a-blank-event). This checks the API container and bundles the Worker in dry-run mode without a database or deployment credentials.

## Adapt an event

- Set card text, logos and the venue plan in [the web profile](apps/event-web/src/starter/profile.ts).
- Select available modules in [the service entry point](apps/event-service/src/starter.ts). Check [the module definitions](apps/event-service/src/event-modules.ts) before enabling features.
- Keep event artwork, sponsor catalogues and challenges in the event copy.

This preview uses local archives of `@geekshacking/handoff` and `@geekshacking/login-link` in `vendor/`. Switch to exact registry versions and regenerate the lockfile after publication. Review the export and third-party notices before distribution.
