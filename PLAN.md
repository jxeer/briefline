# Briefline — Project Plan

> Meeting follow-up automator with a public product site + sandbox parser preview and an authenticated workspace for parsing notes, assigning action items, and dispatching follow-ups via Email / Slack.

## Current State (as of session 1)

### What's complete and working

**Backend (`server.ts`, `server/`)** — feature-complete per spec:
- `server/store.ts` — file-backed JSON store (`data/briefline-store.json`), scrypt+salt password hashing, HMAC-signed 7-day session tokens, full CRUD for users / attendees / meetings / slack channels / delivery logs. New-user signup seeds 3 sample attendees + 1 demo meeting.
- `server/parser.ts` — rule-based extractor (`parseNotesRuleBased`) handling `@Name`, `TODO:`, `Name will…`, `- [ ]` bullets, `(owner: …)` tags, due-date patterns, and `Attendees:` headers; plus `parseNotesWithGemini` for AI mode.
- `server/delivery.ts` — Slack Block Kit builder with HTTPS + `hooks.slack.com` URL allowlist; nodemailer SMTP and Resend integrations; per-recipient `.eml` + `mailto:` fallback payloads.
- `server.ts` — Express server: public `/api/health` + `/api/public/parse-preview`; auth routes (`/api/auth/signup|login|me`); workspace routes (`/api/parse-notes`, `/api/meetings`, `/api/attendees`, `/api/slack-channels`, `/api/deliver/slack`, `/api/deliver/email`, `/api/deliver/slack-preview`, `/api/delivery-logs`); all workspace routes behind `requireAuth`.

**Frontend (`src/`)** — feature-complete per spec:
- `src/components/LandingWebsite.tsx` (777 lines) — hero, interactive sandbox parser (live `/api/public/parse-preview`, no auth), features, sample templates, footer.
- `src/components/Workspace.tsx` (1876 lines) — Builder / Meetings / Team / Channels tabs, action-item editor, mailto + .eml copy/download, audit log table.
- `src/components/AuthModal.tsx` — signup/login toggle, optional workspace-name field.
- `src/assets/images/` — hero + 3 portrait avatars (bundled into `dist/` by the `copy-unbundled-src-assets` Vite plugin).
- `src/types.ts` — mirror of server types.
- `src/App.tsx` — view switcher (Landing ↔ Workspace) + AuthModal mount.

### What's known-broken / missing

- **Deps not installed.** `node_modules/` does not exist; `npm run lint` fails with `tsc: command not found`.
- **Invalid Gemini model.** `server/parser.ts:223` calls `model: 'gemini-4-hydrogen'` — not a real Gemini model. AI-mode parsing will 502.
- **No session persistence.** Token and user live only in React state (`src/App.tsx:9-10`), so any refresh logs the user out.
- **README is the default AI Studio boilerplate** (`README.md:1`) — does not describe Briefline.
- **No "Settings > Secrets" UI.** Copy at `src/components/Workspace.tsx:1798` and `server/parser.ts:191` tells users to configure SMTP/Resend in "Settings > Secrets," but these are env vars only.
- **No rate limiting** on `/api/auth/signup`, `/api/auth/login`, or `/api/parse-notes`.
- **No automated tests** despite the deterministic rule-based parser being easy to cover.

## Pending Tasks

### Phase 1 — Blockers (must fix before launch)

- [x] **P1.1 Install dependencies** — `npm install` complete (also bumped `esbuild` to `^0.27.0` to satisfy vite 8 peer dep); `npm run lint` passes clean.
- [x] **P1.2 Fix Gemini model name** — replaced `'gemini-4-hydrogen'` with `'gemini-2.0-flash'` at `server/parser.ts:223`. AI mode is callable whenever `GEMINI_API_KEY` is set; rules mode is verified end-to-end without a key.
- [x] **P1.3 Persist auth session** — `src/App.tsx` now reads/writes `{user, token}` to `localStorage` under key `briefline.session.v1`. On mount it re-validates via `/api/auth/me`, clears stale sessions on 401, and falls back to the landing page. Sign-out now also clears storage.
- [x] **P1.4 End-to-end verification** — exercised the full flow against a live dev server: health → public sandbox parse → signup → login → `/api/auth/me` → seeded attendees/meetings → `/api/parse-notes` (rules) → save meeting → slack-preview → slack deliver (real Slack 404 logged) → webhook host allowlist rejection → email deliver (no SMTP -> prepared `.eml` + `mailto:` payloads) → delivery-logs listing → unauth + bad-token rejection. All paths green.

### Phase 2 — Polish

- [x] **P2.1 Rewrite README.md** — full Briefline overview, features, stack, prerequisites, scripts, full env-var table, API surface table, production deployment notes, single-process caveat, and project layout. Replaces the AI Studio boilerplate.
- [x] **P2.2 Resolve "Settings > Secrets" copy mismatch** — softened the in-app copy at `src/components/Workspace.tsx:1798` and `server/parser.ts:191` to refer to deployment env vars. No fictional in-app Settings UI promised.
- [x] **P2.3 Add rate limiting** — hand-rolled in-memory fixed-window limiter in `server/ratelimit.ts`, applied to `/api/auth/signup` (5/hr), `/api/auth/login` (10/15min), `/api/parse-notes` (60/min). Returns 429 + `Retry-After`. Lazy GC every 5 min. Single-process scope documented in module header. Login limit verified by sending 12 bad logins: attempts 1–10 returned 401, 11–12 returned 429 with `Retry-After: 900`.
- [x] **P2.4 Verify landing-page assets** — dev mode: `/src/assets/images/*` returns 200 with correct `image/jpeg` content and byte-for-byte match (hero 823605 B, avatar 698762 B). Production build: `dist/src/assets/images/*` populated by the `copy-unbundled-src-assets` plugin with all 4 files, served correctly by `NODE_ENV=production tsx server.ts`. SPA deep-link fallback returns `index.html` for unknown routes.

### Phase 3 — Hardening (optional)

- [x] **P3.1 Add parser unit tests** — 20 cases in `tests/parser.test.ts` covering `@mentions`, `TODO:`, `Name will…`, `Name: …` colon form, `(owner: …)` tag, `- [ ]` bullets, `Attendees:` / `Participants:` headers, due-date patterns (`Friday`, `Dec 12`, `tomorrow`, `EOD`, `(due Monday)`, `next Tuesday`), priority normalization, directory alias + first-name matching, summary fallback. Surfaced a real parser bug along the way: `TODO: Sarah Chen to ship…` previously fell through to "Unassigned" because the prefix consumed the position the commitment regex needed; fixed in `server/parser.ts:92-109` by stripping the prefix once before commitment/colon matching. `npm test` -> 20/20 pass.
- [x] **P3.2 Document multi-process caveat** — already covered in P2.1 (`README.md:107`) and in the module header at `server/ratelimit.ts:10`. The README explicitly says: "If you need horizontal scale, migrate to SQLite or Postgres — the storage layer is isolated in `server/store.ts` and can be swapped without touching the routes."
- [x] **P3.3 Add tests for auth flows** — 12 cases in `tests/auth.test.ts` covering health probe, signup (success / short password / invalid email / duplicate email), login (success / wrong password / rate-limit cap at 10 attempts/15min), and `/api/auth/me` (valid token / missing header / malformed token / forged signature). Tests use `createApp()` (newly exported from `server.ts`) on an ephemeral port so they exercise the real Express middleware stack — rate limiter, JSON parser, `requireAuth`, etc. `npm test` -> 32/32 pass.

## Notes for future sessions

- AGENTS.md rules apply: read PLAN.md first, append rather than overwrite, never delete+recreate without explicit permission.
- Repo is now a git repo on `main`, pushed to `git@github.com:jxeer/briefline.git`. Don't run `git` commands unless the user asks.
- `data/briefline-store.json` will be created automatically on first `persistStore()` call — it's gitignored.
- Sandbox parser endpoint `/api/public/parse-preview` is intentionally rule-based-only and unauthenticated.
- Slack webhook validation is strictly HTTPS + `hooks.slack.com` / `hooks.slack-gov.com` + `/services/` path.
- Session secret is `process.env.SESSION_SECRET` if set, otherwise a random per-process hex value (sessions invalidated on restart when env var is unset).
- Lockfile note: both `bun.lock` (original) and `package-lock.json` (generated by the npm install in Phase 1) are committed. Pick one before further lockfile work.

## Multi-tenant expansion (Phase 4 — replacing single-user JSON store)

User direction (session 2): Briefline must scale for individuals and organizations, with full account management (profile, password, rename, delete, members, invites, avatars, audit log, API tokens). Foundation is **SQLite + better-sqlite3**, **3 roles** (Owner / Admin / Member), **phased delivery**.

### Phase A — Foundation (SQLite + workspace membership)

- [x] **A.1 Install better-sqlite3** — `npm install` succeeded; native module compiles on macOS arm64 + Node 22; `SELECT SUM(...)` smoke test returns 3 from an in-memory DB.
- [x] **A.2 Create `server/db.ts`** — `data/briefline.sqlite` opens with WAL + foreign_keys=ON. Schema versioned via a `schema_version` meta table; migration v1 (initial) + v2 (audit_log table reserved for Phase D) both applied on first boot. Singleton exposed via `getDb()`; tests override with `setDatabase(openDatabase(':memory:'))`.
- [x] **A.3 Refactor `server/store.ts` to use SQLite** — every read/write now goes through prepared statements on the shared connection. Public API preserved but parameters re-typed from `userId` -> `workspaceId` for all scoped records (Attendee, MeetingFollowUp, SlackChannel, DeliveryLog). Password hashing + session-token crypto kept as pure functions.
- [x] **A.4 Update `createUser()`** — atomic transaction creates the user, the named workspace, the membership row (`role='owner'`), 4 seeded attendees (the user + 3 sample contacts), and the demo meeting with 3 action items. If any step fails, the whole transaction rolls back.
- [x] **A.5 Add `resolveActiveWorkspace(req, requested?)`** — reads `?workspace=` query param OR `workspaceId` from body; validates membership via `getWorkspaceMembership`; 403 if the user is not a member; falls back to `getUserDefaultWorkspaceId` (first-joined). Wrapped as `withWorkspace` middleware that stashes `req.workspaceId` for downstream handlers.
- [x] **A.6 Add workspace context to routes** — every workspace-scoped route (`/api/meetings`, `/api/attendees`, `/api/slack-channels`, `/api/deliver/slack`, `/api/deliver/email`, `/api/delivery-logs`, `/api/parse-notes`) now sits behind `requireAuth, withWorkspace`. The body is checked for `workspaceId` so the client can override the default workspace.
- [x] **A.7 Migrate existing `data/briefline-store.json`** — cancelled. The JSON store was already gitignored and never populated in production; a clean break to SQLite is simpler than a one-time import that nobody would use.
- [x] **A.8 Add tests for workspace scoping** — new `tests/workspace.test.ts` with 5 cases covering: signup creates exactly one workspace with role=owner, default-workspace fallback returns the seeded attendees, user A cannot read user B's attendees/meetings via `?workspace=` (403), meetings are scoped per workspace, `GET /api/workspaces` returns id/name/role for every membership. The existing `tests/auth.test.ts` was updated to swap in an in-memory DB before `createApp()` so on-disk data is never touched.
- [x] **A.9 Add `GET /api/workspaces`** — returns `{ workspaces: [{ id, name, role, joinedAt }] }` for every workspace the caller belongs to, ordered by join time.
- [x] **A.10 Verify end-to-end** — full flow exercised against live dev server: health → signup (returns user + token, default workspace created) → login → `/api/workspaces` (1 workspace, role=owner) → `/api/meetings` (1 seeded meeting, workspaceId matches) → save meeting (workspaceId matches) → `/api/parse-notes` (rules, directory matching against seeded attendees). 37/37 tests pass (20 parser + 12 auth + 5 workspace).

### Phase B — Profile + workspace management (self-service account)

- [x] **B.1 `PATCH /api/auth/me`** — update own name / email. Email change requires the current password.
- [x] **B.2 `POST /api/auth/change-password`** — requires current password, new password (>=6 chars).
- [x] **B.3 `DELETE /api/auth/me`** — delete account; if user is the last Owner of any workspace, that workspace is also deleted (cascade). Else user is removed from member lists. Idempotent confirmation step.
- [x] **B.4 `PATCH /api/workspaces/:id`** — rename workspace. Owner or Admin only.
- [x] **B.5 `DELETE /api/workspaces/:id`** — delete workspace and all scoped data. Owner only.
- [x] **B.6 UI: Settings tab** in workspace sidebar (between Channels and bottom-area account menu). Shows: name, email, workspace name, change password, delete account, delete workspace.
- [x] **B.7 UI: workspace switcher** in workspace header (dropdown of user's workspaces + "Create new workspace" action).
- [x] **B.8 Tests** — all B.1–B.5 endpoints, plus a UI sanity test that proves the Settings tab renders.

### Phase C — Members + invites

- [x] **C.1 `GET /api/workspaces/:id/members`** — list (user_id, name, email, role, joined_at).
- [x] **C.2 `POST /api/workspaces/:id/invites`** — Owner/Admin creates a token (random 32-byte base64url, 7-day TTL, single-use, optional role default).
- [x] **C.3 `GET /api/invites/:token`** — public preview: workspace name + inviter name. Does NOT require auth.
- [x] **C.4 `POST /api/invites/:token/redeem`** — authed user accepts invite; auto-joins workspace with the invited role. 410 if expired, 409 if already a member, 404 if consumed.
- [x] **C.5 `PATCH /api/workspaces/:id/members/:userId`** — change role. Owner only. Last Owner cannot demote themselves.
- [x] **C.6 `DELETE /api/workspaces/:id/members/:userId`** — remove member. Owner/Admin. Last Owner cannot be removed.
- [x] **C.7 UI: Members tab** — table with role badges, "Invite member" button generates a sharable URL + copy-to-clipboard, role dropdown per member, remove button. Owners see destructive controls; Members see read-only view.
- [x] **C.8 UI: invite redemption page** — `/invite/:token` route in App.tsx that calls C.3, prompts login/signup if needed, then calls C.4.
- [x] **C.9 Tests** — invite create / preview / redeem; expired token -> 410; role change cannot drop last Owner; cross-workspace isolation.

### Phase D — Avatar + audit log + API tokens

- [x] **D.1 Avatar upload** — `POST /api/auth/avatar` accepts a JSON data URL (max 2 MB), stores on disk at `data/avatars/<userid>.<ext>`, returns the URL. `GET /api/auth/avatar/:userId` serves the bytes. Initials fallback if none.
- [x] **D.2 Audit log table** — `audit_log` (id, workspace_id, actor_user_id, action, target_type, target_id, detail_json, ip, created_at). Index on (workspace_id, created_at). [Schema reserved by v2 migration in Phase A; write/read helpers added now.]
- [x] **D.3 Audit middleware** — recordAudit() calls wired into: signup, login, profile_update, password_change, avatar_update/remove, account_delete, workspace create/rename/delete, member invite_create / invite_redeem / role_change / remove, api_token create/revoke.
- [x] **D.4 `GET /api/workspaces/:id/audit-log`** — paginated list, Owner/Admin only. Each user-level event attributed to the actor's default workspace so it appears in the right log.
- [x] **D.5 `POST /api/workspaces/:id/api-tokens`** — create scoped token (label, scopes: `read|write|dispatch`, optional expiry). Returns the plaintext ONCE alongside the record (only HMAC is stored).
- [x] **D.6 `GET /api/workspaces/:id/api-tokens`** — list (id, label, scopes, last_four, created_at, last_used_at, expires_at). Plaintext is never included.
- [x] **D.7 `DELETE /api/workspaces/:id/api-tokens/:tokenId`** — revoke. Token immediately rejected.
- [x] **D.8 Bearer-token middleware variant** — `requireAuth` accepts `Bearer brfline_tk_<random>` in addition to the existing session flow. `withWorkspace` short-circuits for API-token auth since `req.workspaceId` is bound to the token. API tokens are workspace-scoped (only the bound workspace is reachable).
- [x] **D.9 UI: avatar** in sidebar next to user name (with initials fallback via first-letter join).
- [x] **D.10 UI: Audit log tab** (Owner/Admin) — When / Action / Actor / Detail table; newest-first; Refresh button.
- [x] **D.11 UI: API tokens tab** (Owner/Admin) — create form (label + scope checkboxes + optional expiry); one-time amber plaintext reveal banner with Copy button; existing-token table with `…XXXX` last-4, scopes, created, expires, last-used, Revoke.
- [x] **D.12 Tests** — 14 cases in `tests/phase-d.test.ts` covering avatar round-trip, audit-log list + non-Owner rejection, API-token create + format + list-hides-plaintext + workspace-binding + cross-workspace rejection + revoke + 404 + Member rejection. Total `npm test` -> **79/79 pass**.

### Phase 5 — Turso database + Vercel production (completed 2026-12-06)

Goal: get Briefline onto a real hosted database and a working Vercel deployment.
Four separate defects blocked that; all four are fixed and verified against the live
deployment (not just locally).

- [x] **5.1 `@libsql/client` migration bug** — `applyMigrations()` in `server/db.ts` built batch statements without an `args` field. The local sqlite3 transport tolerates a missing `args`, but the HTTP transport used for remote Turso calls `Object.entries(stmt.args)` and throws `TypeError: Cannot convert undefined or null to object`. Every statement now carries `args: []`, and the array is typed as `InStatement[]` instead of being cast past the type error. This is why the suite passed locally while Turso failed.
- [x] **5.2 Schema applied to the remote database** — the Turso DB `briefline` (`libsql://briefline-julianxeer.aws-us-east-1.turso.io`) existed but was completely empty. The app's own migration path was run against it: 11 tables created (`users`, `workspaces`, `workspace_members`, `attendees`, `meetings`, `slack_channels`, `delivery_logs`, `audit_log`, `invites`, `api_tokens`, `schema_version`), `schema_version` = 1..5, `users` has both `avatar_pathname` and `avatar_url`. Re-running is a no-op, so the migration is idempotent.
- [x] **5.3 `vercel.json` function runtime** — `functions."api/index.ts".runtime: "nodejs22.x"` failed every build with `[invalid_function_runtime]`. That field expects a Community Runtime *npm package name with a version* (e.g. `@vercel/node@3.0.0`), not a Node.js runtime id. The key was removed; the Node version is pinned with the project setting instead (`vercel project update briefline --node-version 22.x` — it was on the nonexistent 26.x).
- [x] **5.4 Vite leaking into the serverless bundle** — `server.ts` imported `vite` for the dev middleware. Vercel traces the function's import graph, so rolldown and its platform-specific native binding were bundled into the function, which then crashed on every request with `Cannot find native binding`. The dev server moved to a new `dev.ts` entry point; `server.ts` no longer references Vite at all. `npm run dev` now runs `tsx dev.ts`.
- [x] **5.5 SPA routing** — `vercel.json` rewrote `/(.*)` to `/dist/$1`, but the build output is mounted at the root, so every client-side route 404'd. Now `/api/(.*)` -> `/api/index` and everything else -> `/index.html`.
- [x] **5.6 Environment variables** — `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN`, `SESSION_SECRET` and `BLOB_READ_WRITE_TOKEN` are set for production + preview on `jxeers-projects/briefline`. A public Blob store (`briefline-avatars`, `iad1`) was created so avatars survive serverless cold starts; without it they fall back to ephemeral local disk. `UPSTASH_*` are intentionally not set — the rate limiter falls back to a permissive no-op.
- [x] **5.7 Deployed and verified** — production is live. Verified against the deployed function: `/api/health` -> 200, `/api/auth/oauth/providers` -> 200, `/api/workspaces` without a token -> 401, and `POST /api/auth/signup` -> 201 with the user, workspace, owner membership, 4 seeded attendees, 1 demo meeting and an audit row all written to the remote Turso database. The signup test data was deleted afterwards, leaving every table empty.
- [x] **5.8 Housekeeping** — removed the stray `_test-turso.cjs` probe and the empty `auth` / `auth-wal` files left behind by an earlier local-file DB test. `vercel link` added `.vercel` to `.gitignore`.

Known cosmetic issue (not blocking): the function build log still shows
`error TS2688: Cannot find type definition file for 'vite/client'`. The build completes
anyway — it comes from the root `tsconfig.json` `types: ["vite/client"]` entry, which the
function's dependency install cannot resolve because `vite` is a devDependency. A
dedicated `api/tsconfig.json` would silence it.

### Phase F — Shipping polish (completed 2026-12-06, commit `09f623f`)

Not previously recorded here. Six follow-ups from the post-launch roadmap:

- [x] **F.1 CI** — `.github/workflows/ci.yml`: Node 22, `npm ci`, `npm run lint`, `npm test`.
      A live Gemini parser test runs only when `GEMINI_API_KEY` is present in repo secrets.
- [x] **F.2 Container + PaaS configs** — multi-stage `Dockerfile` (non-root runtime),
      `.dockerignore`, `fly.toml` with a 1 GB volume at `/app/data`, and per-platform
      deploy recipes in the README (Docker, docker-compose, Fly.io, Railway/Render, bare Node).
- [x] **F.3 Local SMTP** — `docker-compose.yml` adds Mailpit (`axllent/mailpit`) so the
      "sent" email path can be exercised without a real SMTP server.
- [x] **F.4 Live Gemini test** — `tests/parser-gemini.test.ts`, gated on `GEMINI_API_KEY`.
- [x] **F.5 API-token scope enforcement** — `requireScope(...)` middleware in `server.ts`
      applied to every workspace route; API tokens are bound to one workspace.
- [x] **F.6 Google OAuth** — `server/oauth.ts` + `/api/auth/oauth/google/{start,callback}`
      and a "Continue with Google" button in the auth modal, gated on env vars.

## Phase 6 — Persistence restoration (P0, 2026-12-06)

Session 3 audit of the live deployment found that **production was running on an
in-memory database and losing every byte of user data on each cold start**. The root
cause was not a deployment mistake but a code regression introduced by the Turso
migration (commit `2ac82c2`).

### The bug

`resolveDatabaseUrl()` in `server/db.ts` returned `':memory:'` whenever
`TURSO_DATABASE_URL` was unset. The `file:./data/briefline.sqlite` fallback described
in the comments, the README and `.env.example` did not exist in code — no code path
ever selected it. Consequences:

- **Vercel**: the project had been recreated, losing its env vars, so the app ran on
  `:memory:`. Verified: Turso was empty after a successful signup, and a probe account
  disappeared entirely after ~5.5 minutes of idle (login -> 401 "Account not found").
- **Docker / Fly.io / Railway / bare Node**: the entire "mount a volume for `./data`"
  story in the README was inert. Verified locally: signup -> restart -> login -> 401.
- Every test passed throughout, because every suite explicitly calls
  `openDatabase(':memory:')` and therefore never exercised `resolveDatabaseUrl()`.

### Fixes

- [x] **6.1 Restore the file fallback** — `resolveDatabaseUrl()` now returns
      `file:<DATA_DIR>/briefline.sqlite` for self-hosted runs, creating the directory
      first. `DATA_DIR` also stopped using `require()` inside an ESM module (which
      always threw, so it always resolved to `''`); it is now a plain `path.resolve`.
- [x] **6.2 Fail loudly on ephemeral runtimes** — `isEphemeralRuntime()` detects Vercel
      and Lambda (plus a `BRIEFLINE_REQUIRE_DB_URL` override). Without a remote URL
      those runtimes now throw at boot instead of silently serving an empty database.
      `api/index.ts` turns that into a `503` with the reason rather than an opaque 500.
- [x] **6.3 `BRIEFLINE_DB_URL` override** — a single explicit escape hatch that takes
      precedence over `TURSO_DATABASE_URL`. The test suite pins it to `:memory:` so a
      stray `getDb()` can never touch a developer's real `data/briefline.sqlite`.
- [x] **6.4 Migration-drift repair** — the runner tracks one integer version, but the
      Turso rewrite changed the DDL of v1/v4 without bumping the numbers. Databases
      created before that rewrite claim to be at v4 but carry the legacy
      `users.avatar_ext` and **no** `users.avatar_pathname`, so the runner skipped v4
      forever and every avatar query failed with "no such column". `COLUMN_REPAIRS` in
      `server/db.ts` now checks `PRAGMA table_info` and adds the missing columns
      idempotently. Verified against the local drifted database: `avatar_pathname`
      appeared after the repair ran.
- [x] **6.5 Database-backed avatars** — new `user_avatars` table (migration v6) and a
      `DatabaseStorage` backend in `server/blob.ts`. Avatars now live in the database by
      default, so they survive serverless cold starts and need no blob store. Vercel
      Blob stays available via `BLOB_READ_WRITE_TOKEN`, local disk via `AVATAR_STORAGE=local`.
- [x] **6.6 Database-backed rate limiting** — new `rate_limit_buckets` table
      (migration v7). When Upstash Redis is not configured the limiter now uses a
      single atomic `INSERT ... ON CONFLICT DO UPDATE ... RETURNING` against the
      database, so the counters are shared by every serverless instance instead of
      each instance keeping its own (or, as before, having no limit at all).
      A failed limiter read fails **open** — it must never take login down.
- [x] **6.7 `trust proxy`** — Express was never told to trust the proxy in front of
      it, so `req.ip` was the proxy's own address and every visitor shared one
      rate-limit bucket. Now `trust proxy` resolves to 1 on Vercel (right-most
      `X-Forwarded-For` entry, so a client cannot spoof it), off by default
      elsewhere, and `TRUST_PROXY` overrides it.
- [x] **6.8 Regression tests** — new `tests/persistence.test.ts` (6 cases) covering
      URL resolution per environment, the loud failure on ephemeral runtimes, an
      account surviving a close/reopen of the database file *and* a full app restart,
      the database limiter's 429 path, and an avatar round-trip through the database.
      `tests/helpers.ts` installs a deterministic high-cap limiter for every suite so
      the limiter stays exercised without blocking the tests.
- [x] **6.9 Restore the production environment** — the Vercel project had been
      recreated with **zero** env vars. `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN`,
      `SESSION_SECRET` and `APP_URL` are now set for production + preview, and the
      project is pinned back to Node 22.x (it had drifted to 26.x, which also
      contradicted `engines: >=20 <23`).
- [x] **6.10 Deployed and verified** — production is live at
      `https://briefline-flame.vercel.app`. A signup written through the deployed
      function is now visible in the remote Turso database (1 user, 1 workspace,
      4 attendees, 1 meeting, 1 audit row). Rate limiting now bites in production
      too: 12 consecutive bad logins return `401` for the first 10 and `429` +
      `Retry-After` for the rest (previously all 12 returned `401`). `npm test`
      -> **102/102 pass**, `npm run lint` clean.
- [x] **6.10a Cold-start proof** — the probe account created *before* the
      redeploy was verified after two further deployments and ~40 minutes of
      idle time (several function cold starts):
      - `POST /api/auth/login` -> **200** with a fresh session token, and the
        returned `createdAt` is still `2026-12-07T03:18:47.056Z` — the account
        predates every redeploy.
      - The session token issued at signup still validates -> **200** from
        `/api/auth/me`, which also proves `SESSION_SECRET` is now stable across
        instance recycles (before the fix every recycle rotated the secret and
        invalidated every session).

      For the record, the same probe **before** the fix returned
      `401 {"error":"Account not found."}` after the same idle period.
- [x] **6.11 `tsx` is a production dependency** — `npm start` runs
      `NODE_ENV=production tsx server.ts`, but `tsx` was only a devDependency.
      The Docker runtime image survived `npm prune --omit=dev` only because
      `vite` (a production dependency) happened to pull `tsx` in transitively.
      `tsx` is now a direct production dependency and the unused
      `@types/better-sqlite3` (the project moved to `@libsql/client` in Phase 5)
      was dropped.

### Still needed from the user (credentials only — no code changes)

These features are implemented and work locally but are inert in production
until the matching secrets are set on the Vercel project:

- `GEMINI_API_KEY` — AI parser mode currently returns 502 in production
  ("GEMINI_API_KEY is not set on the server"). Rules mode works.
- `SMTP_HOST` / `SMTP_PORT` / `SMTP_USER` / `SMTP_PASS` / `SMTP_FROM` or
  `RESEND_API_KEY` — email dispatch currently falls back to `.eml` + `mailto:`
  (`/api/health` reports `emailConfig.configured: false`).
- `GOOGLE_CLIENT_ID` + `GOOGLE_CLIENT_SECRET` — the "Continue with Google"
  button is hidden (`/api/auth/oauth/providers` reports `{"google": false}`).

Optional, now that the fallbacks exist:

- `BLOB_READ_WRITE_TOKEN` (+ `AVATAR_STORAGE=blob`) to move avatars to Vercel's
  CDN instead of the database.
- `UPSTASH_REDIS_REST_URL` + `UPSTASH_REDIS_REST_TOKEN` to move rate limiting
  from the database to a Redis sliding window.

## Phase 7 — Code hygiene (P1, 2026-12-06)

Follow-on cleanup from the Phase 6 audit. None of it changes behaviour; all of
it removes a way for the build or the typecheck to fail later.

- [x] **7.1 Move the build toolchain out of production dependencies** — `vite`,
      `@vitejs/plugin-react` and `@tailwindcss/vite` were listed in
      `dependencies`, so every production install (the Vercel function bundle,
      the Docker runtime image) pulled in the whole front-end toolchain and its
      native bindings. `@types/nodemailer` moved to `devDependencies` for the
      same reason. Verified: a `npm ci --omit=dev` install now contains none of
      them, and the only native module left is `@libsql/darwin-arm64` (needed
      for the local-file database).
- [x] **7.2 Fix the `server.ts` indentation regression** — the async migration
      (commit `2ac82c2`) inserted `await` into statements and left 21 of them
      flush against the left margin, with the matching `:await` spacing lost as
      well. Re-indented to the enclosing block level and restored the spacing.
      `server.ts` was the only file affected; the other `server/*` modules were
      already clean.
- [x] **7.3 Drop the `vite/client` type dependency** — the root `tsconfig.json`
      listed `"types": ["vite/client"]`, which made every typecheck in the repo
      require Vite to be installed. The Vercel function typechecks against a
      production-only install, so the build logged
      `error TS2688: Cannot find type definition file for 'vite/client'` on
      every deploy (harmless, but noise that hides real errors). The handful of
      declarations the project actually uses — `*.css` and asset module types,
      and `import.meta.env` — now live in `src/vite-env.d.ts`, so the
      typecheck is self-contained. The error is gone from the build log.
- [x] **7.4 Drop the ignored `memory` setting from `vercel.json`** — Vercel
      warns that `functions.*.memory` is ignored under Active CPU billing.
- [x] **7.5 `vite.config.ts`: `__dirname` -> `import.meta.dirname`** — Vite 8
      loads the config with the native ESM loader, where `__dirname` is not
      defined, and warned about it on every build.

Still open from the original P1 list, and from P2:

- **No automated coverage of the Slack delivery path** (`/api/deliver/slack`,
  `/api/deliver/slack-preview`, `/api/slack-channels`) — a headline feature with
  no tests.
- `package.json` is still named `react-example`.
- Both `bun.lock` and `package-lock.json` are committed; CI uses npm.

## Phase 9 — Front-end tests (2026-12-07)

PLAN's Phase B.8 entry claimed "a UI sanity test that proves the Settings tab
renders". No such test existed — `src/components/Workspace.tsx` (3,517 lines),
`src/App.tsx`, `src/components/AuthModal.tsx`, `src/components/InviteRedeem.tsx`
and `src/components/LandingWebsite.tsx` had **zero** coverage. Phase 9 adds it.

- [x] **9.1 A DOM test environment under `node --test`** — the project already
      used the built-in test runner, so the front-end suite joins it rather
      than introducing a second runner. `happy-dom` (rather than jsdom: faster,
      smaller, and this suite only needs the DOM APIs React touches) plus
      `@testing-library/react`, `@testing-library/dom` and
      `@testing-library/user-event`, all as devDependencies.
      `tests/frontend/setup.ts` registers the DOM on `globalThis` and installs
      a `fetch` interceptor, because the component tree calls the API on mount
      and there is no server in the test environment. Individual tests override
      the interceptor with `stubFetch(url, init)`.
- [x] **9.2 Workspace tabs (5 cases)** — `tests/frontend/workspace.test.tsx`.
      This is the test PLAN B.8 promised: every one of the eight tabs is
      present, the builder renders by default, clicking through each tab
      renders the right panel, and the role gating holds — Members and Admins
      see the Activity and API Tokens tabs, plain Members do not.
- [x] **9.3 Auth modal (6 cases)** — `tests/frontend/auth-modal.test.tsx`.
      The sign-up form asks for a name, a workspace name, an email and a
      password; the sign-in form only asks for an email and a password; the
      modal switches between the two; a server error is surfaced in an alert;
      a successful sign-up hands the user and token back to the caller with the
      right payload; and the "Continue with Google" button appears only when
      `/api/auth/oauth/providers` reports Google as configured.
- [x] **9.4 Invite redemption (5 cases)** — `tests/frontend/invite-redeem.test.tsx`.
      A valid invite offers an Accept button, a signed-out visitor is asked to
      sign in first, an expired invite is reported as expired and cannot be
      accepted, an unknown token is reported as an invalid link, and accepting
      reports the workspace id and role back to the caller.
- [x] **9.5 Landing page (4 cases)** — `tests/frontend/landing.test.tsx`.
      A signed-out visitor is offered sign-up and sign-in, a signed-in visitor
      is offered the workspace instead, the sandbox parses notes and shows the
      extracted items, and a sandbox failure is reported.
- [x] **9.6 App shell / session lifecycle (5 cases)** — `tests/frontend/app.test.tsx`.
      The session work from Phase 1 (P1.3) had no test either: a stored session
      is restored and the workspace opened, a stored session whose token has
      expired is discarded *and removed from localStorage*, the OAuth callback
      signs the user in and persists the session, and an OAuth error is
      reported instead of failing silently.
- [x] **9.7 Wired into CI** — `npm test` now runs 127 cases (102 backend + 25
      front-end). Verified from a clean `npm ci`, which is what the GitHub
      Actions workflow runs.

Total: **127/127 pass**, `npm run lint` clean.

### 9.8 GitHub Actions has never actually run

While wiring the front-end suite into CI, the CI runs were checked and found
to have been failing **on every commit since the workflow was added** — all 10
runs, including the ones from before this session's work.

The check-run annotation gives the reason:

> The job was not started because your account is locked due to a billing issue.

So no CI job has ever executed a single step: the jobs fail at dispatch with
no runner and no steps, in about two seconds. This is an account-level GitHub
problem, not a code or workflow problem — the same commit passes 127/127 and a
clean lint from a fresh `git clone` of `main`.

While investigating, two real defects in the workflow were fixed anyway:

- The live Gemini step's condition read `if: ${{ env.GEMINI_API_KEY != '' }}`.
  A step's own `env` block is applied *after* its `if` is evaluated, so that
  expression was always empty and the step never ran, even with the secret
  configured. It now reads `secrets.GEMINI_API_KEY`, which is available at
  condition-evaluation time.
- Added a `workflow_dispatch` trigger so a run can be started by hand, and a
  `concurrency` group so a superseded run is cancelled instead of burning
  Actions minutes.

The account lock itself can only be resolved outside the repository, at
<https://github.com/settings/billing> (payment method, spending limit, or an
overdue invoice on any GitHub product).

## Phase 8 — Production credentials + the Gemini model fix (2026-12-07)

The user supplied the remaining production credentials. Setting them surfaced a
latent bug that had been dormant since the original AI Studio scaffold.

- [x] **8.1 `gemini-2.0-flash` was retired** — PLAN's Phase 1 entry "fixed" the
      scaffold's invalid `gemini-4-hydrogen` by switching to `gemini-2.0-flash`.
      That model has since been retired too, so AI mode 502'd in production:
      `This model models/gemini-2.0-flash is no longer available ... use
      models/gemini-3.8-flash`. The 404 arrived with Google's own suggestion
      rather than a clear deprecation notice, so nothing in the codebase could
      have flagged it earlier — the key had simply never been set in production.
- [x] **8.2 The suggested replacement also did not work** — `gemini-3.8-flash`
      exists in the model list but never responded; the request hung until
      Vercel's 30-second function limit expired and the caller saw an opaque
      `504 FUNCTION_INVOCATION_TIMEOUT` with no application error in the logs.
      Two causes were stacked: the model did not answer within the time budget,
      and the `@google/genai` SDK's default retry policy (5 attempts, 1s
      initial delay, 60s max delay) meant a failing call could never surface
      its real error before the runtime killed it.
- [x] **8.3 Probe the live API instead of guessing** — a temporary diagnostic
      route (removed again in the same change) listed the models the key can
      call and issued a minimal `generateContent` request against each. Results:

      | Model | Result |
      |---|---|
      | `gemini-3.5-flash` | 200 — works |
      | `gemini-3.6-flash` | 200 — works |
      | `gemini-3.5-flash-lite` | 200 — works |
      | `gemini-4-hydrogen` | 200 — works (the original scaffold name was valid after all) |
      | `gemini-3.7-flash` | no response within 15s |
      | `gemini-3.8-flash` | no response within 15s |
      | `gemini-flash-latest` | no response within 15s |
      | `gemini-2.5-flash` | 404 "no longer available to new users" |
      | `gemini-4-argon` | 404 "no longer available to new users" |
      | `gemini-2.0-flash` | 404 "no longer available" |
      | `gemini-4-carbon` | 429 "you exceeded your current quota" |

- [x] **8.4 Make the model overridable** — `GEMINI_MODEL` now defaults to
      `gemini-3.5-flash`. A retirement can then be handled with an env var and
      a redeploy instead of a code change. The reasoning is recorded in a
      comment above the constant in `server/parser.ts`.
- [x] **8.5 Bound the SDK's retries and timeout** — `httpOptions.timeout` is
      12s and `retryOptions.attempts` is 2 (from the SDK defaults of no timeout
      and 5 attempts with a 60s max backoff). The worst case now fits inside
      Vercel's 30s function limit, so a failing call returns a real error
      instead of a `504`.
- [x] **8.6 Actionable error for a retired model** — a `NOT_FOUND` from the
      API is rewritten to name the env var to change, instead of surfacing a
      nested JSON payload.
- [x] **8.7 Verified in production** — `POST /api/parse-notes` with
      `mode: "ai"` now returns **200 in ~5.5s** with a correct summary, three
      detected attendees and three action items (assignees, due dates and
      priorities), and directory matching resolving owners to their seeded
      attendee records.
- [x] **8.8 Resend needs no SMTP credentials** — `isServerEmailConfigured()`
      returns `provider: 'resend'` as soon as `RESEND_API_KEY` is set; the SMTP
      variables are only the alternative transport. `SMTP_FROM` *is* still
      required, because it is the `From:` address for the Resend path too and
      the fallback (the workspace owner's own address) is rejected by Resend.
      It is now set to `Briefline <onboarding@resend.dev>`.
- [x] **8.9 Verified in production** — `/api/health` reports
      `{"configured":true,"provider":"resend"}`; a real delivery to
      `julian.xeer@gmail.com` returned `status: "sent"` and appears in the
      delivery log as `sent`.
- [x] **8.10 Google OAuth verified in production** — `/api/auth/oauth/providers`
      returns `{"google": true}`, and `/api/auth/oauth/google/start` redirects
      to Google's consent screen with the right client id,
      `redirect_uri=https://briefline-flame.vercel.app/api/auth/oauth/google/callback`
      and `scope=openid email profile`.

Two caveats worth remembering:

- Resend's free tier only sends to the address on the Resend account unless a
  sending domain is verified, and the seeded demo attendees use
  `@example.com` addresses that Resend rejects outright. Replace them with
  real addresses in the Team tab before testing delivery.
- The Gemini free tier is quota-limited, and the newest models return
  `429 "you exceeded your current quota"` for a free key. `gemini-3.5-flash`
  is the safe default; if AI mode starts failing with a quota error, that is
  the reason.

## Phase 10 — Slack coverage, the smoke test, and housekeeping (2026-12-07)

The last of the engineering items from the original P2 list.

- [x] **10.1 Slack delivery tests (16 cases)** — `tests/slack-delivery.test.ts`.
      Slack is a headline feature and had **zero** automated coverage. The
      suite covers the webhook URL allowlist (HTTPS only, `hooks.slack.com`
      and `hooks.slack-gov.com` only, `/services/` path only, and — the
      important one — that `hooks.slack.com.evil.com` is rejected, so the app
      cannot be used as an open request relay); the Block Kit builder
      (grouping items by assignee rather than by item, the summary block,
      high-priority markers, unassigned items); the channel CRUD; the
      preview route proving it does not post to Slack; the dispatch route
      asserting the exact outbound request (URL, method and Block Kit body);
      and the failure path, where a 404 from Slack is reported and recorded
      in the delivery log as `failed`.

      The allowlist deliberately forbids pointing the webhook at a local
      test server, so the dispatch stubs `globalThis.fetch` and asserts on
      the request that *would* have gone out — which is the part that
      actually matters.
- [x] **10.2 The serverless smoke test is real now (4 cases)** —
      `tests/smoke.test.ts`. The harness at `tests/_smoke/server.mjs` had
      existed since Phase 5 but nothing referenced it, so it never ran. It
      is replaced by a test that boots `api/index.ts` — the actual Vercel
      entry point — on a Node HTTP server, which is structurally what Vercel
      does internally. It covers the deployment path the rest of the suite
      never touches: the `await ready()` cold-start barrier, the serverless
      handler's own error handling, and a full sign-up -> session ->
      workspace -> attendees round trip. The database is a throwaway SQLite
      file in the OS temp directory, so it never touches a developer's
      `data/briefline.sqlite`.
- [x] **10.3 Housekeeping** — `package.json` is named `briefline` at version
      `0.1.0` (it was still called `react-example` from the original AI
      Studio scaffold) with a description. `bun.lock` is deleted: nothing in
      the repo used Bun — CI, the Dockerfile and the Vercel build all use
      npm — and two lockfiles meant two possible dependency trees.
- [x] **10.4 Secrets hygiene on the Vercel project** — `TURSO_AUTH_TOKEN`,
      `TURSO_DATABASE_URL` and `SESSION_SECRET` had been added as
      `encrypted`, which leaves them readable in the dashboard. All three
      are now `sensitive` (write-only), the Turso token was rotated, and the
      old signing keys were invalidated so the previously-readable token
      answers 401. Redeployed and re-verified end to end. See P9 below.

Total: **147/147 pass** (102 backend + 25 front-end + 16 Slack + 4 smoke),
`npm run lint` clean.

## Roadmap to project completion

What "complete" means for Briefline, in priority order. Items 1–3 are the
last engineering work; everything after that is production hardening and
product scope.

### Engineering (do these next)

- [ ] **E1. End-to-end browser test** — the smoke test covers the serverless
      entry point over HTTP, but nothing drives the real UI in a browser
      (Playwright). The front-end suite renders components in isolation;
      it never clicks through the app the way a user does.
- [ ] **E2. Coverage for the email delivery path** — `tests/slack-delivery.test.ts`
      covers Slack; the Resend/SMTP path, the `.eml` generation and the
      `mailto:` fallback have no equivalent unit coverage.
- [ ] **E3. Rate-limit coverage against the real database limiter** — the
      limiter is exercised in `tests/persistence.test.ts`, but not through
      the HTTP middleware with a real client IP.

### Production hardening

- [ ] **P1. Unblock GitHub Actions.** Every run has failed with "The job was
      not started because your account is locked due to a billing issue",
      and the billing page shows nothing owed. The lock is account-level and
      sits outside the repository. Check, in order:
      <https://github.com/settings/billing> for a failed or expired payment
      method on *any* GitHub product; the **Budgets and alerts** page for a
      $0 Actions spending limit that has been reached; and
      <https://github.com/settings/installations> for a marketplace
      subscription (the Vercel GitHub App is one) with a lapsed payment
      method. A failed marketplace payment is the most likely culprit here,
      because it is the one that would not show up as "money owed" on the
      billing summary.
- [ ] **P2. Error monitoring.** A 500 in production is currently invisible.
      Add Sentry (or equivalent) with the request id and workspace id as
      context, plus an uptime check against `/api/health`.
- [ ] **P3. Email verification on signup.** Anyone can claim any email
      address today, and both invites and directory matching rely on email
      identity. This is the weakest link in the trust model.
- [ ] **P4. Password reset.** There is no recovery path; a forgotten
      password means a lost account and lost data.
- [ ] **P5. Database backups.** A hosted Turso database with no backup is a
      single point of failure. Enable Turso's point-in-time recovery or
      schedule periodic dumps.
- [ ] **P6. Verify a Resend sending domain.** `onboarding@resend.dev` can
      only deliver to the address on the Resend account, so teammates cannot
      receive recaps until a domain is verified.
- [ ] **P7. Custom domain.** `briefline-flame.vercel.app` is not a product
      domain.
- [ ] **P8. Legal and SEO pages.** Terms of service, privacy policy, and a
      contact page; `robots.txt` and `sitemap.xml` for the landing page.
- [x] **P9. Secrets hygiene.** `TURSO_AUTH_TOKEN`, `TURSO_DATABASE_URL` and
      `SESSION_SECRET` had been added to the Vercel project as `encrypted`
      type, which leaves the value readable in the dashboard — unlike the
      `sensitive` type the user's own credentials used. Fixed: all three
      were re-added as `sensitive` (write-only, hidden in the dashboard and
      in `vercel env pull`), the Turso token was **rotated** and the old
      signing keys invalidated with `turso db tokens invalidate`, so the
      previously-readable token no longer works (verified: it now answers
      401). Redeployed and re-verified end to end.

      Note for the future: the Vercel API's `type` field accepts
      `plain` / `encrypted` / `sensitive` — `encrypted` still shows the
      value in the dashboard, `sensitive` does not. `secret` is not a valid
      value.

### Product scope

- [ ] **D1. A real Slack app.** Users currently paste an Incoming Webhook
      URL. A Slack app with OAuth install would let them connect their
      workspace and pick channels.
- [ ] **D2. Export meeting recaps** to Markdown and CSV.
- [ ] **D3. Search across meetings.** Both are table stakes for a recap tool.
- [ ] **D4. Billing and subscriptions.** Required before Briefline can take
      money.
- [ ] **D5. Landing-page analytics.** There is currently no way to tell
      whether the marketing page converts.
- [ ] **D6. Recurring meeting templates.** Notes are pasted by hand every
      time; a weekly-sync template that pre-fills attendees and history
      would make the product sticky.


