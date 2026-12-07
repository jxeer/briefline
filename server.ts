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
  createInvite,
  createSessionToken,
  createUser,
  createWorkspace,
  deleteMeeting,
  deleteOwnAccount,
  deleteWorkspace,
  findUserByEmail,
  findUserById,
  getInvitePreview,
  getMeeting,
  getUserDefaultWorkspaceId,
  getWorkspaceMembership,
  listAttendees,
  listDeliveryLogs,
  listMeetings,
  listMembers,
  listSlackChannels,
  listWorkspacesForUser,
  redeemInvite,
  removeAttendee,
  removeMember,
  removeSlackChannel,
  renameWorkspace,
  saveMeeting,
  toPublicUser,
  updateOwnProfile,
  verifyPassword,
  verifySessionToken,
  type ActionItem,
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

// Per-IP rate-limit budgets. Tight on auth to deter credential stuffing and
// account-enumeration; generous on parse so a heavy meeting flow stays smooth.
const SIGNUP_LIMIT = rateLimit({ windowMs: 60 * 60 * 1000, max: 5, label: 'signup' });
const LOGIN_LIMIT = rateLimit({ windowMs: 15 * 60 * 1000, max: 10, label: 'login' });
const PARSE_LIMIT = rateLimit({ windowMs: 60 * 1000, max: 60, label: 'parse' });

interface AuthedRequest extends Request {
  authUser?: StoredUser;
  workspaceId?: string;
}

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function requireAuth(req: AuthedRequest, res: Response, next: NextFunction): void {
  const header = req.headers.authorization || '';
  const match = header.match(/^Bearer\s+(.+)$/i);
  if (!match) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  const userId = verifySessionToken(match[1]);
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
// the result on req.workspaceId for downstream handlers.
function withWorkspace(req: AuthedRequest, res: Response, next: NextFunction): void {
  const bodyWorkspace =
    req.body && typeof req.body === 'object' && 'workspaceId' in req.body
      ? (req.body as { workspaceId?: unknown }).workspaceId
      : undefined;
  const workspaceId = resolveActiveWorkspace(req, res, bodyWorkspace);
  if (workspaceId === null) return;
  req.workspaceId = workspaceId;
  next();
}

async function startServer(): Promise<Express> {
  const app = express();
  app.use(express.json({ limit: '1mb' }));

  // Public health check
  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, emailConfig: isServerEmailConfigured() });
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
    res.json({ user: toPublicUser(user), token });
  });

  app.get('/api/auth/me', requireAuth, (req: AuthedRequest, res) => {
    res.json({
      user: toPublicUser(req.authUser!),
      emailConfig: isServerEmailConfigured(),
    });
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
    res.json(result);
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
    res.json({ ok: true });
  });

  // C.1 — list members of a workspace (any active member can read).
  app.get('/api/workspaces/:id/members', requireAuth, (req: AuthedRequest, res) => {
    const result = listMembers(req.params.id, req.authUser!.id);
    if ('error' in result) {
      res.status(404).json({ error: result.error });
      return;
    }
    res.json({ members: result });
  });

  // C.2 — generate an invite token (Owner/Admin only).
  app.post('/api/workspaces/:id/invites', requireAuth, (req: AuthedRequest, res) => {
    const body = req.body || {};
    const requestedRole =
      body.role === 'admin' || body.role === 'member' ? body.role : 'member';
    const result = createInvite(req.params.id, req.authUser!.id, requestedRole);
    if (!result.ok) {
      const status = result.error === 'Workspace not found.' ? 404 : 400;
      res.status(status).json({ error: result.error });
      return;
    }
    res.status(201).json({ invite: result.invite });
  });

  // C.5 — change a member's role (Owner only).
  app.patch(
    '/api/workspaces/:id/members/:userId',
    requireAuth,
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
      res.json({ ok: true });
    }
  );

  // C.6 — remove a member (Owner/Admin, last-Owner guarded).
  app.delete(
    '/api/workspaces/:id/members/:userId',
    requireAuth,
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
    res.json({ workspaceId: result.workspaceId, role: result.role });
  });

  // Authenticated parsing route (supports 'ai' via Gemini or 'rules' deterministic parser)
  app.post('/api/parse-notes', requireAuth, withWorkspace, PARSE_LIMIT, async (req: AuthedRequest, res) => {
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
  app.get('/api/meetings', requireAuth, withWorkspace, (req: AuthedRequest, res) => {
    res.json({ meetings: listMeetings(req.workspaceId!) });
  });

  app.post('/api/meetings', requireAuth, withWorkspace, (req: AuthedRequest, res) => {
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

  app.delete('/api/meetings/:id', requireAuth, withWorkspace, (req: AuthedRequest, res) => {
    const ok = deleteMeeting(req.workspaceId!, req.params.id);
    if (!ok) {
      res.status(404).json({ error: 'Meeting not found.' });
      return;
    }
    res.json({ ok: true });
  });

  // Team directory CRUD
  app.get('/api/attendees', requireAuth, withWorkspace, (req: AuthedRequest, res) => {
    res.json({ attendees: listAttendees(req.workspaceId!) });
  });

  app.post('/api/attendees', requireAuth, withWorkspace, (req: AuthedRequest, res) => {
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

  app.delete('/api/attendees/:id', requireAuth, withWorkspace, (req: AuthedRequest, res) => {
    const ok = removeAttendee(req.workspaceId!, req.params.id);
    if (!ok) {
      res.status(404).json({ error: 'Attendee not found.' });
      return;
    }
    res.json({ ok: true });
  });

  // Slack channels CRUD
  app.get('/api/slack-channels', requireAuth, withWorkspace, (req: AuthedRequest, res) => {
    res.json({ channels: listSlackChannels(req.workspaceId!) });
  });

  app.post('/api/slack-channels', requireAuth, withWorkspace, (req: AuthedRequest, res) => {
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

  app.delete('/api/slack-channels/:id', requireAuth, withWorkspace, (req: AuthedRequest, res) => {
    const ok = removeSlackChannel(req.workspaceId!, req.params.id);
    if (!ok) {
      res.status(404).json({ error: 'Slack channel not found.' });
      return;
    }
    res.json({ ok: true });
  });

  // Slack Block Kit preview
  app.post('/api/deliver/slack-preview', requireAuth, (req: AuthedRequest, res) => {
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
  app.post('/api/deliver/slack', requireAuth, withWorkspace, async (req: AuthedRequest, res) => {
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
  app.post('/api/deliver/email', requireAuth, withWorkspace, async (req: AuthedRequest, res) => {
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

  app.get('/api/delivery-logs', requireAuth, withWorkspace, (req: AuthedRequest, res) => {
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
