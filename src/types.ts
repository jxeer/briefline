export type Priority = 'high' | 'medium' | 'low';
export type ParserMode = 'ai' | 'rules';

export interface User {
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
