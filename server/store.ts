import crypto from 'node:crypto';
import { getDb, type Role } from './db.ts';

// Re-export so callers can keep importing from './store.ts'.
export type { Role };

// ---------------------------------------------------------------------------
// Types — the public shape of records returned by the store layer.
// ActionItem + DeliveryLog remain unchanged; the only structural change is
// that workspace-scoped records carry `workspaceId` instead of `userId`.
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
  // Convenience field: the name of the user's default (first-joined)
  // workspace. Phase B introduces a real workspace switcher; for now the
  // frontend renders this directly in the workspace header.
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
// HMAC secret comes from SESSION_SECRET or a per-process random value so
// sessions don't survive restarts unless the deployer opts in.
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
// Row -> domain mappers. Centralized here so SQL stays decoupled from the
// shapes we expose to the rest of the app.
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

export function toPublicUser(user: StoredUser): PublicUser {
  const defaultWorkspace = getDb()
    .prepare(
      `SELECT w.name FROM workspaces w
         JOIN workspace_members m ON m.workspace_id = w.id
        WHERE m.user_id = ?
        ORDER BY m.joined_at ASC
        LIMIT 1`
    )
    .get(user.id) as { name: string } | undefined;
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    workspaceName: defaultWorkspace?.name ?? '',
    createdAt: user.createdAt,
  };
}

export function findUserByEmail(email: string): StoredUser | undefined {
  const normalized = email.trim().toLowerCase();
  const row = getDb()
    .prepare('SELECT * FROM users WHERE email = ?')
    .get(normalized) as Record<string, unknown> | undefined;
  return row ? rowToUser(row) : undefined;
}

export function findUserById(id: string): StoredUser | undefined {
  const row = getDb().prepare('SELECT * FROM users WHERE id = ?').get(id) as
    | Record<string, unknown>
    | undefined;
  return row ? rowToUser(row) : undefined;
}

// ---------------------------------------------------------------------------
// Workspace + membership helpers
// ---------------------------------------------------------------------------

export function listWorkspacesForUser(userId: string): WorkspaceMembership[] {
  const rows = getDb()
    .prepare(
      `SELECT w.id, w.name, m.role, m.joined_at
         FROM workspaces w
         JOIN workspace_members m ON m.workspace_id = w.id
        WHERE m.user_id = ?
        ORDER BY m.joined_at ASC`
    )
    .all(userId) as Array<Record<string, unknown>>;
  return rows.map((row) => ({
    id: row.id as string,
    name: row.name as string,
    role: row.role as Role,
    joinedAt: row.joined_at as string,
  }));
}

export function getWorkspaceMembership(
  userId: string,
  workspaceId: string
): { role: Role } | undefined {
  const row = getDb()
    .prepare(
      'SELECT role FROM workspace_members WHERE workspace_id = ? AND user_id = ?'
    )
    .get(workspaceId, userId) as { role: Role } | undefined;
  return row ? { role: row.role } : undefined;
}

export function getUserDefaultWorkspaceId(userId: string): string | undefined {
  const row = getDb()
    .prepare(
      `SELECT workspace_id FROM workspace_members
        WHERE user_id = ?
        ORDER BY joined_at ASC
        LIMIT 1`
    )
    .get(userId) as { workspace_id: string } | undefined;
  return row?.workspace_id;
}

// ---------------------------------------------------------------------------
// User signup — atomic transaction that creates the user, their default
// workspace, the membership row, and seeds the workspace with 3 sample
// attendees + a demo meeting so the new account is immediately usable.
// ---------------------------------------------------------------------------

export function createUser(input: {
  name: string;
  email: string;
  workspaceName: string;
  password: string;
}): PublicUser {
  const db = getDb();
  const now = new Date().toISOString();
  const normalizedEmail = input.email.trim().toLowerCase();
  const userId = `usr_${crypto.randomUUID().slice(0, 12)}`;
  const workspaceId = `wrk_${crypto.randomUUID().slice(0, 10)}`;
  const passwordHash = hashPassword(input.password);
  const userHandle = `@${input.name.toLowerCase().replace(/[^a-z0-9]+/g, '.')}`;

  const insertEverything = db.transaction(() => {
    db.prepare(
      `INSERT INTO users (id, email, name, password_hash, created_at)
       VALUES (?, ?, ?, ?, ?)`
    ).run(userId, normalizedEmail, input.name.trim(), passwordHash, now);

    db.prepare(
      `INSERT INTO workspaces (id, name, created_at) VALUES (?, ?, ?)`
    ).run(workspaceId, input.workspaceName.trim(), now);

    db.prepare(
      `INSERT INTO workspace_members (workspace_id, user_id, role, joined_at)
       VALUES (?, ?, 'owner', ?)`
    ).run(workspaceId, userId, now);

    // Seed initial team contacts so the workspace is immediately usable.
    const insertAttendee = db.prepare(
      `INSERT INTO attendees (id, workspace_id, name, email, slack_handle, role, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    );
    insertAttendee.run(
      `att_${crypto.randomUUID().slice(0, 10)}`,
      workspaceId,
      input.name.trim(),
      normalizedEmail,
      userHandle,
      'Workspace Owner',
      now
    );
    insertAttendee.run(
      `att_${crypto.randomUUID().slice(0, 10)}`,
      workspaceId,
      'Maya Lin',
      'maya.lin@example.com',
      '@maya.lin',
      'Product Lead',
      now
    );
    insertAttendee.run(
      `att_${crypto.randomUUID().slice(0, 10)}`,
      workspaceId,
      'David Park',
      'david.park@example.com',
      '@david.park',
      'Engineering Manager',
      now
    );
    insertAttendee.run(
      `att_${crypto.randomUUID().slice(0, 10)}`,
      workspaceId,
      'Elena Rostova',
      'elena.rostova@example.com',
      '@elena.r',
      'Operations Director',
      now
    );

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
    db.prepare(
      `INSERT INTO meetings
        (id, workspace_id, title, meeting_date, raw_notes, summary, parser_mode, status, action_items_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'rules', 'draft', ?, ?, ?)`
    ).run(
      `mtg_${crypto.randomUUID().slice(0, 10)}`,
      workspaceId,
      'Q1 Launch Readiness Sync',
      now.slice(0, 10),
      `Attendees: Maya Lin, David Park, Elena Rostova\n\n- [ ] @Maya Lin finalize onboarding copy and pricing tiers by Friday (high priority)\n- [ ] @David Park deploy staging webhook queue and verify retry limits by Dec 12\n- Elena Rostova will send the SOC2 vendor checklist to legal before next Tuesday\n- Decision: Keep self-serve trial at 14 days for initial rollout.`,
      'Aligned on 14-day self-serve trial rollout and assigned launch copy, staging webhook verification, and legal compliance follow-ups.',
      JSON.stringify(seedItems),
      now,
      now
    );
  });

  insertEverything();

  const created = findUserById(userId);
  if (!created) throw new Error('User creation did not persist');
  return toPublicUser(created);
}

// ---------------------------------------------------------------------------
// Workspace-scoped CRUD — all scoped by workspaceId, not userId.
// ---------------------------------------------------------------------------

export function listAttendees(workspaceId: string): Attendee[] {
  const rows = getDb()
    .prepare(
      'SELECT * FROM attendees WHERE workspace_id = ? ORDER BY created_at DESC'
    )
    .all(workspaceId) as Array<Record<string, unknown>>;
  return rows.map(rowToAttendee);
}

export function addAttendee(
  workspaceId: string,
  input: { name: string; email: string; slackHandle: string; role: string }
): Attendee {
  const id = `att_${crypto.randomUUID().slice(0, 10)}`;
  const now = new Date().toISOString();
  getDb()
    .prepare(
      `INSERT INTO attendees (id, workspace_id, name, email, slack_handle, role, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      id,
      workspaceId,
      input.name.trim(),
      input.email.trim().toLowerCase(),
      input.slackHandle.trim(),
      input.role.trim() || 'Team Member',
      now
    );
  return {
    id,
    workspaceId,
    name: input.name.trim(),
    email: input.email.trim().toLowerCase(),
    slackHandle: input.slackHandle.trim(),
    role: input.role.trim() || 'Team Member',
    createdAt: now,
  };
}

export function removeAttendee(workspaceId: string, attendeeId: string): boolean {
  const info = getDb()
    .prepare('DELETE FROM attendees WHERE id = ? AND workspace_id = ?')
    .run(attendeeId, workspaceId);
  return info.changes > 0;
}

export function listMeetings(workspaceId: string): MeetingFollowUp[] {
  const rows = getDb()
    .prepare(
      'SELECT * FROM meetings WHERE workspace_id = ? ORDER BY updated_at DESC'
    )
    .all(workspaceId) as Array<Record<string, unknown>>;
  return rows.map(rowToMeeting);
}

export function getMeeting(
  workspaceId: string,
  meetingId: string
): MeetingFollowUp | undefined {
  const row = getDb()
    .prepare('SELECT * FROM meetings WHERE id = ? AND workspace_id = ?')
    .get(meetingId, workspaceId) as Record<string, unknown> | undefined;
  return row ? rowToMeeting(row) : undefined;
}

export function saveMeeting(
  workspaceId: string,
  input: Omit<MeetingFollowUp, 'id' | 'workspaceId' | 'createdAt' | 'updatedAt'> & {
    id?: string;
  }
): MeetingFollowUp {
  const db = getDb();
  const now = new Date().toISOString();
  const actionItemsJson = JSON.stringify(input.actionItems ?? []);

  if (input.id) {
    const info = db
      .prepare(
        `UPDATE meetings
            SET title = ?, meeting_date = ?, raw_notes = ?, summary = ?,
                parser_mode = ?, action_items_json = ?, status = ?, updated_at = ?
          WHERE id = ? AND workspace_id = ?`
      )
      .run(
        (input.title || 'Untitled Meeting').trim(),
        input.meetingDate,
        input.rawNotes,
        input.summary,
        input.parserMode,
        actionItemsJson,
        input.status,
        now,
        input.id,
        workspaceId
      );
    if (info.changes > 0) {
      const updated = getMeeting(workspaceId, input.id);
      if (updated) return updated;
    }
  }

  const id = `mtg_${crypto.randomUUID().slice(0, 10)}`;
  db.prepare(
    `INSERT INTO meetings
      (id, workspace_id, title, meeting_date, raw_notes, summary, parser_mode, status, action_items_json, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    workspaceId,
    (input.title || 'Untitled Meeting').trim(),
    input.meetingDate || now.slice(0, 10),
    input.rawNotes,
    input.summary,
    input.parserMode,
    input.status || 'draft',
    actionItemsJson,
    now,
    now
  );

  const created = getMeeting(workspaceId, id);
  if (!created) throw new Error('Meeting creation did not persist');
  return created;
}

export function deleteMeeting(workspaceId: string, meetingId: string): boolean {
  const info = getDb()
    .prepare('DELETE FROM meetings WHERE id = ? AND workspace_id = ?')
    .run(meetingId, workspaceId);
  return info.changes > 0;
}

export function listSlackChannels(workspaceId: string): SlackChannel[] {
  const rows = getDb()
    .prepare(
      'SELECT * FROM slack_channels WHERE workspace_id = ? ORDER BY created_at DESC'
    )
    .all(workspaceId) as Array<Record<string, unknown>>;
  return rows.map(rowToSlackChannel);
}

export function addSlackChannel(
  workspaceId: string,
  input: { label: string; channelName: string; webhookUrl: string }
): SlackChannel {
  const id = `slk_${crypto.randomUUID().slice(0, 10)}`;
  const now = new Date().toISOString();
  getDb()
    .prepare(
      `INSERT INTO slack_channels (id, workspace_id, label, channel_name, webhook_url, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    .run(
      id,
      workspaceId,
      input.label.trim(),
      input.channelName.trim(),
      input.webhookUrl.trim(),
      now
    );
  return {
    id,
    workspaceId,
    label: input.label.trim(),
    channelName: input.channelName.trim(),
    webhookUrl: input.webhookUrl.trim(),
    createdAt: now,
  };
}

export function removeSlackChannel(
  workspaceId: string,
  channelId: string
): boolean {
  const info = getDb()
    .prepare('DELETE FROM slack_channels WHERE id = ? AND workspace_id = ?')
    .run(channelId, workspaceId);
  return info.changes > 0;
}

export function listDeliveryLogs(workspaceId: string): DeliveryLog[] {
  const rows = getDb()
    .prepare(
      'SELECT * FROM delivery_logs WHERE workspace_id = ? ORDER BY created_at DESC'
    )
    .all(workspaceId) as Array<Record<string, unknown>>;
  return rows.map(rowToDeliveryLog);
}

export function addDeliveryLog(
  workspaceId: string,
  input: Omit<DeliveryLog, 'id' | 'workspaceId' | 'createdAt'>
): DeliveryLog {
  const id = `dlv_${crypto.randomUUID().slice(0, 10)}`;
  const now = new Date().toISOString();
  getDb()
    .prepare(
      `INSERT INTO delivery_logs
        (id, workspace_id, meeting_id, meeting_title, channel, target, recipient_count, item_count, status, detail, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      id,
      workspaceId,
      input.meetingId,
      input.meetingTitle,
      input.channel,
      input.target,
      input.recipientCount,
      input.itemCount,
      input.status,
      input.detail,
      now
    );
  return {
    id,
    workspaceId,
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
// Profile + workspace management (Phase B).
// All mutating operations are atomic — a failed step rolls back the whole
// transaction so we never leave half-changed users or orphaned memberships.
// ---------------------------------------------------------------------------

export interface UpdateOwnProfileInput {
  name?: string;
  email?: string;
  currentPassword?: string;
}

/** Update own name and/or email. Email change requires the current password. */
export function updateOwnProfile(
  userId: string,
  input: UpdateOwnProfileInput
): { ok: true; user: PublicUser } | { ok: false; error: string } {
  const db = getDb();
  const current = findUserById(userId);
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
    const collision = findUserByEmail(nextEmail);
    if (collision && collision.id !== userId) {
      return { ok: false, error: 'That email is already in use.' };
    }
  }

  db.prepare('UPDATE users SET name = ?, email = ? WHERE id = ?').run(nextName, nextEmail, userId);
  const updated = findUserById(userId);
  if (!updated) return { ok: false, error: 'Update did not persist.' };
  return { ok: true, user: toPublicUser(updated) };
}

export function changeOwnPassword(
  userId: string,
  currentPassword: string,
  newPassword: string
): { ok: true } | { ok: false; error: string } {
  const user = findUserById(userId);
  if (!user) return { ok: false, error: 'Account not found.' };
  if (!verifyPassword(currentPassword, user.passwordHash)) {
    return { ok: false, error: 'Current password is incorrect.' };
  }
  if (newPassword.length < 6 || newPassword.length > 128) {
    return { ok: false, error: 'New password must be at least 6 characters.' };
  }
  const next = hashPassword(newPassword);
  getDb().prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(next, userId);
  return { ok: true };
}

/**
 * Delete the user account. Cascades as follows:
 *  - For each workspace where the user is the SOLE owner, drop the workspace
 *    (which cascades attendees / meetings / channels / logs).
 *  - For each workspace where other owners / admins / members remain, drop
 *    only this user's membership row.
 *  - The users row is removed last.
 */
export function deleteOwnAccount(userId: string): { ok: true; deletedWorkspaces: string[] } {
  const db = getDb();
  const deletedWorkspaces: string[] = [];

  const tx = db.transaction(() => {
    const memberships = db
      .prepare(
        `SELECT workspace_id, role FROM workspace_members WHERE user_id = ?`
      )
      .all(userId) as Array<{ workspace_id: string; role: Role }>;

    for (const m of memberships) {
      if (m.role === 'owner') {
        const otherOwners = db
          .prepare(
            `SELECT COUNT(*) AS n FROM workspace_members
              WHERE workspace_id = ? AND role = 'owner' AND user_id != ?`
          )
          .get(m.workspace_id, userId) as { n: number };
        if (otherOwners.n === 0) {
          // Last owner: delete the workspace; ON DELETE CASCADE drops attendees
          // / meetings / slack channels / delivery logs / audit_log entries.
          db.prepare('DELETE FROM workspaces WHERE id = ?').run(m.workspace_id);
          deletedWorkspaces.push(m.workspace_id);
          continue;
        }
      }
      // Not the last owner (or not an owner at all): just remove this member.
      db.prepare(
        'DELETE FROM workspace_members WHERE workspace_id = ? AND user_id = ?'
      ).run(m.workspace_id, userId);
    }

    db.prepare('DELETE FROM users WHERE id = ?').run(userId);
  });
  tx();
  return { ok: true, deletedWorkspaces };
}

/**
 * Create a new workspace and add the caller as its sole Owner.
 * Membership is created alongside the workspace so the caller can immediately
 * use it. Returns the new workspace's id, name, and role.
 */
export function createWorkspace(
  userId: string,
  workspaceName: string
): WorkspaceMembership | { error: string } {
  const trimmed = workspaceName.trim();
  if (trimmed.length < 1 || trimmed.length > 80) {
    return { error: 'Workspace name must be 1–80 characters.' };
  }
  const db = getDb();
  const workspaceId = `wrk_${crypto.randomUUID().slice(0, 10)}`;
  const now = new Date().toISOString();
  const tx = db.transaction(() => {
    db.prepare('INSERT INTO workspaces (id, name, created_at) VALUES (?, ?, ?)').run(
      workspaceId,
      trimmed,
      now
    );
    db.prepare(
      `INSERT INTO workspace_members (workspace_id, user_id, role, joined_at)
       VALUES (?, ?, 'owner', ?)`
    ).run(workspaceId, userId, now);
  });
  tx();
  return { id: workspaceId, name: trimmed, role: 'owner', joinedAt: now };
}

/** Rename a workspace. Owner or Admin only. */
export function renameWorkspace(
  workspaceId: string,
  actorUserId: string,
  newName: string
): { ok: true; name: string } | { ok: false; error: string } {
  const trimmed = newName.trim();
  if (trimmed.length < 1 || trimmed.length > 80) {
    return { ok: false, error: 'Workspace name must be 1–80 characters.' };
  }
  const role = getWorkspaceMembership(actorUserId, workspaceId)?.role;
  if (!role) return { ok: false, error: 'Workspace not found.' };
  if (role !== 'owner' && role !== 'admin') {
    return { ok: false, error: 'Only Owners or Admins can rename a workspace.' };
  }
  getDb().prepare('UPDATE workspaces SET name = ? WHERE id = ?').run(trimmed, workspaceId);
  return { ok: true, name: trimmed };
}

/**
 * Delete a workspace and all of its scoped data. Owner only.
 * The delete cascades via FK ON DELETE CASCADE on attendees / meetings /
 * slack_channels / delivery_logs / audit_log entries.
 */
export function deleteWorkspace(
  workspaceId: string,
  actorUserId: string
): { ok: true } | { ok: false; error: string } {
  const role = getWorkspaceMembership(actorUserId, workspaceId)?.role;
  if (!role) return { ok: false, error: 'Workspace not found.' };
  if (role !== 'owner') {
    return { ok: false, error: 'Only the workspace Owner can delete it.' };
  }
  getDb().prepare('DELETE FROM workspaces WHERE id = ?').run(workspaceId);
  return { ok: true };
}
