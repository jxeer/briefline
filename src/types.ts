export type Priority = 'high' | 'medium' | 'low';
export type ParserMode = 'ai' | 'rules';
export type WorkspaceRole = 'owner' | 'admin' | 'member';

export interface User {
  id: string;
  name: string;
  email: string;
  // Convenience field: name of the user's default (first-joined) workspace.
  // Phase B introduces a real workspace switcher; this still surfaces the
  // current active workspace name in the header.
  workspaceName: string;
  createdAt: string;
}

export interface WorkspaceMembership {
  id: string;
  name: string;
  role: WorkspaceRole;
  joinedAt: string;
}

export interface WorkspaceMember {
  userId: string;
  name: string;
  email: string;
  role: WorkspaceRole;
  joinedAt: string;
}

export interface InvitePreview {
  token: string;
  workspaceName: string;
  invitedRole: WorkspaceRole;
  inviterName: string;
  expiresAt: string;
  status: 'active' | 'expired' | 'consumed';
}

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

export type ApiTokenScope = 'read' | 'write' | 'dispatch';

export interface ApiToken {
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

export interface CreatedApiToken extends ApiToken {
  // Plaintext token is only present on creation. Never persisted.
  token: string;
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

export interface PreparedEmailPayload {
  toEmail: string;
  toName: string;
  subject: string;
  bodyText: string;
  mailtoUrl: string;
  emlContent: string;
  itemCount: number;
  deliveryStatus: 'sent' | 'prepared' | 'failed';
  detail: string;
}
