import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  Download,
  ExternalLink,
  FileText,
  Hash,
  History,
  Loader2,
  LogOut,
  Mail,
  Plus,
  Send,
  Settings2,
  Sparkles,
  Trash2,
  UserPlus,
  Users,
  Copy,
  Check,
  AlertCircle,
  Globe,
  ChevronDown,
  Lock,
  Pencil,
} from 'lucide-react';
import type {
  ActionItem,
  ApiToken,
  ApiTokenScope,
  Attendee,
  AuditEvent,
  CreatedApiToken,
  DeliveryLog,
  MeetingFollowUp,
  ParserMode,
  PreparedEmailPayload,
  Priority,
  SlackChannel,
  User,
  WorkspaceMember,
  WorkspaceMembership,
  WorkspaceRole,
} from '../types';

interface WorkspaceProps {
  user: User;
  token: string;
  workspaces: WorkspaceMembership[];
  activeWorkspaceId: string | null;
  initialDraftNotes?: string;
  onBackToWebsite: () => void;
  onSignOut: () => void;
  onWorkspacesChanged: (next: WorkspaceMembership[]) => void;
  onActiveWorkspaceChanged: (nextId: string) => void;
  onUserUpdated: (next: User) => void;
}

type WorkspaceTab =
  | 'builder'
  | 'meetings'
  | 'team'
  | 'channels'
  | 'members'
  | 'activity'
  | 'tokens'
  | 'settings';
type DeliveryTab = 'email' | 'slack' | 'both';

const PRESET_MEETINGS: Array<{ label: string; title: string; notes: string }> = [
  {
    label: 'Product Sync',
    title: 'Product Weekly Sync',
    notes: `Attendees: Maya Lin, David Park, Elena Rostova

- [ ] @Maya Lin finalize onboarding copy and pricing tiers by Friday (high priority)
- [ ] @David Park deploy staging webhook queue and verify retry limits by Dec 12
- Elena Rostova will send the SOC2 vendor checklist to legal before next Tuesday
- Decision: Keep self-serve trial at 14 days for initial rollout.`,
  },
  {
    label: 'Client Kickoff',
    title: 'Northwind Client Onboarding',
    notes: `Attendees: Maya Lin, Elena Rostova

TODO: Maya Lin to share API sandbox credentials with Northwind engineering by Wednesday (urgent)
Action: Elena Rostova will schedule the weekly Tuesday implementation review starting Dec 15
- [ ] Review customer security questionnaire before Friday`,
  },
  {
    label: 'Sprint Retro',
    title: 'Q4 Sprint 12 Retrospective',
    notes: `Attendees: David Park, Maya Lin

- David Park to add retry backoff metrics to webhook worker by tomorrow (high)
- @Maya Lin draft release changelog for customer newsletter by Thursday
- Decision: Freeze non-critical schema migrations during launch week.`,
  },
];

export function Workspace({
  user,
  token,
  workspaces,
  activeWorkspaceId,
  initialDraftNotes,
  onBackToWebsite,
  onSignOut,
  onWorkspacesChanged,
  onActiveWorkspaceChanged,
  onUserUpdated,
}: WorkspaceProps) {
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('builder');

  // Persisted collections
  const [attendees, setAttendees] = useState<Attendee[]>([]);
  const [meetings, setMeetings] = useState<MeetingFollowUp[]>([]);
  const [slackChannels, setSlackChannels] = useState<SlackChannel[]>([]);
  const [deliveryLogs, setDeliveryLogs] = useState<DeliveryLog[]>([]);
  const [members, setMembers] = useState<WorkspaceMember[]>([]);
  const [emailServerConfig, setEmailServerConfig] = useState<{
    configured: boolean;
    provider: 'resend' | 'smtp' | 'none';
  }>({ configured: false, provider: 'none' });
  const [loadingWorkspace, setLoadingWorkspace] = useState(true);
  const [globalError, setGlobalError] = useState('');

  // Builder state
  const [editingMeetingId, setEditingMeetingId] = useState<string | undefined>(undefined);
  const [meetingTitle, setMeetingTitle] = useState('Weekly Team Sync');
  const [meetingDate, setMeetingDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [rawNotes, setRawNotes] = useState(
    initialDraftNotes || PRESET_MEETINGS[0].notes
  );
  const [summary, setSummary] = useState('');
  const [parserMode, setParserMode] = useState<ParserMode>('rules');
  const [actionItems, setActionItems] = useState<ActionItem[]>([]);
  const [parsing, setParsing] = useState(false);
  const [parseError, setParseError] = useState('');
  const [savingMeeting, setSavingMeeting] = useState(false);
  const [saveNotice, setSaveNotice] = useState('');

  // Delivery state
  const [deliveryTab, setDeliveryTab] = useState<DeliveryTab>('email');
  const [selectedSlackId, setSelectedSlackId] = useState('');
  const [inlineWebhookUrl, setInlineWebhookUrl] = useState('');
  const [sendingSlack, setSendingSlack] = useState(false);
  const [slackResult, setSlackResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [sendingEmail, setSendingEmail] = useState(false);
  const [emailPayloads, setEmailPayloads] = useState<PreparedEmailPayload[]>([]);
  const [emailResultMessage, setEmailResultMessage] = useState('');
  const [copiedEmailIdx, setCopiedEmailIdx] = useState<number | null>(null);

  // History filter
  const [historyFilter, setHistoryFilter] = useState<'all' | 'draft' | 'dispatched'>('all');
  const [historySearch, setHistorySearch] = useState('');

  // Add attendee form
  const [newAttName, setNewAttName] = useState('');
  const [newAttEmail, setNewAttEmail] = useState('');
  const [newAttSlack, setNewAttSlack] = useState('');
  const [newAttRole, setNewAttRole] = useState('');
  const [attError, setAttError] = useState('');
  const [addingAtt, setAddingAtt] = useState(false);

  // Add Slack channel form
  const [newSlkLabel, setNewSlkLabel] = useState('');
  const [newSlkChannel, setNewSlkChannel] = useState('#team-followups');
  const [newSlkUrl, setNewSlkUrl] = useState('');
  const [slkError, setSlkError] = useState('');
  const [addingSlk, setAddingSlk] = useState(false);

  const authHeaders = useMemo(
    () => ({
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    }),
    [token]
  );

  // Builds a workspace-scoped URL for API calls. Server reads `?workspace=`
  // first, falling back to the user's default workspace if absent. When no
  // workspace is active (initial empty state), falls through to the default.
  const wsUrl = useCallback(
    (path: string): string => {
      if (!activeWorkspaceId) return path;
      const sep = path.includes('?') ? '&' : '?';
      return `${path}${sep}workspace=${encodeURIComponent(activeWorkspaceId)}`;
    },
    [activeWorkspaceId]
  );

  // Settings tab form state
  const [profileName, setProfileName] = useState(user.name);
  const [profileEmail, setProfileEmail] = useState(user.email);
  const [profileCurrentPw, setProfileCurrentPw] = useState('');
  const [profileSaving, setProfileSaving] = useState(false);
  const [profileNotice, setProfileNotice] = useState('');
  const [profileError, setProfileError] = useState('');
  const [workspaceNameEdit, setWorkspaceNameEdit] = useState('');
  const [workspaceRenaming, setWorkspaceRenaming] = useState(false);
  const [workspaceRenameError, setWorkspaceRenameError] = useState('');
  const [pwCurrent, setPwCurrent] = useState('');
  const [pwNext, setPwNext] = useState('');
  const [pwSaving, setPwSaving] = useState(false);
  const [pwNotice, setPwNotice] = useState('');
  const [pwError, setPwError] = useState('');
  const [deleteConfirm, setDeleteConfirm] = useState('');
  const [deleteAccountBusy, setDeleteAccountBusy] = useState(false);
  const [deleteAccountError, setDeleteAccountError] = useState('');
  const [deleteWorkspaceConfirm, setDeleteWorkspaceConfirm] = useState('');
  const [deleteWorkspaceBusy, setDeleteWorkspaceBusy] = useState(false);
  const [deleteWorkspaceError, setDeleteWorkspaceError] = useState('');
  const [newWorkspaceName, setNewWorkspaceName] = useState('');
  const [newWorkspaceBusy, setNewWorkspaceBusy] = useState(false);
  const [newWorkspaceError, setNewWorkspaceError] = useState('');
  const [workspaceMenuOpen, setWorkspaceMenuOpen] = useState(false);

  // Members + invites state
  const [inviteRoleChoice, setInviteRoleChoice] = useState<'admin' | 'member'>('member');
  const [inviteUrl, setInviteUrl] = useState('');
  const [inviteBusy, setInviteBusy] = useState(false);
  const [inviteError, setInviteError] = useState('');
  const [copiedInvite, setCopiedInvite] = useState(false);
  const [memberBusyUserId, setMemberBusyUserId] = useState<string | null>(null);
  const [memberActionError, setMemberActionError] = useState('');

  // Phase D — audit log, API tokens, avatar
  const [auditEvents, setAuditEvents] = useState<AuditEvent[]>([]);
  const [auditTotal, setAuditTotal] = useState(0);
  const [auditBusy, setAuditBusy] = useState(false);
  const [auditError, setAuditError] = useState('');
  const [apiTokens, setApiTokens] = useState<ApiToken[]>([]);
  const [newTokenLabel, setNewTokenLabel] = useState('');
  const [newTokenScopes, setNewTokenScopes] = useState<ApiTokenScope[]>([
    'read',
    'write',
    'dispatch',
  ]);
  const [newTokenExpiry, setNewTokenExpiry] = useState('');
  const [tokenBusy, setTokenBusy] = useState(false);
  const [tokenError, setTokenError] = useState('');
  const [revealedToken, setRevealedToken] = useState<CreatedApiToken | null>(null);
  const [avatarDataUrl, setAvatarDataUrl] = useState<string | null>(null);
  const [avatarUploading, setAvatarUploading] = useState(false);
  const [avatarError, setAvatarError] = useState('');

  const activeWorkspace = workspaces.find((w) => w.id === activeWorkspaceId);
  const role: WorkspaceRole | null = activeWorkspace?.role ?? null;
  const canManageWorkspace = role === 'owner' || role === 'admin';
  const isOwner = role === 'owner';

  // Keep the profile form in sync with the upstream user (e.g., after save
  // or after rehydration on mount). Without this, stale typed values would
  // re-render the form on every user change.
  useEffect(() => {
    setProfileName(user.name);
    setProfileEmail(user.email);
  }, [user.id, user.name, user.email]);

  const loadWorkspaceData = useCallback(async () => {
    setLoadingWorkspace(true);
    setGlobalError('');
    try {
      const [meRes, attRes, mtgRes, slkRes, logRes, memRes] = await Promise.all([
        fetch('/api/auth/me', { headers: { Authorization: `Bearer ${token}` } }),
        fetch(wsUrl('/api/attendees'), { headers: { Authorization: `Bearer ${token}` } }),
        fetch(wsUrl('/api/meetings'), { headers: { Authorization: `Bearer ${token}` } }),
        fetch(wsUrl('/api/slack-channels'), { headers: { Authorization: `Bearer ${token}` } }),
        fetch(wsUrl('/api/delivery-logs'), { headers: { Authorization: `Bearer ${token}` } }),
        fetch(wsUrl(`/api/workspaces/${activeWorkspaceId}/members`), { headers: { Authorization: `Bearer ${token}` } }),
      ]);

      if (meRes.status === 401) {
        onSignOut();
        return;
      }

      const meData = (await meRes.json()) as {
        emailConfig?: { configured: boolean; provider: 'resend' | 'smtp' | 'none' };
      };
      const attData = (await attRes.json()) as { attendees?: Attendee[] };
      const mtgData = (await mtgRes.json()) as { meetings?: MeetingFollowUp[] };
      const slkData = (await slkRes.json()) as { channels?: SlackChannel[] };
      const logData = (await logRes.json()) as { logs?: DeliveryLog[] };
      const memData = (await memRes.json()) as { members?: WorkspaceMember[] };

      if (meData.emailConfig) setEmailServerConfig(meData.emailConfig);
      setAttendees(attData.attendees || []);
      const fetchedMeetings = mtgData.meetings || [];
      setMeetings(fetchedMeetings);
      const fetchedChannels = slkData.channels || [];
      setSlackChannels(fetchedChannels);
      if (fetchedChannels.length > 0) {
        setSelectedSlackId((prev) => prev || fetchedChannels[0].id);
      }
      setDeliveryLogs(logData.logs || []);
      setMembers(memData.members || []);

      // If user arrived from landing sandbox with draft notes, keep them; otherwise load latest draft
      if (!initialDraftNotes && fetchedMeetings.length > 0) {
        const first = fetchedMeetings[0];
        setEditingMeetingId(first.id);
        setMeetingTitle(first.title);
        setMeetingDate(first.meetingDate);
        setRawNotes(first.rawNotes);
        setSummary(first.summary);
        setParserMode(first.parserMode);
        setActionItems(first.actionItems);
      }
    } catch {
      setGlobalError('Could not load workspace data from server.');
    } finally {
      setLoadingWorkspace(false);
    }
  }, [initialDraftNotes, onSignOut, token, wsUrl]);

  useEffect(() => {
    void loadWorkspaceData();
  }, [loadWorkspaceData]);

  // Re-fetch the members list every time the Owner opens the Members tab.
  // Without this the Owner keeps seeing a stale list until they reload —
  // they have no other signal that someone redeemed an invite in another
  // tab.
  useEffect(() => {
    if (activeTab !== 'members') return;
    let cancelled = false;
    (async () => {
      try {
        const r = await fetch(
          wsUrl(`/api/workspaces/${activeWorkspaceId}/members`),
          { headers: { Authorization: `Bearer ${token}` } }
        );
        if (cancelled || !r.ok) return;
        const data = (await r.json()) as { members?: WorkspaceMember[] };
        setMembers(data.members ?? []);
      } catch {
        // Network blip — keep the existing list; user can retry by switching tabs.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [activeTab, activeWorkspaceId, token, wsUrl]);

  // Audit log fetcher — Owner/Admin only.
  useEffect(() => {
    if (activeTab !== 'activity') return;
    let cancelled = false;
    setAuditBusy(true);
    setAuditError('');
    (async () => {
      try {
        const r = await fetch(
          wsUrl(`/api/workspaces/${activeWorkspaceId}/audit-log?limit=200`),
          { headers: { Authorization: `Bearer ${token}` } }
        );
        if (cancelled) return;
        if (!r.ok) {
          setAuditError('Could not load audit log.');
          return;
        }
        const data = (await r.json()) as {
          events?: AuditEvent[];
          total?: number;
        };
        setAuditEvents(data.events ?? []);
        setAuditTotal(data.total ?? 0);
      } catch {
        if (!cancelled) setAuditError('Network error while loading audit log.');
      } finally {
        if (!cancelled) setAuditBusy(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [activeTab, activeWorkspaceId, token, wsUrl]);

  // API tokens fetcher — Owner/Admin only.
  useEffect(() => {
    if (activeTab !== 'tokens') return;
    let cancelled = false;
    (async () => {
      try {
        const r = await fetch(
          wsUrl(`/api/workspaces/${activeWorkspaceId}/api-tokens`),
          { headers: { Authorization: `Bearer ${token}` } }
        );
        if (cancelled) return;
        if (!r.ok) return;
        const data = (await r.json()) as { tokens?: ApiToken[] };
        setApiTokens(data.tokens ?? []);
      } catch {
        // ignored
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [activeTab, activeWorkspaceId, token, wsUrl]);

  // Load the user's avatar bytes (if any) once on mount. The bytes are kept
  // in component state and rendered via a data: URL — no separate request
  // per render.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const r = await fetch(`/api/auth/avatar/${user.id}`);
        if (cancelled || !r.ok) return;
        const blob = await r.blob();
        const reader = new FileReader();
        reader.onload = () => {
          if (!cancelled && typeof reader.result === 'string') {
            setAvatarDataUrl(reader.result);
          }
        };
        reader.readAsDataURL(blob);
      } catch {
        // No avatar — fall back to initials.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [user.id]);

  // When the user switches workspaces, wipe per-workspace state so we don't
  // briefly flash the previous workspace's data while the new fetch lands.
  useEffect(() => {
    setAttendees([]);
    setMeetings([]);
    setSlackChannels([]);
    setDeliveryLogs([]);
    setMembers([]);
    setSelectedSlackId('');
    setActionItems([]);
    setSummary('');
    setEditingMeetingId(undefined);
    setEmailPayloads([]);
    setSlackResult(null);
    setEmailResultMessage('');
    // workspaceNameEdit syncs with the new active workspace name.
    const w = workspaces.find((x) => x.id === activeWorkspaceId);
    setWorkspaceNameEdit(w?.name ?? '');
  }, [activeWorkspaceId, workspaces]);

  // If initialDraftNotes was passed from landing sandbox, auto-run rule parser once loaded
  useEffect(() => {
    if (initialDraftNotes && !loadingWorkspace && actionItems.length === 0) {
      void handleParseNotes('rules');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialDraftNotes, loadingWorkspace]);

  async function handleParseNotes(overrideMode?: ParserMode) {
    const modeToUse = overrideMode || parserMode;
    if (overrideMode) setParserMode(overrideMode);
    setParseError('');
    setParsing(true);
    setSlackResult(null);
    setEmailPayloads([]);
    setEmailResultMessage('');

    try {
      const res = await fetch(wsUrl('/api/parse-notes'), {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          notes: rawNotes,
          title: meetingTitle,
          mode: modeToUse,
        }),
      });
      const data = (await res.json()) as {
        summary?: string;
        actionItems?: ActionItem[];
        error?: string;
      };
      if (!res.ok) {
        setParseError(data.error || 'Parsing failed.');
        setParsing(false);
        return;
      }
      setSummary(data.summary || '');
      setActionItems(data.actionItems || []);
    } catch {
      setParseError('Network error while parsing meeting notes.');
    } finally {
      setParsing(false);
    }
  }

  async function handleSaveMeeting(statusOverride?: 'draft' | 'dispatched'): Promise<string | undefined> {
    setSavingMeeting(true);
    setSaveNotice('');
    try {
      const res = await fetch(wsUrl('/api/meetings'), {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          id: editingMeetingId,
          title: meetingTitle,
          meetingDate,
          rawNotes,
          summary,
          parserMode,
          actionItems,
          status: statusOverride || 'draft',
        }),
      });
      const data = (await res.json()) as { meeting?: MeetingFollowUp; error?: string };
      if (!res.ok || !data.meeting) {
        setGlobalError(data.error || 'Could not save meeting.');
        return undefined;
      }
      const saved = data.meeting;
      setEditingMeetingId(saved.id);
      setMeetings((prev) => {
        const exists = prev.some((m) => m.id === saved.id);
        return exists ? prev.map((m) => (m.id === saved.id ? saved : m)) : [saved, ...prev];
      });
      setSaveNotice('Saved');
      setTimeout(() => setSaveNotice(''), 2500);
      return saved.id;
    } catch {
      setGlobalError('Failed to save meeting.');
      return undefined;
    } finally {
      setSavingMeeting(false);
    }
  }

  function startNewBlankMeeting() {
    setEditingMeetingId(undefined);
    setMeetingTitle('New Team Follow-up');
    setMeetingDate(new Date().toISOString().slice(0, 10));
    setRawNotes('');
    setSummary('');
    setActionItems([]);
    setParseError('');
    setSlackResult(null);
    setEmailPayloads([]);
    setEmailResultMessage('');
    setActiveTab('builder');
  }

  function loadMeetingIntoBuilder(mtg: MeetingFollowUp) {
    setEditingMeetingId(mtg.id);
    setMeetingTitle(mtg.title);
    setMeetingDate(mtg.meetingDate);
    setRawNotes(mtg.rawNotes);
    setSummary(mtg.summary);
    setParserMode(mtg.parserMode);
    setActionItems(mtg.actionItems);
    setParseError('');
    setSlackResult(null);
    setEmailPayloads([]);
    setEmailResultMessage('');
    setActiveTab('builder');
  }

  async function handleDeleteMeeting(id: string) {
    try {
      const res = await fetch(`/api/meetings/${id}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.ok) {
        setMeetings((prev) => prev.filter((m) => m.id !== id));
        if (editingMeetingId === id) {
          setEditingMeetingId(undefined);
        }
      }
    } catch {
      setGlobalError('Could not delete meeting.');
    }
  }

  function updateActionItem(id: string, patch: Partial<ActionItem>) {
    setActionItems((prev) => prev.map((it) => (it.id === id ? { ...it, ...patch } : it)));
  }

  function handleSelectAssigneeFromDirectory(itemId: string, attendeeId: string) {
    if (attendeeId === '__unassigned__') {
      updateActionItem(itemId, {
        assigneeName: 'Unassigned',
        assigneeEmail: '',
        slackHandle: '',
      });
      return;
    }
    const found = attendees.find((a) => a.id === attendeeId);
    if (found) {
      updateActionItem(itemId, {
        assigneeName: found.name,
        assigneeEmail: found.email,
        slackHandle: found.slackHandle,
      });
    }
  }

  function handleAddBlankItem() {
    const newItem: ActionItem = {
      id: `act_${Date.now()}`,
      task: '',
      assigneeName: attendees[0]?.name || user.name,
      assigneeEmail: attendees[0]?.email || user.email,
      slackHandle: attendees[0]?.slackHandle || '',
      dueDate: 'Friday',
      priority: 'medium',
      context: '',
      selected: true,
      completed: false,
    };
    setActionItems((prev) => [...prev, newItem]);
  }

  function handleRemoveItem(id: string) {
    setActionItems((prev) => prev.filter((it) => it.id !== id));
  }

  const selectedItems = useMemo(
    () => actionItems.filter((it) => it.selected && it.task.trim().length > 0),
    [actionItems]
  );

  const groupedByAssignee = useMemo(() => {
    const map = new Map<
      string,
      { name: string; email: string; slackHandle: string; count: number; items: ActionItem[] }
    >();
    for (const item of selectedItems) {
      const key = item.assigneeName || 'Unassigned';
      const current = map.get(key) || {
        name: key,
        email: item.assigneeEmail,
        slackHandle: item.slackHandle,
        count: 0,
        items: [],
      };
      current.count += 1;
      if (!current.email && item.assigneeEmail) current.email = item.assigneeEmail;
      if (!current.slackHandle && item.slackHandle) current.slackHandle = item.slackHandle;
      current.items.push(item);
      map.set(key, current);
    }
    return Array.from(map.values());
  }, [selectedItems]);

  async function handleSendSlack() {
    setSlackResult(null);
    const savedChannel = slackChannels.find((c) => c.id === selectedSlackId);
    const webhookUrl = inlineWebhookUrl.trim() || savedChannel?.webhookUrl || '';
    const channelLabel = inlineWebhookUrl.trim()
      ? 'Custom Webhook'
      : savedChannel
      ? `${savedChannel.label} (${savedChannel.channelName})`
      : 'Slack';

    if (!webhookUrl) {
      setSlackResult({
        ok: false,
        message: 'Select a saved Slack channel or paste a Slack Incoming Webhook URL.',
      });
      return;
    }

    setSendingSlack(true);
    try {
      const savedId = await handleSaveMeeting();
      const res = await fetch(wsUrl('/api/deliver/slack'), {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          webhookUrl,
          channelLabel,
          meetingId: savedId || editingMeetingId || '',
          meetingTitle,
          meetingDate,
          summary,
          items: selectedItems,
        }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        detail?: string;
        error?: string;
        log?: DeliveryLog;
      };
      if (data.log) {
        setDeliveryLogs((prev) => [data.log!, ...prev]);
      }
      if (!res.ok) {
        setSlackResult({ ok: false, message: data.error || 'Slack delivery failed.' });
      } else {
        setSlackResult({ ok: true, message: data.detail || 'Sent to Slack.' });
        setMeetings((prev) =>
          prev.map((m) => (m.id === (savedId || editingMeetingId) ? { ...m, status: 'dispatched' } : m))
        );
      }
    } catch {
      setSlackResult({ ok: false, message: 'Network error while sending to Slack.' });
    } finally {
      setSendingSlack(false);
    }
  }

  async function handleSendEmail() {
    setEmailResultMessage('');
    setEmailPayloads([]);
    setSendingEmail(true);
    try {
      const savedId = await handleSaveMeeting();
      const res = await fetch(wsUrl('/api/deliver/email'), {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          meetingId: savedId || editingMeetingId || '',
          meetingTitle,
          meetingDate,
          summary,
          items: selectedItems,
        }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        payloads?: PreparedEmailPayload[];
        log?: DeliveryLog;
        error?: string;
      };
      if (data.log) {
        setDeliveryLogs((prev) => [data.log!, ...prev]);
      }
      if (!res.ok) {
        setEmailResultMessage(data.error || 'Email preparation failed.');
        setSendingEmail(false);
        return;
      }
      setEmailPayloads(data.payloads || []);
      setEmailResultMessage(data.log?.detail || 'Follow-up emails ready.');
      setMeetings((prev) =>
        prev.map((m) => (m.id === (savedId || editingMeetingId) ? { ...m, status: 'dispatched' } : m))
      );
    } catch {
      setEmailResultMessage('Network error while preparing attendee emails.');
    } finally {
      setSendingEmail(false);
    }
  }

  function downloadEml(payload: PreparedEmailPayload) {
    const blob = new Blob([payload.emlContent], { type: 'message/rfc822;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `followup-${payload.toName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.eml`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  async function copyEmailBody(idx: number, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedEmailIdx(idx);
      setTimeout(() => setCopiedEmailIdx(null), 2000);
    } catch {
      // ignore clipboard errors
    }
  }

  async function handleAddAttendee(e: React.FormEvent) {
    e.preventDefault();
    setAttError('');
    setAddingAtt(true);
    try {
      const res = await fetch(wsUrl('/api/attendees'), {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          name: newAttName,
          email: newAttEmail,
          slackHandle: newAttSlack,
          role: newAttRole,
        }),
      });
      const data = (await res.json()) as { attendee?: Attendee; error?: string };
      if (!res.ok || !data.attendee) {
        setAttError(data.error || 'Could not add team member.');
        setAddingAtt(false);
        return;
      }
      setAttendees((prev) => [data.attendee!, ...prev]);
      setNewAttName('');
      setNewAttEmail('');
      setNewAttSlack('');
      setNewAttRole('');
    } catch {
      setAttError('Network error while adding attendee.');
    } finally {
      setAddingAtt(false);
    }
  }

  async function handleDeleteAttendee(id: string) {
    const res = await fetch(`/api/attendees/${id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    });
    if (res.ok) {
      setAttendees((prev) => prev.filter((a) => a.id !== id));
    }
  }

  async function handleAddSlackChannel(e: React.FormEvent) {
    e.preventDefault();
    setSlkError('');
    setAddingSlk(true);
    try {
      const res = await fetch(wsUrl('/api/slack-channels'), {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          label: newSlkLabel,
          channelName: newSlkChannel,
          webhookUrl: newSlkUrl,
        }),
      });
      const data = (await res.json()) as { channel?: SlackChannel; error?: string };
      if (!res.ok || !data.channel) {
        setSlkError(data.error || 'Could not save Slack channel.');
        setAddingSlk(false);
        return;
      }
      setSlackChannels((prev) => [data.channel!, ...prev]);
      setSelectedSlackId(data.channel.id);
      setNewSlkLabel('');
      setNewSlkChannel('#team-followups');
      setNewSlkUrl('');
    } catch {
      setSlkError('Network error while saving Slack channel.');
    } finally {
      setAddingSlk(false);
    }
  }

  async function handleDeleteSlackChannel(id: string) {
    const res = await fetch(`/api/slack-channels/${id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    });
    if (res.ok) {
      setSlackChannels((prev) => prev.filter((c) => c.id !== id));
      if (selectedSlackId === id) setSelectedSlackId('');
    }
  }

  const filteredMeetings = useMemo(() => {
    return meetings.filter((m) => {
      if (historyFilter !== 'all' && m.status !== historyFilter) return false;
      if (
        historySearch.trim() &&
        !m.title.toLowerCase().includes(historySearch.toLowerCase()) &&
        !m.rawNotes.toLowerCase().includes(historySearch.toLowerCase())
      ) {
        return false;
      }
      return true;
    });
  }, [meetings, historyFilter, historySearch]);

  const tabTitles: Record<WorkspaceTab, string> = {
    builder: 'Follow-Up Builder',
    meetings: 'Meeting History',
    team: 'Team Directory',
    channels: 'Delivery Channels & Logs',
    members: 'Members & Invites',
    activity: 'Workspace Activity',
    tokens: 'API Tokens',
    settings: 'Account & Workspace Settings',
  };

  return (
    <div className="min-h-screen bg-[#FAFAFA] text-neutral-900 flex flex-col lg:flex-row">
      {/* Sidebar */}
      <aside className="w-full lg:w-64 bg-white border-b lg:border-b-0 lg:border-r border-neutral-200 flex flex-col justify-between shrink-0">
        <div>
          <div className="h-16 px-5 border-b border-neutral-200 flex items-center justify-between">
            <span className="font-display text-lg font-bold tracking-tight text-neutral-900 whitespace-nowrap">
              Briefline
            </span>
            <button
              type="button"
              onClick={onBackToWebsite}
              className="inline-flex items-center gap-1 text-xs font-medium text-neutral-500 hover:text-neutral-900 transition-colors whitespace-nowrap"
              title="View public website"
            >
              <Globe className="w-3.5 h-3.5" />
              <span>Site</span>
            </button>
          </div>

          <div className="p-3">
            <div className="px-2.5 py-2 mb-2 flex items-start gap-3">
              {avatarDataUrl ? (
                <img
                  src={avatarDataUrl}
                  alt={user.name}
                  className="w-9 h-9 rounded-full object-cover border border-neutral-200 shrink-0"
                />
              ) : (
                <div
                  aria-hidden="true"
                  className="w-9 h-9 rounded-full bg-[#1D4ED8]/10 border border-[#1D4ED8]/20 flex items-center justify-center text-xs font-bold text-[#1D4ED8] shrink-0"
                >
                  {user.name
                    .split(/\s+/)
                    .map((p) => p[0])
                    .join('')
                    .slice(0, 2)
                    .toUpperCase()}
                </div>
              )}
              <div className="flex-1 min-w-0">
                <div className="text-xs font-semibold text-neutral-900 truncate">
                  {user.name}
                </div>
                <div className="text-xs text-neutral-500 truncate">{user.email}</div>
                <div className="text-[10px] font-mono uppercase text-neutral-400 mt-1 truncate">
                  {activeWorkspace?.name ?? user.workspaceName}
                  {role ? ` · ${role}` : ''}
                </div>
              </div>
            </div>

            <nav className="flex lg:flex-col gap-1 overflow-x-auto pb-1 lg:pb-0">
              <button
                type="button"
                onClick={() => setActiveTab('builder')}
                className={`flex items-center gap-2.5 px-3 py-2 text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 ${
                  activeTab === 'builder'
                    ? 'bg-[#1D4ED8]/10 text-[#1D4ED8]'
                    : 'text-neutral-600 hover:bg-neutral-100 hover:text-neutral-900'
                }`}
              >
                <FileText className="w-4 h-4 shrink-0" />
                <span>Follow-Up Builder</span>
              </button>

              <button
                type="button"
                onClick={() => setActiveTab('meetings')}
                className={`flex items-center justify-between gap-2.5 px-3 py-2 text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 ${
                  activeTab === 'meetings'
                    ? 'bg-[#1D4ED8]/10 text-[#1D4ED8]'
                    : 'text-neutral-600 hover:bg-neutral-100 hover:text-neutral-900'
                }`}
              >
                <span className="flex items-center gap-2.5">
                  <History className="w-4 h-4 shrink-0" />
                  <span>Meeting History</span>
                </span>
                <span className="font-mono text-xs tabular-nums opacity-75">{meetings.length}</span>
              </button>

              <button
                type="button"
                onClick={() => setActiveTab('team')}
                className={`flex items-center justify-between gap-2.5 px-3 py-2 text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 ${
                  activeTab === 'team'
                    ? 'bg-[#1D4ED8]/10 text-[#1D4ED8]'
                    : 'text-neutral-600 hover:bg-neutral-100 hover:text-neutral-900'
                }`}
              >
                <span className="flex items-center gap-2.5">
                  <Users className="w-4 h-4 shrink-0" />
                  <span>Team Directory</span>
                </span>
                <span className="font-mono text-xs tabular-nums opacity-75">{attendees.length}</span>
              </button>

              <button
                type="button"
                onClick={() => setActiveTab('channels')}
                className={`flex items-center justify-between gap-2.5 px-3 py-2 text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 ${
                  activeTab === 'channels'
                    ? 'bg-[#1D4ED8]/10 text-[#1D4ED8]'
                    : 'text-neutral-600 hover:bg-neutral-100 hover:text-neutral-900'
                }`}
              >
                <span className="flex items-center gap-2.5">
                  <Settings2 className="w-4 h-4 shrink-0" />
                  <span>Channels &amp; Logs</span>
                </span>
                <span className="font-mono text-xs tabular-nums opacity-75">
                  {deliveryLogs.length}
                </span>
              </button>

              <button
                type="button"
                onClick={() => setActiveTab('members')}
                className={`flex items-center justify-between gap-2.5 px-3 py-2 text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 ${
                  activeTab === 'members'
                    ? 'bg-[#1D4ED8]/10 text-[#1D4ED8]'
                    : 'text-neutral-600 hover:bg-neutral-100 hover:text-neutral-900'
                }`}
              >
                <span className="flex items-center gap-2.5">
                  <UserPlus className="w-4 h-4 shrink-0" />
                  <span>Members</span>
                </span>
                <span className="font-mono text-xs tabular-nums opacity-75">
                  {members.length}
                </span>
              </button>

              {canManageWorkspace && (
                <button
                  type="button"
                  onClick={() => setActiveTab('activity')}
                  className={`flex items-center justify-between gap-2.5 px-3 py-2 text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 ${
                    activeTab === 'activity'
                      ? 'bg-[#1D4ED8]/10 text-[#1D4ED8]'
                      : 'text-neutral-600 hover:bg-neutral-100 hover:text-neutral-900'
                  }`}
                >
                  <span className="flex items-center gap-2.5">
                    <History className="w-4 h-4 shrink-0" />
                    <span>Activity</span>
                  </span>
                </button>
              )}

              {canManageWorkspace && (
                <button
                  type="button"
                  onClick={() => setActiveTab('tokens')}
                  className={`flex items-center justify-between gap-2.5 px-3 py-2 text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 ${
                    activeTab === 'tokens'
                      ? 'bg-[#1D4ED8]/10 text-[#1D4ED8]'
                      : 'text-neutral-600 hover:bg-neutral-100 hover:text-neutral-900'
                  }`}
                >
                  <span className="flex items-center gap-2.5">
                    <Globe className="w-4 h-4 shrink-0" />
                    <span>API Tokens</span>
                  </span>
                  <span className="font-mono text-xs tabular-nums opacity-75">
                    {apiTokens.length}
                  </span>
                </button>
              )}

              <button
                type="button"
                onClick={() => setActiveTab('settings')}
                className={`flex items-center justify-between gap-2.5 px-3 py-2 text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 ${
                  activeTab === 'settings'
                    ? 'bg-[#1D4ED8]/10 text-[#1D4ED8]'
                    : 'text-neutral-600 hover:bg-neutral-100 hover:text-neutral-900'
                }`}
              >
                <span className="flex items-center gap-2.5">
                  <Lock className="w-4 h-4 shrink-0" />
                  <span>Settings</span>
                </span>
              </button>
            </nav>
          </div>
        </div>

        <div className="hidden lg:block p-3 border-t border-neutral-200">
          <button
            type="button"
            onClick={onSignOut}
            className="w-full flex items-center gap-2.5 px-3 py-2 text-xs font-medium text-neutral-600 hover:text-neutral-900 hover:bg-neutral-100 rounded-lg transition-colors whitespace-nowrap"
          >
            <LogOut className="w-4 h-4" />
            <span>Sign Out</span>
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Top Breadcrumb Header */}
        <header className="h-16 px-6 bg-white border-b border-neutral-200 flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-center gap-2 text-sm min-w-0">
            {/* Workspace switcher: shows the current workspace name and
                opens a dropdown of every workspace the user belongs to,
                plus a "Create new workspace" action. */}
            <div className="relative">
              <button
                type="button"
                onClick={() => setWorkspaceMenuOpen((v) => !v)}
                className="inline-flex items-center gap-1.5 px-2 py-1 text-sm text-neutral-700 hover:bg-neutral-100 rounded-md transition-colors max-w-[260px]"
                aria-haspopup="menu"
                aria-expanded={workspaceMenuOpen}
              >
                <span className="truncate font-medium">
                  {activeWorkspace?.name ?? user.workspaceName}
                </span>
                <ChevronDown className="w-3.5 h-3.5 shrink-0" />
              </button>
              {workspaceMenuOpen && (
                <>
                  {/* Backdrop catches outside clicks. */}
                  <div
                    className="fixed inset-0 z-10"
                    onClick={() => setWorkspaceMenuOpen(false)}
                  />
                  <div className="absolute left-0 top-full mt-1 z-20 w-72 bg-white border border-neutral-200 rounded-lg shadow-lg overflow-hidden">
                    <div className="px-3 py-2 text-[10px] uppercase tracking-wide text-neutral-500 font-medium bg-neutral-50 border-b border-neutral-200">
                      Your Workspaces
                    </div>
                    <ul className="max-h-72 overflow-y-auto">
                      {workspaces.map((w) => (
                        <li key={w.id}>
                          <button
                            type="button"
                            onClick={() => {
                              onActiveWorkspaceChanged(w.id);
                              setActiveTab('builder');
                              setWorkspaceMenuOpen(false);
                            }}
                            className={`w-full text-left px-3 py-2 text-xs flex items-center justify-between hover:bg-neutral-50 transition-colors ${
                              w.id === activeWorkspaceId
                                ? 'bg-[#1D4ED8]/5 text-[#1D4ED8]'
                                : 'text-neutral-700'
                            }`}
                          >
                            <span className="truncate">{w.name}</span>
                            <span className="ml-2 px-1.5 py-0.5 text-[10px] font-medium uppercase rounded bg-neutral-100 text-neutral-600">
                              {w.role}
                            </span>
                          </button>
                        </li>
                      ))}
                    </ul>
                    <div className="border-t border-neutral-200 p-2 bg-neutral-50">
                      <div className="flex items-center gap-1.5">
                        <input
                          type="text"
                          value={newWorkspaceName}
                          onChange={(e) => setNewWorkspaceName(e.target.value)}
                          placeholder="New workspace name"
                          maxLength={80}
                          className="flex-1 px-2 py-1 text-xs bg-white border border-neutral-300 rounded-md focus:outline-none focus:border-[#1D4ED8]"
                        />
                        <button
                          type="button"
                          disabled={newWorkspaceBusy || newWorkspaceName.trim().length === 0}
                          onClick={async () => {
                            setNewWorkspaceBusy(true);
                            setNewWorkspaceError('');
                            try {
                              const r = await fetch('/api/workspaces', {
                                method: 'POST',
                                headers: authHeaders,
                                body: JSON.stringify({ name: newWorkspaceName }),
                              });
                              const data = (await r.json()) as {
                                workspace?: WorkspaceMembership;
                                error?: string;
                              };
                              if (!r.ok || !data.workspace) {
                                setNewWorkspaceError(data.error || 'Could not create workspace.');
                                return;
                              }
                              const next = [...workspaces, data.workspace];
                              onWorkspacesChanged(next);
                              onActiveWorkspaceChanged(data.workspace.id);
                              setNewWorkspaceName('');
                              setWorkspaceMenuOpen(false);
                              setActiveTab('builder');
                            } catch {
                              setNewWorkspaceError('Network error while creating workspace.');
                            } finally {
                              setNewWorkspaceBusy(false);
                            }
                          }}
                          className="px-2 py-1 text-xs font-semibold text-white bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:opacity-60 rounded-md whitespace-nowrap"
                        >
                          {newWorkspaceBusy ? '...' : 'Create'}
                        </button>
                      </div>
                      {newWorkspaceError && (
                        <p className="mt-1 text-[10px] text-red-700">{newWorkspaceError}</p>
                      )}
                    </div>
                  </div>
                </>
              )}
            </div>
            <span className="text-neutral-300" aria-hidden="true">
              /
            </span>
            <h1 className="font-display font-semibold text-neutral-900 truncate">
              {tabTitles[activeTab]}
            </h1>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            {activeTab === 'builder' && (
              <>
                <button
                  type="button"
                  onClick={startNewBlankMeeting}
                  className="px-3 py-1.5 text-xs font-medium text-neutral-700 bg-neutral-100 hover:bg-neutral-200 rounded-lg transition-colors whitespace-nowrap shrink-0"
                >
                  New Blank Note
                </button>
                <button
                  type="button"
                  onClick={() => void handleSaveMeeting()}
                  disabled={savingMeeting}
                  className="px-3.5 py-1.5 text-xs font-semibold text-white bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap shrink-0"
                >
                  {savingMeeting ? 'Saving...' : saveNotice || 'Save Draft'}
                </button>
              </>
            )}
            <button
              type="button"
              onClick={onSignOut}
              className="lg:hidden px-3 py-1.5 text-xs font-medium text-neutral-600 hover:text-neutral-900 whitespace-nowrap"
            >
              Sign Out
            </button>
          </div>
        </header>

        <main className="flex-1 p-6 max-w-[1200px] w-full mx-auto space-y-6">
          {globalError && (
            <div
              role="alert"
              className="px-4 py-3 text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg flex items-center justify-between gap-4"
            >
              <span>{globalError}</span>
              <button
                type="button"
                onClick={() => setGlobalError('')}
                className="font-semibold underline whitespace-nowrap"
              >
                Dismiss
              </button>
            </div>
          )}

          {/* Empty-state: the user has no workspaces (e.g., they deleted the
              last one). Prompt them to create one. */}
          {!loadingWorkspace && workspaces.length === 0 ? (
            <div className="max-w-md mx-auto mt-12 bg-white border border-neutral-200 rounded-xl p-8 text-center space-y-4">
              <div className="w-12 h-12 mx-auto rounded-full bg-[#1D4ED8]/10 flex items-center justify-center">
                <Users className="w-6 h-6 text-[#1D4ED8]" />
              </div>
              <h2 className="font-display text-lg font-bold text-neutral-900">
                Create your first workspace
              </h2>
              <p className="text-sm text-neutral-600">
                Workspaces hold your meetings, team directory, and Slack destinations.
                Each workspace is its own little universe.
              </p>
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  setNewWorkspaceBusy(true);
                  setNewWorkspaceError('');
                  try {
                    const r = await fetch('/api/workspaces', {
                      method: 'POST',
                      headers: authHeaders,
                      body: JSON.stringify({ name: newWorkspaceName }),
                    });
                    const data = (await r.json()) as {
                      workspace?: WorkspaceMembership;
                      error?: string;
                    };
                    if (!r.ok || !data.workspace) {
                      setNewWorkspaceError(data.error || 'Could not create workspace.');
                      return;
                    }
                    onWorkspacesChanged([data.workspace]);
                    onActiveWorkspaceChanged(data.workspace.id);
                    setNewWorkspaceName('');
                  } catch {
                    setNewWorkspaceError('Network error while creating workspace.');
                  } finally {
                    setNewWorkspaceBusy(false);
                  }
                }}
                className="space-y-3"
              >
                <input
                  type="text"
                  required
                  value={newWorkspaceName}
                  onChange={(e) => setNewWorkspaceName(e.target.value)}
                  placeholder="Workspace name"
                  maxLength={80}
                  className="w-full px-3 py-2 text-sm text-neutral-900 bg-white border border-neutral-300 rounded-lg focus:outline-none focus:border-[#1D4ED8]"
                />
                {newWorkspaceError && (
                  <p className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2 text-left">
                    {newWorkspaceError}
                  </p>
                )}
                <button
                  type="submit"
                  disabled={newWorkspaceBusy || newWorkspaceName.trim().length === 0}
                  className="w-full px-3.5 py-2 text-sm font-semibold text-white bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:opacity-60 rounded-lg"
                >
                  {newWorkspaceBusy ? 'Creating...' : 'Create Workspace'}
                </button>
              </form>
            </div>
          ) : loadingWorkspace ? (
            <div className="space-y-4">
              <div className="h-32 bg-white border border-neutral-200 rounded-xl animate-pulse" />
              <div className="h-64 bg-white border border-neutral-200 rounded-xl animate-pulse" />
            </div>
          ) : activeTab === 'builder' ? (
            <>
              {/* Step 1: Meeting Metadata & Text Parser */}
              <section className="bg-white border border-neutral-200 rounded-xl p-6 space-y-5">
                <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
                  <div>
                    <h2 className="font-display text-base font-bold text-neutral-900">
                      01. Paste Meeting Notes &amp; Parse
                    </h2>
                    <p className="text-xs text-neutral-500 mt-0.5">
                      Extract tasks, owners, and due dates using the rule-based parser or Gemini AI.
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-1 p-1 bg-neutral-100 rounded-lg self-start">
                    {PRESET_MEETINGS.map((preset) => (
                      <button
                        key={preset.label}
                        type="button"
                        onClick={() => {
                          setMeetingTitle(preset.title);
                          setRawNotes(preset.notes);
                        }}
                        className="px-2.5 py-1 text-xs font-medium text-neutral-700 hover:bg-white hover:text-neutral-900 rounded-md transition-colors whitespace-nowrap"
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-12 gap-4">
                  <div className="md:col-span-8">
                    <label
                      htmlFor="meeting-title"
                      className="block text-xs font-medium text-neutral-700 mb-1.5"
                    >
                      Meeting Title
                    </label>
                    <input
                      id="meeting-title"
                      type="text"
                      value={meetingTitle}
                      onChange={(e) => setMeetingTitle(e.target.value)}
                      placeholder="Q1 Planning Sync"
                      className="w-full px-3.5 py-2 text-sm text-neutral-900 bg-white border border-neutral-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/20 focus:border-[#1D4ED8]"
                    />
                  </div>
                  <div className="md:col-span-4">
                    <label
                      htmlFor="meeting-date"
                      className="block text-xs font-medium text-neutral-700 mb-1.5"
                    >
                      Meeting Date
                    </label>
                    <input
                      id="meeting-date"
                      type="date"
                      value={meetingDate}
                      onChange={(e) => setMeetingDate(e.target.value)}
                      className="w-full px-3.5 py-2 text-sm font-mono tabular-nums text-neutral-900 bg-white border border-neutral-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/20 focus:border-[#1D4ED8]"
                    />
                  </div>
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <label
                      htmlFor="raw-notes-input"
                      className="text-xs font-medium text-neutral-700"
                    >
                      Meeting Notes or Transcript Excerpt
                    </label>
                    <span className="font-mono text-xs text-neutral-500 tabular-nums">
                      {rawNotes.length} chars
                    </span>
                  </div>
                  <textarea
                    id="raw-notes-input"
                    rows={7}
                    value={rawNotes}
                    onChange={(e) => setRawNotes(e.target.value)}
                    placeholder="Paste meeting notes here. Tip: Include @Name, TODO:, - [ ], or 'Name will ... by Friday'."
                    className="w-full px-3.5 py-3 text-sm font-mono leading-relaxed text-neutral-900 bg-[#FAFAFA] border border-neutral-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/20 focus:border-[#1D4ED8]"
                  />
                </div>

                {parseError && (
                  <div
                    role="alert"
                    className="px-4 py-3 text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg flex flex-wrap items-center justify-between gap-3"
                  >
                    <span className="flex items-center gap-2">
                      <AlertCircle className="w-4 h-4 shrink-0" />
                      <span>{parseError}</span>
                    </span>
                    {parserMode === 'ai' && (
                      <button
                        type="button"
                        onClick={() => void handleParseNotes('rules')}
                        className="font-semibold underline whitespace-nowrap"
                      >
                        Run Rule-Based Parser Instead
                      </button>
                    )}
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-between gap-4 pt-1">
                  <div className="flex items-center gap-1 p-1 bg-neutral-100 rounded-lg">
                    <button
                      type="button"
                      onClick={() => setParserMode('rules')}
                      className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                        parserMode === 'rules'
                          ? 'bg-white text-neutral-900 shadow-xs'
                          : 'text-neutral-600 hover:text-neutral-900'
                      }`}
                    >
                      Rule-Based Text Parser
                    </button>
                    <button
                      type="button"
                      onClick={() => setParserMode('ai')}
                      className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                        parserMode === 'ai'
                          ? 'bg-white text-neutral-900 shadow-xs'
                          : 'text-neutral-600 hover:text-neutral-900'
                      }`}
                    >
                      <Sparkles className="w-3.5 h-3.5" />
                      <span>Smart AI Parser</span>
                    </button>
                  </div>

                  <button
                    type="button"
                    onClick={() => void handleParseNotes()}
                    disabled={parsing || !rawNotes.trim()}
                    className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap shrink-0"
                  >
                    {parsing ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        <span>Parsing Notes...</span>
                      </>
                    ) : (
                      <span>Generate Action Items</span>
                    )}
                  </button>
                </div>

                <div>
                  <label
                    htmlFor="meeting-summary"
                    className="block text-xs font-medium text-neutral-700 mb-1.5"
                  >
                    Meeting Recap Summary (included in follow-up messages)
                  </label>
                  <input
                    id="meeting-summary"
                    type="text"
                    value={summary}
                    onChange={(e) => setSummary(e.target.value)}
                    placeholder="Concise summary of decisions made..."
                    className="w-full px-3.5 py-2 text-sm text-neutral-900 bg-white border border-neutral-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/20 focus:border-[#1D4ED8]"
                  />
                </div>
              </section>

              {/* Step 2: Simple Assignment UI */}
              <section className="bg-white border border-neutral-200 rounded-xl overflow-hidden">
                <div className="px-6 py-4 border-b border-neutral-200 flex flex-wrap items-center justify-between gap-4">
                  <div>
                    <h2 className="font-display text-base font-bold text-neutral-900">
                      02. Assign Action Items &amp; Due Dates
                    </h2>
                    <p className="text-xs text-neutral-500 mt-0.5">
                      Edit tasks inline, map owners to your Team Directory, and choose which items to
                      send.
                    </p>
                  </div>
                  <div className="flex items-center gap-3">
                    <span className="font-mono text-xs text-neutral-500 tabular-nums">
                      {selectedItems.length} of {actionItems.length} selected
                    </span>
                    <button
                      type="button"
                      onClick={handleAddBlankItem}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-neutral-700 bg-neutral-100 hover:bg-neutral-200 rounded-lg transition-colors whitespace-nowrap shrink-0"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Add Item</span>
                    </button>
                  </div>
                </div>

                {actionItems.length === 0 ? (
                  <div className="p-10 text-center">
                    <p className="text-sm text-neutral-600 mb-4">
                      No action items in this draft yet. Paste notes above and click{' '}
                      <span className="font-semibold text-neutral-900">Generate Action Items</span>{' '}
                      or add a task manually.
                    </p>
                    <button
                      type="button"
                      onClick={handleAddBlankItem}
                      className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-lg transition-colors"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Add First Action Item</span>
                    </button>
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse">
                      <thead>
                        <tr className="border-b border-neutral-200 bg-neutral-50 text-xs font-medium text-neutral-500">
                          <th className="py-2.5 pl-5 pr-2 w-10">Send</th>
                          <th className="py-2.5 px-3 min-w-[260px]">Action Item</th>
                          <th className="py-2.5 px-3 min-w-[180px]">Assignee</th>
                          <th className="py-2.5 px-3 min-w-[170px]">Recipient Email</th>
                          <th className="py-2.5 px-3 w-32">Due Date</th>
                          <th className="py-2.5 px-3 w-28">Priority</th>
                          <th className="py-2.5 pl-2 pr-5 w-10 text-right">Remove</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-neutral-200 text-sm">
                        {actionItems.map((item) => {
                          const matchedDirectory = attendees.find(
                            (a) =>
                              a.name.toLowerCase() === item.assigneeName.toLowerCase() ||
                              (item.assigneeEmail &&
                                a.email.toLowerCase() === item.assigneeEmail.toLowerCase())
                          );
                          return (
                            <tr key={item.id} className="hover:bg-neutral-50/70">
                              <td className="py-2.5 pl-5 pr-2">
                                <input
                                  type="checkbox"
                                  checked={item.selected}
                                  onChange={(e) =>
                                    updateActionItem(item.id, { selected: e.target.checked })
                                  }
                                  aria-label={`Include ${item.task}`}
                                  className="w-4 h-4 rounded border-neutral-300 text-[#1D4ED8] focus:ring-[#1D4ED8]"
                                />
                              </td>
                              <td className="py-2.5 px-3">
                                <input
                                  type="text"
                                  value={item.task}
                                  onChange={(e) =>
                                    updateActionItem(item.id, { task: e.target.value })
                                  }
                                  placeholder="Describe the follow-up task..."
                                  className="w-full px-2.5 py-1.5 text-sm text-neutral-900 bg-transparent border border-transparent hover:border-neutral-200 focus:bg-white focus:border-[#1D4ED8] rounded-md focus:outline-none"
                                />
                              </td>
                              <td className="py-2.5 px-3">
                                <select
                                  value={matchedDirectory ? matchedDirectory.id : '__custom__'}
                                  onChange={(e) => {
                                    if (e.target.value !== '__custom__') {
                                      handleSelectAssigneeFromDirectory(item.id, e.target.value);
                                    }
                                  }}
                                  aria-label="Select assignee"
                                  className="w-full px-2.5 py-1.5 text-xs font-medium text-neutral-800 bg-white border border-neutral-300 rounded-md focus:outline-none focus:border-[#1D4ED8]"
                                >
                                  {!matchedDirectory && (
                                    <option value="__custom__">{item.assigneeName || 'Unassigned'}</option>
                                  )}
                                  <option value="__unassigned__">Unassigned</option>
                                  {attendees.map((att) => (
                                    <option key={att.id} value={att.id}>
                                      {att.name}
                                    </option>
                                  ))}
                                </select>
                              </td>
                              <td className="py-2.5 px-3">
                                <input
                                  type="email"
                                  value={item.assigneeEmail}
                                  onChange={(e) =>
                                    updateActionItem(item.id, { assigneeEmail: e.target.value })
                                  }
                                  placeholder="name@company.com"
                                  className="w-full px-2.5 py-1.5 text-xs font-mono text-neutral-700 bg-transparent border border-neutral-200 focus:bg-white focus:border-[#1D4ED8] rounded-md focus:outline-none"
                                />
                              </td>
                              <td className="py-2.5 px-3">
                                <input
                                  type="text"
                                  value={item.dueDate}
                                  onChange={(e) =>
                                    updateActionItem(item.id, { dueDate: e.target.value })
                                  }
                                  placeholder="Friday"
                                  className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums text-neutral-700 bg-transparent border border-neutral-200 focus:bg-white focus:border-[#1D4ED8] rounded-md focus:outline-none"
                                />
                              </td>
                              <td className="py-2.5 px-3">
                                <select
                                  value={item.priority}
                                  onChange={(e) =>
                                    updateActionItem(item.id, {
                                      priority: e.target.value as Priority,
                                    })
                                  }
                                  aria-label="Task priority"
                                  className={`w-full px-2 py-1.5 text-xs font-medium bg-white border border-neutral-300 rounded-md focus:outline-none focus:border-[#1D4ED8] ${
                                    item.priority === 'high'
                                      ? 'text-red-700'
                                      : item.priority === 'low'
                                      ? 'text-neutral-500'
                                      : 'text-amber-700'
                                  }`}
                                >
                                  <option value="high">High</option>
                                  <option value="medium">Medium</option>
                                  <option value="low">Low</option>
                                </select>
                              </td>
                              <td className="py-2.5 pl-2 pr-5 text-right">
                                <button
                                  type="button"
                                  onClick={() => handleRemoveItem(item.id)}
                                  aria-label={`Remove ${item.task}`}
                                  className="p-1.5 text-neutral-400 hover:text-red-600 rounded-md hover:bg-red-50 transition-colors"
                                >
                                  <Trash2 className="w-4 h-4" />
                                </button>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}

                {groupedByAssignee.length > 0 && (
                  <div className="px-6 py-3.5 border-t border-neutral-200 bg-neutral-50 flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-neutral-600">
                    <span className="font-semibold text-neutral-800">Dispatch grouping:</span>
                    {groupedByAssignee.map((grp) => (
                      <span key={grp.name} className="tabular-nums">
                        {grp.name} · {grp.count} {grp.count === 1 ? 'item' : 'items'}
                        {!grp.email && grp.name !== 'Unassigned' ? ' (no email)' : ''}
                      </span>
                    ))}
                  </div>
                )}
              </section>

              {/* Step 3: Email & Slack Delivery */}
              <section className="bg-white border border-neutral-200 rounded-xl p-6 space-y-5">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <div>
                    <h2 className="font-display text-base font-bold text-neutral-900">
                      03. Deliver Follow-Ups via Email or Slack
                    </h2>
                    <p className="text-xs text-neutral-500 mt-0.5">
                      Send individualized email digests to each assignee or post a formatted recap to
                      Slack.
                    </p>
                  </div>

                  <div className="flex items-center gap-1 p-1 bg-neutral-100 rounded-lg self-start">
                    <button
                      type="button"
                      onClick={() => setDeliveryTab('email')}
                      className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                        deliveryTab === 'email'
                          ? 'bg-white text-neutral-900 shadow-xs'
                          : 'text-neutral-600 hover:text-neutral-900'
                      }`}
                    >
                      <Mail className="w-3.5 h-3.5" />
                      <span>Email</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setDeliveryTab('slack')}
                      className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                        deliveryTab === 'slack'
                          ? 'bg-white text-neutral-900 shadow-xs'
                          : 'text-neutral-600 hover:text-neutral-900'
                      }`}
                    >
                      <Hash className="w-3.5 h-3.5" />
                      <span>Slack</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setDeliveryTab('both')}
                      className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                        deliveryTab === 'both'
                          ? 'bg-white text-neutral-900 shadow-xs'
                          : 'text-neutral-600 hover:text-neutral-900'
                      }`}
                    >
                      Both Channels
                    </button>
                  </div>
                </div>

                {/* Email Delivery Box */}
                {(deliveryTab === 'email' || deliveryTab === 'both') && (
                  <div className="border border-neutral-200 rounded-xl p-5 bg-[#FAFAFA] space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <h3 className="text-sm font-semibold text-neutral-900">
                          Personalized Attendee Email Digests
                        </h3>
                        <p className="text-xs text-neutral-500 mt-0.5">
                          {emailServerConfig.configured
                            ? `Direct server dispatch active via ${emailServerConfig.provider.toUpperCase()}.`
                            : 'Generates personalized emails per assignee with 1-click mail client launch and .eml export.'}
                        </p>
                      </div>

                      <button
                        type="button"
                        onClick={() => void handleSendEmail()}
                        disabled={sendingEmail || selectedItems.length === 0}
                        className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap shrink-0"
                      >
                        {sendingEmail ? (
                          <>
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            <span>Preparing...</span>
                          </>
                        ) : (
                          <>
                            <Send className="w-3.5 h-3.5" />
                            <span>
                              {emailServerConfig.configured
                                ? 'Send Attendee Emails'
                                : 'Generate & Send Emails'}
                            </span>
                          </>
                        )}
                      </button>
                    </div>

                    {emailResultMessage && (
                      <div className="px-3.5 py-2.5 text-xs text-neutral-800 bg-white border border-neutral-200 rounded-lg flex items-center gap-2">
                        <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                        <span>{emailResultMessage}</span>
                      </div>
                    )}

                    {emailPayloads.length > 0 && (
                      <div className="space-y-3">
                        {emailPayloads.map((p, idx) => (
                          <div
                            key={p.toEmail}
                            className="bg-white border border-neutral-200 rounded-lg p-4 space-y-2.5"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-3">
                              <div>
                                <div className="text-xs font-semibold text-neutral-900">
                                  To: {p.toName} ({p.toEmail})
                                </div>
                                <div className="text-xs text-neutral-500 mt-0.5">
                                  Subject: {p.subject} · {p.itemCount}{' '}
                                  {p.itemCount === 1 ? 'task' : 'tasks'} ·{' '}
                                  <span
                                    className={
                                      p.deliveryStatus === 'sent'
                                        ? 'text-emerald-700 font-medium'
                                        : p.deliveryStatus === 'failed'
                                        ? 'text-red-700 font-medium'
                                        : 'text-amber-700 font-medium'
                                    }
                                  >
                                    {p.deliveryStatus === 'sent'
                                      ? 'Sent via Server'
                                      : p.deliveryStatus === 'failed'
                                      ? 'Failed'
                                      : 'Ready to Send'}
                                  </span>
                                </div>
                              </div>

                              <div className="flex items-center gap-2">
                                <a
                                  href={p.mailtoUrl}
                                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-md transition-colors whitespace-nowrap"
                                >
                                  <ExternalLink className="w-3.5 h-3.5" />
                                  <span>Open in Mail App</span>
                                </a>
                                <button
                                  type="button"
                                  onClick={() => downloadEml(p)}
                                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-neutral-700 bg-neutral-100 hover:bg-neutral-200 rounded-md transition-colors whitespace-nowrap"
                                >
                                  <Download className="w-3.5 h-3.5" />
                                  <span>.eml</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void copyEmailBody(idx, p.bodyText)}
                                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-neutral-700 bg-neutral-100 hover:bg-neutral-200 rounded-md transition-colors whitespace-nowrap"
                                >
                                  {copiedEmailIdx === idx ? (
                                    <>
                                      <Check className="w-3.5 h-3.5 text-emerald-600" />
                                      <span>Copied</span>
                                    </>
                                  ) : (
                                    <>
                                      <Copy className="w-3.5 h-3.5" />
                                      <span>Copy</span>
                                    </>
                                  )}
                                </button>
                              </div>
                            </div>
                            <pre className="text-xs font-mono text-neutral-700 bg-neutral-50 border border-neutral-200 rounded-md p-3 whitespace-pre-wrap leading-relaxed">
                              {p.bodyText}
                            </pre>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {/* Slack Delivery Box */}
                {(deliveryTab === 'slack' || deliveryTab === 'both') && (
                  <div className="border border-neutral-200 rounded-xl p-5 bg-[#FAFAFA] space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <h3 className="text-sm font-semibold text-neutral-900">
                          Slack Channel Dispatch (Incoming Webhook)
                        </h3>
                        <p className="text-xs text-neutral-500 mt-0.5">
                          Posts grouped Slack Block Kit action items directly to your channel.
                        </p>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <div>
                        <label
                          htmlFor="slack-saved-select"
                          className="block text-xs font-medium text-neutral-700 mb-1.5"
                        >
                          Saved Slack Destination
                        </label>
                        <select
                          id="slack-saved-select"
                          value={selectedSlackId}
                          onChange={(e) => setSelectedSlackId(e.target.value)}
                          className="w-full px-3 py-2 text-xs text-neutral-900 bg-white border border-neutral-300 rounded-lg focus:outline-none focus:border-[#1D4ED8]"
                        >
                          <option value="">
                            {slackChannels.length === 0
                              ? 'No saved channels yet (use custom URL or add in Channels)'
                              : 'Select a saved channel...'}
                          </option>
                          {slackChannels.map((ch) => (
                            <option key={ch.id} value={ch.id}>
                              {ch.label} ({ch.channelName})
                            </option>
                          ))}
                        </select>
                      </div>

                      <div>
                        <label
                          htmlFor="slack-inline-url"
                          className="block text-xs font-medium text-neutral-700 mb-1.5"
                        >
                          Or Paste Webhook URL Directly
                        </label>
                        <input
                          id="slack-inline-url"
                          type="url"
                          value={inlineWebhookUrl}
                          onChange={(e) => setInlineWebhookUrl(e.target.value)}
                          placeholder="https://hooks.slack.com/services/T00/B00/XXX"
                          className="w-full px-3 py-2 text-xs font-mono text-neutral-900 bg-white border border-neutral-300 rounded-lg focus:outline-none focus:border-[#1D4ED8]"
                        />
                      </div>
                    </div>

                    {/* Slack Message Preview */}
                    <div className="bg-white border border-neutral-200 rounded-lg p-4 space-y-2">
                      <div className="text-xs font-medium text-neutral-500">
                        Slack Message Preview
                      </div>
                      <div className="text-sm font-bold text-neutral-900">
                        Follow-up: {meetingTitle}
                      </div>
                      <div className="text-xs text-neutral-500">
                        Date: {meetingDate} · Sent by: {user.name} · Action Items:{' '}
                        {selectedItems.length}
                      </div>
                      {summary && (
                        <p className="text-xs text-neutral-700 pt-1 border-t border-neutral-100">
                          {summary}
                        </p>
                      )}
                      <div className="pt-2 space-y-2">
                        {groupedByAssignee.map((grp) => (
                          <div key={grp.name} className="text-xs">
                            <div className="font-semibold text-neutral-900">
                              {grp.name} {grp.slackHandle ? `(${grp.slackHandle})` : ''}
                            </div>
                            <ul className="mt-1 space-y-1 text-neutral-700 pl-3">
                              {grp.items.map((it) => (
                                <li key={it.id}>
                                  • <span className="font-medium">{it.task}</span> — Due:{' '}
                                  <span className="font-mono">{it.dueDate}</span>
                                  {it.priority === 'high' ? ' [High Priority]' : ''}
                                </li>
                              ))}
                            </ul>
                          </div>
                        ))}
                      </div>
                    </div>

                    {slackResult && (
                      <div
                        className={`px-3.5 py-2.5 text-xs rounded-lg border flex items-center gap-2 ${
                          slackResult.ok
                            ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                            : 'bg-red-50 border-red-200 text-red-700'
                        }`}
                      >
                        {slackResult.ok ? (
                          <CheckCircle2 className="w-4 h-4 shrink-0" />
                        ) : (
                          <AlertCircle className="w-4 h-4 shrink-0" />
                        )}
                        <span>{slackResult.message}</span>
                      </div>
                    )}

                    <div className="flex justify-end">
                      <button
                        type="button"
                        onClick={() => void handleSendSlack()}
                        disabled={sendingSlack || selectedItems.length === 0}
                        className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap"
                      >
                        {sendingSlack ? (
                          <>
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            <span>Posting to Slack...</span>
                          </>
                        ) : (
                          <>
                            <Send className="w-3.5 h-3.5" />
                            <span>Send to Slack</span>
                          </>
                        )}
                      </button>
                    </div>
                  </div>
                )}
              </section>
            </>
          ) : activeTab === 'meetings' ? (
            /* Meeting History View */
            <section className="bg-white border border-neutral-200 rounded-xl overflow-hidden">
              <div className="px-6 py-4 border-b border-neutral-200 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="flex items-center gap-1 p-1 bg-neutral-100 rounded-lg self-start">
                  {(['all', 'draft', 'dispatched'] as const).map((status) => (
                    <button
                      key={status}
                      type="button"
                      onClick={() => setHistoryFilter(status)}
                      className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors capitalize whitespace-nowrap ${
                        historyFilter === status
                          ? 'bg-white text-neutral-900 shadow-xs'
                          : 'text-neutral-600 hover:text-neutral-900'
                      }`}
                    >
                      {status}
                    </button>
                  ))}
                </div>

                <div className="flex items-center gap-3">
                  <input
                    type="search"
                    value={historySearch}
                    onChange={(e) => setHistorySearch(e.target.value)}
                    placeholder="Search meetings..."
                    className="px-3 py-1.5 text-xs text-neutral-900 bg-white border border-neutral-300 rounded-lg focus:outline-none focus:border-[#1D4ED8]"
                  />
                  <button
                    type="button"
                    onClick={startNewBlankMeeting}
                    className="px-3.5 py-1.5 text-xs font-semibold text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-lg transition-colors whitespace-nowrap shrink-0"
                  >
                    New Follow-Up
                  </button>
                </div>
              </div>

              {filteredMeetings.length === 0 ? (
                <div className="p-12 text-center">
                  <p className="text-sm text-neutral-600 mb-4">
                    No meeting follow-ups match your filter yet.
                  </p>
                  <button
                    type="button"
                    onClick={startNewBlankMeeting}
                    className="px-4 py-2 text-xs font-semibold text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-lg transition-colors"
                  >
                    Create First Follow-Up
                  </button>
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-neutral-200 bg-neutral-50 text-xs font-medium text-neutral-500">
                        <th className="py-2.5 px-5">Meeting</th>
                        <th className="py-2.5 px-4">Date</th>
                        <th className="py-2.5 px-4 text-right">Items</th>
                        <th className="py-2.5 px-4">Status</th>
                        <th className="py-2.5 px-5 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-neutral-200 text-sm">
                      {filteredMeetings.map((mtg) => (
                        <tr key={mtg.id} className="hover:bg-neutral-50/70">
                          <td className="py-3.5 px-5">
                            <div className="font-semibold text-neutral-900">{mtg.title}</div>
                            <div className="text-xs text-neutral-500 line-clamp-1 mt-0.5">
                              {mtg.summary || 'No summary added'}
                            </div>
                          </td>
                          <td className="py-3.5 px-4 font-mono text-xs text-neutral-600 tabular-nums whitespace-nowrap">
                            {mtg.meetingDate}
                          </td>
                          <td className="py-3.5 px-4 font-mono text-xs text-neutral-700 tabular-nums text-right">
                            {mtg.actionItems.length}
                          </td>
                          <td className="py-3.5 px-4 text-xs font-medium whitespace-nowrap">
                            <span
                              className={
                                mtg.status === 'dispatched' ? 'text-emerald-700' : 'text-amber-700'
                              }
                            >
                              {mtg.status === 'dispatched' ? 'Dispatched' : 'Draft'}
                            </span>
                          </td>
                          <td className="py-3.5 px-5 text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-3">
                              <button
                                type="button"
                                onClick={() => loadMeetingIntoBuilder(mtg)}
                                className="text-xs font-semibold text-[#1D4ED8] hover:underline"
                              >
                                Open
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleDeleteMeeting(mtg.id)}
                                className="text-xs font-medium text-neutral-500 hover:text-red-600"
                              >
                                Delete
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          ) : activeTab === 'team' ? (
            /* Team Directory View */
            <div className="space-y-6">
              <section className="bg-white border border-neutral-200 rounded-xl p-6">
                <h2 className="font-display text-base font-bold text-neutral-900 mb-1">
                  Add Team Member / Attendee
                </h2>
                <p className="text-xs text-neutral-500 mb-4">
                  Briefline matches meeting note names and @mentions against this directory to
                  auto-fill emails and Slack handles.
                </p>

                <form onSubmit={handleAddAttendee} className="grid grid-cols-1 md:grid-cols-5 gap-3">
                  <input
                    type="text"
                    required
                    value={newAttName}
                    onChange={(e) => setNewAttName(e.target.value)}
                    placeholder="Full name"
                    className="px-3 py-2 text-xs text-neutral-900 bg-white border border-neutral-300 rounded-lg focus:outline-none focus:border-[#1D4ED8]"
                  />
                  <input
                    type="email"
                    required
                    value={newAttEmail}
                    onChange={(e) => setNewAttEmail(e.target.value)}
                    placeholder="Email address"
                    className="px-3 py-2 text-xs text-neutral-900 bg-white border border-neutral-300 rounded-lg focus:outline-none focus:border-[#1D4ED8]"
                  />
                  <input
                    type="text"
                    value={newAttSlack}
                    onChange={(e) => setNewAttSlack(e.target.value)}
                    placeholder="@slack.handle"
                    className="px-3 py-2 text-xs font-mono text-neutral-900 bg-white border border-neutral-300 rounded-lg focus:outline-none focus:border-[#1D4ED8]"
                  />
                  <input
                    type="text"
                    value={newAttRole}
                    onChange={(e) => setNewAttRole(e.target.value)}
                    placeholder="Role (e.g. Design Lead)"
                    className="px-3 py-2 text-xs text-neutral-900 bg-white border border-neutral-300 rounded-lg focus:outline-none focus:border-[#1D4ED8]"
                  />
                  <button
                    type="submit"
                    disabled={addingAtt}
                    className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap"
                  >
                    <UserPlus className="w-3.5 h-3.5" />
                    <span>{addingAtt ? 'Adding...' : 'Add Member'}</span>
                  </button>
                </form>

                {attError && (
                  <p className="mt-3 text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
                    {attError}
                  </p>
                )}
              </section>

              <section className="bg-white border border-neutral-200 rounded-xl overflow-hidden">
                <div className="px-6 py-4 border-b border-neutral-200 flex items-center justify-between">
                  <h3 className="font-display text-sm font-bold text-neutral-900">
                    Saved Directory ({attendees.length})
                  </h3>
                </div>

                {attendees.length === 0 ? (
                  <div className="p-10 text-center text-sm text-neutral-500">
                    No team members saved yet. Add attendees above.
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse">
                      <thead>
                        <tr className="border-b border-neutral-200 bg-neutral-50 text-xs font-medium text-neutral-500">
                          <th className="py-2.5 px-5">Name</th>
                          <th className="py-2.5 px-4">Email</th>
                          <th className="py-2.5 px-4">Slack Handle</th>
                          <th className="py-2.5 px-4">Role</th>
                          <th className="py-2.5 px-5 text-right">Remove</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-neutral-200 text-sm">
                        {attendees.map((att) => (
                          <tr key={att.id} className="hover:bg-neutral-50/70">
                            <td className="py-3 px-5 font-medium text-neutral-900">{att.name}</td>
                            <td className="py-3 px-4 font-mono text-xs text-neutral-700">
                              {att.email || '—'}
                            </td>
                            <td className="py-3 px-4 font-mono text-xs text-neutral-600">
                              {att.slackHandle || '—'}
                            </td>
                            <td className="py-3 px-4 text-xs text-neutral-600">{att.role}</td>
                            <td className="py-3 px-5 text-right">
                              <button
                                type="button"
                                onClick={() => void handleDeleteAttendee(att.id)}
                                className="text-xs font-medium text-neutral-500 hover:text-red-600"
                              >
                                Remove
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                   </div>
                 )}
               </section>
             </div>
           ) : activeTab === 'members' ? (
            /* Members & Invites */
            <div className="space-y-6">
              <section className="bg-white border border-neutral-200 rounded-xl p-6 space-y-4">
                <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3">
                  <div>
                    <h2 className="font-display text-base font-bold text-neutral-900">
                      Workspace Members
                    </h2>
                    <p className="text-xs text-neutral-500 mt-0.5">
                      Everyone who can read and edit{' '}
                      <span className="font-semibold">
                        {activeWorkspace?.name ?? 'this workspace'}
                      </span>
                      .
                    </p>
                  </div>
                  {canManageWorkspace && (
                    <button
                      type="button"
                      onClick={async () => {
                        setInviteBusy(true);
                        setInviteError('');
                        try {
                          const r = await fetch(
                            wsUrl(`/api/workspaces/${activeWorkspaceId}/invites`),
                            {
                              method: 'POST',
                              headers: authHeaders,
                              body: JSON.stringify({ role: inviteRoleChoice }),
                            }
                          );
                          const data = (await r.json()) as {
                            invite?: { token: string };
                            error?: string;
                          };
                          if (!r.ok || !data.invite) {
                            setInviteError(data.error || 'Could not create invite.');
                            return;
                          }
                          const url = `${window.location.origin}/invite/${data.invite.token}`;
                          setInviteUrl(url);
                          void navigator.clipboard?.writeText(url).catch(() => undefined);
                          setCopiedInvite(true);
                          setTimeout(() => setCopiedInvite(false), 2000);
                        } catch {
                          setInviteError('Network error while creating invite.');
                        } finally {
                          setInviteBusy(false);
                        }
                      }}
                      disabled={inviteBusy}
                      className="px-3.5 py-2 text-xs font-semibold text-white bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:opacity-60 rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap"
                    >
                      <UserPlus className="w-3.5 h-3.5" />
                      {inviteBusy ? 'Generating...' : 'Invite Member'}
                    </button>
                  )}
                </div>

                {canManageWorkspace && (
                  <div className="flex items-center gap-2 text-xs text-neutral-600">
                    <label htmlFor="invite-role" className="font-medium">
                      New member role:
                    </label>
                    <select
                      id="invite-role"
                      value={inviteRoleChoice}
                      onChange={(e) => setInviteRoleChoice(e.target.value as 'admin' | 'member')}
                      className="px-2 py-1 text-xs bg-white border border-neutral-300 rounded-md focus:outline-none focus:border-[#1D4ED8]"
                    >
                      <option value="member">Member</option>
                      <option value="admin">Admin</option>
                    </select>
                    <span className="text-neutral-400">
                      · 7-day expiry · single-use
                    </span>
                  </div>
                )}

                {inviteError && (
                  <p className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
                    {inviteError}
                  </p>
                )}

                {inviteUrl && (
                  <div className="flex items-center gap-2 px-3 py-2 bg-neutral-50 border border-neutral-200 rounded-lg">
                    <code className="flex-1 text-xs font-mono text-neutral-700 truncate">
                      {inviteUrl}
                    </code>
                    <button
                      type="button"
                      onClick={() => {
                        void navigator.clipboard?.writeText(inviteUrl).catch(() => undefined);
                        setCopiedInvite(true);
                        setTimeout(() => setCopiedInvite(false), 2000);
                      }}
                      className="px-2 py-1 text-xs font-medium text-neutral-700 bg-white border border-neutral-300 rounded-md hover:bg-neutral-100 whitespace-nowrap inline-flex items-center gap-1"
                    >
                      {copiedInvite ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                      {copiedInvite ? 'Copied' : 'Copy'}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setInviteUrl('');
                        setCopiedInvite(false);
                      }}
                      className="text-xs text-neutral-500 hover:text-neutral-900"
                    >
                      Dismiss
                    </button>
                  </div>
                )}

                <div className="border-t border-neutral-200 -mx-6 mt-4 overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-neutral-200 bg-neutral-50 text-xs font-medium text-neutral-500">
                        <th className="py-2.5 px-6">Name</th>
                        <th className="py-2.5 px-4">Email</th>
                        <th className="py-2.5 px-4">Role</th>
                        <th className="py-2.5 px-4">Joined</th>
                        <th className="py-2.5 px-4 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-neutral-200 text-xs">
                      {members.map((m) => {
                        const isSelf = m.userId === user.id;
                        const memberCanChange =
                          isOwner && !(m.role === 'owner' && m.userId !== user.id);
                        const memberCanRemove =
                          isOwner || (role === 'admin' && m.role === 'member');
                        return (
                          <tr key={m.userId} className="hover:bg-neutral-50/70">
                            <td className="py-3 px-6 font-semibold text-neutral-900 whitespace-nowrap">
                              {m.name}
                              {isSelf && (
                                <span className="ml-2 px-1.5 py-0.5 text-[10px] font-medium uppercase rounded bg-[#1D4ED8]/10 text-[#1D4ED8]">
                                  you
                                </span>
                              )}
                            </td>
                            <td className="py-3 px-4 font-mono text-neutral-600">{m.email}</td>
                            <td className="py-3 px-4">
                              {memberCanChange ? (
                                <select
                                  value={m.role}
                                  disabled={memberBusyUserId === m.userId}
                                  onChange={async (e) => {
                                    const newRole = e.target.value as WorkspaceRole;
                                    if (newRole === m.role) return;
                                    setMemberBusyUserId(m.userId);
                                    setMemberActionError('');
                                    try {
                                      const r = await fetch(
                                        wsUrl(
                                          `/api/workspaces/${activeWorkspaceId}/members/${m.userId}`
                                        ),
                                        {
                                          method: 'PATCH',
                                          headers: authHeaders,
                                          body: JSON.stringify({ role: newRole }),
                                        }
                                      );
                                      const data = (await r.json()) as { error?: string };
                                      if (!r.ok) {
                                        setMemberActionError(
                                          data.error || 'Could not change role.'
                                        );
                                        return;
                                      }
                                      setMembers((prev) =>
                                        prev.map((x) =>
                                          x.userId === m.userId ? { ...x, role: newRole } : x
                                        )
                                      );
                                    } catch {
                                      setMemberActionError('Network error while changing role.');
                                    } finally {
                                      setMemberBusyUserId(null);
                                    }
                                  }}
                                  className="px-2 py-1 text-xs font-medium uppercase bg-white border border-neutral-300 rounded-md focus:outline-none focus:border-[#1D4ED8] disabled:opacity-60"
                                >
                                  <option value="member">Member</option>
                                  <option value="admin">Admin</option>
                                  <option value="owner">Owner</option>
                                </select>
                              ) : (
                                <span className="px-1.5 py-0.5 text-[10px] font-medium uppercase rounded bg-neutral-100 text-neutral-700">
                                  {m.role}
                                </span>
                              )}
                            </td>
                            <td className="py-3 px-4 font-mono text-neutral-500 whitespace-nowrap">
                              {new Date(m.joinedAt).toLocaleDateString()}
                            </td>
                            <td className="py-3 px-4 text-right whitespace-nowrap">
                              {memberCanRemove && !isSelf && (
                                <button
                                  type="button"
                                  disabled={memberBusyUserId === m.userId}
                                  onClick={async () => {
                                    if (
                                      !window.confirm(
                                        `Remove ${m.name} from this workspace?`
                                      )
                                    ) {
                                      return;
                                    }
                                    setMemberBusyUserId(m.userId);
                                    setMemberActionError('');
                                    try {
                                      const r = await fetch(
                                        wsUrl(
                                          `/api/workspaces/${activeWorkspaceId}/members/${m.userId}`
                                        ),
                                        {
                                          method: 'DELETE',
                                          headers: authHeaders,
                                        }
                                      );
                                      const data = (await r.json()) as { error?: string };
                                      if (!r.ok) {
                                        setMemberActionError(
                                          data.error || 'Could not remove member.'
                                        );
                                        return;
                                      }
                                      setMembers((prev) =>
                                        prev.filter((x) => x.userId !== m.userId)
                                      );
                                    } catch {
                                      setMemberActionError(
                                        'Network error while removing member.'
                                      );
                                    } finally {
                                      setMemberBusyUserId(null);
                                    }
                                  }}
                                  className="text-xs font-medium text-neutral-500 hover:text-red-600 disabled:opacity-60"
                                >
                                  Remove
                                </button>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                {memberActionError && (
                  <p className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
                    {memberActionError}
                  </p>
                )}
              </section>
            </div>
          ) : activeTab === 'activity' ? (
            /* Workspace Activity (audit log) */
            <div className="space-y-6">
              <section className="bg-white border border-neutral-200 rounded-xl overflow-hidden">
                <div className="px-6 py-4 border-b border-neutral-200 flex items-center justify-between">
                  <div>
                    <h3 className="font-display text-sm font-bold text-neutral-900">
                      Workspace Activity
                    </h3>
                    <p className="text-xs text-neutral-500 mt-0.5">
                      {auditTotal} event{auditTotal === 1 ? '' : 's'} recorded · newest first
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setActiveTab('activity')}
                    className="text-xs font-medium text-neutral-600 hover:text-neutral-900"
                  >
                    Refresh
                  </button>
                </div>
                {auditBusy ? (
                  <div className="p-10 text-center text-sm text-neutral-500">Loading...</div>
                ) : auditError ? (
                  <div className="p-6 text-xs text-red-700 bg-red-50 border-t border-red-200">
                    {auditError}
                  </div>
                ) : auditEvents.length === 0 ? (
                  <div className="p-10 text-center text-sm text-neutral-500">
                    No events recorded yet.
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse">
                      <thead>
                        <tr className="border-b border-neutral-200 bg-neutral-50 text-xs font-medium text-neutral-500">
                          <th className="py-2.5 px-5">When</th>
                          <th className="py-2.5 px-4">Action</th>
                          <th className="py-2.5 px-4">Actor</th>
                          <th className="py-2.5 px-4">Detail</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-neutral-200 text-xs">
                        {auditEvents.map((ev) => (
                          <tr key={ev.id} className="hover:bg-neutral-50/70">
                            <td className="py-3 px-5 font-mono text-neutral-600 tabular-nums whitespace-nowrap">
                              {new Date(ev.createdAt).toLocaleString()}
                            </td>
                            <td className="py-3 px-4 font-mono text-neutral-900">
                              {ev.action}
                            </td>
                            <td className="py-3 px-4 font-mono text-neutral-600">
                              {ev.actorUserId ?? '—'}
                            </td>
                            <td className="py-3 px-4 text-neutral-700 font-mono">
                              {Object.keys(ev.detail).length > 0
                                ? JSON.stringify(ev.detail)
                                : ev.targetType
                                ? `${ev.targetType}:${ev.targetId}`
                                : '—'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            </div>
          ) : activeTab === 'tokens' ? (
            /* API Tokens */
            <div className="space-y-6">
              <section className="bg-white border border-neutral-200 rounded-xl p-6 space-y-4">
                <div>
                  <h2 className="font-display text-base font-bold text-neutral-900">
                    API Tokens
                  </h2>
                  <p className="text-xs text-neutral-500 mt-0.5">
                    Long-lived bearer tokens for the Briefline API. Treat them like
                    passwords — the plaintext is shown exactly once.
                  </p>
                </div>
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    setTokenBusy(true);
                    setTokenError('');
                    try {
                      const body: Record<string, unknown> = {
                        label: newTokenLabel,
                        scopes: newTokenScopes,
                      };
                      if (newTokenExpiry) body.expiresAt = new Date(newTokenExpiry).toISOString();
                      const r = await fetch(
                        wsUrl(`/api/workspaces/${activeWorkspaceId}/api-tokens`),
                        { method: 'POST', headers: authHeaders, body: JSON.stringify(body) }
                      );
                      const data = (await r.json()) as {
                        token?: CreatedApiToken;
                        error?: string;
                      };
                      if (!r.ok || !data.token) {
                        setTokenError(data.error || 'Could not create token.');
                        return;
                      }
                      setRevealedToken(data.token);
                      setApiTokens((prev) => [
                        {
                          id: data.token!.id,
                          workspaceId: data.token!.workspaceId,
                          createdBy: data.token!.createdBy,
                          label: data.token!.label,
                          scopes: data.token!.scopes,
                          lastFour: data.token!.lastFour,
                          expiresAt: data.token!.expiresAt,
                          lastUsedAt: data.token!.lastUsedAt,
                          createdAt: data.token!.createdAt,
                        },
                        ...prev,
                      ]);
                      setNewTokenLabel('');
                      setNewTokenExpiry('');
                      setNewTokenScopes(['read', 'write', 'dispatch']);
                    } catch {
                      setTokenError('Network error while creating token.');
                    } finally {
                      setTokenBusy(false);
                    }
                  }}
                  className="grid grid-cols-1 md:grid-cols-3 gap-3"
                >
                  <div>
                    <label className="block text-xs font-medium text-neutral-700 mb-1">
                      Label
                    </label>
                    <input
                      type="text"
                      required
                      value={newTokenLabel}
                      onChange={(e) => setNewTokenLabel(e.target.value)}
                      placeholder="e.g. CI bot"
                      maxLength={80}
                      className="w-full px-3 py-2 text-sm text-neutral-900 bg-white border border-neutral-300 rounded-lg focus:outline-none focus:border-[#1D4ED8]"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-neutral-700 mb-1">
                      Expires (optional)
                    </label>
                    <input
                      type="datetime-local"
                      value={newTokenExpiry}
                      onChange={(e) => setNewTokenExpiry(e.target.value)}
                      className="w-full px-3 py-2 text-sm text-neutral-900 bg-white border border-neutral-300 rounded-lg focus:outline-none focus:border-[#1D4ED8]"
                    />
                  </div>
                  <div className="md:col-span-1">
                    <label className="block text-xs font-medium text-neutral-700 mb-1">
                      Scopes
                    </label>
                    <div className="flex flex-wrap gap-2 pt-1">
                      {(['read', 'write', 'dispatch'] as ApiTokenScope[]).map((s) => {
                        const checked = newTokenScopes.includes(s);
                        return (
                          <label
                            key={s}
                            className="inline-flex items-center gap-1 text-xs font-mono"
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={(e) => {
                                if (e.target.checked) {
                                  setNewTokenScopes((prev) =>
                                    prev.includes(s) ? prev : [...prev, s]
                                  );
                                } else {
                                  setNewTokenScopes((prev) => prev.filter((x) => x !== s));
                                }
                              }}
                              className="rounded"
                            />
                            {s}
                          </label>
                        );
                      })}
                    </div>
                  </div>
                  {tokenError && (
                    <p className="md:col-span-3 text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
                      {tokenError}
                    </p>
                  )}
                  <div className="md:col-span-3 flex justify-end">
                    <button
                      type="submit"
                      disabled={tokenBusy || !newTokenLabel || newTokenScopes.length === 0}
                      className="px-3.5 py-2 text-xs font-semibold text-white bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:opacity-60 rounded-lg"
                    >
                      {tokenBusy ? 'Creating...' : 'Create Token'}
                    </button>
                  </div>
                </form>
              </section>

              {revealedToken && (
                <section className="bg-amber-50 border border-amber-200 rounded-xl p-6 space-y-3">
                  <h2 className="font-display text-base font-bold text-amber-900">
                    Save this token now
                  </h2>
                  <p className="text-xs text-amber-900/80">
                    For security reasons the plaintext is shown exactly once. Copy it to a
                    secure place — you can't retrieve it later.
                  </p>
                  <div className="flex items-center gap-2">
                    <code className="flex-1 px-3 py-2 text-xs font-mono bg-white border border-amber-300 rounded-lg break-all">
                      {revealedToken.token}
                    </code>
                    <button
                      type="button"
                      onClick={() => {
                        void navigator.clipboard
                          ?.writeText(revealedToken.token)
                          .catch(() => undefined);
                      }}
                      className="px-2 py-1 text-xs font-medium bg-white border border-amber-300 rounded-md whitespace-nowrap"
                    >
                      Copy
                    </button>
                    <button
                      type="button"
                      onClick={() => setRevealedToken(null)}
                      className="px-2 py-1 text-xs font-medium text-amber-900"
                    >
                      I've saved it
                    </button>
                  </div>
                </section>
              )}

              <section className="bg-white border border-neutral-200 rounded-xl overflow-hidden">
                <div className="px-6 py-4 border-b border-neutral-200">
                  <h3 className="font-display text-sm font-bold text-neutral-900">
                    Existing Tokens ({apiTokens.length})
                  </h3>
                </div>
                {apiTokens.length === 0 ? (
                  <div className="p-10 text-center text-sm text-neutral-500">
                    No tokens yet. Create one above.
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse">
                      <thead>
                        <tr className="border-b border-neutral-200 bg-neutral-50 text-xs font-medium text-neutral-500">
                          <th className="py-2.5 px-5">Label</th>
                          <th className="py-2.5 px-4">Scopes</th>
                          <th className="py-2.5 px-4">Last 4</th>
                          <th className="py-2.5 px-4">Created</th>
                          <th className="py-2.5 px-4">Expires</th>
                          <th className="py-2.5 px-4">Last used</th>
                          <th className="py-2.5 px-5 text-right">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-neutral-200 text-xs">
                        {apiTokens.map((t) => (
                          <tr key={t.id} className="hover:bg-neutral-50/70">
                            <td className="py-3 px-5 font-semibold text-neutral-900">
                              {t.label}
                            </td>
                            <td className="py-3 px-4 font-mono">
                              {t.scopes.join(', ')}
                            </td>
                            <td className="py-3 px-4 font-mono text-neutral-600">
                              ...{t.lastFour}
                            </td>
                            <td className="py-3 px-4 font-mono text-neutral-500 tabular-nums whitespace-nowrap">
                              {new Date(t.createdAt).toLocaleDateString()}
                            </td>
                            <td className="py-3 px-4 font-mono text-neutral-500">
                              {t.expiresAt
                                ? new Date(t.expiresAt).toLocaleDateString()
                                : 'never'}
                            </td>
                            <td className="py-3 px-4 font-mono text-neutral-500">
                              {t.lastUsedAt
                                ? new Date(t.lastUsedAt).toLocaleString()
                                : 'never'}
                            </td>
                            <td className="py-3 px-5 text-right">
                              <button
                                type="button"
                                onClick={async () => {
                                  if (
                                    !window.confirm(
                                      `Revoke token "${t.label}"? Any client using it will be cut off immediately.`
                                    )
                                  ) {
                                    return;
                                  }
                                  const r = await fetch(
                                    wsUrl(
                                      `/api/workspaces/${activeWorkspaceId}/api-tokens/${t.id}`
                                    ),
                                    { method: 'DELETE', headers: authHeaders }
                                  );
                                  if (r.ok) {
                                    setApiTokens((prev) =>
                                      prev.filter((x) => x.id !== t.id)
                                    );
                                  }
                                }}
                                className="text-xs font-medium text-neutral-500 hover:text-red-600"
                              >
                                Revoke
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            </div>
          ) : activeTab === 'settings' ? (
             /* Account & Workspace Settings */
            <div className="space-y-6">
              {/* Avatar section */}
              <section className="bg-white border border-neutral-200 rounded-xl p-6 space-y-4">
                <div>
                  <h2 className="font-display text-base font-bold text-neutral-900">
                    Avatar
                  </h2>
                  <p className="text-xs text-neutral-500 mt-0.5">
                    PNG, JPEG, WebP, or GIF. Max 2 MB. Falls back to your initials if
                    unset.
                  </p>
                </div>
                <div className="flex items-center gap-4">
                  {avatarDataUrl ? (
                    <img
                      src={avatarDataUrl}
                      alt={user.name}
                      className="w-16 h-16 rounded-full object-cover border border-neutral-200"
                    />
                  ) : (
                    <div
                      aria-hidden="true"
                      className="w-16 h-16 rounded-full bg-[#1D4ED8]/10 border border-[#1D4ED8]/20 flex items-center justify-center text-lg font-bold text-[#1D4ED8]"
                    >
                      {user.name
                        .split(/\s+/)
                        .map((p) => p[0])
                        .join('')
                        .slice(0, 2)
                        .toUpperCase()}
                    </div>
                  )}
                  <div className="flex flex-col gap-2">
                    <label className="px-3 py-1.5 text-xs font-medium text-neutral-700 bg-white border border-neutral-300 rounded-md hover:bg-neutral-50 cursor-pointer inline-flex items-center gap-1.5">
                      {avatarUploading ? 'Uploading...' : 'Upload New'}
                      <input
                        type="file"
                        accept="image/png,image/jpeg,image/webp,image/gif"
                        className="hidden"
                        onChange={async (e) => {
                          const file = e.target.files?.[0];
                          e.target.value = '';
                          if (!file) return;
                          setAvatarUploading(true);
                          setAvatarError('');
                          try {
                            const dataUrl: string = await new Promise(
                              (resolve, reject) => {
                                const r = new FileReader();
                                r.onload = () =>
                                  typeof r.result === 'string'
                                    ? resolve(r.result)
                                    : reject(new Error('read failure'));
                                r.onerror = () => reject(r.error);
                                r.readAsDataURL(file);
                              }
                            );
                            const r = await fetch('/api/auth/avatar', {
                              method: 'POST',
                              headers: authHeaders,
                              body: JSON.stringify({ avatar: dataUrl }),
                            });
                            const data = (await r.json()) as {
                              url?: string;
                              error?: string;
                            };
                            if (!r.ok || !data.url) {
                              setAvatarError(data.error || 'Upload failed.');
                              return;
                            }
                            // Re-fetch the avatar bytes so the sidebar/header update.
                            const fresh = await fetch(data.url);
                            if (fresh.ok) {
                              const blob = await fresh.blob();
                              const reader = new FileReader();
                              reader.onload = () => {
                                if (typeof reader.result === 'string') {
                                  setAvatarDataUrl(reader.result);
                                }
                              };
                              reader.readAsDataURL(blob);
                            }
                          } catch {
                            setAvatarError('Could not read or upload the file.');
                          } finally {
                            setAvatarUploading(false);
                          }
                        }}
                      />
                    </label>
                    {avatarDataUrl && (
                      <button
                        type="button"
                        onClick={async () => {
                          const r = await fetch('/api/auth/avatar', {
                            method: 'DELETE',
                            headers: authHeaders,
                          });
                          if (r.ok) setAvatarDataUrl(null);
                        }}
                        className="px-3 py-1.5 text-xs font-medium text-neutral-600 bg-white border border-neutral-300 rounded-md hover:bg-neutral-50"
                      >
                        Remove
                      </button>
                    )}
                  </div>
                </div>
                {avatarError && (
                  <p className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
                    {avatarError}
                  </p>
                )}
              </section>

              {/* Profile section */}
              <section className="bg-white border border-neutral-200 rounded-xl p-6 space-y-4">
                <div>
                  <h2 className="font-display text-base font-bold text-neutral-900">
                    Profile
                  </h2>
                  <p className="text-xs text-neutral-500 mt-0.5">
                    Update your name and email. Email changes require your current password.
                  </p>
                </div>
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    setProfileSaving(true);
                    setProfileNotice('');
                    setProfileError('');
                    const isEmailChange =
                      profileEmail.trim().toLowerCase() !== user.email;
                    try {
                      const body: Record<string, string> = {
                        name: profileName,
                        email: profileEmail,
                      };
                      if (isEmailChange) body.currentPassword = profileCurrentPw;
                      const r = await fetch('/api/auth/me', {
                        method: 'PATCH',
                        headers: authHeaders,
                        body: JSON.stringify(body),
                      });
                      const data = (await r.json()) as {
                        user?: User;
                        error?: string;
                      };
                      if (!r.ok || !data.user) {
                        setProfileError(data.error || 'Could not save profile.');
                        return;
                      }
                      onUserUpdated(data.user);
                      setProfileNotice('Saved');
                      setProfileCurrentPw('');
                      setTimeout(() => setProfileNotice(''), 2500);
                    } catch {
                      setProfileError('Network error while saving profile.');
                    } finally {
                      setProfileSaving(false);
                    }
                  }}
                  className="grid grid-cols-1 md:grid-cols-2 gap-3"
                >
                  <div className="md:col-span-2">
                    <label className="block text-xs font-medium text-neutral-700 mb-1">
                      Full Name
                    </label>
                    <input
                      type="text"
                      required
                      minLength={2}
                      maxLength={80}
                      value={profileName}
                      onChange={(e) => setProfileName(e.target.value)}
                      className="w-full px-3 py-2 text-sm text-neutral-900 bg-white border border-neutral-300 rounded-lg focus:outline-none focus:border-[#1D4ED8]"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-neutral-700 mb-1">
                      Email
                    </label>
                    <input
                      type="email"
                      required
                      value={profileEmail}
                      onChange={(e) => setProfileEmail(e.target.value)}
                      className="w-full px-3 py-2 text-sm text-neutral-900 bg-white border border-neutral-300 rounded-lg focus:outline-none focus:border-[#1D4ED8]"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-neutral-700 mb-1">
                      Current password{' '}
                      {profileEmail.trim().toLowerCase() === user.email ? (
                        <span className="text-neutral-400">(only for email change)</span>
                      ) : (
                        <span className="text-red-600">(required)</span>
                      )}
                    </label>
                    <input
                      type="password"
                      value={profileCurrentPw}
                      onChange={(e) => setProfileCurrentPw(e.target.value)}
                      autoComplete="current-password"
                      className="w-full px-3 py-2 text-sm text-neutral-900 bg-white border border-neutral-300 rounded-lg focus:outline-none focus:border-[#1D4ED8]"
                    />
                  </div>
                  {profileError && (
                    <p className="md:col-span-2 text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
                      {profileError}
                    </p>
                  )}
                  {profileNotice && (
                    <p className="md:col-span-2 text-xs text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-2">
                      {profileNotice}
                    </p>
                  )}
                  <div className="md:col-span-2 flex justify-end">
                    <button
                      type="submit"
                      disabled={profileSaving}
                      className="px-3.5 py-2 text-xs font-semibold text-white bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:opacity-60 rounded-lg"
                    >
                      {profileSaving ? 'Saving...' : 'Save Profile'}
                    </button>
                  </div>
                </form>
              </section>

              {/* Change Password section */}
              <section className="bg-white border border-neutral-200 rounded-xl p-6 space-y-4">
                <div>
                  <h2 className="font-display text-base font-bold text-neutral-900">
                    Change Password
                  </h2>
                  <p className="text-xs text-neutral-500 mt-0.5">
                    Use at least 6 characters. You'll stay signed in on this device.
                  </p>
                </div>
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    setPwSaving(true);
                    setPwNotice('');
                    setPwError('');
                    try {
                      const r = await fetch('/api/auth/change-password', {
                        method: 'POST',
                        headers: authHeaders,
                        body: JSON.stringify({
                          currentPassword: pwCurrent,
                          newPassword: pwNext,
                        }),
                      });
                      const data = (await r.json()) as { error?: string };
                      if (!r.ok) {
                        setPwError(data.error || 'Could not change password.');
                        return;
                      }
                      setPwNotice('Password updated.');
                      setPwCurrent('');
                      setPwNext('');
                      setTimeout(() => setPwNotice(''), 2500);
                    } catch {
                      setPwError('Network error while changing password.');
                    } finally {
                      setPwSaving(false);
                    }
                  }}
                  className="grid grid-cols-1 md:grid-cols-2 gap-3"
                >
                  <div>
                    <label className="block text-xs font-medium text-neutral-700 mb-1">
                      Current password
                    </label>
                    <input
                      type="password"
                      required
                      value={pwCurrent}
                      onChange={(e) => setPwCurrent(e.target.value)}
                      autoComplete="current-password"
                      className="w-full px-3 py-2 text-sm text-neutral-900 bg-white border border-neutral-300 rounded-lg focus:outline-none focus:border-[#1D4ED8]"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-neutral-700 mb-1">
                      New password
                    </label>
                    <input
                      type="password"
                      required
                      minLength={6}
                      value={pwNext}
                      onChange={(e) => setPwNext(e.target.value)}
                      autoComplete="new-password"
                      className="w-full px-3 py-2 text-sm text-neutral-900 bg-white border border-neutral-300 rounded-lg focus:outline-none focus:border-[#1D4ED8]"
                    />
                  </div>
                  {pwError && (
                    <p className="md:col-span-2 text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
                      {pwError}
                    </p>
                  )}
                  {pwNotice && (
                    <p className="md:col-span-2 text-xs text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-2">
                      {pwNotice}
                    </p>
                  )}
                  <div className="md:col-span-2 flex justify-end">
                    <button
                      type="submit"
                      disabled={pwSaving || !pwCurrent || pwNext.length < 6}
                      className="px-3.5 py-2 text-xs font-semibold text-white bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:opacity-60 rounded-lg"
                    >
                      {pwSaving ? 'Saving...' : 'Change Password'}
                    </button>
                  </div>
                </form>
              </section>

              {/* Workspace section */}
              <section className="bg-white border border-neutral-200 rounded-xl p-6 space-y-4">
                <div>
                  <h2 className="font-display text-base font-bold text-neutral-900">
                    Workspace
                  </h2>
                  <p className="text-xs text-neutral-500 mt-0.5">
                    Your role: <span className="font-mono uppercase">{role ?? '—'}</span>
                    {!canManageWorkspace && ' (read-only)'}
                  </p>
                </div>
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    if (!canManageWorkspace) return;
                    setWorkspaceRenaming(true);
                    setWorkspaceRenameError('');
                    try {
                      const r = await fetch(wsUrl(`/api/workspaces/${activeWorkspaceId}`), {
                        method: 'PATCH',
                        headers: authHeaders,
                        body: JSON.stringify({ name: workspaceNameEdit }),
                      });
                      const data = (await r.json()) as { name?: string; error?: string };
                      if (!r.ok || !data.name) {
                        setWorkspaceRenameError(data.error || 'Could not rename.');
                        return;
                      }
                      // Reflect rename in the workspace list and the active name.
                      const updated = workspaces.map((w) =>
                        w.id === activeWorkspaceId ? { ...w, name: data.name! } : w
                      );
                      onWorkspacesChanged(updated);
                      setWorkspaceRenameError('');
                    } catch {
                      setWorkspaceRenameError('Network error while renaming.');
                    } finally {
                      setWorkspaceRenaming(false);
                    }
                  }}
                  className="flex items-end gap-3"
                >
                  <div className="flex-1">
                    <label className="block text-xs font-medium text-neutral-700 mb-1">
                      Workspace Name
                    </label>
                    <input
                      type="text"
                      required
                      minLength={1}
                      maxLength={80}
                      value={workspaceNameEdit}
                      onChange={(e) => setWorkspaceNameEdit(e.target.value)}
                      disabled={!canManageWorkspace}
                      className="w-full px-3 py-2 text-sm text-neutral-900 bg-white border border-neutral-300 rounded-lg focus:outline-none focus:border-[#1D4ED8] disabled:bg-neutral-100"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={!canManageWorkspace || workspaceRenaming}
                    className="px-3.5 py-2 text-xs font-semibold text-white bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:opacity-60 rounded-lg whitespace-nowrap inline-flex items-center gap-1.5"
                  >
                    <Pencil className="w-3.5 h-3.5" />
                    {workspaceRenaming ? 'Saving...' : 'Rename'}
                  </button>
                </form>
                {workspaceRenameError && (
                  <p className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
                    {workspaceRenameError}
                  </p>
                )}
              </section>

              {/* Danger zone */}
              <section className="bg-white border border-red-200 rounded-xl p-6 space-y-5">
                <div>
                  <h2 className="font-display text-base font-bold text-red-700">
                    Danger Zone
                  </h2>
                  <p className="text-xs text-neutral-600 mt-0.5">
                    Destructive actions. Type <span className="font-mono">DELETE</span> to confirm.
                  </p>
                </div>

                {/* Delete workspace */}
                <div className="space-y-2 border-t border-neutral-200 pt-4">
                  <h3 className="text-sm font-semibold text-neutral-900">
                    Delete this workspace
                  </h3>
                  <p className="text-xs text-neutral-600">
                    Permanently deletes <span className="font-semibold">{activeWorkspace?.name}</span>{' '}
                    and all its attendees, meetings, Slack channels, and delivery logs.
                    Only the workspace Owner can do this.
                  </p>
                  {isOwner ? (
                    <form
                      onSubmit={async (e) => {
                        e.preventDefault();
                        setDeleteWorkspaceBusy(true);
                        setDeleteWorkspaceError('');
                        try {
                          const r = await fetch(
                            wsUrl(`/api/workspaces/${activeWorkspaceId}`),
                            {
                              method: 'DELETE',
                              headers: authHeaders,
                              body: JSON.stringify({ confirm: deleteWorkspaceConfirm }),
                            }
                          );
                          const data = (await r.json()) as { error?: string };
                          if (!r.ok) {
                            setDeleteWorkspaceError(data.error || 'Could not delete.');
                            return;
                          }
                          // Pick the next workspace to activate, or null if none.
                          const remaining = workspaces.filter(
                            (w) => w.id !== activeWorkspaceId
                          );
                          onWorkspacesChanged(remaining);
                          if (remaining[0]) {
                            onActiveWorkspaceChanged(remaining[0].id);
                          } else {
                            onActiveWorkspaceChanged('');
                          }
                          setDeleteWorkspaceConfirm('');
                          setActiveTab('builder');
                        } catch {
                          setDeleteWorkspaceError('Network error while deleting.');
                        } finally {
                          setDeleteWorkspaceBusy(false);
                        }
                      }}
                      className="flex items-center gap-2"
                    >
                      <input
                        type="text"
                        value={deleteWorkspaceConfirm}
                        onChange={(e) => setDeleteWorkspaceConfirm(e.target.value)}
                        placeholder="Type DELETE to confirm"
                        className="flex-1 px-3 py-2 text-sm text-neutral-900 bg-white border border-neutral-300 rounded-lg focus:outline-none focus:border-red-500"
                      />
                      <button
                        type="submit"
                        disabled={
                          deleteWorkspaceBusy || deleteWorkspaceConfirm !== 'DELETE'
                        }
                        className="px-3.5 py-2 text-xs font-semibold text-white bg-red-600 hover:bg-red-700 disabled:opacity-60 rounded-lg whitespace-nowrap inline-flex items-center gap-1.5"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        {deleteWorkspaceBusy ? 'Deleting...' : 'Delete Workspace'}
                      </button>
                    </form>
                  ) : (
                    <p className="text-xs text-neutral-500 italic">
                      Only the workspace Owner can delete this workspace.
                    </p>
                  )}
                  {deleteWorkspaceError && (
                    <p className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
                      {deleteWorkspaceError}
                    </p>
                  )}
                </div>

                {/* Delete account */}
                <div className="space-y-2 border-t border-neutral-200 pt-4">
                  <h3 className="text-sm font-semibold text-neutral-900">
                    Delete your account
                  </h3>
                  <p className="text-xs text-neutral-600">
                    Removes your account from Briefline. Workspaces where you are the sole
                    Owner will be deleted; otherwise you'll simply be removed from them.
                  </p>
                  <form
                    onSubmit={async (e) => {
                      e.preventDefault();
                      setDeleteAccountBusy(true);
                      setDeleteAccountError('');
                      try {
                        const r = await fetch('/api/auth/me', {
                          method: 'DELETE',
                          headers: authHeaders,
                          body: JSON.stringify({ confirm: deleteConfirm }),
                        });
                        const data = (await r.json()) as { error?: string };
                        if (!r.ok) {
                          setDeleteAccountError(data.error || 'Could not delete.');
                          return;
                        }
                        onSignOut();
                      } catch {
                        setDeleteAccountError('Network error while deleting account.');
                      } finally {
                        setDeleteAccountBusy(false);
                      }
                    }}
                    className="flex items-center gap-2"
                  >
                    <input
                      type="text"
                      value={deleteConfirm}
                      onChange={(e) => setDeleteConfirm(e.target.value)}
                      placeholder="Type DELETE to confirm"
                      className="flex-1 px-3 py-2 text-sm text-neutral-900 bg-white border border-neutral-300 rounded-lg focus:outline-none focus:border-red-500"
                    />
                    <button
                      type="submit"
                      disabled={deleteAccountBusy || deleteConfirm !== 'DELETE'}
                      className="px-3.5 py-2 text-xs font-semibold text-white bg-red-600 hover:bg-red-700 disabled:opacity-60 rounded-lg whitespace-nowrap inline-flex items-center gap-1.5"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      {deleteAccountBusy ? 'Deleting...' : 'Delete Account'}
                    </button>
                  </form>
                  {deleteAccountError && (
                    <p className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
                      {deleteAccountError}
                    </p>
                  )}
                </div>
              </section>
            </div>
          ) : (
            /* Delivery Channels & Audit Logs */
            <div className="space-y-6">
              <section className="bg-white border border-neutral-200 rounded-xl p-6 space-y-4">
                <div>
                  <h2 className="font-display text-base font-bold text-neutral-900">
                    Connect Slack Incoming Webhook
                  </h2>
                  <p className="text-xs text-neutral-500 mt-0.5">
                    Save Slack webhook URLs (`https://hooks.slack.com/services/...`) for one-click
                    channel follow-ups.
                  </p>
                </div>

                <form
                  onSubmit={handleAddSlackChannel}
                  className="grid grid-cols-1 md:grid-cols-4 gap-3"
                >
                  <input
                    type="text"
                    required
                    value={newSlkLabel}
                    onChange={(e) => setNewSlkLabel(e.target.value)}
                    placeholder="Label (e.g. Product Team)"
                    className="px-3 py-2 text-xs text-neutral-900 bg-white border border-neutral-300 rounded-lg focus:outline-none focus:border-[#1D4ED8]"
                  />
                  <input
                    type="text"
                    required
                    value={newSlkChannel}
                    onChange={(e) => setNewSlkChannel(e.target.value)}
                    placeholder="#channel-name"
                    className="px-3 py-2 text-xs font-mono text-neutral-900 bg-white border border-neutral-300 rounded-lg focus:outline-none focus:border-[#1D4ED8]"
                  />
                  <input
                    type="url"
                    required
                    value={newSlkUrl}
                    onChange={(e) => setNewSlkUrl(e.target.value)}
                    placeholder="https://hooks.slack.com/services/..."
                    className="px-3 py-2 text-xs font-mono text-neutral-900 bg-white border border-neutral-300 rounded-lg focus:outline-none focus:border-[#1D4ED8]"
                  />
                  <button
                    type="submit"
                    disabled={addingSlk}
                    className="px-4 py-2 text-xs font-semibold text-white bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap"
                  >
                    {addingSlk ? 'Saving...' : 'Save Slack Channel'}
                  </button>
                </form>

                {slkError && (
                  <p className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
                    {slkError}
                  </p>
                )}

                {slackChannels.length > 0 && (
                  <div className="border-t border-neutral-200 pt-4 divide-y divide-neutral-200">
                    {slackChannels.map((ch) => (
                      <div key={ch.id} className="py-2.5 flex items-center justify-between gap-4">
                        <div>
                          <div className="text-xs font-semibold text-neutral-900">
                            {ch.label} · <span className="font-mono">{ch.channelName}</span>
                          </div>
                          <div className="text-xs font-mono text-neutral-500 truncate max-w-md">
                            {ch.webhookUrl}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => void handleDeleteSlackChannel(ch.id)}
                          className="text-xs font-medium text-neutral-500 hover:text-red-600 whitespace-nowrap"
                        >
                          Remove
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              <section className="bg-white border border-neutral-200 rounded-xl p-6">
                <h2 className="font-display text-base font-bold text-neutral-900 mb-1">
                  Email Delivery Mode
                </h2>
                <p className="text-xs text-neutral-600 leading-relaxed">
                  {emailServerConfig.configured
                    ? `Server-side email sending is active via ${emailServerConfig.provider.toUpperCase()}.`
                    : 'No SMTP or Resend credentials are set on the server, so Briefline generates individualized mailto: links and RFC-2822 .eml files you can send directly from your mail client. To enable direct one-click server sending, set SMTP_HOST / SMTP_USER / SMTP_PASS or RESEND_API_KEY as environment variables on the deployment that hosts Briefline.'}
                </p>
              </section>

              <section className="bg-white border border-neutral-200 rounded-xl overflow-hidden">
                <div className="px-6 py-4 border-b border-neutral-200 flex items-center justify-between">
                  <h3 className="font-display text-sm font-bold text-neutral-900">
                    Delivery Audit Log ({deliveryLogs.length})
                  </h3>
                </div>

                {deliveryLogs.length === 0 ? (
                  <div className="p-10 text-center text-sm text-neutral-500">
                    No follow-ups dispatched yet. Send a meeting recap from the Follow-Up Builder.
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse">
                      <thead>
                        <tr className="border-b border-neutral-200 bg-neutral-50 text-xs font-medium text-neutral-500">
                          <th className="py-2.5 px-5">Timestamp</th>
                          <th className="py-2.5 px-4">Channel</th>
                          <th className="py-2.5 px-4">Meeting</th>
                          <th className="py-2.5 px-4">Target</th>
                          <th className="py-2.5 px-4 text-right">Items</th>
                          <th className="py-2.5 px-4">Status</th>
                          <th className="py-2.5 px-5">Detail</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-neutral-200 text-xs">
                        {deliveryLogs.map((log) => (
                          <tr key={log.id} className="hover:bg-neutral-50/70">
                            <td className="py-3 px-5 font-mono text-neutral-600 tabular-nums whitespace-nowrap">
                              {new Date(log.createdAt).toLocaleString()}
                            </td>
                            <td className="py-3 px-4 font-medium uppercase text-neutral-800 whitespace-nowrap">
                              {log.channel}
                            </td>
                            <td className="py-3 px-4 font-medium text-neutral-900">
                              {log.meetingTitle}
                            </td>
                            <td className="py-3 px-4 font-mono text-neutral-600 max-w-[200px] truncate">
                              {log.target}
                            </td>
                            <td className="py-3 px-4 font-mono tabular-nums text-right text-neutral-700">
                              {log.itemCount}
                            </td>
                            <td className="py-3 px-4 font-medium whitespace-nowrap">
                              <span
                                className={
                                  log.status === 'sent'
                                    ? 'text-emerald-700'
                                    : log.status === 'failed'
                                    ? 'text-red-700'
                                    : 'text-amber-700'
                                }
                              >
                                {log.status === 'sent'
                                  ? 'Sent'
                                  : log.status === 'failed'
                                  ? 'Failed'
                                  : 'Prepared'}
                              </span>
                            </td>
                            <td className="py-3 px-5 text-neutral-600">{log.detail}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            </div>
          )}
        </main>
      </div>
    </div>
  );
}
