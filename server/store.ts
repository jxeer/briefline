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

/**
 * Find a user by email; if not present, create one with a random
 * (unusable) password and the supplied name + email. The random password
 * means OAuth-only users can't fall back to email/password login until they
 * use the Change Password endpoint to set one.
 */
export function findOrCreateOAuthUser(
  email: string,
  displayName: string
): StoredUser {
  const existing = findUserByEmail(email);
  if (existing) return existing;
  // Workspace name derived from the email domain so each new OAuth signup
  // gets its own first workspace.
  const domain = email.split('@')[1] ?? '';
  const workspaceName = domain
    ? `${domain.split('.')[0]}'s Workspace`
    : `${displayName.split(' ')[0]}'s Workspace`;
  const password = crypto.randomBytes(24).toString('base64url');
  createUser({ name: displayName, email, workspaceName, password });
  const created = findUserByEmail(email);
  if (!created) throw new Error('OAuth user creation did not persist.');
  return created;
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

// ---------------------------------------------------------------------------
// Members + invites (Phase C).
// ---------------------------------------------------------------------------

export interface WorkspaceMember {
  userId: string;
  name: string;
  email: string;
  role: Role;
  joinedAt: string;
}

/** Members of a workspace. The caller must already be a member to view. */
export function listMembers(
  workspaceId: string,
  actorUserId: string
): WorkspaceMember[] | { error: string } {
  if (!getWorkspaceMembership(actorUserId, workspaceId)) {
    return { error: 'Workspace not found.' };
  }
  const rows = getDb()
    .prepare(
      `SELECT m.user_id, m.role, m.joined_at, u.name, u.email
         FROM workspace_members m
         JOIN users u ON u.id = m.user_id
        WHERE m.workspace_id = ?
        ORDER BY m.joined_at ASC`
    )
    .all(workspaceId) as Array<{
      user_id: string;
      name: string;
      email: string;
      role: Role;
      joined_at: string;
    }>;
  return rows.map((row) => ({
    userId: row.user_id,
    name: row.name,
    email: row.email,
    role: row.role,
    joinedAt: row.joined_at,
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

/**
 * Generate a single-use invite token. Owner/Admin only. The new member will
 * join with the given role (default 'member'). 'owner' cannot be invited —
 * new Owners must be promoted from admin/member via PATCH /members/:id.
 */
export function createInvite(
  workspaceId: string,
  actorUserId: string,
  invitedRole: Role = 'member'
): { ok: true; invite: InviteRecord } | { ok: false; error: string } {
  if (invitedRole !== 'admin' && invitedRole !== 'member') {
    return { ok: false, error: 'Invited role must be admin or member.' };
  }
  const actorRole = getWorkspaceMembership(actorUserId, workspaceId)?.role;
  if (!actorRole) return { ok: false, error: 'Workspace not found.' };
  if (actorRole !== 'owner' && actorRole !== 'admin') {
    return { ok: false, error: 'Only Owners or Admins can invite members.' };
  }
  const db = getDb();
  const workspace = db
    .prepare('SELECT name FROM workspaces WHERE id = ?')
    .get(workspaceId) as { name: string } | undefined;
  if (!workspace) return { ok: false, error: 'Workspace not found.' };

  const token = crypto.randomBytes(32).toString('base64url');
  const now = new Date();
  const expiresAt = new Date(now.getTime() + INVITE_TTL_MS);
  db.prepare(
    `INSERT INTO invites
      (token, workspace_id, invited_role, created_by, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(
    token,
    workspaceId,
    invitedRole,
    actorUserId,
    now.toISOString(),
    expiresAt.toISOString()
  );
  const inviter = findUserById(actorUserId);
  return {
    ok: true,
    invite: {
      token,
      workspaceId,
      workspaceName: workspace.name,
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

/** Public preview of an invite (no caller identity required). */
export interface InvitePreview {
  token: string;
  workspaceName: string;
  invitedRole: Role;
  inviterName: string;
  expiresAt: string;
  status: 'active' | 'expired' | 'consumed';
}

export function getInvitePreview(token: string): InvitePreview | { error: string } {
  const row = getDb()
    .prepare(
      `SELECT i.token, i.workspace_id, i.invited_role, i.created_by, i.expires_at,
              i.consumed_at, w.name AS workspace_name, u.name AS inviter_name
         FROM invites i
         JOIN workspaces w ON w.id = i.workspace_id
         JOIN users u ON u.id = i.created_by
        WHERE i.token = ?`
    )
    .get(token) as
    | {
        token: string;
        workspace_id: string;
        invited_role: Role;
        created_by: string;
        expires_at: string;
        consumed_at: string | null;
        workspace_name: string;
        inviter_name: string;
      }
    | undefined;
  if (!row) return { error: 'Invite not found.' };
  const status: InvitePreview['status'] = row.consumed_at
    ? 'consumed'
    : new Date(row.expires_at).getTime() <= Date.now()
    ? 'expired'
    : 'active';
  return {
    token: row.token,
    workspaceName: row.workspace_name,
    invitedRole: row.invited_role,
    inviterName: row.inviter_name,
    expiresAt: row.expires_at,
    status,
  };
}

/**
 * Redeem an invite token. Authed users only — the redeemer becomes a
 * member of the workspace with the invited role. Errors:
 *   - 404: token doesn't exist (or workspace was deleted -> FK cascade)
 *   - 410: token expired or already consumed
 *   - 409: redeemer is already a member of the workspace
 */
export function redeemInvite(
  token: string,
  redeemerUserId: string
):
  | { ok: true; workspaceId: string; role: Role }
  | { ok: false; status: number; error: string } {
  const db = getDb();
  const row = db
    .prepare(
      'SELECT workspace_id, invited_role, expires_at, consumed_at FROM invites WHERE token = ?'
    )
    .get(token) as
    | {
        workspace_id: string;
        invited_role: Role;
        expires_at: string;
        consumed_at: string | null;
      }
    | undefined;
  if (!row) return { ok: false, status: 404, error: 'Invite not found.' };
  if (row.consumed_at) {
    return { ok: false, status: 410, error: 'Invite already used.' };
  }
  if (new Date(row.expires_at).getTime() <= Date.now()) {
    return { ok: false, status: 410, error: 'Invite has expired.' };
  }
  const existing = getWorkspaceMembership(redeemerUserId, row.workspace_id);
  if (existing) {
    return { ok: false, status: 409, error: 'You are already a member of that workspace.' };
  }
  const now = new Date().toISOString();
  const tx = db.transaction(() => {
    db.prepare(
      `INSERT INTO workspace_members (workspace_id, user_id, role, joined_at)
       VALUES (?, ?, ?, ?)`
    ).run(row.workspace_id, redeemerUserId, row.invited_role, now);
    db.prepare(
      `UPDATE invites SET consumed_at = ?, consumed_by = ? WHERE token = ?`
    ).run(now, redeemerUserId, token);
  });
  tx();
  return { ok: true, workspaceId: row.workspace_id, role: row.invited_role };
}

/** Change a member's role. Owner only. Last Owner cannot be demoted. */
export function changeMemberRole(
  workspaceId: string,
  targetUserId: string,
  newRole: Role,
  actorUserId: string
): { ok: true } | { ok: false; status: number; error: string } {
  if (newRole !== 'owner' && newRole !== 'admin' && newRole !== 'member') {
    return { ok: false, status: 400, error: 'Invalid role.' };
  }
  const actorRole = getWorkspaceMembership(actorUserId, workspaceId)?.role;
  if (actorRole !== 'owner') {
    return { ok: false, status: 403, error: 'Only Owners can change member roles.' };
  }
  const target = getWorkspaceMembership(targetUserId, workspaceId);
  if (!target) return { ok: false, status: 404, error: 'Member not found.' };

  if (target.role === 'owner' && newRole !== 'owner') {
    const otherOwners = getDb()
      .prepare(
        `SELECT COUNT(*) AS n FROM workspace_members
          WHERE workspace_id = ? AND role = 'owner' AND user_id != ?`
      )
      .get(workspaceId, targetUserId) as { n: number };
    if (otherOwners.n === 0) {
      return {
        ok: false,
        status: 400,
        error: 'Cannot demote the last Owner. Promote someone else first.',
      };
    }
  }
  getDb()
    .prepare(
      'UPDATE workspace_members SET role = ? WHERE workspace_id = ? AND user_id = ?'
    )
    .run(newRole, workspaceId, targetUserId);
  return { ok: true };
}

/** Remove a member. Owner/Admin. Last Owner cannot be removed. */
export function removeMember(
  workspaceId: string,
  targetUserId: string,
  actorUserId: string
): { ok: true } | { ok: false; status: number; error: string } {
  const actorRole = getWorkspaceMembership(actorUserId, workspaceId)?.role;
  if (!actorRole) return { ok: false, status: 404, error: 'Workspace not found.' };
  if (actorRole !== 'owner' && actorRole !== 'admin') {
    return { ok: false, status: 403, error: 'Only Owners or Admins can remove members.' };
  }
  const target = getWorkspaceMembership(targetUserId, workspaceId);
  if (!target) return { ok: false, status: 404, error: 'Member not found.' };

  if (target.role === 'owner') {
    const otherOwners = getDb()
      .prepare(
        `SELECT COUNT(*) AS n FROM workspace_members
          WHERE workspace_id = ? AND role = 'owner' AND user_id != ?`
      )
      .get(workspaceId, targetUserId) as { n: number };
    if (otherOwners.n === 0) {
      return {
        ok: false,
        status: 400,
        error: 'Cannot remove the last Owner. Transfer ownership first.',
      };
    }
    if (actorRole !== 'owner' && target.role === 'owner') {
      // Admin should never hit this branch because the guard above requires
      // owner to remove an owner — but keep the explicit check for clarity.
      return {
        ok: false,
        status: 403,
        error: 'Only Owners can remove another Owner.',
      };
    }
  }
  getDb()
    .prepare('DELETE FROM workspace_members WHERE workspace_id = ? AND user_id = ?')
    .run(workspaceId, targetUserId);
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Phase D — avatar, audit log, API tokens.
// ---------------------------------------------------------------------------

import fs from 'node:fs';
import { AVATAR_DIR, AVATAR_MAX_BYTES } from './paths.ts';

// Strip a base64 data-URL prefix like "data:image/png;base64," and return
// { mimeType, base64 } or null if the prefix is missing.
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

export function setOwnAvatar(
  userId: string,
  dataUrl: string
): { ok: true; url: string } | { ok: false; error: string } {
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
  fs.mkdirSync(AVATAR_DIR, { recursive: true });
  fs.writeFileSync(`${AVATAR_DIR}/${userId}.${ext}`, bytes);
  getDb().prepare('UPDATE users SET avatar_ext = ? WHERE id = ?').run(ext, userId);
  return { ok: true, url: `/api/auth/avatar/${userId}` };
}

export function removeOwnAvatar(userId: string): void {
  const row = getDb()
    .prepare('SELECT avatar_ext FROM users WHERE id = ?')
    .get(userId) as { avatar_ext: string | null } | undefined;
  if (!row?.avatar_ext) return;
  const file = `${AVATAR_DIR}/${userId}.${row.avatar_ext}`;
  try {
    fs.unlinkSync(file);
  } catch {
    // Ignore missing file — DB row is the source of truth.
  }
  getDb().prepare('UPDATE users SET avatar_ext = NULL WHERE id = ?').run(userId);
}

export function getUserAvatarPath(userId: string): { ext: string; path: string } | null {
  const row = getDb()
    .prepare('SELECT avatar_ext FROM users WHERE id = ?')
    .get(userId) as { avatar_ext: string | null } | undefined;
  if (!row?.avatar_ext) return null;
  return {
    ext: row.avatar_ext,
    path: `${AVATAR_DIR}/${userId}.${row.avatar_ext}`,
  };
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

export function recordAudit(input: {
  workspaceId?: string | null;
  actorUserId?: string | null;
  action: string;
  targetType?: string;
  targetId?: string;
  detail?: Record<string, unknown>;
  ip?: string;
}): void {
  getDb()
    .prepare(
      `INSERT INTO audit_log
        (id, workspace_id, actor_user_id, action, target_type, target_id, detail_json, ip, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      `aud_${crypto.randomUUID().slice(0, 12)}`,
      input.workspaceId ?? null,
      input.actorUserId ?? null,
      input.action,
      input.targetType ?? '',
      input.targetId ?? '',
      JSON.stringify(input.detail ?? {}),
      input.ip ?? '',
      new Date().toISOString()
    );
}

export function listAuditLog(
  workspaceId: string,
  actorUserId: string,
  opts: { limit?: number; offset?: number } = {}
): { events: AuditEvent[]; total: number } | { error: string } {
  const role = getWorkspaceMembership(actorUserId, workspaceId)?.role;
  if (!role) return { error: 'Workspace not found.' };
  if (role !== 'owner' && role !== 'admin') {
    return { error: 'Only Owners or Admins can view the audit log.' };
  }
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
  const offset = Math.max(opts.offset ?? 0, 0);
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT id, workspace_id, actor_user_id, action, target_type, target_id,
              detail_json, ip, created_at
         FROM audit_log
        WHERE workspace_id = ?
        ORDER BY created_at DESC
        LIMIT ? OFFSET ?`
    )
    .all(workspaceId, limit, offset) as Array<{
      id: string;
      workspace_id: string | null;
      actor_user_id: string | null;
      action: string;
      target_type: string;
      target_id: string;
      detail_json: string;
      ip: string;
      created_at: string;
    }>;
  const total = (
    db
      .prepare('SELECT COUNT(*) AS n FROM audit_log WHERE workspace_id = ?')
      .get(workspaceId) as { n: number }
  ).n;
  return {
    events: rows.map((row) => ({
      id: row.id,
      workspaceId: row.workspace_id,
      actorUserId: row.actor_user_id,
      action: row.action,
      targetType: row.target_type,
      targetId: row.target_id,
      detail: JSON.parse(row.detail_json || '{}') as Record<string, unknown>,
      ip: row.ip,
      createdAt: row.created_at,
    })),
    total,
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
  // The plaintext token is returned ONCE on creation. It is never stored
  // — only the HMAC is persisted. Callers must surface it to the user
  // immediately so they can save it.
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

/**
 * Create a new API token for the given workspace. Owner/Admin only.
 * Returns the raw plaintext token ONCE; it is never persisted (only its
 * HMAC). Subsequent calls list/revoke by id.
 */
export function createApiToken(
  workspaceId: string,
  actorUserId: string,
  input: { label: string; scopes?: ApiTokenScope[]; expiresAt?: string | null }
): CreatedApiToken | { error: string } {
  const label = input.label.trim();
  if (label.length < 1 || label.length > 80) {
    return { error: 'Label must be 1–80 characters.' };
  }
  const role = getWorkspaceMembership(actorUserId, workspaceId)?.role;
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
  getDb()
    .prepare(
      `INSERT INTO api_tokens
        (id, workspace_id, created_by, label, scopes, token_hash, last_four, expires_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      id,
      workspaceId,
      actorUserId,
      label,
      requested.join(','),
      tokenHash,
      token.slice(-4),
      input.expiresAt ?? null,
      now
    );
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

export function listApiTokens(
  workspaceId: string,
  actorUserId: string
): ApiTokenRecord[] | { error: string } {
  const role = getWorkspaceMembership(actorUserId, workspaceId)?.role;
  if (!role) return { error: 'Workspace not found.' };
  if (role !== 'owner' && role !== 'admin') {
    return { error: 'Only Owners or Admins can list API tokens.' };
  }
  const rows = getDb()
    .prepare(
      `SELECT * FROM api_tokens WHERE workspace_id = ? ORDER BY created_at DESC`
    )
    .all(workspaceId) as Array<Record<string, unknown>>;
  return rows.map(rowToApiToken);
}

export function revokeApiToken(
  workspaceId: string,
  tokenId: string,
  actorUserId: string
): { ok: true } | { ok: false; error: string } {
  const role = getWorkspaceMembership(actorUserId, workspaceId)?.role;
  if (!role) return { ok: false, error: 'Workspace not found.' };
  if (role !== 'owner' && role !== 'admin') {
    return { ok: false, error: 'Only Owners or Admins can revoke API tokens.' };
  }
  const info = getDb()
    .prepare('DELETE FROM api_tokens WHERE id = ? AND workspace_id = ?')
    .run(tokenId, workspaceId);
  if (info.changes === 0) return { ok: false, error: 'Token not found.' };
  return { ok: true };
}

/**
 * Verify an API token (full plaintext) and return the binding identity.
 * Returns null on any failure (unknown token, wrong signature, expired,
 * bound workspace deleted). Updates last_used_at on success.
 */
export function verifyApiToken(
  token: string
): { tokenId: string; workspaceId: string; userId: string; scopes: ApiTokenScope[] } | null {
  if (!token.startsWith(API_TOKEN_PREFIX)) return null;
  const tokenHash = hashToken(token);
  const row = getDb()
    .prepare(
      `SELECT id, workspace_id, created_by, scopes, expires_at
         FROM api_tokens WHERE token_hash = ?`
    )
    .get(tokenHash) as
    | {
        id: string;
        workspace_id: string;
        created_by: string;
        scopes: string;
        expires_at: string | null;
      }
    | undefined;
  if (!row) return null;
  if (row.expires_at && new Date(row.expires_at).getTime() <= Date.now()) return null;
  // Best-effort last-used update; failures here don't break auth.
  try {
    getDb()
      .prepare('UPDATE api_tokens SET last_used_at = ? WHERE id = ?')
      .run(new Date().toISOString(), row.id);
  } catch {
    // ignore
  }
  return {
    tokenId: row.id,
    workspaceId: row.workspace_id,
    userId: row.created_by,
    scopes: ((row.scopes as string) || '').split(',').filter(Boolean) as ApiTokenScope[],
  };
}
