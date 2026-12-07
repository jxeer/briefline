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

