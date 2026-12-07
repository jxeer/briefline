import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export type Priority = 'high' | 'medium' | 'low';
export type ParserMode = 'ai' | 'rules';

export interface StoredUser {
  id: string;
  name: string;
  email: string;
  workspaceName: string;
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

export interface Attendee {
  id: string;
  userId: string;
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
  userId: string;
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
  userId: string;
  label: string;
  channelName: string;
  webhookUrl: string;
  createdAt: string;
}

export interface DeliveryLog {
  id: string;
  userId: string;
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

interface StoreData {
  users: StoredUser[];
  attendees: Attendee[];
  meetings: MeetingFollowUp[];
  slackChannels: SlackChannel[];
  deliveryLogs: DeliveryLog[];
}

const DATA_DIR = path.resolve(process.cwd(), 'data');
const STORE_PATH = path.resolve(DATA_DIR, 'briefline-store.json');

const SESSION_SECRET = process.env.SESSION_SECRET?.trim() || crypto.randomBytes(32).toString('hex');
const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 7; // 7 days

function loadStore(): StoreData {
  try {
    if (fs.existsSync(STORE_PATH)) {
      const raw = fs.readFileSync(STORE_PATH, 'utf8');
      const parsed = JSON.parse(raw) as Partial<StoreData>;
      return {
        users: Array.isArray(parsed.users) ? parsed.users : [],
        attendees: Array.isArray(parsed.attendees) ? parsed.attendees : [],
        meetings: Array.isArray(parsed.meetings) ? parsed.meetings : [],
        slackChannels: Array.isArray(parsed.slackChannels) ? parsed.slackChannels : [],
        deliveryLogs: Array.isArray(parsed.deliveryLogs) ? parsed.deliveryLogs : [],
      };
    }
  } catch (err) {
    console.error('Failed to read store file, starting fresh:', err);
  }
  return {
    users: [],
    attendees: [],
    meetings: [],
    slackChannels: [],
    deliveryLogs: [],
  };
}

const store: StoreData = loadStore();

function persistStore(): void {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tempPath = `${STORE_PATH}.${crypto.randomUUID()}.tmp`;
  fs.writeFileSync(tempPath, JSON.stringify(store, null, 2), 'utf8');
  fs.renameSync(tempPath, STORE_PATH);
}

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

export function toPublicUser(user: StoredUser): PublicUser {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    workspaceName: user.workspaceName,
    createdAt: user.createdAt,
  };
}

export function findUserByEmail(email: string): StoredUser | undefined {
  const normalized = email.trim().toLowerCase();
  return store.users.find((u) => u.email.toLowerCase() === normalized);
}

export function findUserById(id: string): StoredUser | undefined {
  return store.users.find((u) => u.id === id);
}

export function createUser(input: {
  name: string;
  email: string;
  workspaceName: string;
  password: string;
}): PublicUser {
  const now = new Date().toISOString();
  const user: StoredUser = {
    id: `usr_${crypto.randomUUID().slice(0, 12)}`,
    name: input.name.trim(),
    email: input.email.trim().toLowerCase(),
    workspaceName: input.workspaceName.trim(),
    passwordHash: hashPassword(input.password),
    createdAt: now,
  };
  store.users.push(user);

  // Seed initial team contacts & one example follow-up so the new workspace is immediately usable
  const userHandle = `@${user.name.toLowerCase().replace(/[^a-z0-9]+/g, '.')}`;
  const seededAttendees: Attendee[] = [
    {
      id: `att_${crypto.randomUUID().slice(0, 10)}`,
      userId: user.id,
      name: user.name,
      email: user.email,
      slackHandle: userHandle,
      role: 'Workspace Owner',
      createdAt: now,
    },
    {
      id: `att_${crypto.randomUUID().slice(0, 10)}`,
      userId: user.id,
      name: 'Maya Lin',
      email: 'maya.lin@example.com',
      slackHandle: '@maya.lin',
      role: 'Product Lead',
      createdAt: now,
    },
    {
      id: `att_${crypto.randomUUID().slice(0, 10)}`,
      userId: user.id,
      name: 'David Park',
      email: 'david.park@example.com',
      slackHandle: '@david.park',
      role: 'Engineering Manager',
      createdAt: now,
    },
    {
      id: `att_${crypto.randomUUID().slice(0, 10)}`,
      userId: user.id,
      name: 'Elena Rostova',
      email: 'elena.rostova@example.com',
      slackHandle: '@elena.r',
      role: 'Operations Director',
      createdAt: now,
    },
  ];
  store.attendees.push(...seededAttendees);

  const sampleMeeting: MeetingFollowUp = {
    id: `mtg_${crypto.randomUUID().slice(0, 10)}`,
    userId: user.id,
    title: 'Q1 Launch Readiness Sync',
    meetingDate: now.slice(0, 10),
    rawNotes:
      'Attendees: Maya Lin, David Park, Elena Rostova\n\n- [ ] @Maya Lin finalize onboarding copy and pricing tiers by Friday (high priority)\n- [ ] @David Park deploy staging webhook queue and verify retry limits by Dec 12\n- Elena Rostova will send the SOC2 vendor checklist to legal before next Tuesday\n- Decision: Keep self-serve trial at 14 days for initial rollout.',
    summary:
      'Aligned on 14-day self-serve trial rollout and assigned launch copy, staging webhook verification, and legal compliance follow-ups.',
    parserMode: 'rules',
    status: 'draft',
    createdAt: now,
    updatedAt: now,
    actionItems: [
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
        dueDate: 'Next Tuesday',
        priority: 'medium',
        context: 'Compliance sign-off',
        selected: true,
        completed: false,
      },
    ],
  };
  store.meetings.push(sampleMeeting);

  persistStore();
  return toPublicUser(user);
}

export function listAttendees(userId: string): Attendee[] {
  return store.attendees.filter((a) => a.userId === userId);
}

export function addAttendee(
  userId: string,
  input: { name: string; email: string; slackHandle: string; role: string }
): Attendee {
  const attendee: Attendee = {
    id: `att_${crypto.randomUUID().slice(0, 10)}`,
    userId,
    name: input.name.trim(),
    email: input.email.trim().toLowerCase(),
    slackHandle: input.slackHandle.trim(),
    role: input.role.trim() || 'Team Member',
    createdAt: new Date().toISOString(),
  };
  store.attendees.unshift(attendee);
  persistStore();
  return attendee;
}

export function removeAttendee(userId: string, attendeeId: string): boolean {
  const idx = store.attendees.findIndex((a) => a.id === attendeeId && a.userId === userId);
  if (idx === -1) return false;
  store.attendees.splice(idx, 1);
  persistStore();
  return true;
}

export function listMeetings(userId: string): MeetingFollowUp[] {
  return store.meetings
    .filter((m) => m.userId === userId)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export function getMeeting(userId: string, meetingId: string): MeetingFollowUp | undefined {
  return store.meetings.find((m) => m.id === meetingId && m.userId === userId);
}

export function saveMeeting(
  userId: string,
  input: Omit<MeetingFollowUp, 'id' | 'userId' | 'createdAt' | 'updatedAt'> & { id?: string }
): MeetingFollowUp {
  const now = new Date().toISOString();
  if (input.id) {
    const existing = store.meetings.find((m) => m.id === input.id && m.userId === userId);
    if (existing) {
      existing.title = input.title.trim() || 'Untitled Meeting';
      existing.meetingDate = input.meetingDate;
      existing.rawNotes = input.rawNotes;
      existing.summary = input.summary;
      existing.parserMode = input.parserMode;
      existing.actionItems = input.actionItems;
      existing.status = input.status;
      existing.updatedAt = now;
      persistStore();
      return existing;
    }
  }
  const created: MeetingFollowUp = {
    id: `mtg_${crypto.randomUUID().slice(0, 10)}`,
    userId,
    title: input.title.trim() || 'Untitled Meeting',
    meetingDate: input.meetingDate || now.slice(0, 10),
    rawNotes: input.rawNotes,
    summary: input.summary,
    parserMode: input.parserMode,
    actionItems: input.actionItems,
    status: input.status || 'draft',
    createdAt: now,
    updatedAt: now,
  };
  store.meetings.unshift(created);
  persistStore();
  return created;
}

export function deleteMeeting(userId: string, meetingId: string): boolean {
  const idx = store.meetings.findIndex((m) => m.id === meetingId && m.userId === userId);
  if (idx === -1) return false;
  store.meetings.splice(idx, 1);
  persistStore();
  return true;
}

export function listSlackChannels(userId: string): SlackChannel[] {
  return store.slackChannels.filter((c) => c.userId === userId);
}

export function addSlackChannel(
  userId: string,
  input: { label: string; channelName: string; webhookUrl: string }
): SlackChannel {
  const channel: SlackChannel = {
    id: `slk_${crypto.randomUUID().slice(0, 10)}`,
    userId,
    label: input.label.trim(),
    channelName: input.channelName.trim(),
    webhookUrl: input.webhookUrl.trim(),
    createdAt: new Date().toISOString(),
  };
  store.slackChannels.unshift(channel);
  persistStore();
  return channel;
}

export function removeSlackChannel(userId: string, channelId: string): boolean {
  const idx = store.slackChannels.findIndex((c) => c.id === channelId && c.userId === userId);
  if (idx === -1) return false;
  store.slackChannels.splice(idx, 1);
  persistStore();
  return true;
}

export function listDeliveryLogs(userId: string): DeliveryLog[] {
  return store.deliveryLogs
    .filter((l) => l.userId === userId)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function addDeliveryLog(
  userId: string,
  input: Omit<DeliveryLog, 'id' | 'userId' | 'createdAt'>
): DeliveryLog {
  const log: DeliveryLog = {
    id: `dlv_${crypto.randomUUID().slice(0, 10)}`,
    userId,
    ...input,
    createdAt: new Date().toISOString(),
  };
  store.deliveryLogs.unshift(log);
  persistStore();
  return log;
}
