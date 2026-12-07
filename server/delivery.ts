import nodemailer from 'nodemailer';
import type { ActionItem } from './store.ts';

export interface SlackDeliveryInput {
  webhookUrl: string;
  meetingTitle: string;
  meetingDate: string;
  summary: string;
  items: ActionItem[];
  senderName: string;
}

export interface EmailDeliveryInput {
  meetingTitle: string;
  meetingDate: string;
  summary: string;
  items: ActionItem[];
  senderName: string;
  senderEmail: string;
  ccAllRecipients?: boolean;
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

export function validateSlackWebhookUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('Invalid Slack webhook URL format.');
  }
  if (parsed.protocol !== 'https:') {
    throw new Error('Slack webhook URL must use HTTPS.');
  }
  const allowedHosts = ['hooks.slack.com', 'hooks.slack-gov.com'];
  if (!allowedHosts.includes(parsed.hostname.toLowerCase())) {
    throw new Error('Webhook host must be hooks.slack.com or hooks.slack-gov.com.');
  }
  if (!parsed.pathname.startsWith('/services/')) {
    throw new Error('Slack webhook URL must be a valid /services/ incoming webhook path.');
  }
  return parsed;
}

export function buildSlackBlocks(input: SlackDeliveryInput) {
  const byAssignee = new Map<string, ActionItem[]>();
  for (const item of input.items) {
    const owner = item.slackHandle
      ? `${item.assigneeName} (${item.slackHandle})`
      : item.assigneeName || 'Unassigned';
    const list = byAssignee.get(owner) || [];
    list.push(item);
    byAssignee.set(owner, list);
  }

  const blocks: Array<Record<string, unknown>> = [
    {
      type: 'header',
      text: {
        type: 'plain_text',
        text: `Follow-up: ${input.meetingTitle}`,
        emoji: false,
      },
    },
    {
      type: 'context',
      elements: [
        {
          type: 'mrkdwn',
          text: `*Date:* ${input.meetingDate}  |  *Sent by:* ${input.senderName}  |  *Action Items:* ${input.items.length}`,
        },
      ],
    },
  ];

  if (input.summary) {
    blocks.push({
      type: 'section',
      text: {
        type: 'mrkdwn',
        text: `*Summary*\n${input.summary}`,
      },
    });
  }

  blocks.push({ type: 'divider' });

  for (const [owner, ownerItems] of byAssignee.entries()) {
    const lines = ownerItems
      .map((it) => {
        const priorityTag = it.priority === 'high' ? ' [High Priority]' : '';
        return `• *${it.task}* — Due: _${it.dueDate || 'TBD'}_${priorityTag}`;
      })
      .join('\n');

    blocks.push({
      type: 'section',
      text: {
        type: 'mrkdwn',
        text: `*${owner}*\n${lines}`,
      },
    });
  }

  return {
    text: `Meeting Follow-up: ${input.meetingTitle} (${input.items.length} action items)`,
    blocks,
  };
}

export async function dispatchSlackWebhook(
  input: SlackDeliveryInput
): Promise<{ ok: boolean; statusCode: number; detail: string }> {
  const validUrl = validateSlackWebhookUrl(input.webhookUrl);
  const payload = buildSlackBlocks(input);

  const response = await fetch(validUrl.toString(), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });

  const bodyText = await response.text().catch(() => '');
  if (!response.ok) {
    return {
      ok: false,
      statusCode: response.status,
      detail: `Slack returned HTTP ${response.status}: ${bodyText || response.statusText}`,
    };
  }
  return {
    ok: true,
    statusCode: response.status,
    detail: `Delivered ${input.items.length} action items to Slack (${bodyText || 'ok'}).`,
  };
}

function buildEmlString(params: {
  from: string;
  to: string;
  subject: string;
  bodyText: string;
}): string {
  const safeSubject = params.subject.replace(/[\r\n]+/g, ' ').trim();
  const safeTo = params.to.replace(/[\r\n]+/g, ' ').trim();
  const safeFrom = params.from.replace(/[\r\n]+/g, ' ').trim();
  return [
    `From: ${safeFrom}`,
    `To: ${safeTo}`,
    `Subject: ${safeSubject}`,
    `Date: ${new Date().toUTCString()}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    '',
    params.bodyText,
  ].join('\r\n');
}

export function isServerEmailConfigured(): { configured: boolean; provider: 'resend' | 'smtp' | 'none' } {
  if (process.env.RESEND_API_KEY?.trim()) {
    return { configured: true, provider: 'resend' };
  }
  if (process.env.SMTP_HOST?.trim() && process.env.SMTP_USER?.trim() && process.env.SMTP_PASS?.trim()) {
    return { configured: true, provider: 'smtp' };
  }
  return { configured: false, provider: 'none' };
}

async function sendViaProvider(params: {
  toEmail: string;
  subject: string;
  bodyText: string;
  senderName: string;
  senderEmail: string;
}): Promise<{ status: 'sent' | 'prepared' | 'failed'; detail: string }> {
  const resendKey = process.env.RESEND_API_KEY?.trim();
  const fromAddress = process.env.SMTP_FROM?.trim() || `${params.senderName} <${params.senderEmail}>`;

  if (resendKey) {
    try {
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${resendKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from: fromAddress,
          to: [params.toEmail],
          subject: params.subject,
          text: params.bodyText,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as { id?: string; message?: string };
      if (!res.ok) {
        return {
          status: 'failed',
          detail: `Resend HTTP ${res.status}: ${data.message || res.statusText}`,
        };
      }
      return {
        status: 'sent',
        detail: `Delivered via Resend (ID: ${data.id || 'accepted'}).`,
      };
    } catch (err) {
      return {
        status: 'failed',
        detail: err instanceof Error ? err.message : 'Resend request failed.',
      };
    }
  }

  if (process.env.SMTP_HOST?.trim() && process.env.SMTP_USER?.trim() && process.env.SMTP_PASS?.trim()) {
    try {
      const port = Number(process.env.SMTP_PORT || '587');
      const transporter = nodemailer.createTransport({
        host: process.env.SMTP_HOST.trim(),
        port,
        secure: port === 465,
        auth: {
          user: process.env.SMTP_USER.trim(),
          pass: process.env.SMTP_PASS.trim(),
        },
      });
      const info = await transporter.sendMail({
        from: fromAddress,
        to: params.toEmail,
        subject: params.subject,
        text: params.bodyText,
      });
      return {
        status: 'sent',
        detail: `Delivered via SMTP (${info.messageId}).`,
      };
    } catch (err) {
      return {
        status: 'failed',
        detail: err instanceof Error ? err.message : 'SMTP delivery failed.',
      };
    }
  }

  return {
    status: 'prepared',
    detail: 'Ready to send via your email client or download as .eml (no server SMTP/Resend key configured).',
  };
}

export async function dispatchAttendeeEmails(
  input: EmailDeliveryInput
): Promise<PreparedEmailPayload[]> {
  const byRecipient = new Map<string, { name: string; email: string; items: ActionItem[] }>();

  for (const item of input.items) {
    const email = (item.assigneeEmail || '').trim().toLowerCase();
    if (!email) continue;
    const existing = byRecipient.get(email) || {
      name: item.assigneeName || email,
      email,
      items: [],
    };
    existing.items.push(item);
    byRecipient.set(email, existing);
  }

  const results: PreparedEmailPayload[] = [];

  for (const recipient of byRecipient.values()) {
    const subject = `Action Items: ${input.meetingTitle} (${input.meetingDate})`;
    const itemLines = recipient.items
      .map(
        (it, idx) =>
          `${idx + 1}. ${it.task}\n   Due: ${it.dueDate || 'TBD'}  |  Priority: ${it.priority.toUpperCase()}${
            it.context ? `\n   Context: ${it.context}` : ''
          }`
      )
      .join('\n\n');

    const bodyText = [
      `Hi ${recipient.name.split(' ')[0] || recipient.name},`,
      '',
      `Here are your follow-up action items from "${input.meetingTitle}" (${input.meetingDate}):`,
      '',
      itemLines,
      ...(input.summary ? ['', 'Meeting Summary:', input.summary] : []),
      '',
      `Sent by ${input.senderName} via Briefline`,
    ].join('\n');

    const mailtoUrl = `mailto:${encodeURIComponent(recipient.email)}?subject=${encodeURIComponent(
      subject
    )}&body=${encodeURIComponent(bodyText)}`;

    const emlContent = buildEmlString({
      from: `${input.senderName} <${input.senderEmail}>`,
      to: `${recipient.name} <${recipient.email}>`,
      subject,
      bodyText,
    });

    const sendOutcome = await sendViaProvider({
      toEmail: recipient.email,
      subject,
      bodyText,
      senderName: input.senderName,
      senderEmail: input.senderEmail,
    });

    results.push({
      toEmail: recipient.email,
      toName: recipient.name,
      subject,
      bodyText,
      mailtoUrl,
      emlContent,
      itemCount: recipient.items.length,
      deliveryStatus: sendOutcome.status,
      detail: sendOutcome.detail,
    });
  }

  return results;
}
