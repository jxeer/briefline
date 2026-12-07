# Briefline

> Auto-generate assigned action items from meeting notes and deliver follow-ups to attendees via Email or Slack.

Briefline is a single-binary web app that combines a public product website with an authenticated workspace. Paste a meeting transcript, get a list of owners + due dates + priorities, and dispatch the recap to your team via Slack Block Kit or per-attendee email digests.

The landing page hosts a sandbox parser so visitors can try the extractor without signing up; the workspace requires an account and adds a Team Directory, saved drafts, Slack webhook destinations, and an audit log.

## Features

- **Sandbox parser preview (no auth)** — paste notes, see extracted action items live.
- **Two parser modes** — a deterministic rule-based extractor (handles `@Name`, `TODO:`, `Name will…`, `- [ ]` bullets, `Attendees:` headers, due-date patterns, priority tags) and an AI mode backed by the Gemini API.
- **Team Directory** — save attendees once with name, email, Slack handle, and role; the parser auto-resolves `@mentions` and prose references back to directory entries.
- **Slack delivery** — saves Slack Incoming Webhook URLs (HTTPS + `hooks.slack.com` or `hooks.slack-gov.com` only) and posts Block Kit messages grouped by assignee.
- **Email delivery** — three modes, picked automatically:
  1. Direct server dispatch when `SMTP_*` or `RESEND_API_KEY` is configured.
  2. Per-recipient RFC-2822 `.eml` files.
  3. One-click `mailto:` links.
- **Audit log** — every dispatch (Slack or email) is recorded with status, recipient count, and detail.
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
| `npm run dev`      | Start the dev server (Vite middleware + tsx server).      |
| `npm run build`    | Build the React frontend into `dist/`.                     |
| `npm run start`    | Run the production server (`NODE_ENV=production tsx server.ts`); serve `dist/`. |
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
| `APP_URL`          | Public URL where the app is hosted (used for self-referential links). |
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

1. Build the frontend: `npm run build`.
2. Set `NODE_ENV=production` and `SESSION_SECRET=<long random hex>`.
3. Run `npm start`. The server listens on `0.0.0.0:PORT` (default `3000`) and serves `dist/` as static assets with SPA fallback to `index.html`.
4. Behind a reverse proxy, terminate TLS there and forward to port `3000`.

**Single-process caveat.** The SQLite store is safe under multi-process *reads* but writes serialize at the file-system level; for horizontal scale replace `data/briefline.sqlite` with a remote DB — the storage layer is isolated in `server/store.ts` and can be swapped without touching the routes.

## Project layout

```
briefline/
├── server.ts                # Express app, routes, Vite middleware
├── server/
│   ├── store.ts             # JSON-backed persistence, password hashing, session tokens
│   ├── parser.ts            # Rule-based + Gemini parser
│   └── delivery.ts          # Slack Block Kit, SMTP/Resend dispatch, .eml + mailto fallback
├── src/
│   ├── App.tsx              # Top-level view switcher (Landing ↔ Workspace) + auth hydration
│   ├── components/
│   │   ├── LandingWebsite.tsx
│   │   ├── Workspace.tsx
│   │   └── AuthModal.tsx
│   ├── assets/images/       # Hero + portrait avatars (bundled into dist/ at build time)
│   └── types.ts             # Mirror of server types
├── index.html               # Vite entry
├── vite.config.ts           # Tailwind v4 + custom src/assets -> dist/src/assets copy plugin
└── data/
    └── briefline-store.json # Auto-created on first write (gitignored)
```
