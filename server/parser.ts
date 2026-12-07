import crypto from 'node:crypto';
import { GoogleGenAI, Type } from '@google/genai';
import type { ActionItem, Attendee, Priority } from './store.ts';

export interface ParsedMeetingResult {
  summary: string;
  detectedAttendees: string[];
  actionItems: ActionItem[];
}

function normalizePriority(raw?: string): Priority {
  const lower = (raw || '').toLowerCase();
  if (/(urgent|asap|high|critical|p0|p1|blocker)/.test(lower)) return 'high';
  if (/(low|minor|optional|whenever|p3)/.test(lower)) return 'low';
  return 'medium';
}

function matchDirectoryAttendee(name: string, directory: Attendee[]): Attendee | undefined {
  const clean = name.replace(/^@/, '').trim().toLowerCase();
  if (!clean) return undefined;
  return directory.find((a) => {
    const full = a.name.toLowerCase();
    const first = full.split(' ')[0];
    const handle = a.slackHandle.replace(/^@/, '').toLowerCase();
    return full === clean || first === clean || handle === clean;
  });
}

function extractDueDate(text: string): { dueDate: string; cleaned: string } {
  const patterns: RegExp[] = [
    /\b(?:by|due|before|on)\s+((?:next\s+)?(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)|tomorrow|today|EOD|EOW|end of (?:day|week|month)|(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+\d{1,2}(?:,\s*\d{4})?|\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2})\b/i,
    /\((?:due|by)\s*([^)]+)\)/i,
  ];
  for (const regex of patterns) {
    const match = text.match(regex);
    if (match) {
      const dueDate = match[1].trim();
      const cleaned = text.replace(match[0], '').replace(/\s{2,}/g, ' ').trim();
      return { dueDate, cleaned };
    }
  }
  return { dueDate: '', cleaned: text };
}

function cleanTaskSentence(raw: string): string {
  return raw
    .replace(/^[-*•\d.)\s]+/, '')
    .replace(/^\[[ xX]?\]\s*/, '')
    .replace(/^(?:TODO|Action Item|Action|AI|Follow-?up|Next Step)\s*:\s*/i, '')
    .replace(/\((?:high|medium|low)\s*(?:priority)?\)/gi, '')
    .replace(/\[(P0|P1|P2|P3)\]/gi, '')
    .replace(/\s{2,}/g, ' ')
    .replace(/^[,\-:\s]+|[,\s]+$/g, '')
    .trim();
}

export function parseNotesRuleBased(
  notes: string,
  directory: Attendee[] = []
): ParsedMeetingResult {
  const lines = notes
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const detectedSet = new Set<string>();
  const contextNotes: string[] = [];
  const actionItems: ActionItem[] = [];

  for (const line of lines) {
    // Parse explicit Attendees: header
    const attendeesMatch = line.match(/^(?:attendees|participants|present)\s*:\s*(.+)$/i);
    if (attendeesMatch) {
      attendeesMatch[1]
        .split(/[,;&]/)
        .map((n) => n.trim())
        .filter(Boolean)
        .forEach((n) => detectedSet.add(n));
      continue;
    }

    // Skip pure decision/agenda headings from action extraction, keep for summary
    if (/^(?:decisions?|notes?|agenda|summary)\s*:/i.test(line)) {
      contextNotes.push(line.replace(/^(?:decisions?|notes?|agenda|summary)\s*:\s*/i, ''));
      continue;
    }

    const isExplicitTask =
      /^[-*•]?\s*\[[ xX]?\]/.test(line) ||
      /^(?:[-*•]\s*)?(?:TODO|Action Item|Action|AI|Follow-?up|Next Step)\s*:/i.test(line);

    // Strip the explicit-task prefix once so commitment / colon-assignee
    // patterns can match against the remaining content. The original `line`
    // is preserved for context capture; only the matching surface is
    // narrowed. Examples that this unlocks:
    //   "TODO: Sarah Chen to ship by Friday"  -> assignee = Sarah Chen
    //   "Action: David Park to deploy by Mon" -> assignee = David Park
    const strippedLine = line.replace(
      /^(?:[-*•]\s*)?(?:TODO|Action Item|Action|AI|Follow-?up|Next Step)\s*:\s*/i,
      ''
    );

    const mentionMatch = line.match(/@([A-Z][a-z]+(?:\s+[A-Z][a-z]+)?|[a-zA-Z0-9._-]+)/);
    const commitmentMatch = strippedLine.match(
      /^[-*•\s]*([A-Z][a-z]+(?:\s+[A-Z][a-z]+)?)\s+(?:will|to|needs to|should|is going to|assigned to)\s+(.+)$/i
    );
    const colonAssigneeMatch = strippedLine.match(
      /^[-*•\s]*(?:\[ \]\s*)?([A-Z][a-z]+(?:\s+[A-Z][a-z]+)?)\s*:\s+(.+)$/
    );
    const ownerTagMatch = line.match(/\((?:owner|assignee|@)\s*:?\s*([^)]+)\)/i);

    const looksActionable =
      isExplicitTask ||
      Boolean(mentionMatch) ||
      Boolean(commitmentMatch) ||
      Boolean(colonAssigneeMatch) ||
      Boolean(ownerTagMatch) ||
      /\b(?:send|share|prepare|draft|review|schedule|deploy|update|finalize|follow up|create|fix|ship|confirm)\b/i.test(
        line
      );

    if (!looksActionable) {
      contextNotes.push(line);
      continue;
    }

    let assigneeName = 'Unassigned';
    // Strip explicit-task prefixes ("TODO:", "Action:", "Follow-up:", …)
    // before matching, so "TODO: Sarah to ship by Friday" still resolves
    // Sarah as the assignee instead of falling through to "Unassigned".
    // isExplicitTask above already recognized the prefix for actionability;
    // stripping it here only affects assignee/due-date parsing.
    let workingText = line.replace(
      /^(?:[-*•]\s*)?(?:TODO|Action Item|Action|AI|Follow-?up|Next Step)\s*:\s*/i,
      ''
    );

    if (ownerTagMatch) {
      assigneeName = ownerTagMatch[1].trim();
      workingText = workingText.replace(ownerTagMatch[0], '');
    } else if (commitmentMatch) {
      assigneeName = commitmentMatch[1].trim();
      workingText = commitmentMatch[2].trim();
    } else if (colonAssigneeMatch && !/^(?:TODO|Action|Action Item|Note|Decision|Summary)$/i.test(colonAssigneeMatch[1])) {
      assigneeName = colonAssigneeMatch[1].trim();
      workingText = colonAssigneeMatch[2].trim();
    } else if (mentionMatch) {
      assigneeName = mentionMatch[1].replace(/[._]/g, ' ').trim();
      workingText = workingText.replace(mentionMatch[0], '');
    } else {
      // Check if any known attendee's first or full name appears near the start of the line
      for (const att of directory) {
        const first = att.name.split(' ')[0];
        const nameRegex = new RegExp(`\\b(${att.name}|${first})\\b`, 'i');
        if (nameRegex.test(workingText)) {
          assigneeName = att.name;
          break;
        }
      }
    }

    const priority = normalizePriority(workingText);
    const { dueDate, cleaned } = extractDueDate(workingText);
    const task = cleanTaskSentence(cleaned);

    if (!task || task.length < 3) continue;

    const matched = matchDirectoryAttendee(assigneeName, directory);
    const finalName = matched ? matched.name : assigneeName;
    if (finalName !== 'Unassigned') {
      detectedSet.add(finalName);
    }

    actionItems.push({
      id: `act_${crypto.randomUUID().slice(0, 8)}`,
      task: task.charAt(0).toUpperCase() + task.slice(1),
      assigneeName: finalName,
      assigneeEmail: matched?.email || '',
      slackHandle: matched?.slackHandle || '',
      dueDate: dueDate || 'TBD',
      priority,
      context: '',
      selected: true,
      completed: false,
    });
  }

  const summary =
    contextNotes.length > 0
      ? contextNotes.slice(0, 2).join(' ').slice(0, 280)
      : actionItems.length > 0
      ? `Extracted ${actionItems.length} action ${actionItems.length === 1 ? 'item' : 'items'} across ${Math.max(1, detectedSet.size)} ${detectedSet.size === 1 ? 'participant' : 'participants'}.`
      : 'No actionable items detected yet. Add bullet points, @mentions, or "Name will..." statements.';

  return {
    summary,
    detectedAttendees: Array.from(detectedSet),
    actionItems,
  };
}

/**
 * The Gemini model used for AI parsing.
 *
 * Google retires models on a schedule, and a retired model answers with a
 * 404 that names its replacement rather than a clear deprecation notice.
 * `gemini-2.0-flash` was retired in December 2026 — it had been hardcoded
 * here since the original AI Studio scaffold — so the default is overridable
 * with GEMINI_MODEL: a retirement can then be handled with an env var and a
 * redeploy instead of a code change.
 *
 * The default was picked by probing the live API with a real key:
 *   - `gemini-3.5-flash`, `gemini-3.6-flash`, `gemini-3.5-flash-lite` and
 *     `gemini-4-hydrogen` all respond normally.
 *   - `gemini-2.5-flash` and `gemini-4-argon` answer 404 ("no longer
 *     available to new users").
 *   - `gemini-4-carbon` answers 429 ("you exceeded your current quota"),
 *     which on the free tier affects the newest models.
 *   - `gemini-3.7-flash`, `gemini-3.8-flash` and `gemini-flash-latest`
 *     did not respond within 15s and were unusable in practice.
 */
export const GEMINI_MODEL = process.env.GEMINI_MODEL?.trim() || 'gemini-3.5-flash';

export async function parseNotesWithGemini(
  notes: string,
  meetingTitle: string,
  directory: Attendee[] = []
): Promise<ParsedMeetingResult> {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new Error(
      'GEMINI_API_KEY is not set on the server. Add a Gemini API key as an environment variable on the deployment that hosts Briefline, or switch to the Rule-Based Parser.'
    );
  }

  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
      // The SDK defaults to 5 attempts with exponential backoff starting at
      // 1s and capped at 60s. On a serverless runtime that backoff can
      // outlive the function's own time limit, so a failing call surfaces
      // as an opaque 504 instead of the real API error. Bound it: two
      // attempts, and a per-request timeout that leaves room for the
      // response to be turned into a useful error message. The worst case
      // is 2 x 12s, which still fits inside Vercel's 30s function limit.
      timeout: 12_000,
      retryOptions: {
        attempts: 2,
        initialDelay: 0.5,
        maxDelay: 2,
      },
    },
  });

  const directoryContext =
    directory.length > 0
      ? `Known team directory members (prefer matching to these exact names when someone is referenced): ${directory
          .map((d) => `${d.name} (${d.role})`)
          .join(', ')}.`
      : '';

  const prompt = [
    `Meeting Title: ${meetingTitle || 'Team Sync'}`,
    directoryContext,
    'Extract every concrete action item, owner, due date, priority, and a crisp 1-2 sentence meeting summary from the following notes.',
    'If an item has no clear owner, set assigneeName to "Unassigned". If no due date is stated, set dueDate to "TBD".',
    'Meeting Notes:',
    notes,
  ]
    .filter(Boolean)
    .join('\n\n');

  let response;
  try {
    response = await ai.models.generateContent({
      model: GEMINI_MODEL,
      contents: prompt,
      config: {
        systemInstruction:
          'You are an executive meeting follow-up extractor. Return concise, concrete action items grounded strictly in the provided notes.',
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            summary: {
              type: Type.STRING,
              description: 'A 1-2 sentence summary of key decisions and next steps.',
            },
            detectedAttendees: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
              description: 'Names of attendees or owners mentioned in the notes.',
            },
            actionItems: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  task: { type: Type.STRING, description: 'Clear, actionable task description.' },
                  assigneeName: { type: Type.STRING, description: 'Owner name or "Unassigned".' },
                  dueDate: { type: Type.STRING, description: 'Due date or timeframe, or "TBD".' },
                  priority: {
                    type: Type.STRING,
                    description: 'One of: high, medium, low.',
                  },
                  context: {
                    type: Type.STRING,
                    description: 'Brief topic or decision context from the notes.',
                  },
                },
                required: ['task', 'assigneeName', 'dueDate', 'priority'],
              },
            },
          },
          required: ['summary', 'detectedAttendees', 'actionItems'],
        },
      },
    });
  } catch (err) {
    // A retired model is the most likely failure here and its error message
    // is buried in a nested JSON payload. Rewrite it so the operator knows
    // exactly which env var to change.
    const message = err instanceof Error ? err.message : String(err);
    if (/NOT_FOUND|no longer available|not found/i.test(message)) {
      throw new Error(
        `The Gemini model "${GEMINI_MODEL}" is not available to this API key. ` +
          `Set the GEMINI_MODEL environment variable to a model your key can call ` +
          `(see https://aistudio.google.com/app/prompts) and redeploy. ` +
          `Underlying error: ${message}`
      );
    }
    throw err;
  }

  const rawText = (response.text ?? '{}').trim();
  const parsed = JSON.parse(rawText) as {
    summary?: string;
    detectedAttendees?: string[];
    actionItems?: Array<{
      task?: string;
      assigneeName?: string;
      dueDate?: string;
      priority?: string;
      context?: string;
    }>;
  };

  const items: ActionItem[] = (parsed.actionItems || [])
    .filter((item) => item.task && item.task.trim().length > 0)
    .map((item) => {
      const matched = matchDirectoryAttendee(item.assigneeName || '', directory);
      return {
        id: `act_${crypto.randomUUID().slice(0, 8)}`,
        task: (item.task || '').trim(),
        assigneeName: matched ? matched.name : (item.assigneeName || 'Unassigned').trim(),
        assigneeEmail: matched?.email || '',
        slackHandle: matched?.slackHandle || '',
        dueDate: (item.dueDate || 'TBD').trim(),
        priority: normalizePriority(item.priority),
        context: (item.context || '').trim(),
        selected: true,
        completed: false,
      };
    });

  return {
    summary: (parsed.summary || '').trim() || `Extracted ${items.length} action items.`,
    detectedAttendees: Array.isArray(parsed.detectedAttendees) ? parsed.detectedAttendees : [],
    actionItems: items,
  };
}
