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
- **Avatars** — JSON data-URL upload, server-side storage at `data/avatars/<userid>.<ext>`, initials fallback.
- **Audit log** — every auth, profile, member, workspace, and dispatch event attributed to the actor's default workspace.
- **Google OAuth** — opt-in via env vars; first-class sign-up / sign-in flow alongside password auth.
- **Auth** — scrypt + salt password hashing, HMAC-signed 7-day session tokens, all workspace routes gated by `requireAuth`.

## Stack

- **Server:** Node.js + Express, served via `tsx` in dev or `node server.ts` in production. Vite is mounted as middleware in dev for HMR; production serves the built `dist/`.
- **Frontend:** React 19 + Vite 8 + Tailwind v4 + lucide-react icons.
- **Persistence:** SQLite database at `data/briefline.sqlite` via `better-sqlite3`. WAL mode + foreign keys enabled. Schema migrations are versioned in `server/db.ts` and run on boot. Multi-tenant (workspaces + members + roles).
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

## Scripts

| Command            | What it does                                              |
|--------------------|-----------------------------------------------------------|
| `npm run dev`      | Start the dev server (`tsx dev.ts` — Vite middleware + Express API). |
| `npm run build`    | Build the React frontend into `dist/`.                     |
| `npm start`        | Run the production server (`NODE_ENV=production tsx server.ts`); serve `dist/`. |
| `npm run lint`     | TypeScript typecheck (`tsc --noEmit`).                    |
| `npm test`         | Run unit + integration tests (`tests/*.test.ts`).         |
| `npm run test:watch` | Re-run tests on file changes.                           |
| `npm run clean`    | Remove `dist/` and `server.js`.                           |

## Environment variables

All variables are optional unless noted. Briefline auto-detects what's configured and falls back gracefully.

| Variable           | Purpose                                                              |
|--------------------|----------------------------------------------------------------------|
| `GEMINI_API_KEY`   | Required only for AI parser mode. Rules mode ignores it.             |
| `SESSION_SECRET`   | HMAC secret for session tokens. **Set this in production** so sessions survive restarts. Otherwise a random per-process value is used and all users get logged out on each deploy. |
| `SMTP_HOST`        | SMTP server hostname for direct email dispatch.                      |
| `SMTP_PORT`        | SMTP port (defaults to 587; uses implicit TLS if 465).               |
| `SMTP_USER`        | SMTP username.                                                       |
| `SMTP_PASS`        | SMTP password.                                                       |
| `SMTP_FROM`        | Optional `From:` header override; defaults to `Name <account email>`. |
| `RESEND_API_KEY`   | Resend API key (alternative to SMTP for direct email dispatch).      |
| `PORT`             | HTTP port (defaults to 3000).                                        |
| `APP_URL`          | Public URL where the app is hosted. Used for OAuth redirect URIs and self-referential links. |
| `GOOGLE_CLIENT_ID` + `GOOGLE_CLIENT_SECRET` | When both are set, the auth modal surfaces a "Continue with Google" button. See the OAuth section below. |
| `GOOGLE_REDIRECT_URI` | Defaults to `${APP_URL}/api/auth/oauth/google/callback`. Must match the Authorized redirect URI in your Google Cloud Console. |
| `DISABLE_HMR`      | Set to `true` to disable Vite HMR + file watching (useful in agentic edit loops). |

When neither `SMTP_*` nor `RESEND_API_KEY` is set, `/api/deliver/email` still succeeds but returns `.eml` + `mailto:` payloads you can send from your mail client.

## API surface

All routes under `/api/` are JSON. Workspace routes require `Authorization: Bearer <token>` from `/api/auth/login` or `/api/auth/signup`.

| Method | Path                              | Auth | Purpose                                  |
|--------|-----------------------------------|------|------------------------------------------|
| GET    | `/api/health`                     | no   | Liveness probe.                          |
| POST   | `/api/public/parse-preview`       | no   | Sandbox parser (rules mode only).        |
| POST   | `/api/auth/signup`                | no   | Create account + return session token.   |
| POST   | `/api/auth/login`                 | no   | Exchange credentials for session token.  |
| GET    | `/api/auth/me`                    | yes  | Current user + email-config status.      |
| POST   | `/api/parse-notes`                | yes  | Parse notes (`mode`: `ai` or `rules`).    |
| GET    | `/api/meetings`                   | yes  | List saved drafts/dispatches.            |
| POST   | `/api/meetings`                   | yes  | Create or update a meeting.              |
| DELETE | `/api/meetings/:id`               | yes  | Delete a meeting.                        |
| GET    | `/api/attendees`                  | yes  | List team directory.                     |
| POST   | `/api/attendees`                  | yes  | Add a directory entry.                   |
| DELETE | `/api/attendees/:id`              | yes  | Remove a directory entry.                |
| GET    | `/api/slack-channels`             | yes  | List saved Slack webhook destinations.   |
| POST   | `/api/slack-channels`             | yes  | Save a Slack webhook URL.                |
| DELETE | `/api/slack-channels/:id`         | yes  | Remove a Slack destination.              |
| POST   | `/api/deliver/slack-preview`      | yes  | Build Slack Block Kit payload (no send). |
| POST   | `/api/deliver/slack`              | yes  | Dispatch Block Kit to a webhook.         |
| POST   | `/api/deliver/email`              | yes  | Send / prepare per-recipient emails.     |
| GET    | `/api/delivery-logs`              | yes  | Audit log of all dispatches.             |

## Production deployment

Briefline runs as either a **stateful server** (Fly.io, Railway, Docker,
bare Node) **or as a serverless function on Vercel**. Pick the path that
matches your platform; the codebase supports both out of the box.

| Target | When to use it |
|---|---|
| **Vercel** | You want zero-config deploys with edge caching and per-request billing. Requires a Turso database + Vercel Blob + Upstash Redis (free tiers all available). |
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

2. **Create a Vercel Blob store** — Vercel dashboard → Storage → Create → Blob → Read & Write token. Copy `BLOB_READ_WRITE_TOKEN`.

3. **Create an Upstash Redis** — https://upstash.com → Create database (free tier, regional). Copy the REST URL and token.

4. **Deploy to Vercel** —
   ```bash
   npm install -g vercel
   vercel link --project <project>
   vercel env add TURSO_DATABASE_URL --environment production,preview --sensitive   # paste libsql://...
   vercel env add TURSO_AUTH_TOKEN   --environment production,preview --sensitive   # paste the token
   vercel env add BLOB_READ_WRITE_TOKEN --environment production,preview            # paste the Vercel Blob token
   vercel env add UPSTASH_REDIS_REST_URL   --environment production,preview
   vercel env add UPSTASH_REDIS_REST_TOKEN --environment production,preview
   vercel env add SESSION_SECRET --environment production,preview --sensitive      # $(openssl rand -hex 32)
   vercel env add APP_URL        --environment production,preview                  # https://<project>.vercel.app
   vercel deploy --prod
   ```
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

The included `Dockerfile` is a multi-stage build that produces a small production image. Build and run:

```bash
docker build -t briefline .
docker run --rm -p 3000:3000 \
  -e SESSION_SECRET=$(openssl rand -hex 32) \
  -e APP_URL=https://briefline.example.com \
  -v $(pwd)/data:/app/data \
  briefline
```

Mount `/app/data` to a host volume so SQLite + uploaded avatars survive container restarts.

### docker-compose (local dev with Mailpit)

`docker-compose.yml` brings up the app alongside [Mailpit](https://github.com/axllent/mailpit) so you can actually exercise the `sent` email-dispatch path locally (no real SMTP required):

```bash
docker compose up --build
```

- Briefline on `http://localhost:3000`
- Mailpit web UI on `http://localhost:8025` (any "sent" emails land here)
- Uncomment the `SMTP_*` lines in `docker-compose.yml` to actually wire Mailpit into Briefline (default: disabled — emails still fall through to `.eml` + `mailto:`)

### Fly.io

The included `fly.toml` is a working launch config:

```bash
fly launch --copy-config --no-deploy
fly volumes create briefline_data --size 1
fly secrets set SESSION_SECRET=$(openssl rand -hex 32) APP_URL=https://briefline.fly.dev
fly deploy
```

The volume holds `/app/data` (SQLite + avatars) so the DB survives redeploys.

### Railway / Render / generic PaaS

Point at the `Dockerfile`, expose port `3000`, set `SESSION_SECRET` and `APP_URL` as env vars, and mount a persistent volume at `/app/data`.

### Bare Node

1. Build the frontend: `npm run build`.
2. Set `NODE_ENV=production` and `SESSION_SECRET=<long random hex>`.
3. Run `npm start`. The server listens on `0.0.0.0:PORT` (default `3000`) and serves `dist/` as static assets with SPA fallback to `index.html`.
4. Behind a reverse proxy, terminate TLS there and forward to port `3000`.

**Single-process caveat.** The SQLite store is safe under multi-process *reads* but writes serialize at the file-system level; for horizontal scale replace `data/briefline.sqlite` with a remote DB — the storage layer is isolated in `server/store.ts` and can be swapped without touching the routes.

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
├── server.ts                # Express app, routes, Vite middleware, OAuth, scope guards
├── server/
│   ├── store.ts             # SQLite-backed persistence, password hashing, session tokens, audit log
│   ├── db.ts                # better-sqlite3 connection + versioned migrations (v1..v4)
│   ├── parser.ts            # Rule-based + Gemini parser
│   ├── delivery.ts          # Slack Block Kit, SMTP/Resend dispatch, .eml + mailto fallback
│   ├── ratelimit.ts         # In-memory per-IP rate limiter
│   ├── oauth.ts             # Google OAuth helpers (state, token exchange, profile fetch)
│   └── paths.ts             # Avatar dir + size constants
├── src/
│   ├── App.tsx              # View switcher (Landing ↔ Workspace ↔ Invite) + auth/OAuth hydration
│   ├── components/
│   │   ├── LandingWebsite.tsx
│   │   ├── Workspace.tsx
│   │   ├── InviteRedeem.tsx  # /invite/:token redemption page
│   │   └── AuthModal.tsx    # Signup/login with optional Google button
│   ├── assets/images/       # Hero + portrait avatars (bundled into dist/ at build time)
│   └── types.ts             # Mirror of server types
├── tests/                   # node:test suites (parser, auth, workspace, profile, members, tokens, oauth)
├── .github/workflows/ci.yml # Lint + test on push/PR; live Gemini test if secret is set
├── Dockerfile               # Multi-stage production image
├── docker-compose.yml       # App + Mailpit for local SMTP testing
├── fly.toml                 # Fly.io launch config (volume for SQLite + avatars)
└── data/                    # Auto-created at runtime; gitignored
    ├── briefline.sqlite     # Main database (WAL + SHM alongside)
    └── avatars/             # Uploaded avatar files
```
