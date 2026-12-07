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

- [ ] **P3.1 Add parser unit tests** — cover `parseNotesRuleBased` cases: `@mentions`, `TODO:`, `Name will…`, `Attendees:` header, due-date extraction, priority normalization, directory matching.
- [ ] **P3.2 Document multi-process caveat** — file-store write race (`server/store.ts:124`) is mitigated by atomic rename but not safe for multi-process deploys. Add a README note recommending single-process hosting or a future DB migration.
- [ ] **P3.3 Add tests for auth flows** — signup, login, `/api/auth/me`, expired-token rejection.

## Notes for future sessions

- AGENTS.md rules apply: read PLAN.md first, append rather than overwrite, never delete+recreate without explicit permission.
- Repo is now a git repo on `main`, pushed to `git@github.com:jxeer/briefline.git`. Don't run `git` commands unless the user asks.
- `data/briefline-store.json` will be created automatically on first `persistStore()` call — it's gitignored.
- Sandbox parser endpoint `/api/public/parse-preview` is intentionally rule-based-only and unauthenticated.
- Slack webhook validation is strictly HTTPS + `hooks.slack.com` / `hooks.slack-gov.com` + `/services/` path.
- Session secret is `process.env.SESSION_SECRET` if set, otherwise a random per-process hex value (sessions invalidated on restart when env var is unset).
- Lockfile note: both `bun.lock` (original) and `package-lock.json` (generated by the npm install in Phase 1) are committed. Pick one before further lockfile work.
