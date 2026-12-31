# LegionCode Web App (Agents Workspace)

Frontend for the LegionCode agents workspace. After the landing
extraction (plan 018), this app is the authenticated product surface
only — the public marketing site lives in `apps/landing` and is
served from `legioncode.dev`. The web app is served from
`agents.legioncode.dev`.

## Stack

- React 19
- TypeScript
- Vite
- Tailwind CSS v4

## Local Development

From the repository root:

```bash
pnpm --filter @legioncode/web dev
```

The web app dev server binds to port `5174` with `strictPort: true`.
The landing app (`apps/landing`) dev server binds to `5173` and
proxies `/agents/*` to this port, so a single origin serves both
surfaces in dev. See `apps/landing/vite.config.ts` for the port
contract.

## Build

Offline Bash checks see your latest edits, but generated files are discarded after the command; run the build and inspect its output in the same command.

```bash
pnpm --filter @legioncode/web build
```

For staging or production-like deploys, use the deploy build instead:

```bash
pnpm --filter @legioncode/web build:deploy
```

## Quality Checks

```bash
pnpm --filter @legioncode/web lint
pnpm --filter @legioncode/web check-types
pnpm --filter @legioncode/web test -- --run
```

## Environment Configuration

Expected environment variables:

- `VITE_BRAIN_BASE_URL`
- `VITE_MUSCLE_BASE_URL`
- `VITE_MUSCLE_WS_URL`

If values are not set in development, local defaults are used and warnings are emitted by `src/lib/platform-endpoints.ts`.
Deploy builds fail fast when any of the required `VITE_*` endpoint variables are missing.

## Launch Posture

LegionCode is currently shipped as **Public Alpha**.

Recommended public copy:

> LegionCode is in public alpha. Expect rough edges, fast changes, and occasional breakage while the runtime is actively evolving.

## Cloudflare Pages Deploy

The web app is configured for Cloudflare Pages in [wrangler.jsonc](./wrangler.jsonc). SPA deep-link fallback is handled by [public/\_redirects](./public/_redirects).

One-time project setup:

```bash
pnpm --filter @legioncode/web exec wrangler pages project create legioncode-web
```

Cloud development deploy flow (`app-dev.legioncode.dev/agents`):

```bash
export VITE_BRAIN_BASE_URL="https://brain-dev.legioncode.dev"
export VITE_MUSCLE_BASE_URL="https://api-dev.legioncode.dev"
export VITE_MUSCLE_WS_URL="wss://api-dev.legioncode.dev"
pnpm --filter @legioncode/web deploy:dev
```

The dev Pages project is `legioncode-web-dev`. It is separate from the
production `legioncode-web` project and must use the dev Brain/API endpoints.
Open the app through `https://app-dev.legioncode.dev/agents`. The dev Worker
strips the public prefix for static files and keeps the browser on the same
site as the sign-in API.

Production deploy flow (`agents.legioncode.dev`):

```bash
export VITE_BRAIN_BASE_URL="https://brain.legioncode.dev"
export VITE_MUSCLE_BASE_URL="https://api.legioncode.dev"
export VITE_MUSCLE_WS_URL="wss://api.legioncode.dev"
pnpm --filter @legioncode/web deploy:production
```

Production domain/OAuth closure checklist:

- Pages project/domain points to `https://agents.legioncode.dev`
- Landing Pages project points to `https://legioncode.dev` and
  proxies `/agents/*` to the web app via
  `apps/landing/functions/agents/[[path]].ts`
- Brain `FRONTEND_URL` is `https://agents.legioncode.dev`
- Brain `GITHUB_REDIRECT_URI` is `https://brain.legioncode.dev/auth/github/callback`
- Secure API `CORS_ALLOWED_ORIGINS` includes
  `https://agents.legioncode.dev` and `https://legioncode.dev`
  (and optional staging origin only)

Manual Pages deploy with an explicit branch label:

```bash
pnpm --filter @legioncode/web build:deploy
pnpm --filter @legioncode/web exec wrangler pages deploy --branch <branch-name>
```

## Provider API Contract

The web app consumes authenticated App Server provider methods through
`ProviderApiClient` and the SDK `ProviderClient`:

- `provider/catalog`, `provider/models`, `provider/models/refresh`
- `provider/credentials/list`, `connect`, `update`, `validate`, `disconnect`
- `provider/preferences/read`, `provider/preferences/update`, `provider/resolve`

Viewer and workspace scope come from the verified session cookie. Brain does
not register standalone `/api/byok/*` provider routes.
