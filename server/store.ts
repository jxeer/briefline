import crypto from 'node:crypto';
import { getDb, type Role } from './db.ts';
import { getAvatarStorage, type AvatarStorage } from './blob.ts';

// Re-export so callers can keep importing from './store.ts'.
export type { Role };

// ---------------------------------------------------------------------------
// Types — the public shape of records returned by the store layer.
// Same as before; only the persistence backend changed (better-sqlite3 ->
// @libsql/client). All accessors are now async.
// ---------------------------------------------------------------------------

export type Priority = 'high' | 'medium' | 'low';
export type ParserMode = 'ai' | 'rules';

export interface StoredUser {
  id: string;
  name: string;
  email: string;
  passwordHash: string;
  createdAt: string;
}

export interface PublicUser {
  id: string;
  name: string;
  email: string;
  workspaceName: string;
  createdAt: string;
}

export interface WorkspaceMembership {
  id: string;
  name: string;
  role: Role;
  joinedAt: string;
}

export interface Attendee {
  id: string;
  workspaceId: string;
  name: string;
  email: string;
  slackHandle: string;
  role: string;
  createdAt: string;
}

export interface ActionItem {
  id: string;
  task: string;
  assigneeName: string;
  assigneeEmail: string;
  slackHandle: string;
  dueDate: string;
  priority: Priority;
  context: string;
  selected: boolean;
  completed: boolean;
}

export interface MeetingFollowUp {
  id: string;
  workspaceId: string;
  title: string;
  meetingDate: string;
  rawNotes: string;
  summary: string;
  parserMode: ParserMode;
  actionItems: ActionItem[];
  status: 'draft' | 'dispatched';
  createdAt: string;
  updatedAt: string;
}

export interface SlackChannel {
  id: string;
  workspaceId: string;
  label: string;
  channelName: string;
  webhookUrl: string;
  createdAt: string;
}

export interface DeliveryLog {
  id: string;
  workspaceId: string;
  meetingId: string;
  meetingTitle: string;
  channel: 'slack' | 'email';
  target: string;
  recipientCount: number;
  itemCount: number;
  status: 'sent' | 'prepared' | 'failed';
  detail: string;
  createdAt: string;
}

// ---------------------------------------------------------------------------
// Password hashing + session tokens. Pure functions — no DB access.
// ---------------------------------------------------------------------------

const SESSION_SECRET = process.env.SESSION_SECRET?.trim() || crypto.randomBytes(32).toString('hex');
const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 7; // 7 days

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  const keyBuf = Buffer.from(keyHex, 'hex');
  const derived = crypto.scryptSync(password, salt, 64);
  if (keyBuf.length !== derived.length) return false;
  return crypto.timingSafeEqual(keyBuf, derived);
}

export function createSessionToken(userId: string): string {
  const payload = Buffer.from(
    JSON.stringify({
      uid: userId,
      exp: Date.now() + SESSION_TTL_MS,
      jti: crypto.randomUUID(),
    })
  ).toString('base64url');
  const signature = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(payload)
    .digest('base64url');
  return `${payload}.${signature}`;
}

export function verifySessionToken(token: string): string | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payload, signature] = parts;
  const expectedSig = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(payload)
    .digest('base64url');
  const sigBuf = Buffer.from(signature);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const decoded = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      uid?: string;
      exp?: number;
    };
    if (!decoded.uid || !decoded.exp || decoded.exp < Date.now()) {
      return null;
    }
    return decoded.uid;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Row -> domain mappers. SQL columns are snake_case; domain types are
// camelCase. Centralized here so SQL stays decoupled from the public API.
// ---------------------------------------------------------------------------

function rowToUser(row: Record<string, unknown>): StoredUser {
  return {
    id: row.id as string,
    name: row.name as string,
    email: row.email as string,
    passwordHash: row.password_hash as string,
    createdAt: row.created_at as string,
  };
}

function rowToAttendee(row: Record<string, unknown>): Attendee {
  return {
    id: row.id as string,
    workspaceId: row.workspace_id as string,
    name: row.name as string,
    email: row.email as string,
    slackHandle: row.slack_handle as string,
    role: row.role as string,
    createdAt: row.created_at as string,
  };
}

function rowToMeeting(row: Record<string, unknown>): MeetingFollowUp {
  return {
    id: row.id as string,
    workspaceId: row.workspace_id as string,
    title: row.title as string,
    meetingDate: row.meeting_date as string,
    rawNotes: row.raw_notes as string,
    summary: row.summary as string,
    parserMode: row.parser_mode as ParserMode,
    status: row.status as 'draft' | 'dispatched',
    actionItems: JSON.parse((row.action_items_json as string) || '[]') as ActionItem[],
    createdAt: row.created_at as string,
    updatedAt: row.updated_at as string,
  };
}

function rowToSlackChannel(row: Record<string, unknown>): SlackChannel {
  return {
    id: row.id as string,
    workspaceId: row.workspace_id as string,
    label: row.label as string,
    channelName: row.channel_name as string,
    webhookUrl: row.webhook_url as string,
    createdAt: row.created_at as string,
  };
}

function rowToDeliveryLog(row: Record<string, unknown>): DeliveryLog {
  return {
    id: row.id as string,
    workspaceId: row.workspace_id as string,
    meetingId: row.meeting_id as string,
    meetingTitle: row.meeting_title as string,
    channel: row.channel as 'slack' | 'email',
    target: row.target as string,
    recipientCount: row.recipient_count as number,
    itemCount: row.item_count as number,
    status: row.status as 'sent' | 'prepared' | 'failed',
    detail: row.detail as string,
    createdAt: row.created_at as string,
  };
}

// ---------------------------------------------------------------------------
// User CRUD
// ---------------------------------------------------------------------------

export async function toPublicUser(user: StoredUser): Promise<PublicUser> {
  const r = await getDb().execute({
    sql: `SELECT w.name FROM workspaces w
           JOIN workspace_members m ON m.workspace_id = w.id
          WHERE m.user_id = ?
          ORDER BY m.joined_at ASC
          LIMIT 1`,
    args: [user.id],
  });
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    workspaceName: (r.rows[0]?.name as string | undefined) ?? '',
    createdAt: user.createdAt,
  };
}

export async function findUserByEmail(email: string): Promise<StoredUser | undefined> {
  const normalized = email.trim().toLowerCase();
  const r = await getDb().execute({
    sql: 'SELECT * FROM users WHERE email = ?',
    args: [normalized],
  });
  return r.rows[0] ? rowToUser(r.rows[0]) : undefined;
}

export async function findUserById(id: string): Promise<StoredUser | undefined> {
  const r = await getDb().execute({ sql: 'SELECT * FROM users WHERE id = ?', args: [id] });
  return r.rows[0] ? rowToUser(r.rows[0]) : undefined;
}

export async function findOrCreateOAuthUser(
  email: string,
  displayName: string
): Promise<StoredUser> {
  const existing = await findUserByEmail(email);
  if (existing) return existing;
  const domain = email.split('@')[1] ?? '';
  const workspaceName = domain
    ? `${domain.split('.')[0]}'s Workspace`
    : `${displayName.split(' ')[0]}'s Workspace`;
  const password = crypto.randomBytes(24).toString('base64url');
  await createUser({ name: displayName, email, workspaceName, password });
  const created = await findUserByEmail(email);
  if (!created) throw new Error('OAuth user creation did not persist.');
  return created;
}

// ---------------------------------------------------------------------------
// Workspace + membership helpers
// ---------------------------------------------------------------------------

export async function listWorkspacesForUser(userId: string): Promise<WorkspaceMembership[]> {
  const r = await getDb().execute({
    sql: `SELECT w.id, w.name, m.role, m.joined_at
            FROM workspaces w
            JOIN workspace_members m ON m.workspace_id = w.id
           WHERE m.user_id = ?
           ORDER BY m.joined_at ASC`,
    args: [userId],
  });
  return r.rows.map((row) => ({
    id: row.id as string,
    name: row.name as string,
    role: row.role as Role,
    joinedAt: row.joined_at as string,
  }));
}

export async function getWorkspaceMembership(
  userId: string,
  workspaceId: string
): Promise<{ role: Role } | undefined> {
  const r = await getDb().execute({
    sql: 'SELECT role FROM workspace_members WHERE workspace_id = ? AND user_id = ?',
    args: [workspaceId, userId],
  });
  return r.rows[0] ? { role: r.rows[0].role as Role } : undefined;
}

export async function getUserDefaultWorkspaceId(userId: string): Promise<string | undefined> {
  const r = await getDb().execute({
    sql: `SELECT workspace_id FROM workspace_members
          WHERE user_id = ?
          ORDER BY joined_at ASC
          LIMIT 1`,
    args: [userId],
  });
  return r.rows[0]?.workspace_id as string | undefined;
}

// ---------------------------------------------------------------------------
// createUser — atomic transaction that creates the user, workspace,
// membership, seeded attendees, and a demo meeting.
// ---------------------------------------------------------------------------

export async function createUser(input: {
  name: string;
  email: string;
  workspaceName: string;
  password: string;
}): Promise<PublicUser> {
  const db = getDb();
  const now = new Date().toISOString();
  const userId = `usr_${crypto.randomUUID().slice(0, 12)}`;
  const workspaceId = `wrk_${crypto.randomUUID().slice(0, 10)}`;
  const passwordHash = hashPassword(input.password);
  const userHandle = `@${input.name.toLowerCase().replace(/[^a-z0-9]+/g, '.')}`;

  const seedItems: ActionItem[] = [
    {
      id: `act_${crypto.randomUUID().slice(0, 8)}`,
      task: 'Finalize onboarding copy and pricing tiers',
      assigneeName: 'Maya Lin',
      assigneeEmail: 'maya.lin@example.com',
      slackHandle: '@maya.lin',
      dueDate: 'Friday',
      priority: 'high',
      context: 'Launch Readiness Sync',
      selected: true,
      completed: false,
    },
    {
      id: `act_${crypto.randomUUID().slice(0, 8)}`,
      task: 'Deploy staging webhook queue and verify retry limits',
      assigneeName: 'David Park',
      assigneeEmail: 'david.park@example.com',
      slackHandle: '@david.park',
      dueDate: 'Dec 12',
      priority: 'medium',
      context: 'Infrastructure readiness',
      selected: true,
      completed: false,
    },
    {
      id: `act_${crypto.randomUUID().slice(0, 8)}`,
      task: 'Send SOC2 vendor checklist to legal',
      assigneeName: 'Elena Rostova',
      assigneeEmail: 'elena.rostova@example.com',
      slackHandle: '@elena.r',
      dueDate: 'next Tuesday',
      priority: 'medium',
      context: 'Compliance sign-off',
      selected: true,
      completed: false,
    },
  ];

  const statements = [
    { sql: 'INSERT INTO users (id, email, name, password_hash, created_at) VALUES (?, ?, ?, ?, ?)',
      args: [userId, input.email.trim().toLowerCase(), input.name.trim(), passwordHash, now] },
    { sql: 'INSERT INTO workspaces (id, name, created_at) VALUES (?, ?, ?)',
      args: [workspaceId, input.workspaceName.trim(), now] },
    { sql: `INSERT INTO workspace_members (workspace_id, user_id, role, joined_at) VALUES (?, ?, 'owner', ?)`,
      args: [workspaceId, userId, now] },
    { sql: 'INSERT INTO attendees (id, workspace_id, name, email, slack_handle, role, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      args: [`att_${crypto.randomUUID().slice(0, 10)}`, workspaceId, input.name.trim(), input.email.trim().toLowerCase(), userHandle, 'Workspace Owner', now] },
    { sql: 'INSERT INTO attendees (id, workspace_id, name, email, slack_handle, role, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      args: [`att_${crypto.randomUUID().slice(0, 10)}`, workspaceId, 'Maya Lin', 'maya.lin@example.com', '@maya.lin', 'Product Lead', now] },
    { sql: 'INSERT INTO attendees (id, workspace_id, name, email, slack_handle, role, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      args: [`att_${crypto.randomUUID().slice(0, 10)}`, workspaceId, 'David Park', 'david.park@example.com', '@david.park', 'Engineering Manager', now] },
    { sql: 'INSERT INTO attendees (id, workspace_id, name, email, slack_handle, role, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      args: [`att_${crypto.randomUUID().slice(0, 10)}`, workspaceId, 'Elena Rostova', 'elena.rostova@example.com', '@elena.r', 'Operations Director', now] },
    { sql: `INSERT INTO meetings
            (id, workspace_id, title, meeting_date, raw_notes, summary, parser_mode, status, action_items_json, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 'rules', 'draft', ?, ?, ?)`,
      args: [
        `mtg_${crypto.randomUUID().slice(0, 10)}`,
        workspaceId,
        'Q1 Launch Readiness Sync',
        now.slice(0, 10),
        `Attendees: Maya Lin, David Park, Elena Rostova\n\n- [ ] @Maya Lin finalize onboarding copy and pricing tiers by Friday (high priority)\n- [ ] @David Park deploy staging webhook queue and verify retry limits by Dec 12\n- Elena Rostova will send the SOC2 vendor checklist to legal before next Tuesday\n- Decision: Keep self-serve trial at 14 days for initial rollout.`,
        'Aligned on 14-day self-serve trial rollout and assigned launch copy, staging webhook verification, and legal compliance follow-ups.',
        JSON.stringify(seedItems),
        now,
        now,
      ] },
  ];
  await db.batch(statements, 'write');

  const created = await findUserById(userId);
  if (!created) throw new Error('User creation did not persist');
  return toPublicUser(created);
}

// ---------------------------------------------------------------------------
// Workspace-scoped CRUD
// ---------------------------------------------------------------------------

export async function listAttendees(workspaceId: string): Promise<Attendee[]> {
  const r = await getDb().execute({
    sql: 'SELECT * FROM attendees WHERE workspace_id = ? ORDER BY created_at DESC',
    args: [workspaceId],
  });
  return r.rows.map(rowToAttendee);
}

export async function addAttendee(
  workspaceId: string,
  input: { name: string; email: string; slackHandle: string; role: string }
): Promise<Attendee> {
  const id = `att_${crypto.randomUUID().slice(0, 10)}`;
  const now = new Date().toISOString();
  const name = input.name.trim();
  const email = input.email.trim().toLowerCase();
  const slackHandle = input.slackHandle.trim();
  const role = input.role.trim() || 'Team Member';
  await getDb().execute({
    sql: `INSERT INTO attendees (id, workspace_id, name, email, slack_handle, role, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
    args: [id, workspaceId, name, email, slackHandle, role, now],
  });
  return { id, workspaceId, name, email, slackHandle, role, createdAt: now };
}

export async function removeAttendee(workspaceId: string, attendeeId: string): Promise<boolean> {
  const r = await getDb().execute({
    sql: 'DELETE FROM attendees WHERE id = ? AND workspace_id = ?',
    args: [attendeeId, workspaceId],
  });
  return (r.rowsAffected ?? 0) > 0;
}

export async function listMeetings(workspaceId: string): Promise<MeetingFollowUp[]> {
  const r = await getDb().execute({
    sql: 'SELECT * FROM meetings WHERE workspace_id = ? ORDER BY updated_at DESC',
    args: [workspaceId],
  });
  return r.rows.map(rowToMeeting);
}

export async function getMeeting(
  workspaceId: string,
  meetingId: string
): Promise<MeetingFollowUp | undefined> {
  const r = await getDb().execute({
    sql: 'SELECT * FROM meetings WHERE id = ? AND workspace_id = ?',
    args: [meetingId, workspaceId],
  });
  return r.rows[0] ? rowToMeeting(r.rows[0]) : undefined;
}

export async function saveMeeting(
  workspaceId: string,
  input: Omit<MeetingFollowUp, 'id' | 'workspaceId' | 'createdAt' | 'updatedAt'> & {
    id?: string;
  }
): Promise<MeetingFollowUp> {
  const db = getDb();
  const now = new Date().toISOString();
  const actionItemsJson = JSON.stringify(input.actionItems ?? []);
  const title = (input.title || 'Untitled Meeting').trim();
  const meetingDate = input.meetingDate || now.slice(0, 10);

  if (input.id) {
    const r = await db.execute({
      sql: `UPDATE meetings
             SET title = ?, meeting_date = ?, raw_notes = ?, summary = ?,
                 parser_mode = ?, action_items_json = ?, status = ?, updated_at = ?
           WHERE id = ? AND workspace_id = ?`,
      args: [title, input.meetingDate, input.rawNotes, input.summary, input.parserMode, actionItemsJson, input.status, now, input.id, workspaceId],
    });
    if ((r.rowsAffected ?? 0) > 0) {
      const updated = await getMeeting(workspaceId, input.id);
      if (updated) return updated;
    }
  }

  const id = `mtg_${crypto.randomUUID().slice(0, 10)}`;
  await db.execute({
    sql: `INSERT INTO meetings
          (id, workspace_id, title, meeting_date, raw_notes, summary, parser_mode, status, action_items_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    args: [id, workspaceId, title, meetingDate, input.rawNotes, input.summary, input.parserMode, input.status || 'draft', actionItemsJson, now, now],
  });
  const created = await getMeeting(workspaceId, id);
  if (!created) throw new Error('Meeting creation did not persist');
  return created;
}

export async function deleteMeeting(workspaceId: string, meetingId: string): Promise<boolean> {
  const r = await getDb().execute({
    sql: 'DELETE FROM meetings WHERE id = ? AND workspace_id = ?',
    args: [meetingId, workspaceId],
  });
  return (r.rowsAffected ?? 0) > 0;
}

export async function listSlackChannels(workspaceId: string): Promise<SlackChannel[]> {
  const r = await getDb().execute({
    sql: 'SELECT * FROM slack_channels WHERE workspace_id = ? ORDER BY created_at DESC',
    args: [workspaceId],
  });
  return r.rows.map(rowToSlackChannel);
}

export async function addSlackChannel(
  workspaceId: string,
  input: { label: string; channelName: string; webhookUrl: string }
): Promise<SlackChannel> {
  const id = `slk_${crypto.randomUUID().slice(0, 10)}`;
  const now = new Date().toISOString();
  const label = input.label.trim();
  const channelName = input.channelName.trim();
  const webhookUrl = input.webhookUrl.trim();
  await getDb().execute({
    sql: `INSERT INTO slack_channels (id, workspace_id, label, channel_name, webhook_url, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
    args: [id, workspaceId, label, channelName, webhookUrl, now],
  });
  return { id, workspaceId, label, channelName, webhookUrl, createdAt: now };
}

export async function removeSlackChannel(
  workspaceId: string,
  channelId: string
): Promise<boolean> {
  const r = await getDb().execute({
    sql: 'DELETE FROM slack_channels WHERE id = ? AND workspace_id = ?',
    args: [channelId, workspaceId],
  });
  return (r.rowsAffected ?? 0) > 0;
}

export async function listDeliveryLogs(workspaceId: string): Promise<DeliveryLog[]> {
  const r = await getDb().execute({
    sql: 'SELECT * FROM delivery_logs WHERE workspace_id = ? ORDER BY created_at DESC',
    args: [workspaceId],
  });
  return r.rows.map(rowToDeliveryLog);
}

export async function addDeliveryLog(
  workspaceId: string,
  input: Omit<DeliveryLog, 'id' | 'workspaceId' | 'createdAt'>
): Promise<DeliveryLog> {
  const id = `dlv_${crypto.randomUUID().slice(0, 10)}`;
  const now = new Date().toISOString();
  await getDb().execute({
    sql: `INSERT INTO delivery_logs
          (id, workspace_id, meeting_id, meeting_title, channel, target, recipient_count, item_count, status, detail, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    args: [id, workspaceId, input.meetingId, input.meetingTitle, input.channel, input.target, input.recipientCount, input.itemCount, input.status, input.detail, now],
  });
  return {
    id, workspaceId,
    meetingId: input.meetingId,
    meetingTitle: input.meetingTitle,
    channel: input.channel,
    target: input.target,
    recipientCount: input.recipientCount,
    itemCount: input.itemCount,
    status: input.status,
    detail: input.detail,
    createdAt: now,
  };
}

// ---------------------------------------------------------------------------
// Phase B — profile + workspace management.
// ---------------------------------------------------------------------------

export interface UpdateOwnProfileInput {
  name?: string;
  email?: string;
  currentPassword?: string;
}

export async function updateOwnProfile(
  userId: string,
  input: UpdateOwnProfileInput
): Promise<{ ok: true; user: PublicUser } | { ok: false; error: string }> {
  const current = await findUserById(userId);
  if (!current) return { ok: false, error: 'Account not found.' };

  const nextName =
    typeof input.name === 'string' ? input.name.trim() : current.name;
  const nextEmail =
    typeof input.email === 'string' && input.email.trim().length > 0
      ? input.email.trim().toLowerCase()
      : current.email;

  if (nextName.length < 2 || nextName.length > 80) {
    return { ok: false, error: 'Name must be 2–80 characters.' };
  }

  if (nextEmail !== current.email) {
    if (!input.currentPassword || !verifyPassword(input.currentPassword, current.passwordHash)) {
      return { ok: false, error: 'Current password is required to change email.' };
    }
    const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!EMAIL_REGEX.test(nextEmail) || nextEmail.length > 160) {
      return { ok: false, error: 'Enter a valid email address.' };
    }
    const collision = await findUserByEmail(nextEmail);
    if (collision && collision.id !== userId) {
      return { ok: false, error: 'That email is already in use.' };
    }
  }

  await getDb().execute({
    sql: 'UPDATE users SET name = ?, email = ? WHERE id = ?',
    args: [nextName, nextEmail, userId],
  });
  const updated = await findUserById(userId);
  if (!updated) return { ok: false, error: 'Update did not persist.' };
  return { ok: true, user: await toPublicUser(updated) };
}

export async function changeOwnPassword(
  userId: string,
  currentPassword: string,
  newPassword: string
): Promise<{ ok: true } | { ok: false; error: string }> {
  const user = await findUserById(userId);
  if (!user) return { ok: false, error: 'Account not found.' };
  if (!verifyPassword(currentPassword, user.passwordHash)) {
    return { ok: false, error: 'Current password is incorrect.' };
  }
  if (newPassword.length < 6 || newPassword.length > 128) {
    return { ok: false, error: 'New password must be at least 6 characters.' };
  }
  const next = hashPassword(newPassword);
  await getDb().execute({
    sql: 'UPDATE users SET password_hash = ? WHERE id = ?',
    args: [next, userId],
  });
  return { ok: true };
}

export async function deleteOwnAccount(
  userId: string
): Promise<{ ok: true; deletedWorkspaces: string[] }> {
  const db = getDb();
  const deletedWorkspaces: string[] = [];

  const memRows = await db.execute({
    sql: 'SELECT workspace_id, role FROM workspace_members WHERE user_id = ?',
    args: [userId],
  });
  const memberships = memRows.rows as unknown as Array<{ workspace_id: string; role: Role }>;

  for (const m of memberships) {
    if (m.role === 'owner') {
      const otherOwners = await db.execute({
        sql: `SELECT COUNT(*) AS n FROM workspace_members
              WHERE workspace_id = ? AND role = 'owner' AND user_id != ?`,
        args: [m.workspace_id, userId],
      });
      const n = Number(otherOwners.rows[0]?.n ?? 0);
      if (n === 0) {
        // Last owner: delete the workspace; FK CASCADE drops everything.
        await db.execute({
          sql: 'DELETE FROM workspaces WHERE id = ?',
          args: [m.workspace_id],
        });
        deletedWorkspaces.push(m.workspace_id);
        continue;
      }
    }
    await db.execute({
      sql: 'DELETE FROM workspace_members WHERE workspace_id = ? AND user_id = ?',
      args: [m.workspace_id, userId],
    });
  }

  await db.execute({ sql: 'DELETE FROM users WHERE id = ?', args: [userId] });
  return { ok: true, deletedWorkspaces };
}

export async function createWorkspace(
  userId: string,
  workspaceName: string
): Promise<WorkspaceMembership | { error: string }> {
  const trimmed = workspaceName.trim();
  if (trimmed.length < 1 || trimmed.length > 80) {
    return { error: 'Workspace name must be 1–80 characters.' };
  }
  const workspaceId = `wrk_${crypto.randomUUID().slice(0, 10)}`;
  const now = new Date().toISOString();
  const statements = [
    { sql: 'INSERT INTO workspaces (id, name, created_at) VALUES (?, ?, ?)',
      args: [workspaceId, trimmed, now] },
    { sql: `INSERT INTO workspace_members (workspace_id, user_id, role, joined_at) VALUES (?, ?, 'owner', ?)`,
      args: [workspaceId, userId, now] },
  ];
  await getDb().batch(statements, 'write');
  return { id: workspaceId, name: trimmed, role: 'owner', joinedAt: now };
}

export async function renameWorkspace(
  workspaceId: string,
  actorUserId: string,
  newName: string
): Promise<{ ok: true; name: string } | { ok: false; error: string }> {
  const trimmed = newName.trim();
  if (trimmed.length < 1 || trimmed.length > 80) {
    return { ok: false, error: 'Workspace name must be 1–80 characters.' };
  }
  const role = (await getWorkspaceMembership(actorUserId, workspaceId))?.role;
  if (!role) return { ok: false, error: 'Workspace not found.' };
  if (role !== 'owner' && role !== 'admin') {
    return { ok: false, error: 'Only Owners or Admins can rename a workspace.' };
  }
  await getDb().execute({
    sql: 'UPDATE workspaces SET name = ? WHERE id = ?',
    args: [trimmed, workspaceId],
  });
  return { ok: true, name: trimmed };
}

export async function deleteWorkspace(
  workspaceId: string,
  actorUserId: string
): Promise<{ ok: true } | { ok: false; error: string }> {
  const role = (await getWorkspaceMembership(actorUserId, workspaceId))?.role;
  if (!role) return { ok: false, error: 'Workspace not found.' };
  if (role !== 'owner') {
    return { ok: false, error: 'Only the workspace Owner can delete it.' };
  }
  await getDb().execute({
    sql: 'DELETE FROM workspaces WHERE id = ?',
    args: [workspaceId],
  });
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Phase C — members + invites.
// ---------------------------------------------------------------------------

export interface WorkspaceMember {
  userId: string;
  name: string;
  email: string;
  role: Role;
  joinedAt: string;
}

export async function listMembers(
  workspaceId: string,
  actorUserId: string
): Promise<WorkspaceMember[] | { error: string }> {
  if (!(await getWorkspaceMembership(actorUserId, workspaceId))) {
    return { error: 'Workspace not found.' };
  }
  const r = await getDb().execute({
    sql: `SELECT m.user_id, m.role, m.joined_at, u.name, u.email
            FROM workspace_members m
            JOIN users u ON u.id = m.user_id
           WHERE m.workspace_id = ?
           ORDER BY m.joined_at ASC`,
    args: [workspaceId],
  });
  return r.rows.map((row) => ({
    userId: row.user_id as string,
    name: row.name as string,
    email: row.email as string,
    role: row.role as Role,
    joinedAt: row.joined_at as string,
  }));
}

export interface InviteRecord {
  token: string;
  workspaceId: string;
  workspaceName: string;
  invitedRole: Role;
  createdBy: string;
  inviterName: string;
  createdAt: string;
  expiresAt: string;
  consumedAt: string | null;
  consumedBy: string | null;
}

const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export async function createInvite(
  workspaceId: string,
  actorUserId: string,
  invitedRole: Role = 'member'
): Promise<{ ok: true; invite: InviteRecord } | { ok: false; error: string }> {
  if (invitedRole !== 'admin' && invitedRole !== 'member') {
    return { ok: false, error: 'Invited role must be admin or member.' };
  }
  const actorRole = (await getWorkspaceMembership(actorUserId, workspaceId))?.role;
  if (!actorRole) return { ok: false, error: 'Workspace not found.' };
  if (actorRole !== 'owner' && actorRole !== 'admin') {
    return { ok: false, error: 'Only Owners or Admins can invite members.' };
  }
  const wsRow = await getDb().execute({
    sql: 'SELECT name FROM workspaces WHERE id = ?',
    args: [workspaceId],
  });
  const workspaceName = wsRow.rows[0]?.name as string | undefined;
  if (!workspaceName) return { ok: false, error: 'Workspace not found.' };

  const token = crypto.randomBytes(32).toString('base64url');
  const now = new Date();
  const expiresAt = new Date(now.getTime() + INVITE_TTL_MS);
  await getDb().execute({
    sql: `INSERT INTO invites
          (token, workspace_id, invited_role, created_by, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
    args: [token, workspaceId, invitedRole, actorUserId, now.toISOString(), expiresAt.toISOString()],
  });
  const inviter = await findUserById(actorUserId);
  return {
    ok: true,
    invite: {
      token,
      workspaceId,
      workspaceName,
      invitedRole,
      createdBy: actorUserId,
      inviterName: inviter?.name ?? '',
      createdAt: now.toISOString(),
      expiresAt: expiresAt.toISOString(),
      consumedAt: null,
      consumedBy: null,
    },
  };
}

export interface InvitePreview {
  token: string;
  workspaceName: string;
  invitedRole: Role;
  inviterName: string;
  expiresAt: string;
  status: 'active' | 'expired' | 'consumed';
}

export async function getInvitePreview(token: string): Promise<InvitePreview | { error: string }> {
  const r = await getDb().execute({
    sql: `SELECT i.token, i.workspace_id, i.invited_role, i.created_by, i.expires_at,
               i.consumed_at, w.name AS workspace_name, u.name AS inviter_name
          FROM invites i
          JOIN workspaces w ON w.id = i.workspace_id
          JOIN users u ON u.id = i.created_by
         WHERE i.token = ?`,
    args: [token],
  });
  const row = r.rows[0];
  if (!row) return { error: 'Invite not found.' };
  const status: InvitePreview['status'] = row.consumed_at
    ? 'consumed'
    : new Date(row.expires_at as string).getTime() <= Date.now()
    ? 'expired'
    : 'active';
  return {
    token: row.token as string,
    workspaceName: row.workspace_name as string,
    invitedRole: row.invited_role as Role,
    inviterName: row.inviter_name as string,
    expiresAt: row.expires_at as string,
    status,
  };
}

export async function redeemInvite(
  token: string,
  redeemerUserId: string
): Promise<
  | { ok: true; workspaceId: string; role: Role }
  | { ok: false; status: number; error: string }
> {
  const r = await getDb().execute({
    sql: 'SELECT workspace_id, invited_role, expires_at, consumed_at FROM invites WHERE token = ?',
    args: [token],
  });
  const row = r.rows[0];
  if (!row) return { ok: false, status: 404, error: 'Invite not found.' };
  if (row.consumed_at) {
    return { ok: false, status: 410, error: 'Invite already used.' };
  }
  if (new Date(row.expires_at as string).getTime() <= Date.now()) {
    return { ok: false, status: 410, error: 'Invite has expired.' };
  }
  const existing = await getWorkspaceMembership(redeemerUserId, row.workspace_id as string);
  if (existing) {
    return { ok: false, status: 409, error: 'You are already a member of that workspace.' };
  }
  const now = new Date().toISOString();
  await getDb().batch([
    { sql: `INSERT INTO workspace_members (workspace_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)`,
      args: [row.workspace_id, redeemerUserId, row.invited_role, now] },
    { sql: `UPDATE invites SET consumed_at = ?, consumed_by = ? WHERE token = ?`,
      args: [now, redeemerUserId, token] },
  ], 'write');
  return { ok: true, workspaceId: row.workspace_id as string, role: row.invited_role as Role };
}

export async function changeMemberRole(
  workspaceId: string,
  targetUserId: string,
  newRole: Role,
  actorUserId: string
): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
  if (newRole !== 'owner' && newRole !== 'admin' && newRole !== 'member') {
    return { ok: false, status: 400, error: 'Invalid role.' };
  }
  const actorRole = (await getWorkspaceMembership(actorUserId, workspaceId))?.role;
  if (actorRole !== 'owner') {
    return { ok: false, status: 403, error: 'Only Owners can change member roles.' };
  }
  const target = await getWorkspaceMembership(targetUserId, workspaceId);
  if (!target) return { ok: false, status: 404, error: 'Member not found.' };

  if (target.role === 'owner' && newRole !== 'owner') {
    const otherOwners = await getDb().execute({
      sql: `SELECT COUNT(*) AS n FROM workspace_members
             WHERE workspace_id = ? AND role = 'owner' AND user_id != ?`,
      args: [workspaceId, targetUserId],
    });
    const n = Number(otherOwners.rows[0]?.n ?? 0);
    if (n === 0) {
      return {
        ok: false,
        status: 400,
        error: 'Cannot demote the last Owner. Promote someone else first.',
      };
    }
  }
  await getDb().execute({
    sql: 'UPDATE workspace_members SET role = ? WHERE workspace_id = ? AND user_id = ?',
    args: [newRole, workspaceId, targetUserId],
  });
  return { ok: true };
}

export async function removeMember(
  workspaceId: string,
  targetUserId: string,
  actorUserId: string
): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
  const actorRole = (await getWorkspaceMembership(actorUserId, workspaceId))?.role;
  if (!actorRole) return { ok: false, status: 404, error: 'Workspace not found.' };
  if (actorRole !== 'owner' && actorRole !== 'admin') {
    return { ok: false, status: 403, error: 'Only Owners or Admins can remove members.' };
  }
  const target = await getWorkspaceMembership(targetUserId, workspaceId);
  if (!target) return { ok: false, status: 404, error: 'Member not found.' };

  if (target.role === 'owner') {
    const otherOwners = await getDb().execute({
      sql: `SELECT COUNT(*) AS n FROM workspace_members
             WHERE workspace_id = ? AND role = 'owner' AND user_id != ?`,
      args: [workspaceId, targetUserId],
    });
    const n = Number(otherOwners.rows[0]?.n ?? 0);
    if (n === 0) {
      return {
        ok: false,
        status: 400,
        error: 'Cannot remove the last Owner. Transfer ownership first.',
      };
    }
    if (actorRole !== 'owner' && target.role === 'owner') {
      return {
        ok: false,
        status: 403,
        error: 'Only Owners can remove another Owner.',
      };
    }
  }
  await getDb().execute({
    sql: 'DELETE FROM workspace_members WHERE workspace_id = ? AND user_id = ?',
    args: [workspaceId, targetUserId],
  });
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Phase D — avatar, audit log, API tokens.
//
// Avatars are now stored in Vercel Blob (or local disk in non-serverless
// deployments). We keep the storage backend pluggable via
// `server/blob.ts` so tests can inject a no-op.
// ---------------------------------------------------------------------------

function parseDataUrl(input: string): { mimeType: string; base64: string } | null {
  const match = input.match(/^data:([^;]+);base64,(.+)$/);
  if (!match) return null;
  return { mimeType: match[1].toLowerCase(), base64: match[2] };
}

function mimeToExt(mime: string): string | null {
  switch (mime) {
    case 'image/png':
      return 'png';
    case 'image/jpeg':
    case 'image/jpg':
      return 'jpg';
    case 'image/webp':
      return 'webp';
    case 'image/gif':
      return 'gif';
    default:
      return null;
  }
}

export const AVATAR_MAX_BYTES = 2 * 1024 * 1024;

export interface AvatarUploadResult {
  ok: true;
  url: string;
}
export interface AvatarUploadError {
  ok: false;
  error: string;
}

export async function setOwnAvatar(
  userId: string,
  dataUrl: string,
  storage: AvatarStorage = getAvatarStorage()
): Promise<AvatarUploadResult | AvatarUploadError> {
  const parsed = parseDataUrl(dataUrl);
  if (!parsed) return { ok: false, error: 'Avatar must be a data: URL.' };
  const ext = mimeToExt(parsed.mimeType);
  if (!ext) {
    return { ok: false, error: 'Avatar must be PNG, JPEG, WebP, or GIF.' };
  }
  const bytes = Buffer.from(parsed.base64, 'base64');
  if (bytes.length === 0) return { ok: false, error: 'Avatar data is empty.' };
  if (bytes.length > AVATAR_MAX_BYTES) {
    return {
      ok: false,
      error: `Avatar exceeds ${Math.round(AVATAR_MAX_BYTES / 1024 / 1024)} MB limit.`,
    };
  }
  const result = await storage.put(userId, ext, bytes);
  await getDb().execute({
    sql: 'UPDATE users SET avatar_pathname = ?, avatar_url = ? WHERE id = ?',
    args: [result.pathname, storage.isRemote() ? result.url : null, userId],
  });
  return { ok: true, url: result.url };
}

export async function removeOwnAvatar(
  userId: string,
  storage: AvatarStorage = getAvatarStorage()
): Promise<void> {
  const r = await getDb().execute({
    sql: 'SELECT avatar_pathname FROM users WHERE id = ?',
    args: [userId],
  });
  const pathname = r.rows[0]?.avatar_pathname as string | null | undefined;
  if (!pathname) return;
  await storage.delete(pathname);
  await getDb().execute({
    sql: 'UPDATE users SET avatar_pathname = NULL, avatar_url = NULL WHERE id = ?',
    args: [userId],
  });
}

export async function getUserAvatarRecord(
  userId: string
): Promise<{ pathname: string; url: string } | null> {
  const r = await getDb().execute({
    sql: 'SELECT avatar_pathname, avatar_url FROM users WHERE id = ?',
    args: [userId],
  });
  const row = r.rows[0];
  if (!row?.avatar_pathname) return null;
  // Remote-storage avatars have a stored public URL we can use directly;
  // local-storage avatars are served by the /api/auth/avatar/:userId
  // route which streams the bytes from disk.
  const url = (row.avatar_url as string | null) ?? `/api/auth/avatar/${userId}`;
  return { pathname: row.avatar_pathname as string, url };
}

export function resolveAvatarLocalPath(pathname: string): string | null {
  return getAvatarStorage().resolveLocalPath?.(pathname) ?? null;
}

// ---------------------------------------------------------------------------
// Audit log
// ---------------------------------------------------------------------------

export interface AuditEvent {
  id: string;
  workspaceId: string | null;
  actorUserId: string | null;
  action: string;
  targetType: string;
  targetId: string;
  detail: Record<string, unknown>;
  ip: string;
  createdAt: string;
}

export async function recordAudit(input: {
  workspaceId?: string | null;
  actorUserId?: string | null;
  action: string;
  targetType?: string;
  targetId?: string;
  detail?: Record<string, unknown>;
  ip?: string;
}): Promise<void> {
  await getDb().execute({
    sql: `INSERT INTO audit_log
          (id, workspace_id, actor_user_id, action, target_type, target_id, detail_json, ip, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    args: [
      `aud_${crypto.randomUUID().slice(0, 12)}`,
      input.workspaceId ?? null,
      input.actorUserId ?? null,
      input.action,
      input.targetType ?? '',
      input.targetId ?? '',
      JSON.stringify(input.detail ?? {}),
      input.ip ?? '',
      new Date().toISOString(),
    ],
  });
}

export async function listAuditLog(
  workspaceId: string,
  actorUserId: string,
  opts: { limit?: number; offset?: number } = {}
): Promise<{ events: AuditEvent[]; total: number } | { error: string }> {
  const role = (await getWorkspaceMembership(actorUserId, workspaceId))?.role;
  if (!role) return { error: 'Workspace not found.' };
  if (role !== 'owner' && role !== 'admin') {
    return { error: 'Only Owners or Admins can view the audit log.' };
  }
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
  const offset = Math.max(opts.offset ?? 0, 0);
  const db = getDb();
  const rowsResult = await db.execute({
    sql: `SELECT id, workspace_id, actor_user_id, action, target_type, target_id,
                 detail_json, ip, created_at
            FROM audit_log
           WHERE workspace_id = ?
           ORDER BY created_at DESC
           LIMIT ? OFFSET ?`,
    args: [workspaceId, limit, offset],
  });
  const totalResult = await db.execute({
    sql: 'SELECT COUNT(*) AS n FROM audit_log WHERE workspace_id = ?',
    args: [workspaceId],
  });
  return {
    events: rowsResult.rows.map((row) => ({
      id: row.id as string,
      workspaceId: (row.workspace_id as string | null) ?? null,
      actorUserId: (row.actor_user_id as string | null) ?? null,
      action: row.action as string,
      targetType: row.target_type as string,
      targetId: row.target_id as string,
      detail: JSON.parse((row.detail_json as string) || '{}') as Record<string, unknown>,
      ip: row.ip as string,
      createdAt: row.created_at as string,
    })),
    total: Number(totalResult.rows[0]?.n ?? 0),
  };
}

// ---------------------------------------------------------------------------
// API tokens
// ---------------------------------------------------------------------------

const API_TOKEN_PREFIX = 'brfline_tk_';
const API_TOKEN_SCOPES = ['read', 'write', 'dispatch'] as const;
export type ApiTokenScope = (typeof API_TOKEN_SCOPES)[number];

export interface ApiTokenRecord {
  id: string;
  workspaceId: string;
  createdBy: string;
  label: string;
  scopes: ApiTokenScope[];
  lastFour: string;
  expiresAt: string | null;
  lastUsedAt: string | null;
  createdAt: string;
}

export interface CreatedApiToken extends ApiTokenRecord {
  token: string;
}

function hashToken(token: string): string {
  return crypto.createHmac('sha256', SESSION_SECRET).update(token).digest('hex');
}

function rowToApiToken(row: Record<string, unknown>): ApiTokenRecord {
  return {
    id: row.id as string,
    workspaceId: row.workspace_id as string,
    createdBy: row.created_by as string,
    label: row.label as string,
    scopes: ((row.scopes as string) || '').split(',').filter(Boolean) as ApiTokenScope[],
    lastFour: row.last_four as string,
    expiresAt: (row.expires_at as string | null) ?? null,
    lastUsedAt: (row.last_used_at as string | null) ?? null,
    createdAt: row.created_at as string,
  };
}

export async function createApiToken(
  workspaceId: string,
  actorUserId: string,
  input: { label: string; scopes?: ApiTokenScope[]; expiresAt?: string | null }
): Promise<CreatedApiToken | { error: string }> {
  const label = input.label.trim();
  if (label.length < 1 || label.length > 80) {
    return { error: 'Label must be 1–80 characters.' };
  }
  const role = (await getWorkspaceMembership(actorUserId, workspaceId))?.role;
  if (!role) return { error: 'Workspace not found.' };
  if (role !== 'owner' && role !== 'admin') {
    return { error: 'Only Owners or Admins can create API tokens.' };
  }
  const requested: ApiTokenScope[] =
    input.scopes && input.scopes.length > 0
      ? input.scopes
      : (['read', 'write', 'dispatch'] as ApiTokenScope[]);
  const invalid = requested.filter((s) => !(API_TOKEN_SCOPES as readonly string[]).includes(s));
  if (invalid.length > 0) {
    return { error: `Invalid scope(s): ${invalid.join(', ')}` };
  }
  if (input.expiresAt && Number.isNaN(Date.parse(input.expiresAt))) {
    return { error: 'expiresAt must be an ISO timestamp.' };
  }
  const random = crypto.randomBytes(32).toString('base64url');
  const token = `${API_TOKEN_PREFIX}${random}`;
  const tokenHash = hashToken(token);
  const id = `atk_${crypto.randomUUID().slice(0, 12)}`;
  const now = new Date().toISOString();
  await getDb().execute({
    sql: `INSERT INTO api_tokens
          (id, workspace_id, created_by, label, scopes, token_hash, last_four, expires_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    args: [id, workspaceId, actorUserId, label, requested.join(','), tokenHash, token.slice(-4), input.expiresAt ?? null, now],
  });
  return {
    ...rowToApiToken({
      id,
      workspace_id: workspaceId,
      created_by: actorUserId,
      label,
      scopes: requested.join(','),
      last_four: token.slice(-4),
      expires_at: input.expiresAt ?? null,
      last_used_at: null,
      created_at: now,
    }),
    token,
  };
}

export async function listApiTokens(
  workspaceId: string,
  actorUserId: string
): Promise<ApiTokenRecord[] | { error: string }> {
  const role = (await getWorkspaceMembership(actorUserId, workspaceId))?.role;
  if (!role) return { error: 'Workspace not found.' };
  if (role !== 'owner' && role !== 'admin') {
    return { error: 'Only Owners or Admins can list API tokens.' };
  }
  const r = await getDb().execute({
    sql: 'SELECT * FROM api_tokens WHERE workspace_id = ? ORDER BY created_at DESC',
    args: [workspaceId],
  });
  return r.rows.map(rowToApiToken);
}

export async function revokeApiToken(
  workspaceId: string,
  tokenId: string,
  actorUserId: string
): Promise<{ ok: true } | { ok: false; error: string }> {
  const role = (await getWorkspaceMembership(actorUserId, workspaceId))?.role;
  if (!role) return { ok: false, error: 'Workspace not found.' };
  if (role !== 'owner' && role !== 'admin') {
    return { ok: false, error: 'Only Owners or Admins can revoke API tokens.' };
  }
  const r = await getDb().execute({
    sql: 'DELETE FROM api_tokens WHERE id = ? AND workspace_id = ?',
    args: [tokenId, workspaceId],
  });
  if ((r.rowsAffected ?? 0) === 0) return { ok: false, error: 'Token not found.' };
  return { ok: true };
}

export async function verifyApiToken(
  token: string
): Promise<{ tokenId: string; workspaceId: string; userId: string; scopes: ApiTokenScope[] } | null> {
  if (!token.startsWith(API_TOKEN_PREFIX)) return null;
  const tokenHash = hashToken(token);
  const r = await getDb().execute({
    sql: `SELECT id, workspace_id, created_by, scopes, expires_at
            FROM api_tokens WHERE token_hash = ?`,
    args: [tokenHash],
  });
  const row = r.rows[0];
  if (!row) return null;
  if (row.expires_at && new Date(row.expires_at as string).getTime() <= Date.now()) return null;
  try {
    await getDb().execute({
      sql: 'UPDATE api_tokens SET last_used_at = ? WHERE id = ?',
      args: [new Date().toISOString(), row.id as string],
    });
  } catch {
    // ignore
  }
  return {
    tokenId: row.id as string,
    workspaceId: row.workspace_id as string,
    userId: row.created_by as string,
    scopes: ((row.scopes as string) || '').split(',').filter(Boolean) as ApiTokenScope[],
  };
}
