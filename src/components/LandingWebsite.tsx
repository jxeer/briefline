import React, { useState } from 'react';
import { ArrowRight, Check, Mail, Hash, FileText, Users, Loader2 } from 'lucide-react';
import type { ActionItem, User } from '../types';

interface LandingWebsiteProps {
  currentUser: User | null;
  onOpenAuth: (mode: 'signup' | 'login') => void;
  onEnterWorkspace: (draftNotes?: string) => void;
}

const SAMPLE_TEMPLATES: Array<{ label: string; title: string; notes: string }> = [
  {
    label: 'Product Weekly Sync',
    title: 'Product Weekly Sync',
    notes: `Attendees: Maya Lin, David Park, Elena Rostova

- [ ] @Maya Lin finalize onboarding copy and pricing tiers by Friday (high priority)
- [ ] @David Park deploy staging webhook queue and verify retry limits by Dec 12
- Elena Rostova will send the SOC2 vendor checklist to legal before next Tuesday
- Decision: Keep self-serve trial at 14 days for initial rollout.`,
  },
  {
    label: 'Client Kickoff Call',
    title: 'Acme Corp Implementation Kickoff',
    notes: `Attendees: Sarah Chen, Marcus Vance, David Park

TODO: Sarah Chen to share brand guidelines and SSO metadata by Wednesday (urgent)
Action: Marcus Vance will schedule weekly Tuesday check-ins starting Dec 15
- [ ] @David Park provision sandbox workspace and invite Acme engineering lead by tomorrow`,
  },
];

function Avatar({ src, name }: { src: string; name: string }) {
  const [failed, setFailed] = useState(false);
  const initials = name
    .split(' ')
    .map((p) => p[0])
    .join('')
    .slice(0, 2);

  if (failed) {
    return (
      <div className="w-10 h-10 rounded-full bg-neutral-200 border border-neutral-300 flex items-center justify-center text-xs font-semibold text-neutral-700 shrink-0">
        {initials}
      </div>
    );
  }

  return (
    <img
      src={src}
      alt={`${name} portrait`}
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className="w-10 h-10 rounded-full object-cover border border-neutral-200 shrink-0"
    />
  );
}

export function LandingWebsite({
  currentUser,
  onOpenAuth,
  onEnterWorkspace,
}: LandingWebsiteProps) {
  const [heroImgFailed, setHeroImgFailed] = useState(false);
  const [sandboxNotes, setSandboxNotes] = useState(SAMPLE_TEMPLATES[0].notes);
  const [sandboxLoading, setSandboxLoading] = useState(false);
  const [sandboxError, setSandboxError] = useState('');
  const [sandboxSummary, setSandboxSummary] = useState(
    'Aligned on 14-day self-serve trial rollout and assigned launch copy, staging webhook verification, and legal compliance follow-ups.'
  );
  const [sandboxItems, setSandboxItems] = useState<ActionItem[]>([
    {
      id: 'demo_1',
      task: 'Finalize onboarding copy and pricing tiers',
      assigneeName: 'Maya Lin',
      assigneeEmail: 'maya.lin@example.com',
      slackHandle: '@maya.lin',
      dueDate: 'Friday',
      priority: 'high',
      context: '',
      selected: true,
      completed: false,
    },
    {
      id: 'demo_2',
      task: 'Deploy staging webhook queue and verify retry limits',
      assigneeName: 'David Park',
      assigneeEmail: 'david.park@example.com',
      slackHandle: '@david.park',
      dueDate: 'Dec 12',
      priority: 'medium',
      context: '',
      selected: true,
      completed: false,
    },
    {
      id: 'demo_3',
      task: 'Send SOC2 vendor checklist to legal',
      assigneeName: 'Elena Rostova',
      assigneeEmail: 'elena.rostova@example.com',
      slackHandle: '@elena.r',
      dueDate: 'Next Tuesday',
      priority: 'medium',
      context: '',
      selected: true,
      completed: false,
    },
  ]);

  async function handleRunSandbox() {
    setSandboxError('');
    setSandboxLoading(true);
    try {
      const res = await fetch('/api/public/parse-preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ notes: sandboxNotes }),
      });
      const data = (await res.json()) as {
        summary?: string;
        actionItems?: ActionItem[];
        error?: string;
      };
      if (!res.ok) {
        setSandboxError(data.error || 'Could not parse notes.');
        setSandboxLoading(false);
        return;
      }
      setSandboxSummary(data.summary || '');
      setSandboxItems(data.actionItems || []);
    } catch {
      setSandboxError('Unable to reach the parser service.');
    } finally {
      setSandboxLoading(false);
    }
  }

  return (
    <div className="min-h-screen bg-[#FAFAFA] text-neutral-900">
      {/* Top Bar Contract: 3 zones separated by gap-8 */}
      <header className="sticky top-0 z-40 bg-[#FAFAFA]/95 backdrop-blur-xs border-b border-neutral-200">
        <div className="max-w-[1200px] mx-auto px-6 h-16 flex items-center justify-between gap-8">
          <a
            href="#top"
            className="font-display text-lg font-bold tracking-tight text-neutral-900 whitespace-nowrap shrink-0"
          >
            Briefline
          </a>

          <nav className="hidden md:flex items-center gap-7 text-sm font-medium text-neutral-600">
            <a
              href="#how-it-works"
              className="hover:text-neutral-900 hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
            >
              How It Works
            </a>
            <a
              href="#capabilities"
              className="hover:text-neutral-900 hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
            >
              Capabilities
            </a>
            <a
              href="#customers"
              className="hover:text-neutral-900 hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
            >
              Customers
            </a>
            <a
              href="#pricing"
              className="hover:text-neutral-900 hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
            >
              Pricing
            </a>
          </nav>

          <div className="flex items-center gap-3 shrink-0">
            {currentUser ? (
              <button
                type="button"
                onClick={() => onEnterWorkspace()}
                className="px-4 py-2 text-xs font-semibold text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                Open Workspace
              </button>
            ) : (
              <button
                type="button"
                onClick={() => onOpenAuth('signup')}
                className="px-4 py-2 text-xs font-semibold text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                Get Started
              </button>
            )}
          </div>
        </div>
      </header>

      <main id="top">
        {/* Hero Split */}
        <section className="max-w-[1200px] mx-auto px-6 pt-14 pb-12 lg:pt-20 lg:pb-16">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-stretch">
            <div className="lg:col-span-6 flex flex-col justify-between py-2">
              <div>
                <p className="text-xs font-medium text-neutral-500 mb-4">
                  Meeting Follow-Up Automator · Email &amp; Slack Delivery
                </p>
                <h1
                  className="font-display font-bold tracking-tight text-neutral-900 leading-[1.08] mb-5"
                  style={{ fontSize: 'clamp(2.25rem, 4vw, 3.5rem)', textWrap: 'balance' }}
                >
                  Turn pasted meeting notes into assigned follow-ups in seconds.
                </h1>
                <p className="text-base sm:text-lg text-neutral-600 leading-relaxed max-w-xl mb-8">
                  Paste raw notes from any call. Briefline extracts every commitment, maps owners and
                  due dates in a clean assignment table, and dispatches tailored digests to Slack or
                  attendee inboxes.
                </p>
                <div className="flex flex-wrap items-center gap-5">
                  <button
                    type="button"
                    onClick={() => (currentUser ? onEnterWorkspace() : onOpenAuth('signup'))}
                    className="inline-flex items-center gap-2 px-5 py-3 text-sm font-semibold text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-lg transition-colors whitespace-nowrap shrink-0"
                  >
                    <span>{currentUser ? 'Open Your Workspace' : 'Create Free Workspace'}</span>
                    <ArrowRight className="w-4 h-4" />
                  </button>
                  {!currentUser && (
                    <button
                      type="button"
                      onClick={() => onOpenAuth('login')}
                      className="text-sm font-medium text-neutral-700 hover:text-neutral-900 underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
                    >
                      Sign in to existing account
                    </button>
                  )}
                </div>
              </div>

              <div className="mt-10 pt-6 border-t border-neutral-200 flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-neutral-500">
                <span>No calendar bots joining your calls</span>
                <span aria-hidden="true">·</span>
                <span>Rule-based &amp; Gemini extraction</span>
                <span aria-hidden="true">·</span>
                <span>Slack Incoming Webhooks + Email</span>
              </div>
            </div>

            <div className="lg:col-span-6">
              <div className="h-full min-h-[320px] lg:min-h-[420px] rounded-xl overflow-hidden border border-neutral-200 bg-neutral-100">
                {!heroImgFailed ? (
                  <img
                    src="/src/assets/images/hero_meeting_studio_1796601541061.jpg"
                    alt="Team gathered around a sunlit oak conference table reviewing meeting notes"
                    referrerPolicy="no-referrer"
                    onError={() => setHeroImgFailed(true)}
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <div className="w-full h-full flex flex-col items-center justify-center p-8 text-center bg-gradient-to-br from-neutral-100 to-neutral-200">
                    <FileText className="w-10 h-10 text-neutral-400 mb-3" />
                    <p className="text-sm font-medium text-neutral-700">
                      Briefline Editorial Workspace
                    </p>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* 4-column Proof Strip below Hero */}
          <div className="mt-12 grid grid-cols-2 lg:grid-cols-4 border border-neutral-200 rounded-xl bg-white divide-y lg:divide-y-0 lg:divide-x divide-neutral-200">
            <div className="p-5">
              <div className="font-mono text-2xl font-semibold text-neutral-900 tabular-nums">
                14 sec
              </div>
              <div className="text-xs text-neutral-500 mt-1">
                Median paste-to-dispatch turnaround
              </div>
            </div>
            <div className="p-5">
              <div className="font-mono text-2xl font-semibold text-neutral-900 tabular-nums">
                2 channels
              </div>
              <div className="text-xs text-neutral-500 mt-1">
                Native Slack Block Kit &amp; Email digests
              </div>
            </div>
            <div className="p-5">
              <div className="font-mono text-2xl font-semibold text-neutral-900 tabular-nums">
                100%
              </div>
              <div className="text-xs text-neutral-500 mt-1">
                Inline owner &amp; due-date editing before send
              </div>
            </div>
            <div className="p-5">
              <div className="font-mono text-2xl font-semibold text-neutral-900 tabular-nums">
                0 bots
              </div>
              <div className="text-xs text-neutral-500 mt-1">
                Works from pasted notes without recording friction
              </div>
            </div>
          </div>
        </section>

        {/* Interactive Live Parser Sandbox */}
        <section id="how-it-works" className="border-t border-neutral-200 bg-white py-16 lg:py-20">
          <div className="max-w-[1200px] mx-auto px-6">
            <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 mb-8">
              <div>
                <p className="text-xs font-medium text-neutral-500 mb-2">Interactive Parser Preview</p>
                <h2 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-neutral-900">
                  Test the text parser on your own notes
                </h2>
              </div>

              <div className="flex items-center gap-1 p-1 bg-neutral-100 rounded-lg self-start md:self-auto">
                {SAMPLE_TEMPLATES.map((tpl) => (
                  <button
                    key={tpl.label}
                    type="button"
                    onClick={() => setSandboxNotes(tpl.notes)}
                    className="px-3 py-1.5 text-xs font-medium rounded-md text-neutral-700 hover:bg-white hover:text-neutral-900 transition-colors whitespace-nowrap shrink-0"
                  >
                    {tpl.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
              {/* Left: Raw Notes Input */}
              <div className="lg:col-span-5 flex flex-col border border-neutral-200 rounded-xl bg-[#FAFAFA] p-5">
                <div className="flex items-center justify-between mb-3">
                  <label htmlFor="sandbox-notes" className="text-xs font-semibold text-neutral-800">
                    Raw Meeting Notes
                  </label>
                  <span className="font-mono text-xs text-neutral-500 tabular-nums">
                    {sandboxNotes.split(/\r?\n/).filter(Boolean).length} lines
                  </span>
                </div>

                <textarea
                  id="sandbox-notes"
                  value={sandboxNotes}
                  onChange={(e) => setSandboxNotes(e.target.value)}
                  rows={10}
                  placeholder="Paste meeting notes with @mentions, TODO:, or 'Name will...' lines..."
                  className="w-full flex-1 px-3.5 py-3 text-sm text-neutral-900 bg-white border border-neutral-200 rounded-lg font-mono leading-relaxed focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/20 focus:border-[#1D4ED8] resize-none"
                />

                {sandboxError && (
                  <p className="mt-3 text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
                    {sandboxError}
                  </p>
                )}

                <div className="mt-4 flex items-center justify-between gap-3">
                  <span className="text-xs text-neutral-500">
                    Detects tasks, owners &amp; due dates
                  </span>
                  <button
                    type="button"
                    onClick={handleRunSandbox}
                    disabled={sandboxLoading}
                    className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap shrink-0"
                  >
                    {sandboxLoading ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        <span>Parsing...</span>
                      </>
                    ) : (
                      <span>Extract Action Items</span>
                    )}
                  </button>
                </div>
              </div>

              {/* Right: Extracted Assignment Table */}
              <div className="lg:col-span-7 flex flex-col border border-neutral-200 rounded-xl bg-white overflow-hidden">
                <div className="px-5 py-4 border-b border-neutral-200 flex items-center justify-between gap-4">
                  <div>
                    <h3 className="text-sm font-semibold text-neutral-900">
                      Extracted Action Items
                    </h3>
                    <p className="text-xs text-neutral-500 mt-0.5 line-clamp-1">
                      {sandboxSummary}
                    </p>
                  </div>
                  <span className="font-mono text-xs text-neutral-600 tabular-nums whitespace-nowrap shrink-0">
                    {sandboxItems.length} items
                  </span>
                </div>

                <div className="flex-1 overflow-x-auto">
                  {sandboxItems.length === 0 ? (
                    <div className="p-10 text-center text-sm text-neutral-500">
                      No action items detected in the text above. Add lines starting with{' '}
                      <span className="font-mono text-neutral-700">TODO:</span>,{' '}
                      <span className="font-mono text-neutral-700">- [ ]</span>, or{' '}
                      <span className="font-mono text-neutral-700">@Name</span>.
                    </div>
                  ) : (
                    <table className="w-full text-left border-collapse">
                      <thead>
                        <tr className="border-b border-neutral-200 bg-neutral-50 text-xs font-medium text-neutral-500">
                          <th className="py-2.5 px-4">Task</th>
                          <th className="py-2.5 px-4">Assignee</th>
                          <th className="py-2.5 px-4">Due</th>
                          <th className="py-2.5 px-4 text-right">Priority</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-neutral-200 text-sm">
                        {sandboxItems.map((item) => (
                          <tr key={item.id} className="hover:bg-neutral-50/70">
                            <td className="py-3 px-4 text-neutral-900 font-medium">{item.task}</td>
                            <td className="py-3 px-4 text-neutral-700 whitespace-nowrap">
                              {item.assigneeName}
                            </td>
                            <td className="py-3 px-4 font-mono text-xs text-neutral-600 tabular-nums whitespace-nowrap">
                              {item.dueDate}
                            </td>
                            <td className="py-3 px-4 text-right text-xs font-medium whitespace-nowrap">
                              <span
                                className={
                                  item.priority === 'high'
                                    ? 'text-red-700'
                                    : item.priority === 'low'
                                    ? 'text-neutral-500'
                                    : 'text-amber-700'
                                }
                              >
                                {item.priority === 'high'
                                  ? 'High'
                                  : item.priority === 'low'
                                  ? 'Low'
                                  : 'Medium'}
                              </span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>

                <div className="px-5 py-3.5 border-t border-neutral-200 bg-neutral-50 flex flex-wrap items-center justify-between gap-3">
                  <span className="text-xs text-neutral-600">
                    Sign up to map attendee emails, edit tasks, and send via Slack or Email.
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      currentUser ? onEnterWorkspace(sandboxNotes) : onOpenAuth('signup')
                    }
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-lg transition-colors whitespace-nowrap shrink-0"
                  >
                    <span>{currentUser ? 'Use in Workspace' : 'Sign Up to Assign & Send'}</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Capabilities Asymmetric Bento */}
        <section id="capabilities" className="max-w-[1200px] mx-auto px-6 py-16 lg:py-20">
          <div className="max-w-2xl mb-10">
            <p className="text-xs font-medium text-neutral-500 mb-2">Workflow Architecture</p>
            <h2
              className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-neutral-900"
              style={{ textWrap: 'balance' }}
            >
              Three focused steps between meeting end and team alignment
            </h2>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            <div className="lg:col-span-2 border border-neutral-200 rounded-xl bg-white p-7 flex flex-col justify-between">
              <div>
                <div className="flex items-center justify-between mb-4">
                  <h3 className="font-display text-xl font-bold text-neutral-900">
                    01. Structured Note Parsing
                  </h3>
                  <FileText className="w-5 h-5 text-neutral-400" />
                </div>
                <p className="text-sm text-neutral-600 leading-relaxed max-w-2xl">
                  Paste messy transcripts, bullet lists, or call summaries. Briefline separates
                  informational decisions from concrete deliverables—recognizing checkbox syntax,
                  <span className="font-mono text-neutral-800"> @mentions</span>, and conversational
                  commitments—or runs Gemini structured extraction for ambiguous notes.
                </p>
              </div>
              <div className="mt-6 pt-5 border-t border-neutral-200 grid grid-cols-1 sm:grid-cols-3 gap-4 text-xs text-neutral-600">
                <div>
                  <div className="font-semibold text-neutral-900 mb-0.5">Owner Detection</div>
                  <div>Matches first names and handles against your team directory.</div>
                </div>
                <div>
                  <div className="font-semibold text-neutral-900 mb-0.5">Deadline Normalization</div>
                  <div>Pulls relative dates like Friday, EOD, or Dec 12 into due fields.</div>
                </div>
                <div>
                  <div className="font-semibold text-neutral-900 mb-0.5">Priority Signals</div>
                  <div>Flags urgent blockers separately from standard follow-up tasks.</div>
                </div>
              </div>
            </div>

            <div className="border border-neutral-200 rounded-xl bg-white p-7 flex flex-col justify-between">
              <div>
                <div className="flex items-center justify-between mb-4">
                  <h3 className="font-display text-xl font-bold text-neutral-900">
                    02. Assignment UI
                  </h3>
                  <Users className="w-5 h-5 text-neutral-400" />
                </div>
                <p className="text-sm text-neutral-600 leading-relaxed">
                  Review every extracted task in an editable spreadsheet-style list. Reassign
                  owners from your saved directory, adjust due dates, toggle inclusion, or add
                  missing items before anything leaves your workspace.
                </p>
              </div>
              <div className="mt-6 pt-5 border-t border-neutral-200 text-xs text-neutral-600">
                Automatically groups selected tasks by recipient so nobody receives irrelevant items.
              </div>
            </div>

            <div className="border border-neutral-200 rounded-xl bg-white p-7 flex flex-col justify-between">
              <div>
                <div className="flex items-center justify-between mb-4">
                  <h3 className="font-display text-xl font-bold text-neutral-900">
                    03. Slack Delivery
                  </h3>
                  <Hash className="w-5 h-5 text-neutral-400" />
                </div>
                <p className="text-sm text-neutral-600 leading-relaxed">
                  Connect Incoming Webhooks for project channels. Briefline formats clean Slack Block
                  Kit messages grouped by owner and posts directly to your channel.
                </p>
              </div>
              <div className="mt-6 pt-5 border-t border-neutral-200 text-xs text-neutral-600">
                Includes live Block Kit preview before dispatching.
              </div>
            </div>

            <div className="lg:col-span-2 border border-neutral-200 rounded-xl bg-white p-7 flex flex-col justify-between">
              <div>
                <div className="flex items-center justify-between mb-4">
                  <h3 className="font-display text-xl font-bold text-neutral-900">
                    04. Personalized Email Delivery &amp; History
                  </h3>
                  <Mail className="w-5 h-5 text-neutral-400" />
                </div>
                <p className="text-sm text-neutral-600 leading-relaxed max-w-2xl">
                  Send individual action-item emails to each attendee via configured SMTP or Resend,
                  or generate ready-to-send RFC-compliant <span className="font-mono">.eml</span> and{' '}
                  <span className="font-mono">mailto:</span> digests directly from the browser. Every
                  dispatch is logged with recipient counts and delivery status.
                </p>
              </div>
              <div className="mt-6 pt-5 border-t border-neutral-200 flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-neutral-600">
                <span>Per-attendee task grouping</span>
                <span aria-hidden="true">·</span>
                <span>Meeting summary included</span>
                <span aria-hidden="true">·</span>
                <span>Full dispatch audit log</span>
              </div>
            </div>
          </div>
        </section>

        {/* Customer Proof */}
        <section id="customers" className="border-t border-neutral-200 bg-white py-16 lg:py-20">
          <div className="max-w-[1200px] mx-auto px-6">
            <div className="max-w-2xl mb-10">
              <p className="text-xs font-medium text-neutral-500 mb-2">Customer Evidence</p>
              <h2 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-neutral-900">
                Built for teams that run on clear post-meeting ownership
              </h2>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
              <article className="border border-neutral-200 rounded-xl p-6 bg-[#FAFAFA] flex flex-col justify-between">
                <p className="text-sm text-neutral-700 leading-relaxed mb-6">
                  “Before Briefline, our product sync notes sat in a shared doc for days until someone
                  manually pinged owners in Slack. Now we paste the notes, verify four assignees,
                  and post to #product-ops in under twenty seconds.”
                </p>
                <div className="flex items-center gap-3.5 pt-4 border-t border-neutral-200">
                  <Avatar
                    src="/src/assets/images/avatar_maya_lin_1796601540811.jpg"
                    name="Maya Lin"
                  />
                  <div>
                    <div className="text-sm font-semibold text-neutral-900">Maya Lin</div>
                    <div className="text-xs text-neutral-500">Product Director · Fieldstone</div>
                  </div>
                </div>
              </article>

              <article className="border border-neutral-200 rounded-xl p-6 bg-[#FAFAFA] flex flex-col justify-between">
                <p className="text-sm text-neutral-700 leading-relaxed mb-6">
                  “Engineering retros used to produce twenty bullet points with no clear owner.
                  Briefline forces every line into an assignable task with a date before we hit
                  send—our follow-through rate doubled in three sprints.”
                </p>
                <div className="flex items-center gap-3.5 pt-4 border-t border-neutral-200">
                  <Avatar
                    src="/src/assets/images/avatar_david_park_1796601541161.jpg"
                    name="David Park"
                  />
                  <div>
                    <div className="text-sm font-semibold text-neutral-900">David Park</div>
                    <div className="text-xs text-neutral-500">Engineering Manager · Latticework</div>
                  </div>
                </div>
              </article>

              <article className="border border-neutral-200 rounded-xl p-6 bg-[#FAFAFA] flex flex-col justify-between">
                <p className="text-sm text-neutral-700 leading-relaxed mb-6">
                  “Clients judge implementation teams by how fast recap emails land after a call.
                  Sending individualized action items right after hanging up cut our recap drafting
                  time from 25 minutes to 2 minutes.”
                </p>
                <div className="flex items-center gap-3.5 pt-4 border-t border-neutral-200">
                  <Avatar
                    src="/src/assets/images/avatar_elena_rostova_1796601541002.jpg"
                    name="Elena Rostova"
                  />
                  <div>
                    <div className="text-sm font-semibold text-neutral-900">Elena Rostova</div>
                    <div className="text-xs text-neutral-500">Operations Director · Clearway</div>
                  </div>
                </div>
              </article>
            </div>
          </div>
        </section>

        {/* Pricing Plans */}
        <section id="pricing" className="max-w-[1200px] mx-auto px-6 py-16 lg:py-20">
          <div className="max-w-2xl mb-10">
            <p className="text-xs font-medium text-neutral-500 mb-2">Pricing</p>
            <h2 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-neutral-900">
              Simple plans for every team size
            </h2>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            <div className="border border-neutral-200 rounded-xl bg-white p-7 flex flex-col justify-between">
              <div>
                <div className="text-xs font-medium text-neutral-500 mb-1">For small teams</div>
                <h3 className="font-display text-xl font-bold text-neutral-900">Starter</h3>
                <div className="mt-4 flex items-baseline gap-1">
                  <span className="font-mono text-3xl font-bold text-neutral-900 tabular-nums">$0</span>
                  <span className="text-xs text-neutral-500">/ month</span>
                </div>
                <ul className="mt-6 space-y-3 text-sm text-neutral-600">
                  <li className="flex items-start gap-2.5">
                    <Check className="w-4 h-4 text-[#1D4ED8] mt-0.5 shrink-0" />
                    <span>Up to 5 team directory members</span>
                  </li>
                  <li className="flex items-start gap-2.5">
                    <Check className="w-4 h-4 text-[#1D4ED8] mt-0.5 shrink-0" />
                    <span>Unlimited rule-based &amp; AI parsing</span>
                  </li>
                  <li className="flex items-start gap-2.5">
                    <Check className="w-4 h-4 text-[#1D4ED8] mt-0.5 shrink-0" />
                    <span>1 Slack webhook + Email digest export</span>
                  </li>
                </ul>
              </div>
              <button
                type="button"
                onClick={() => (currentUser ? onEnterWorkspace() : onOpenAuth('signup'))}
                className="mt-8 w-full py-2.5 px-4 text-xs font-semibold text-neutral-900 bg-neutral-100 hover:bg-neutral-200 rounded-lg transition-colors whitespace-nowrap"
              >
                {currentUser ? 'Open Workspace' : 'Start Free Workspace'}
              </button>
            </div>

            <div className="border-2 border-[#1D4ED8] rounded-xl bg-white p-7 flex flex-col justify-between">
              <div>
                <div className="text-xs font-medium text-[#1D4ED8] mb-1">For scaling operations</div>
                <h3 className="font-display text-xl font-bold text-neutral-900">Team</h3>
                <div className="mt-4 flex items-baseline gap-1">
                  <span className="font-mono text-3xl font-bold text-neutral-900 tabular-nums">$18</span>
                  <span className="text-xs text-neutral-500">/ seat / month</span>
                </div>
                <ul className="mt-6 space-y-3 text-sm text-neutral-600">
                  <li className="flex items-start gap-2.5">
                    <Check className="w-4 h-4 text-[#1D4ED8] mt-0.5 shrink-0" />
                    <span>Unlimited team directory attendees</span>
                  </li>
                  <li className="flex items-start gap-2.5">
                    <Check className="w-4 h-4 text-[#1D4ED8] mt-0.5 shrink-0" />
                    <span>Multiple Slack channel webhooks</span>
                  </li>
                  <li className="flex items-start gap-2.5">
                    <Check className="w-4 h-4 text-[#1D4ED8] mt-0.5 shrink-0" />
                    <span>Direct SMTP &amp; Resend email delivery</span>
                  </li>
                </ul>
              </div>
              <button
                type="button"
                onClick={() => (currentUser ? onEnterWorkspace() : onOpenAuth('signup'))}
                className="mt-8 w-full py-2.5 px-4 text-xs font-semibold text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-lg transition-colors whitespace-nowrap"
              >
                {currentUser ? 'Open Workspace' : 'Sign Up for Team'}
              </button>
            </div>

            <div className="border border-neutral-200 rounded-xl bg-white p-7 flex flex-col justify-between">
              <div>
                <div className="text-xs font-medium text-neutral-500 mb-1">For enterprise orgs</div>
                <h3 className="font-display text-xl font-bold text-neutral-900">Organization</h3>
                <div className="mt-4 flex items-baseline gap-1">
                  <span className="font-mono text-3xl font-bold text-neutral-900 tabular-nums">Custom</span>
                </div>
                <ul className="mt-6 space-y-3 text-sm text-neutral-600">
                  <li className="flex items-start gap-2.5">
                    <Check className="w-4 h-4 text-[#1D4ED8] mt-0.5 shrink-0" />
                    <span>Shared cross-department directories</span>
                  </li>
                  <li className="flex items-start gap-2.5">
                    <Check className="w-4 h-4 text-[#1D4ED8] mt-0.5 shrink-0" />
                    <span>Dedicated mail relay &amp; audit retention</span>
                  </li>
                  <li className="flex items-start gap-2.5">
                    <Check className="w-4 h-4 text-[#1D4ED8] mt-0.5 shrink-0" />
                    <span>Custom webhook payload templates</span>
                  </li>
                </ul>
              </div>
              <button
                type="button"
                onClick={() => (currentUser ? onEnterWorkspace() : onOpenAuth('signup'))}
                className="mt-8 w-full py-2.5 px-4 text-xs font-semibold text-neutral-900 bg-neutral-100 hover:bg-neutral-200 rounded-lg transition-colors whitespace-nowrap"
              >
                {currentUser ? 'Open Workspace' : 'Create Workspace'}
              </button>
            </div>
          </div>
        </section>
      </main>

      {/* Quiet Footer */}
      <footer className="border-t border-neutral-200 bg-white">
        <div className="max-w-[1200px] mx-auto px-6 py-8 flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-neutral-500">
          <div className="flex items-center gap-4">
            <span className="font-display font-bold text-neutral-900">Briefline</span>
            <span>Meeting Follow-Up Automator</span>
          </div>
          <div className="flex items-center gap-6">
            <a href="#how-it-works" className="hover:text-neutral-900 transition-colors">
              Parser
            </a>
            <a href="#capabilities" className="hover:text-neutral-900 transition-colors">
              Capabilities
            </a>
            <a href="#pricing" className="hover:text-neutral-900 transition-colors">
              Pricing
            </a>
            <span>© {new Date().getFullYear()} Briefline</span>
          </div>
        </div>
      </footer>
    </div>
  );
}
