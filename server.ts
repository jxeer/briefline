import 'dotenv/config';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createServer as createViteServer } from 'vite';
import {
  addAttendee,
  addDeliveryLog,
  addSlackChannel,
  changeMemberRole,
  changeOwnPassword,
  createApiToken,
  createInvite,
  createSessionToken,
  createUser,
  createWorkspace,
  deleteMeeting,
  deleteOwnAccount,
  deleteWorkspace,
  findOrCreateOAuthUser,
  findUserByEmail,
  findUserById,
  getInvitePreview,
  getMeeting,
  getUserAvatarPath,
  getUserDefaultWorkspaceId,
  getWorkspaceMembership,
  listAttendees,
  listApiTokens,
  listAuditLog,
  listDeliveryLogs,
  listMeetings,
  listMembers,
  listSlackChannels,
  listWorkspacesForUser,
  recordAudit,
  redeemInvite,
  removeAttendee,
  removeMember,
  removeOwnAvatar,
  removeSlackChannel,
  renameWorkspace,
  revokeApiToken,
  saveMeeting,
  setOwnAvatar,
  toPublicUser,
  updateOwnProfile,
  verifyApiToken,
  verifyPassword,
  verifySessionToken,
  type ActionItem,
  type ApiTokenScope,
  type Role,
  type StoredUser,
} from './server/store.ts';
import { parseNotesRuleBased, parseNotesWithGemini } from './server/parser.ts';
import {
  buildSlackBlocks,
  dispatchAttendeeEmails,
  dispatchSlackWebhook,
  isServerEmailConfigured,
  validateSlackWebhookUrl,
} from './server/delivery.ts';
import { rateLimit } from './server/ratelimit.ts';
import {
  buildGoogleAuthUrl,
  consumeOAuthState,
  createOAuthState,
  exchangeGoogleCode,
  getGoogleOAuthConfig,
  isGoogleOAuthEnabled,
} from './server/oauth.ts';

// Per-IP rate-limit budgets. Tight on auth to deter credential stuffing and
// account-enumeration; generous on parse so a heavy meeting flow stays smooth.
const SIGNUP_LIMIT = rateLimit({ windowMs: 60 * 60 * 1000, max: 5, label: 'signup' });
const LOGIN_LIMIT = rateLimit({ windowMs: 15 * 60 * 1000, max: 10, label: 'login' });
const PARSE_LIMIT = rateLimit({ windowMs: 60 * 1000, max: 60, label: 'parse' });

interface AuthedRequest extends Request {
  authUser?: StoredUser;
  workspaceId?: string;
  // When authenticated via an API token, the token binding is also attached
  // so route handlers can refuse unsafe operations (e.g. writing meetings
  // with a read-only token, even if the workspace membership would allow it).
  apiToken?: {
    tokenId: string;
    workspaceId: string;
    userId: string;
    scopes: ApiTokenScope[];
  };
}

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function requireAuth(req: AuthedRequest, res: Response, next: NextFunction): void {
  const header = req.headers.authorization || '';
  const match = header.match(/^Bearer\s+(.+)$/i);
  if (!match) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  const raw = match[1];

  // API token (Phase D): tokens prefixed brfline_tk_ are verified against
  // the api_tokens table. They are workspace-scoped, so the user-bound
  // workspaceId is set from the token binding (no ?workspace= required).
  if (raw.startsWith('brfline_tk_')) {
    const binding = verifyApiToken(raw);
    if (!binding) {
      res.status(401).json({ error: 'API token expired or invalid.' });
      return;
    }
    const user = findUserById(binding.userId);
    if (!user) {
      res.status(401).json({ error: 'Account not found.' });
      return;
    }
    req.authUser = user;
    req.workspaceId = binding.workspaceId;
    req.apiToken = binding;
    next();
    return;
  }

  // Session token (default): HMAC-signed, 7-day TTL.
  const userId = verifySessionToken(raw);
  if (!userId) {
    res.status(401).json({ error: 'Session expired or invalid. Please sign in again.' });
    return;
  }
  const user = findUserById(userId);
  if (!user) {
    res.status(401).json({ error: 'Account not found.' });
    return;
  }
  req.authUser = user;
  next();
}

// Pull a workspaceId from query (?workspace=), body, or fall back to the
// user's default workspace. Returns null + sends 403 if the user explicitly
// requested a workspace they aren't a member of.
function resolveActiveWorkspace(
  req: AuthedRequest,
  res: Response,
  requestedFromBody?: unknown
): string | null {
  if (!req.authUser) return null;
  const userId = req.authUser.id;

  const requested =
    (typeof req.query.workspace === 'string' && req.query.workspace) ||
    (typeof requestedFromBody === 'string' && requestedFromBody) ||
    '';

  if (requested) {
    const membership = getWorkspaceMembership(userId, requested);
    if (!membership) {
      res.status(403).json({ error: 'You are not a member of that workspace.' });
      return null;
    }
    return requested;
  }

  const fallback = getUserDefaultWorkspaceId(userId);
  if (!fallback) {
    res.status(409).json({ error: 'No workspace available for this account.' });
    return null;
  }
  return fallback;
}

// Convenience middleware wrapper: calls resolveActiveWorkspace and stashes
// the result on req.workspaceId for downstream handlers. For API-token
// authentication, the workspaceId was already set by requireAuth from
// the token binding, so we skip the resolve step entirely.
function withWorkspace(req: AuthedRequest, res: Response, next: NextFunction): void {
  if (req.apiToken) {
    if (!getWorkspaceMembership(req.authUser!.id, req.workspaceId!)) {
      res.status(403).json({ error: 'API token is not a member of that workspace.' });
      return;
    }
    next();
    return;
  }
  const bodyWorkspace =
    req.body && typeof req.body === 'object' && 'workspaceId' in req.body
      ? (req.body as { workspaceId?: unknown }).workspaceId
      : undefined;
  const workspaceId = resolveActiveWorkspace(req, res, bodyWorkspace);
  if (workspaceId === null) return;
  req.workspaceId = workspaceId;
  next();
}

// Scope enforcement for API-token auth. Session tokens (no req.apiToken)
// bypass this check; for them, role-based membership is the only
// authorization layer.
function requireScope(...required: ApiTokenScope[]) {
  return (req: AuthedRequest, res: Response, next: NextFunction): void => {
    if (!req.apiToken) {
      next();
      return;
    }
    const missing = required.filter((s) => !req.apiToken!.scopes.includes(s));
    if (missing.length > 0) {
      res.status(403).json({
        error: `API token is missing required scope(s): ${missing.join(', ')}.`,
      });
      return;
    }
    next();
  };
}

async function startServer(): Promise<Express> {
  const app = express();
  app.use(express.json({ limit: '1mb' }));

  // Public health check
  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, emailConfig: isServerEmailConfigured() });
  });

  // Tells the frontend which third-party sign-in providers are configured.
  app.get('/api/auth/oauth/providers', (_req, res) => {
    res.json({ google: isGoogleOAuthEnabled() });
  });

  // Public landing-page interactive sandbox parser (rule-based only, no auth needed)
  app.post('/api/public/parse-preview', (req, res) => {
    const notes = typeof req.body?.notes === 'string' ? req.body.notes.slice(0, 12000) : '';
    if (!notes.trim()) {
      res.status(400).json({ error: 'Paste meeting notes to extract action items.' });
      return;
    }
    const result = parseNotesRuleBased(notes, []);
    res.json(result);
  });

  // Auth routes
  app.post('/api/auth/signup', SIGNUP_LIMIT, (req, res) => {
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const workspaceName =
      typeof req.body?.workspaceName === 'string' && req.body.workspaceName.trim()
        ? req.body.workspaceName.trim()
        : `${name.split(' ')[0] || 'Team'}'s Workspace`;

    if (name.length < 2 || name.length > 80) {
      res.status(400).json({ error: 'Enter your full name (2–80 characters).' });
      return;
    }
    if (!EMAIL_REGEX.test(email) || email.length > 160) {
      res.status(400).json({ error: 'Enter a valid work email address.' });
      return;
    }
    if (password.length < 6 || password.length > 128) {
      res.status(400).json({ error: 'Password must be at least 6 characters.' });
      return;
    }
    if (findUserByEmail(email)) {
      res.status(409).json({ error: 'An account with this email already exists. Please sign in.' });
      return;
    }

    const user = createUser({ name, email, workspaceName, password });
    const token = createSessionToken(user.id);
    recordAudit({
      workspaceId: getUserDefaultWorkspaceId(user.id),
      actorUserId: user.id,
      action: 'user.signup',
      detail: { workspaceName },
    });
    res.status(201).json({ user, token });
  });

  app.post('/api/auth/login', LOGIN_LIMIT, (req, res) => {
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';

    if (!EMAIL_REGEX.test(email) || !password) {
      res.status(400).json({ error: 'Email and password are required.' });
      return;
    }

    const user = findUserByEmail(email);
    if (!user || !verifyPassword(password, user.passwordHash)) {
      res.status(401).json({ error: 'Invalid email or password.' });
      return;
    }

    const token = createSessionToken(user.id);
    recordAudit({
      workspaceId: getUserDefaultWorkspaceId(user.id),
      actorUserId: user.id,
      action: 'user.login',
    });
    res.json({ user: toPublicUser(user), token });
  });

  app.get('/api/auth/me', requireAuth, (req: AuthedRequest, res) => {
    res.json({
      user: toPublicUser(req.authUser!),
      emailConfig: isServerEmailConfigured(),
    });
  });

  // D.1 — avatar upload (JSON data URL). Multipart would need a new
  // dependency; base64 in JSON keeps the surface tiny and is fine for
  // small images (limit 2 MB after decode).
  app.post('/api/auth/avatar', requireAuth, (req: AuthedRequest, res) => {
    const dataUrl =
      typeof req.body?.avatar === 'string' ? req.body.avatar : '';
    if (!dataUrl) {
      res.status(400).json({ error: 'Missing avatar (expected { avatar: "data:..." }).' });
      return;
    }
    const result = setOwnAvatar(req.authUser!.id, dataUrl);
    if (!result.ok) {
      res.status(400).json({ error: result.error });
      return;
    }
    recordAudit({
      workspaceId: getUserDefaultWorkspaceId(req.authUser!.id),
      actorUserId: req.authUser!.id,
      action: 'user.avatar_update',
    });
    res.json({ url: result.url });
  });

  // Avatar removal (optional). Reverts to the initials fallback.
  app.delete('/api/auth/avatar', requireAuth, (req: AuthedRequest, res) => {
    removeOwnAvatar(req.authUser!.id);
    recordAudit({
      workspaceId: getUserDefaultWorkspaceId(req.authUser!.id),
      actorUserId: req.authUser!.id,
      action: 'user.avatar_remove',
    });
    res.json({ ok: true });
  });

  // D.1 — fetch an avatar by user id. No auth required (avatars are
  // visible to anyone with the URL). Falls back to 404 so the frontend
  // can render initials.
  app.get('/api/auth/avatar/:userId', (req, res) => {
    const found = getUserAvatarPath(req.params.userId);
    if (!found) {
      res.status(404).json({ error: 'No avatar set.' });
      return;
    }
    if (!fs.existsSync(found.path)) {
      res.status(404).json({ error: 'No avatar set.' });
      return;
    }
    res.type(`image/${found.ext === 'jpg' ? 'jpeg' : found.ext}`);
    res.sendFile(found.path);
  });

  // B.1 — update own profile (name + optional email change).
  app.patch('/api/auth/me', requireAuth, (req: AuthedRequest, res) => {
    const body = req.body || {};
    const result = updateOwnProfile(req.authUser!.id, {
      name: typeof body.name === 'string' ? body.name : undefined,
      email: typeof body.email === 'string' ? body.email : undefined,
      currentPassword:
        typeof body.currentPassword === 'string' ? body.currentPassword : undefined,
    });
    if (!result.ok) {
      res.status(400).json({ error: result.error });
      return;
    }
    recordAudit({
      workspaceId: getUserDefaultWorkspaceId(req.authUser!.id),
      actorUserId: req.authUser!.id,
      action: 'user.profile_update',
      detail: {
        nameChanged: typeof body.name === 'string',
        emailChanged: typeof body.email === 'string',
      },
    });
    res.json({ user: result.user });
  });

  // B.2 — change own password.
  app.post('/api/auth/change-password', requireAuth, (req: AuthedRequest, res) => {
    const body = req.body || {};
    const currentPassword = typeof body.currentPassword === 'string' ? body.currentPassword : '';
    const newPassword = typeof body.newPassword === 'string' ? body.newPassword : '';
    if (!currentPassword || !newPassword) {
      res.status(400).json({ error: 'Both currentPassword and newPassword are required.' });
      return;
    }
    const result = changeOwnPassword(req.authUser!.id, currentPassword, newPassword);
    if (!result.ok) {
      res.status(400).json({ error: result.error });
      return;
    }
    recordAudit({
      workspaceId: getUserDefaultWorkspaceId(req.authUser!.id),
      actorUserId: req.authUser!.id,
      action: 'user.password_change',
    });
    res.json({ ok: true });
  });

  // B.3 — delete own account. Requires confirm='DELETE' for idempotency.
  app.delete('/api/auth/me', requireAuth, (req: AuthedRequest, res) => {
    const confirm =
      typeof (req.body ?? {}).confirm === 'string'
        ? (req.body as { confirm: string }).confirm
        : '';
    if (confirm !== 'DELETE') {
      res.status(400).json({ error: "Send { confirm: 'DELETE' } to confirm account deletion." });
      return;
    }
    const result = deleteOwnAccount(req.authUser!.id);
    // The user is about to be deleted (and possibly some workspaces too).
    // We attribute the event to the first workspace they were in before
    // deletion so the entry remains visible to other Owners/Admins in
    // the audit log. The actor_user_id stays as their id; on user
    // deletion the column is preserved (no FK CASCADE).
    const beforeWsId = getUserDefaultWorkspaceId(req.authUser!.id);
    recordAudit({
      workspaceId: beforeWsId,
      actorUserId: req.authUser!.id,
      action: 'user.delete_account',
      detail: { deletedWorkspaces: result.deletedWorkspaces },
    });
    res.json(result);
  });

  // F.6 — Google OAuth start: redirect the browser to Google's consent
  // screen with a one-shot state token. The callback validates the state.
  app.get('/api/auth/oauth/google/start', (_req, res) => {
    const cfg = getGoogleOAuthConfig();
    if (!cfg) {
      res.status(503).json({ error: 'Google OAuth is not configured on this server.' });
      return;
    }
    const state = createOAuthState();
    res.redirect(buildGoogleAuthUrl(cfg, state));
  });

  // F.6 — Google OAuth callback: exchange the auth code for tokens,
  // fetch the user's profile, find or create the matching account, then
  // redirect to the frontend with the new session token in the URL.
  app.get('/api/auth/oauth/google/callback', async (req, res) => {
    const cfg = getGoogleOAuthConfig();
    if (!cfg) {
      res.status(503).send('Google OAuth is not configured.');
      return;
    }
    const code = typeof req.query.code === 'string' ? req.query.code : '';
    const state = typeof req.query.state === 'string' ? req.query.state : '';
    const errorParam = typeof req.query.error === 'string' ? req.query.error : '';
    // Any failure path redirects to the frontend with an oauth_error so
    // the UI can show a friendly banner instead of a raw error page.
    if (errorParam) {
      res.redirect(`/?oauth_error=${encodeURIComponent(errorParam)}`);
      return;
    }
    if (!code || !state || !consumeOAuthState(state)) {
      res.redirect(`/?oauth_error=${encodeURIComponent('invalid_state')}`);
      return;
    }
    try {
      const profile = await exchangeGoogleCode(code, cfg);
      if (!profile.emailVerified) {
        res.redirect(`/?oauth_error=${encodeURIComponent('email_not_verified')}`);
        return;
      }
      const existing = findUserByEmail(profile.email);
      const isNew = !existing;
      const user = existing ?? findOrCreateOAuthUser(profile.email, profile.name);
      const token = createSessionToken(user.id);
      recordAudit({
        workspaceId: getUserDefaultWorkspaceId(user.id),
        actorUserId: user.id,
        action: isNew ? 'user.oauth_signup' : 'user.oauth_login',
        detail: { provider: 'google' },
      });
      // The frontend reads ?oauth_token= on mount and stores the session.
      res.redirect(`/?oauth_token=${encodeURIComponent(token)}`);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'OAuth exchange failed.';
      res.redirect(`/?oauth_error=${encodeURIComponent(message)}`);
    }
  });

  // Workspace discovery (Phase A): list workspaces the caller belongs to.
  app.get('/api/workspaces', requireAuth, (req: AuthedRequest, res) => {
    const workspaces = listWorkspacesForUser(req.authUser!.id);
    res.json({ workspaces });
  });

  // Create a new workspace for the current user (Owner role).
  app.post('/api/workspaces', requireAuth, (req: AuthedRequest, res) => {
    const name =
      typeof req.body?.name === 'string'
        ? req.body.name
        : typeof req.body?.workspaceName === 'string'
        ? req.body.workspaceName
        : '';
    const result = createWorkspace(req.authUser!.id, name);
    if ('error' in result) {
      res.status(400).json({ error: result.error });
      return;
    }
    res.status(201).json({ workspace: result });
    recordAudit({
      workspaceId: result.id,
      actorUserId: req.authUser!.id,
      action: 'workspace.create',
      targetType: 'workspace',
      targetId: result.id,
      detail: { name: result.name },
    });
  });

  // B.4 — rename a workspace (Owner or Admin).
  app.patch('/api/workspaces/:id', requireAuth, (req: AuthedRequest, res) => {
    const name = typeof req.body?.name === 'string' ? req.body.name : '';
    const result = renameWorkspace(req.params.id, req.authUser!.id, name);
    if (!result.ok) {
      const status = result.error === 'Workspace not found.' ? 404 : 400;
      res.status(status).json({ error: result.error });
      return;
    }
    recordAudit({
      workspaceId: req.params.id,
      actorUserId: req.authUser!.id,
      action: 'workspace.rename',
      targetType: 'workspace',
      targetId: req.params.id,
      detail: { name: result.name },
    });
    res.json({ name: result.name });
  });

  // B.5 — delete a workspace (Owner only). Cascades all scoped data.
  app.delete('/api/workspaces/:id', requireAuth, (req: AuthedRequest, res) => {
    const confirm =
      typeof (req.body ?? {}).confirm === 'string'
        ? (req.body as { confirm: string }).confirm
        : '';
    if (confirm !== 'DELETE') {
      res.status(400).json({ error: "Send { confirm: 'DELETE' } to confirm workspace deletion." });
      return;
    }
    const result = deleteWorkspace(req.params.id, req.authUser!.id);
    if (!result.ok) {
      const status = result.error === 'Workspace not found.' ? 404 : 403;
      res.status(status).json({ error: result.error });
      return;
    }
    recordAudit({
      workspaceId: req.params.id,
      actorUserId: req.authUser!.id,
      action: 'workspace.delete',
      targetType: 'workspace',
      targetId: req.params.id,
    });
    res.json({ ok: true });
  });

  // C.1 — list members of a workspace (any active member can read).
  app.get('/api/workspaces/:id/members', requireAuth, requireScope('read'), (req: AuthedRequest, res) => {
    const result = listMembers(req.params.id, req.authUser!.id);
    if ('error' in result) {
      res.status(404).json({ error: result.error });
      return;
    }
    res.json({ members: result });
  });

  // C.2 — generate an invite token (Owner/Admin only).
  app.post('/api/workspaces/:id/invites', requireAuth, requireScope('write'), (req: AuthedRequest, res) => {
    const body = req.body || {};
    const requestedRole =
      body.role === 'admin' || body.role === 'member' ? body.role : 'member';
    const result = createInvite(req.params.id, req.authUser!.id, requestedRole);
    if (!result.ok) {
      const status = result.error === 'Workspace not found.' ? 404 : 400;
      res.status(status).json({ error: result.error });
      return;
    }
    recordAudit({
      workspaceId: req.params.id,
      actorUserId: req.authUser!.id,
      action: 'member.invite_create',
      targetType: 'invite',
      targetId: result.invite.token,
      detail: { invitedRole: result.invite.invitedRole },
    });
    res.status(201).json({ invite: result.invite });
  });

  // C.5 — change a member's role (Owner only).
  app.patch(
    '/api/workspaces/:id/members/:userId',
    requireAuth,
    requireScope('write'),
    (req: AuthedRequest, res) => {
      const newRole = req.body?.role as Role | undefined;
      if (!newRole || (newRole !== 'owner' && newRole !== 'admin' && newRole !== 'member')) {
        res.status(400).json({ error: 'role must be owner, admin, or member.' });
        return;
      }
      const result = changeMemberRole(
        req.params.id,
        req.params.userId,
        newRole,
        req.authUser!.id
      );
      if (!result.ok) {
        res.status(result.status).json({ error: result.error });
        return;
      }
      recordAudit({
        workspaceId: req.params.id,
        actorUserId: req.authUser!.id,
        action: 'member.role_change',
        targetType: 'user',
        targetId: req.params.userId,
        detail: { newRole },
      });
      res.json({ ok: true });
    }
  );

  // C.6 — remove a member (Owner/Admin, last-Owner guarded).
  app.delete(
    '/api/workspaces/:id/members/:userId',
    requireAuth,
    requireScope('write'),
    (req: AuthedRequest, res) => {
      const result = removeMember(
        req.params.id,
        req.params.userId,
        req.authUser!.id
      );
      if (!result.ok) {
        res.status(result.status).json({ error: result.error });
        return;
      }
      recordAudit({
        workspaceId: req.params.id,
        actorUserId: req.authUser!.id,
        action: 'member.remove',
        targetType: 'user',
        targetId: req.params.userId,
      });
      res.json({ ok: true });
    }
  );

  // C.3 — public invite preview. Does NOT require auth.
  app.get('/api/invites/:token', (req, res) => {
    const result = getInvitePreview(req.params.token);
    if ('error' in result) {
      res.status(404).json({ error: result.error });
      return;
    }
    res.json({ invite: result });
  });

  // C.4 — redeem an invite (authed).
  app.post('/api/invites/:token/redeem', requireAuth, (req: AuthedRequest, res) => {
    const result = redeemInvite(req.params.token, req.authUser!.id);
    if (!result.ok) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    recordAudit({
      workspaceId: result.workspaceId,
      actorUserId: req.authUser!.id,
      action: 'member.invite_redeem',
      targetType: 'workspace',
      targetId: result.workspaceId,
      detail: { role: result.role },
    });
    res.json({ workspaceId: result.workspaceId, role: result.role });
  });

  // D.4 — list audit log events for a workspace (Owner/Admin only).
  app.get('/api/workspaces/:id/audit-log', requireAuth, requireScope('read'), (req: AuthedRequest, res) => {
    const limit = Number(req.query.limit ?? 50);
    const offset = Number(req.query.offset ?? 0);
    const result = listAuditLog(req.params.id, req.authUser!.id, { limit, offset });
    if ('error' in result) {
      const status = result.error === 'Workspace not found.' ? 404 : 403;
      res.status(status).json({ error: result.error });
      return;
    }
    res.json(result);
  });

  // D.5 — create an API token (Owner/Admin). Returns the plaintext token
  // ONCE; only its HMAC is persisted.
  app.post('/api/workspaces/:id/api-tokens', requireAuth, requireScope('write'), (req: AuthedRequest, res) => {
    const body = req.body || {};
    const label = typeof body.label === 'string' ? body.label : '';
    const scopes = Array.isArray(body.scopes)
      ? (body.scopes.filter(
          (s: unknown): s is ApiTokenScope =>
            s === 'read' || s === 'write' || s === 'dispatch'
        ))
      : undefined;
    const expiresAt =
      typeof body.expiresAt === 'string' && body.expiresAt ? body.expiresAt : undefined;
    const result = createApiToken(req.params.id, req.authUser!.id, {
      label,
      scopes,
      expiresAt,
    });
    if ('error' in result) {
      const status = result.error === 'Workspace not found.' ? 404 : 400;
      res.status(status).json({ error: result.error });
      return;
    }
    recordAudit({
      workspaceId: req.params.id,
      actorUserId: req.authUser!.id,
      action: 'api_token.create',
      targetType: 'api_token',
      targetId: result.id,
      detail: { label: result.label, scopes: result.scopes },
    });
    res.status(201).json({ token: result });
  });

  // D.6 — list API tokens (no plaintext shown).
  app.get('/api/workspaces/:id/api-tokens', requireAuth, requireScope('read'), (req: AuthedRequest, res) => {
    const result = listApiTokens(req.params.id, req.authUser!.id);
    if ('error' in result) {
      const status = result.error === 'Workspace not found.' ? 404 : 403;
      res.status(status).json({ error: result.error });
      return;
    }
    res.json({ tokens: result });
  });

  // D.7 — revoke an API token.
  app.delete(
    '/api/workspaces/:id/api-tokens/:tokenId',
    requireAuth,
    requireScope('write'),
    (req: AuthedRequest, res) => {
      const result = revokeApiToken(req.params.id, req.params.tokenId, req.authUser!.id);
      if (!result.ok) {
        const status = result.error === 'Workspace not found.' ? 404
          : result.error === 'Token not found.' ? 404
          : 400;
        res.status(status).json({ error: result.error });
        return;
      }
      recordAudit({
        workspaceId: req.params.id,
        actorUserId: req.authUser!.id,
        action: 'api_token.revoke',
        targetType: 'api_token',
        targetId: req.params.tokenId,
      });
      res.json({ ok: true });
    }
  );

  // Authenticated parsing route (supports 'ai' via Gemini or 'rules' deterministic parser)
  app.post('/api/parse-notes', requireAuth, withWorkspace, PARSE_LIMIT, requireScope('write'), async (req: AuthedRequest, res) => {
    const notes = typeof req.body?.notes === 'string' ? req.body.notes.slice(0, 30000) : '';
    const meetingTitle = typeof req.body?.title === 'string' ? req.body.title.slice(0, 140) : '';
    const mode = req.body?.mode === 'rules' ? 'rules' : 'ai';

    if (!notes.trim()) {
      res.status(400).json({ error: 'Please paste meeting notes before parsing.' });
      return;
    }

    const directory = listAttendees(req.workspaceId!);

    if (mode === 'rules') {
      const result = parseNotesRuleBased(notes, directory);
      res.json({ ...result, mode: 'rules' });
      return;
    }

    try {
      const result = await parseNotesWithGemini(notes, meetingTitle, directory);
      res.json({ ...result, mode: 'ai' });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Smart parser failed.';
      res.status(502).json({ error: message });
    }
  });

  // Meetings CRUD
  app.get('/api/meetings', requireAuth, withWorkspace, requireScope('read'), (req: AuthedRequest, res) => {
    res.json({ meetings: listMeetings(req.workspaceId!) });
  });

  app.post('/api/meetings', requireAuth, withWorkspace, requireScope('write'), (req: AuthedRequest, res) => {
    const body = req.body || {};
    const title = typeof body.title === 'string' ? body.title.slice(0, 160) : 'Untitled Meeting';
    const meetingDate =
      typeof body.meetingDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.meetingDate)
        ? body.meetingDate
        : new Date().toISOString().slice(0, 10);
    const rawNotes = typeof body.rawNotes === 'string' ? body.rawNotes.slice(0, 30000) : '';
    const summary = typeof body.summary === 'string' ? body.summary.slice(0, 1000) : '';
    const parserMode = body.parserMode === 'ai' ? 'ai' : 'rules';
    const status = body.status === 'dispatched' ? 'dispatched' : 'draft';
    const rawItems = Array.isArray(body.actionItems) ? body.actionItems.slice(0, 100) : [];

    const actionItems: ActionItem[] = rawItems.map((it: Record<string, unknown>) => ({
      id: typeof it.id === 'string' && it.id ? it.id.slice(0, 40) : `act_${Date.now()}`,
      task: typeof it.task === 'string' ? it.task.slice(0, 500) : '',
      assigneeName: typeof it.assigneeName === 'string' ? it.assigneeName.slice(0, 100) : 'Unassigned',
      assigneeEmail: typeof it.assigneeEmail === 'string' ? it.assigneeEmail.slice(0, 160) : '',
      slackHandle: typeof it.slackHandle === 'string' ? it.slackHandle.slice(0, 60) : '',
      dueDate: typeof it.dueDate === 'string' ? it.dueDate.slice(0, 60) : 'TBD',
      priority: it.priority === 'high' || it.priority === 'low' ? it.priority : 'medium',
      context: typeof it.context === 'string' ? it.context.slice(0, 240) : '',
      selected: it.selected !== false,
      completed: Boolean(it.completed),
    }));

    const saved = saveMeeting(req.workspaceId!, {
      id: typeof body.id === 'string' ? body.id : undefined,
      title,
      meetingDate,
      rawNotes,
      summary,
      parserMode,
      actionItems,
      status,
    });
    res.json({ meeting: saved });
  });

  app.delete('/api/meetings/:id', requireAuth, withWorkspace, requireScope('write'), (req: AuthedRequest, res) => {
    const ok = deleteMeeting(req.workspaceId!, req.params.id);
    if (!ok) {
      res.status(404).json({ error: 'Meeting not found.' });
      return;
    }
    res.json({ ok: true });
  });

  // Team directory CRUD
  app.get('/api/attendees', requireAuth, withWorkspace, requireScope('read'), (req: AuthedRequest, res) => {
    res.json({ attendees: listAttendees(req.workspaceId!) });
  });

  app.post('/api/attendees', requireAuth, withWorkspace, requireScope('write'), (req: AuthedRequest, res) => {
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const slackHandle =
      typeof req.body?.slackHandle === 'string' ? req.body.slackHandle.trim() : '';
    const role = typeof req.body?.role === 'string' ? req.body.role.trim() : '';

    if (name.length < 2 || name.length > 80) {
      res.status(400).json({ error: 'Attendee name must be 2–80 characters.' });
      return;
    }
    if (email && !EMAIL_REGEX.test(email)) {
      res.status(400).json({ error: 'Invalid email address format.' });
      return;
    }

    const created = addAttendee(req.workspaceId!, {
      name,
      email,
      slackHandle: slackHandle.startsWith('@') || !slackHandle ? slackHandle : `@${slackHandle}`,
      role,
    });
    res.status(201).json({ attendee: created });
  });

  app.delete('/api/attendees/:id', requireAuth, withWorkspace, requireScope('write'), (req: AuthedRequest, res) => {
    const ok = removeAttendee(req.workspaceId!, req.params.id);
    if (!ok) {
      res.status(404).json({ error: 'Attendee not found.' });
      return;
    }
    res.json({ ok: true });
  });

  // Slack channels CRUD
  app.get('/api/slack-channels', requireAuth, withWorkspace, requireScope('read'), (req: AuthedRequest, res) => {
    res.json({ channels: listSlackChannels(req.workspaceId!) });
  });

  app.post('/api/slack-channels', requireAuth, withWorkspace, requireScope('write'), (req: AuthedRequest, res) => {
    const label = typeof req.body?.label === 'string' ? req.body.label.trim() : '';
    const channelName =
      typeof req.body?.channelName === 'string' ? req.body.channelName.trim() : '#general';
    const webhookUrl = typeof req.body?.webhookUrl === 'string' ? req.body.webhookUrl.trim() : '';

    if (!label) {
      res.status(400).json({ error: 'Provide a label for this Slack destination.' });
      return;
    }
    try {
      validateSlackWebhookUrl(webhookUrl);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid Slack URL.' });
      return;
    }

    const channel = addSlackChannel(req.workspaceId!, {
      label,
      channelName: channelName.startsWith('#') ? channelName : `#${channelName}`,
      webhookUrl,
    });
    res.status(201).json({ channel });
  });

  app.delete('/api/slack-channels/:id', requireAuth, withWorkspace, requireScope('write'), (req: AuthedRequest, res) => {
    const ok = removeSlackChannel(req.workspaceId!, req.params.id);
    if (!ok) {
      res.status(404).json({ error: 'Slack channel not found.' });
      return;
    }
    res.json({ ok: true });
  });

  // Slack Block Kit preview
  app.post('/api/deliver/slack-preview', requireAuth, requireScope('dispatch'), (req: AuthedRequest, res) => {
    const body = req.body || {};
    const items = Array.isArray(body.items) ? (body.items as ActionItem[]) : [];
    const payload = buildSlackBlocks({
      webhookUrl: 'https://hooks.slack.com/services/PREVIEW',
      meetingTitle: typeof body.meetingTitle === 'string' ? body.meetingTitle : 'Meeting Follow-up',
      meetingDate: typeof body.meetingDate === 'string' ? body.meetingDate : new Date().toISOString().slice(0, 10),
      summary: typeof body.summary === 'string' ? body.summary : '',
      items,
      senderName: req.authUser!.name,
    });
    res.json({ payload });
  });

  // Real Slack Webhook dispatch
  app.post('/api/deliver/slack', requireAuth, withWorkspace, requireScope('write', 'dispatch'), async (req: AuthedRequest, res) => {
    const body = req.body || {};
    const webhookUrl = typeof body.webhookUrl === 'string' ? body.webhookUrl.trim() : '';
    const channelLabel =
      typeof body.channelLabel === 'string' && body.channelLabel.trim()
        ? body.channelLabel.trim()
        : 'Slack Webhook';
    const meetingId = typeof body.meetingId === 'string' ? body.meetingId : '';
    const meetingTitle =
      typeof body.meetingTitle === 'string' ? body.meetingTitle : 'Meeting Follow-up';
    const meetingDate =
      typeof body.meetingDate === 'string' ? body.meetingDate : new Date().toISOString().slice(0, 10);
    const summary = typeof body.summary === 'string' ? body.summary : '';
    const items = Array.isArray(body.items) ? (body.items as ActionItem[]) : [];

    if (items.length === 0) {
      res.status(400).json({ error: 'Select at least one action item to send.' });
      return;
    }

    try {
      validateSlackWebhookUrl(webhookUrl);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid Slack webhook URL.' });
      return;
    }

    const result = await dispatchSlackWebhook({
      webhookUrl,
      meetingTitle,
      meetingDate,
      summary,
      items,
      senderName: req.authUser!.name,
    });

    const log = addDeliveryLog(req.workspaceId!, {
      meetingId,
      meetingTitle,
      channel: 'slack',
      target: channelLabel,
      recipientCount: new Set(items.map((i) => i.assigneeName)).size,
      itemCount: items.length,
      status: result.ok ? 'sent' : 'failed',
      detail: result.detail,
    });

    if (result.ok && meetingId) {
      const mtg = getMeeting(req.workspaceId!, meetingId);
      if (mtg) {
        saveMeeting(req.workspaceId!, { ...mtg, status: 'dispatched' });
      }
    }

    if (!result.ok) {
      res.status(502).json({ error: result.detail, log });
      return;
    }

    res.json({ ok: true, detail: result.detail, log });
  });

  // Email delivery dispatch (SMTP / Resend when configured, or RFC .eml + mailto per attendee)
  app.post('/api/deliver/email', requireAuth, withWorkspace, requireScope('write', 'dispatch'), async (req: AuthedRequest, res) => {
    const body = req.body || {};
    const meetingId = typeof body.meetingId === 'string' ? body.meetingId : '';
    const meetingTitle =
      typeof body.meetingTitle === 'string' ? body.meetingTitle : 'Meeting Follow-up';
    const meetingDate =
      typeof body.meetingDate === 'string' ? body.meetingDate : new Date().toISOString().slice(0, 10);
    const summary = typeof body.summary === 'string' ? body.summary : '';
    const items = Array.isArray(body.items) ? (body.items as ActionItem[]) : [];

    if (items.length === 0) {
      res.status(400).json({ error: 'Select at least one action item to deliver.' });
      return;
    }

    const withEmails = items.filter((it) => it.assigneeEmail && EMAIL_REGEX.test(it.assigneeEmail));
    if (withEmails.length === 0) {
      res.status(400).json({
        error: 'Assign at least one selected action item to an attendee with an email address.',
      });
      return;
    }

    const payloads = await dispatchAttendeeEmails({
      meetingTitle,
      meetingDate,
      summary,
      items: withEmails,
      senderName: req.authUser!.name,
      senderEmail: req.authUser!.email,
    });

    const anySent = payloads.some((p) => p.deliveryStatus === 'sent');
    const anyFailed = payloads.some((p) => p.deliveryStatus === 'failed');
    const aggregateStatus: 'sent' | 'prepared' | 'failed' = anySent
      ? 'sent'
      : anyFailed
      ? 'failed'
      : 'prepared';

    const log = addDeliveryLog(req.workspaceId!, {
      meetingId,
      meetingTitle,
      channel: 'email',
      target: payloads.map((p) => p.toEmail).join(', '),
      recipientCount: payloads.length,
      itemCount: withEmails.length,
      status: aggregateStatus,
      detail:
        aggregateStatus === 'sent'
          ? `Dispatched personalized emails to ${payloads.length} attendees.`
          : aggregateStatus === 'prepared'
          ? `Prepared ${payloads.length} personalized follow-up emails (.eml / mailto ready).`
          : payloads.find((p) => p.deliveryStatus === 'failed')?.detail || 'Email delivery failed.',
    });

    if (aggregateStatus !== 'failed' && meetingId) {
      const mtg = getMeeting(req.workspaceId!, meetingId);
      if (mtg) {
        saveMeeting(req.workspaceId!, { ...mtg, status: 'dispatched' });
      }
    }

    res.json({
      ok: aggregateStatus !== 'failed',
      emailConfig: isServerEmailConfigured(),
      payloads,
      log,
    });
  });

  app.get('/api/delivery-logs', requireAuth, withWorkspace, requireScope('read'), (req: AuthedRequest, res) => {
    res.json({ logs: listDeliveryLogs(req.workspaceId!) });
  });

  // Serve Vite in dev or built dist/ in production
  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      const indexFile = path.resolve(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build not found.');
      }
    });
  }

  return app;
}

// Build the Express app + wire routes without binding a port. Exported so
// tests can run the same route handlers against an ephemeral port without
// spawning a child process.
export async function createApp(): Promise<Express> {
  return startServer();
}

// Only start listening when this file is the program entry point. When
// imported by `tests/*.test.ts`, we just want the app builder, not a
// background HTTP server.
const isMainModule =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMainModule) {
  startServer().then((app) => {
    const PORT = Number(process.env.PORT || 3000);
    app.listen(PORT, '0.0.0.0', () => {
      console.log(`Briefline server listening on http://0.0.0.0:${PORT}`);
    });
  }).catch((err) => {
    console.error('Server failed to start:', err);
    process.exit(1);
  });
}
