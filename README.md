# Briefline

> Auto-generate assigned action items from meeting notes and deliver follow-ups to attendees via Email or Slack.

Briefline is a single-binary web app that combines a public product website with an authenticated workspace. Paste a meeting transcript, get a list of owners + due dates + priorities, and dispatch the recap to your team via Slack Block Kit or per-attendee email digests.

The landing page hosts a sandbox parser so visitors can try the extractor without signing up; the workspace requires an account and adds a Team Directory, saved drafts, Slack webhook destinations, members + invites, scoped API tokens, and a full audit log.

## Features

- **Sandbox parser preview (no auth)** — paste notes, see extracted action items live.
- **Two parser modes** — a deterministic rule-based extractor (handles `@Name`, `TODO:`, `Name will…`, `- [ ]` bullets, `Attendees:` headers, due-date patterns, priority tags) and an AI mode backed by the Gemini API.
- **Team Directory** — save attendees once with name, email, Slack handle, and role; the parser auto-resolves `@mentions` and prose references back to directory entries.
- **Slack delivery** — saves Slack Incoming Webhook URLs (HTTPS + `hooks.slack.com` or `hooks.slack-gov.com` only) and posts Block Kit messages grouped by assignee.
- **Email delivery** — three modes, picked automatically:
  1. Direct server dispatch when `SMTP_*` or `RESEND_API_KEY` is configured.
  2. Per-recipient RFC-2822 `.eml` files.
  3. One-click `mailto:` links.
- **Multi-tenant workspaces** — every record is scoped to a workspace; a user can belong to several, switch via a top-bar dropdown, and create new ones.
- **Members + invites** — invite via single-use token URL with optional Admin role; public `/invite/:token` redemption page handles sign-up / sign-in / accept.
- **Self-service account management** — change name, email, password; rename / delete workspace; delete account (with last-Owner safeguards).
- **Scoped API tokens** — create long-lived bearer tokens (`read` / `write` / `dispatch` scopes) for CLI / CI / integrations; the workspace middleware enforces scopes per request.
- **Avatars** — uploaded as a JSON data URL and stored in the database by default (so they survive serverless cold starts with no extra service); Vercel Blob and local disk are available as alternatives.
- **Audit log** — every auth, profile, member, workspace, and dispatch event attributed to the actor's default workspace.
- **Google OAuth** — opt-in via env vars; first-class sign-up / sign-in flow alongside password auth.
- **Auth** — scrypt + salt password hashing, HMAC-signed 7-day session tokens, all workspace routes gated by `requireAuth`.
- **Rate limiting** — per-IP budgets on sign-up, log-in and parsing. Backed by Upstash Redis when configured, otherwise by the database so the counters are shared across every serverless instance.

## Stack

- **Server:** Node.js + Express, served via `tsx` in dev or `node server.ts` in production. Vite is mounted as middleware in dev (from a separate `dev.ts` entry point so it never reaches the serverless bundle); production serves the built `dist/`.
- **Frontend:** React 19 + Vite 8 + Tailwind v4 + lucide-react icons.
- **Persistence:** one SQLite-compatible database via `@libsql/client`. A remote Turso/libSQL server in production, or a local SQLite file at `./data/briefline.sqlite` for self-hosted setups. Schema migrations are versioned in `server/db.ts` and run on boot.
- **AI:** `@google/genai` (Gemini `gemini-2.0-flash`).

## Prerequisites

- Node.js 20+ (or Bun 1.x if you prefer)
- A Gemini API key — only required if you want the AI parser mode. The rule-based parser works without any external service.

## Quickstart

```bash
npm install
cp .env.example .env       # then edit; only GEMINI_API_KEY is needed for AI mode
npm run dev                # http://localhost:3000
```

The first time you sign up a new account, Briefline seeds your workspace with three sample attendees (Maya Lin, David Park, Elena Rostova) and one demo meeting so the UI is immediately exercisable.

Locally, nothing needs to be configured: the app creates `./data/briefline.sqlite` on first boot and keeps everything — accounts, workspaces, attendees, avatars — in that file. Point it somewhere else with `BRIEFLINE_DB_URL`, or at a Turso database with `TURSO_DATABASE_URL`.

## Scripts

| Command            | What it does                                              |
|--------------------|-----------------------------------------------------------|
| `npm run dev`      | Start the dev server (`tsx dev.ts` — Vite middleware + Express API). |
| `npm run build`    | Build the React frontend into `dist/`.                     |
| `npm start`        | Run the production server (`NODE_ENV=production tsx server.ts`); serve `dist/`. |
| `npm run lint`     | TypeScript typecheck (`tsc --noEmit`).                    |
| `npm test`         | Run the whole suite — backend API/integration tests plus front-end component tests. |
| `npm run test:watch` | Re-run tests on file changes.                           |
| `npm run clean`    | Remove `dist/` and `server.js`.                           |

### Tests

The suite runs on Node's built-in test runner — no separate test framework.

| Path | What it covers |
|---|---|
| `tests/parser.test.ts` | The rule-based extractor: `@mentions`, `TODO:`, `Name will…`, due dates, priorities, directory matching. |
| `tests/auth.test.ts` | Sign-up, login, session tokens, rate limiting. |
| `tests/workspace.test.ts` | Multi-tenant scoping and cross-workspace isolation. |
| `tests/profile.test.ts` | Profile, password change, account deletion. |
| `tests/members.test.ts` | Members, roles and invites. |
| `tests/phase-d.test.ts` | Avatars, audit log, scoped API tokens. |
| `tests/oauth.test.ts` | The Google OAuth flow. |
| `tests/persistence.test.ts` | That data actually survives a restart — the regression that silently lost every account in production. |
| `tests/slack-delivery.test.ts` | The webhook URL allowlist, the Block Kit builder, the channel CRUD, and the Slack dispatch. |
| `tests/smoke.test.ts` | The Vercel serverless entry point (`api/index.ts`) booted on a real HTTP server. |
| `tests/frontend/*.test.tsx` | The React components: workspace tabs, auth modal, invite redemption, landing page, and the app's session lifecycle. |

Front-end tests render components in a `happy-dom` DOM. The component tree
calls the API on mount, so `tests/frontend/setup.ts` installs a `fetch`
interceptor; individual tests override it with `stubFetch(url, init)`.

## Environment variables

All variables are optional unless noted. Briefline auto-detects what's configured and falls back gracefully — except for the database, where falling back silently would lose data (see [Persistence](#persistence)).

| Variable           | Purpose                                                              |
|--------------------|----------------------------------------------------------------------|
| `TURSO_DATABASE_URL` | libSQL URL of the database. **Required on serverless runtimes** (Vercel, Lambda). On self-hosted setups, omit it and the app uses `./data/briefline.sqlite`. |
| `TURSO_AUTH_TOKEN` | Write token for the Turso database. Required when the database is remote and private. |
| `BRIEFLINE_DB_URL` | Explicit database override. Takes precedence over `TURSO_DATABASE_URL`. Any libSQL-compatible URL, including `:memory:`. |
| `SESSION_SECRET`   | HMAC secret for session tokens. **Set this in production** so sessions survive restarts and instance recycles. Otherwise a random per-process value is used and every user is logged out whenever the process restarts. |
| `GEMINI_API_KEY`   | Required only for AI parser mode. Rules mode ignores it.             |
| `GEMINI_MODEL`     | Which Gemini model the AI parser calls. Defaults to `gemini-3.5-flash`; override when Google retires the current one. |
| `SMTP_HOST`        | SMTP server hostname for direct email dispatch.                      |
| `SMTP_PORT`        | SMTP port (defaults to 587; uses implicit TLS if 465).               |
| `SMTP_USER`        | SMTP username.                                                       |
| `SMTP_PASS`        | SMTP password.                                                       |
| `SMTP_FROM`        | The `From:` address for outgoing email. Used for **both** the SMTP and the Resend path. On Resend's free tier this must be `onboarding@resend.dev` (which can only send to your own Resend account email) unless you have verified a sending domain. |
| `RESEND_API_KEY`   | Resend API key (alternative to SMTP for direct email dispatch).      |
| `PORT`             | HTTP port (defaults to 3000).                                        |
| `APP_URL`          | Public URL where the app is hosted. Used for OAuth redirect URIs and self-referential links. |
| `GOOGLE_CLIENT_ID` + `GOOGLE_CLIENT_SECRET` | When both are set, the auth modal surfaces a "Continue with Google" button. See the OAuth section below. |
| `GOOGLE_REDIRECT_URI` | Defaults to `${APP_URL}/api/auth/oauth/google/callback`. Must match the Authorized redirect URI in your Google Cloud Console. |
| `BLOB_READ_WRITE_TOKEN` | Vercel Blob token. Optional — avatars are stored in the database by default. Set it to move them to Vercel's CDN. |
| `AVATAR_STORAGE`   | `db` (default), `blob` or `local`. See [Persistence](#persistence).  |
| `UPSTASH_REDIS_REST_URL` + `UPSTASH_REDIS_REST_TOKEN` | Upstash Redis credentials. Optional — rate limiting uses the database when these are absent. |
| `TRUST_PROXY`      | Express `trust proxy` setting. Defaults to `1` on Vercel and off elsewhere. Set it to the number of proxies in front of the app, or `true` / `false`. |
| `BRIEFLINE_REQUIRE_DB_URL` | Set to `true` to make the app refuse to start without a remote database URL, even outside serverless runtimes. |
| `DISABLE_HMR`      | Set to `true` to disable Vite HMR + file watching (useful in agentic edit loops). |

When neither `SMTP_*` nor `RESEND_API_KEY` is set, `/api/deliver/email` still succeeds but returns `.eml` + `mailto:` payloads you can send from your mail client.

### Email on Resend's free tier

Resend's free tier can only send to the email address on your Resend account,
unless you verify a sending domain. Two things follow:

- **`SMTP_FROM` must be set.** It is the `From:` address for both the SMTP and
  the Resend path. Without it the app falls back to the workspace owner's own
  address, which Resend rejects. On the free tier use
  `Briefline <onboarding@resend.dev>`; once you have verified a domain, use
  anything on it.
- **The demo attendees cannot receive mail.** A new workspace is seeded with
  `maya.lin@example.com`, `david.park@example.com` and
  `elena.rostova@example.com`. Resend rejects those addresses outright
  (`422 Invalid 'to' field ... use our testing email address instead of
  domains like 'example.com'`). Replace them with real addresses in the Team
  tab before testing delivery.

## API surface

All routes under `/api/` are JSON. Workspace routes require `Authorization: Bearer <token>` from `/api/auth/login` or `/api/auth/signup`. API tokens (`brfline_tk_…`) are accepted in the same header and are bound to a single workspace with `read` / `write` / `dispatch` scopes.

### Public

| Method | Path                              | Purpose                                  |
|--------|-----------------------------------|------------------------------------------|
| GET    | `/api/health`                     | Liveness probe.                          |
| POST   | `/api/public/parse-preview`       | Sandbox parser (rules mode only).        |
| GET    | `/api/auth/oauth/providers`       | Which third-party sign-in providers are configured. |
| GET    | `/api/invites/:token`             | Public preview of an invite.             |

### Authentication

| Method | Path                              | Purpose                                  |
|--------|-----------------------------------|------------------------------------------|
| POST   | `/api/auth/signup`                | Create account + return session token.   |
| POST   | `/api/auth/login`                 | Exchange credentials for session token.  |
| GET    | `/api/auth/me`                    | Current user + email-config status.      |
| PATCH  | `/api/auth/me`                    | Update own name / email.                 |
| DELETE | `/api/auth/me`                    | Delete own account.                      |
| POST   | `/api/auth/change-password`       | Change own password.                     |
| POST   | `/api/auth/avatar`                | Upload an avatar (JSON data URL).        |
| DELETE | `/api/auth/avatar`                | Remove own avatar.                       |
| GET    | `/api/auth/avatar/:userId`        | Fetch an avatar.                         |
| GET    | `/api/auth/oauth/google/start`    | Begin the Google OAuth flow.             |
| GET    | `/api/auth/oauth/google/callback` | Google OAuth callback.                   |

### Workspaces, members and invites

| Method | Path                                    | Purpose                                |
|--------|-----------------------------------------|----------------------------------------|
| GET    | `/api/workspaces`                       | Every workspace the caller belongs to. |
| POST   | `/api/workspaces`                       | Create a workspace.                     |
| PATCH  | `/api/workspaces/:id`                   | Rename a workspace.                     |
| DELETE | `/api/workspaces/:id`                   | Delete a workspace and its data.        |
| GET    | `/api/workspaces/:id/members`           | List members and roles.                 |
| PATCH  | `/api/workspaces/:id/members/:userId`   | Change a member's role.                 |
| DELETE | `/api/workspaces/:id/members/:userId`   | Remove a member.                        |
| POST   | `/api/workspaces/:id/invites`           | Create an invite link.                  |
| POST   | `/api/invites/:token/redeem`            | Accept an invite.                       |
| GET    | `/api/workspaces/:id/audit-log`         | Paginated audit log.                    |

### API tokens

| Method | Path                                | Purpose                            |
|--------|-------------------------------------|------------------------------------|
| POST   | `/api/workspaces/:id/api-tokens`    | Create a scoped token (shown once). |
| GET    | `/api/workspaces/:id/api-tokens`    | List tokens (never the plaintext).  |
| DELETE | `/api/workspaces/:id/api-tokens/:tokenId` | Revoke a token.               |

### Notes, meetings and delivery

| Method | Path                              | Purpose                                  |
|--------|-----------------------------------|------------------------------------------|
| POST   | `/api/parse-notes`                | Parse notes (`mode`: `ai` or `rules`).    |
| GET    | `/api/meetings`                   | List saved drafts/dispatches.            |
| POST   | `/api/meetings`                   | Create or update a meeting.              |
| DELETE | `/api/meetings/:id`               | Delete a meeting.                        |
| GET    | `/api/attendees`                  | List team directory.                     |
| POST   | `/api/attendees`                  | Add a directory entry.                   |
| DELETE | `/api/attendees/:id`              | Remove a directory entry.                |
| GET    | `/api/slack-channels`             | List saved Slack webhook destinations.   |
| POST   | `/api/slack-channels`             | Save a Slack webhook URL.                |
| DELETE | `/api/slack-channels/:id`         | Remove a Slack destination.              |
| POST   | `/api/deliver/slack-preview`      | Build Slack Block Kit payload (no send). |
| POST   | `/api/deliver/slack`              | Dispatch Block Kit to a webhook.         |
| POST   | `/api/deliver/email`              | Send / prepare per-recipient emails.     |
| GET    | `/api/delivery-logs`              | Audit log of all dispatches.             |

## Production deployment

Briefline runs as either a **stateful server** (Fly.io, Railway, Docker,
bare Node) **or as a serverless function on Vercel**. Pick the path that
matches your platform; the codebase supports both out of the box.

| Target | When to use it |
|---|---|
| **Vercel** | You want zero-config deploys with edge caching and per-request billing. Requires a Turso database — nothing else. |
| **Fly.io** | You want a long-running VM with a persistent SQLite volume. Best free tier for hobby projects. |
| **Railway / Render** | One-click deploy with persistent disk; same path as Fly.io. |
| **Docker / bare Node** | Self-hosted. Mount a persistent volume for `./data`. |

### Vercel (serverless)

1. **Create a Turso database** — `brew install turso` (or `curl -fsSL https://get.turso.sh/install.sh | bash`), then:
   ```bash
   turso auth signup
   turso db create briefline
   turso db tokens create briefline   # copy the write token
   ```
   Copy the `libsql://...` URL and the auth token.

2. **Deploy to Vercel** —
   ```bash
   npm install -g vercel
   vercel link --project <project>
   vercel env add TURSO_DATABASE_URL --environment production,preview --sensitive   # paste libsql://...
   vercel env add TURSO_AUTH_TOKEN   --environment production,preview --sensitive   # paste the token
   vercel env add SESSION_SECRET --environment production,preview --sensitive      # $(openssl rand -hex 32)
   vercel env add APP_URL        --environment production,preview                  # https://<project>.vercel.app
   vercel deploy --prod
   ```
   That is the whole required setup. Avatars are stored in the database and rate
   limiting is backed by the same database, so no Blob store and no Redis are
   needed. If you would rather use them, add `BLOB_READ_WRITE_TOKEN` (plus
   `AVATAR_STORAGE=blob`) and `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN`.

   > **The database is not optional on Vercel.** A serverless runtime has no
   > persistent disk, so Briefline refuses to start without `TURSO_DATABASE_URL`
   > rather than silently running on an empty database. If you see a `503` with
   > "Briefline is not configured for production use", the variable is missing.

   The included `vercel.json` configures `api/index.ts` as the function entry point,
   rewrites `/api/*` to it, and serves everything else from the built `dist/` SPA
   (with an `index.html` fallback for client-side routes such as `/invite/:token`).

   The schema is applied automatically: `api/index.ts` awaits `ready()` before the
   first request is served, so the migrations run once on cold start against Turso.
   To apply them ahead of the first deploy instead, run the same migration path
   locally against the remote database — it is idempotent.

   Two Vercel-specific gotchas, both fixed in this repo:

   - **Do not set `functions.*.runtime` in `vercel.json`.** That field expects a
     Community Runtime *npm package name with a version* (e.g. `@vercel/node@3.0.0`),
     not `nodejs22.x`. Passing `nodejs22.x` fails the build with
     `[invalid_function_runtime]`. Pin the Node version with the project setting
     instead (`vercel project update <project> --node-version 22.x`).
   - **Never import Vite from `server.ts`.** The builder traces the function's import
     graph, so a Vite import drags rolldown's native bindings into the serverless
     bundle, where the function dies with `Cannot find native binding`. The dev
     server lives in `dev.ts` for exactly this reason.

The OAuth callback URL is `${APP_URL}/api/auth/oauth/google/callback` — add it to your Google Cloud Console's Authorized redirect URIs.

### Fly.io (stateful, no external services)

For a self-contained deploy with no third-party accounts to create, use Fly.io:

```bash
brew install flyctl   # or: https://fly.io/docs/hands-on/install-flyctl
fly auth signup
fly launch --copy-config --no-deploy
fly volumes create briefline_data --size 1
fly secrets set SESSION_SECRET=$(openssl rand -hex 32) APP_URL=https://briefline.fly.dev
fly deploy
```

The included `fly.toml` mounts a persistent volume at `/app/data` so the local SQLite database and uploaded avatars survive redeploys. No Turso / Blob / Redis required.

### Railway / Render / generic PaaS

Point at the `Dockerfile`, expose port `3000`, set `SESSION_SECRET` and `APP_URL` as env vars, and mount a persistent volume at `/app/data`.

### docker-compose (local dev with Mailpit)

`docker-compose.yml` brings up the app alongside [Mailpit](https://github.com/axllent/mailpit) so you can actually exercise the `sent` email-dispatch path locally (no real SMTP required):

```bash
docker compose up --build
```

- Briefline on `http://localhost:3000`
- Mailpit web UI on `http://localhost:8025` (any "sent" emails land here)
- Uncomment the `SMTP_*` lines in `docker-compose.yml` to actually wire Mailpit into Briefline (default: disabled — emails still fall through to `.eml` + `mailto:`)

### Docker (any host)

The included `Dockerfile` is a multi-stage build that produces a small production image. Build and run:

```bash
docker build -t briefline .
docker run --rm -p 3000:3000 \
  -e SESSION_SECRET=$(openssl rand -hex 32) \
  -v $(pwd)/data:/app/data \
  briefline
```

Mount `/app/data` to a host volume so SQLite + uploaded avatars survive container restarts.

### Bare Node

1. Build the frontend: `npm run build`.
2. Set `NODE_ENV=production` and `SESSION_SECRET=<long random hex>`.
3. Run `npm start`. The server listens on `0.0.0.0:PORT` (default `3000`) and serves `dist/` as static assets with SPA fallback to `index.html`.
4. Behind a reverse proxy, terminate TLS there and forward to port `3000`.

**Single-process caveat.** When running with the default local SQLite
backend (`./data/briefline.sqlite`), writes serialize at the file-system
level. For multi-process / multi-replica deployments, point
`TURSO_DATABASE_URL` at a Turso (or other libSQL) server instead — the
store layer is isolated in `server/store.ts` and works against any
libSQL-compatible backend with no code changes.

## Persistence

Briefline stores everything in one SQLite-compatible database. Which
database it uses is decided by the environment, in this order:

| Situation | Database | How |
|---|---|---|
| `BRIEFLINE_DB_URL` is set | Whatever that URL points at | Explicit override — wins over everything else. |
| `TURSO_DATABASE_URL` is set | A remote libSQL server (Turso) | The recommended setup for serverless. |
| Serverless runtime, no remote URL | **Refuses to start** | A local file would be wiped on the next cold start, so the app throws at boot instead of silently losing data. |
| Everything else | `./data/briefline.sqlite` | The self-hosted default. The file lives on the volume you mount. |

The two important consequences:

- **Serverless deployments must set `TURSO_DATABASE_URL`.** Vercel and Lambda
  recycle their container between idle periods, so anything on local disk
  disappears with it. Without a remote database, Briefline now answers
  `503` with the reason instead of quietly serving an empty database.
- **Self-hosted deployments only need a volume.** Mount `/app/data` (Docker /
  Fly.io) and the SQLite file, the avatars and the rate-limit counters all
  survive restarts. No third-party account required.

Avatars follow the same rule. By default they are stored **in the database**
(`user_avatars` table), so they survive cold starts with no extra service.
Set `AVATAR_STORAGE=blob` (with `BLOB_READ_WRITE_TOKEN`) to use Vercel Blob
instead, or `AVATAR_STORAGE=local` to write them to `./data/avatars`.

Rate limiting follows the same rule. With `UPSTASH_REDIS_REST_URL` +
`UPSTASH_REDIS_REST_TOKEN` it uses a Redis sliding window; otherwise it uses
the `rate_limit_buckets` table, so the counters are shared across every
serverless instance rather than living in one instance's memory.

## OAuth (Google)

Briefline ships with Google OAuth. To enable it:

1. Go to [Google Cloud Console → APIs & Services → Credentials](https://console.cloud.google.com/apis/credentials).
2. Create an **OAuth 2.0 Client ID** (Web application).
3. Add `https://your-domain.com/api/auth/oauth/google/callback` as an Authorized redirect URI.
4. Copy the Client ID + Client Secret into your environment:

   ```bash
   GOOGLE_CLIENT_ID=...   GOOGLE_CLIENT_SECRET=...
   ```

When both env vars are present, the auth modal surfaces a **Continue with Google** button. The flow:

1. User clicks the button → redirected to `/api/auth/oauth/google/start`.
2. Server redirects to Google's consent screen with a one-shot state token.
3. Google redirects back to `/api/auth/oauth/google/callback?code=...&state=...`.
4. Server exchanges the code for an access token, fetches the user profile, finds-or-creates the matching Briefline account, and redirects to `/?oauth_token=...`.
5. Frontend reads `?oauth_token=`, calls `/api/auth/me` to fetch user info, persists the session, and lands the user in their workspace.

If the Google email matches an existing Briefline account, that user is signed in (their existing password still works for fallback). If not, a new account is auto-created with a random password — the user can set a real password later via **Settings → Change Password**.

## Project layout

```
briefline/
├── server.ts                # Express app, routes, OAuth, scope guards
├── dev.ts                   # Dev entry point (Vite middleware + Express)
├── api/index.ts             # Vercel serverless entry point
├── server/
│   ├── store.ts             # Persistence, password hashing, session tokens, audit log
│   ├── db.ts                # libSQL connection + versioned migrations (v1..v7) + drift repair
│   ├── parser.ts            # Rule-based + Gemini parser
│   ├── delivery.ts          # Slack Block Kit, SMTP/Resend dispatch, .eml + mailto fallback
│   ├── ratelimit.ts         # Per-IP limiter (Upstash Redis, or database-backed)
│   ├── blob.ts              # Avatar storage (database / Vercel Blob / local disk)
│   └── oauth.ts             # Google OAuth helpers (state, token exchange, profile fetch)
├── src/
│   ├── App.tsx              # View switcher (Landing ↔ Workspace ↔ Invite) + auth/OAuth hydration
│   ├── components/
│   │   ├── LandingWebsite.tsx
│   │   ├── Workspace.tsx
│   │   ├── InviteRedeem.tsx  # /invite/:token redemption page
│   │   └── AuthModal.tsx    # Signup/login with optional Google button
│   ├── assets/images/       # Hero + portrait avatars (bundled into dist/ at build time)
│   └── types.ts             # Mirror of server types
├── tests/                   # node:test suites (parser, auth, workspace, profile, members,
│                            #   tokens, oauth, persistence)
│   └── frontend/           # React component tests (happy-dom + testing-library)
├── .github/workflows/ci.yml # Lint + test on push/PR; live Gemini test if secret is set
├── Dockerfile               # Multi-stage production image
├── docker-compose.yml       # App + Mailpit for local SMTP testing
├── fly.toml                 # Fly.io launch config (volume for SQLite + avatars)
└── data/                    # Auto-created at runtime; gitignored
    ├── briefline.sqlite     # Main database (WAL + SHM alongside)
    └── avatars/             # Uploaded avatars (AVATAR_STORAGE=local only)
```
