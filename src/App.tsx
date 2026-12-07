import { useEffect, useState } from 'react';
import { AuthModal } from './components/AuthModal';
import { InviteRedeem } from './components/InviteRedeem';
import { LandingWebsite } from './components/LandingWebsite';
import { Workspace } from './components/Workspace';
import type { User, WorkspaceMembership, WorkspaceRole } from './types';

const STORAGE_KEY = 'briefline.session.v1';

// Pull an invite token out of the URL path. Used by the standalone
// /invite/:token redemption page so users landing from an email/link can
// accept without first clicking through the marketing site.
function readInviteTokenFromUrl(): string | null {
  const match = window.location.pathname.match(/^\/invite\/([A-Za-z0-9_-]+)\/?$/);
  return match ? match[1] : null;
}

// OAuth callback: Google redirects back to `/?oauth_token=...` after the
// consent screen. We resolve the token via /api/auth/me, store it as a
// session, and strip the param from the URL.
async function consumeOAuthCallback(
  onUser: (user: User, token: string) => void,
  onError: (msg: string) => void
): Promise<void> {
  const params = new URLSearchParams(window.location.search);
  const token = params.get('oauth_token');
  const error = params.get('oauth_error');
  if (error) {
    onError(error);
    window.history.replaceState(null, '', '/');
    return;
  }
  if (!token) return;
  try {
    const res = await fetch('/api/auth/me', {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) {
      onError('OAuth session could not be verified.');
      window.history.replaceState(null, '', '/');
      return;
    }
    const data = (await res.json()) as { user?: User };
    if (!data.user) {
      onError('OAuth response was incomplete.');
      window.history.replaceState(null, '', '/');
      return;
    }
    onUser(data.user, token);
    window.history.replaceState(null, '', '/');
  } catch {
    onError('Network error while verifying OAuth session.');
    window.history.replaceState(null, '', '/');
  }
}

// Persisted session shape: { user, token, activeWorkspaceId }. We keep all
// three so the workspace can rehydrate immediately on mount while
// /api/auth/me re-validates the token and /api/workspaces refreshes the list.
interface PersistedSession {
  user: User;
  token: string;
  activeWorkspaceId?: string;
}

function readPersistedSession(): PersistedSession | null {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PersistedSession>;
    if (!parsed?.user || !parsed?.token) return null;
    return {
      user: parsed.user,
      token: parsed.token,
      activeWorkspaceId:
        typeof parsed.activeWorkspaceId === 'string' ? parsed.activeWorkspaceId : undefined,
    };
  } catch {
    return null;
  }
}

function writePersistedSession(session: PersistedSession | null): void {
  try {
    if (session) {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(session));
    } else {
      window.localStorage.removeItem(STORAGE_KEY);
    }
  } catch {
    // localStorage may be unavailable (private mode, quota, etc.) — fail silently.
  }
}

export default function App() {
  const initial = readPersistedSession();
  const initialInviteToken = readInviteTokenFromUrl();
  const [user, setUser] = useState<User | null>(initial?.user ?? null);
  const [token, setToken] = useState<string>(initial?.token ?? '');
  const [workspaces, setWorkspaces] = useState<WorkspaceMembership[]>([]);
  const [activeWorkspaceId, setActiveWorkspaceId] = useState<string | null>(
    initial?.activeWorkspaceId ?? null
  );
  // Re-hydrating is true on first render when we have a persisted session;
  // we use it to skip the landing page and jump straight to the workspace
  // while /api/auth/me confirms the token is still valid.
  const [rehydrating, setRehydrating] = useState<boolean>(Boolean(initial));
  const [view, setView] = useState<'website' | 'workspace' | 'invite'>(
    initialInviteToken ? 'invite' : initial ? 'workspace' : 'website'
  );
  const [inviteToken, setInviteToken] = useState<string | null>(initialInviteToken);
  const [authModalMode, setAuthModalMode] = useState<'signup' | 'login' | null>(null);
  const [sandboxDraftNotes, setSandboxDraftNotes] = useState<string | undefined>(undefined);
  const [oauthError, setOauthError] = useState<string | null>(null);

  // On mount, if we restored a session from localStorage, validate the token
  // against /api/auth/me and refresh the workspace list. On 401 we drop the
  // stale session and fall back to the landing page; on success we stay in
  // the workspace.
  useEffect(() => {
    // OAuth callback takes precedence over the persisted-session check;
    // both run at most once.
    if (window.location.search.includes('oauth_')) {
      void consumeOAuthCallback(
        (u, t) => {
          setUser(u);
          setToken(t);
          writePersistedSession({ user: u, token: t });
          setView('workspace');
          setOauthError(null);
        },
        (msg) => {
          setOauthError(msg);
        }
      );
      return;
    }
    if (!initial) return;
    let cancelled = false;
    (async () => {
      try {
        const [meRes, wsRes] = await Promise.all([
          fetch('/api/auth/me', { headers: { Authorization: `Bearer ${initial.token}` } }),
          fetch('/api/workspaces', { headers: { Authorization: `Bearer ${initial.token}` } }),
        ]);
        if (cancelled) return;
        if (meRes.status === 401) {
          writePersistedSession(null);
          setUser(null);
          setToken('');
          setWorkspaces([]);
          setActiveWorkspaceId(null);
          setView('website');
          return;
        }
        if (!meRes.ok) return;
        const meData = (await meRes.json()) as { user?: User };
        if (cancelled || !meData.user) return;
        setUser(meData.user);
        if (wsRes.ok) {
          const wsData = (await wsRes.json()) as { workspaces?: WorkspaceMembership[] };
          const list = wsData.workspaces ?? [];
          setWorkspaces(list);
          // Reconcile activeWorkspaceId: keep persisted choice if still a
          // member, otherwise fall back to the first (oldest) workspace.
          setActiveWorkspaceId((current) => {
            if (current && list.some((w) => w.id === current)) return current;
            return list[0]?.id ?? null;
          });
        }
      } catch {
        // Network error — keep restored session; Workspace will retry.
      } finally {
        if (!cancelled) setRehydrating(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []); // intentional: run once on mount only

  // Fetch the workspace list whenever a new session token lands (after
  // signup / login). The active workspace falls back to the first one.
  useEffect(() => {
    if (!token || !user) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch('/api/workspaces', {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!res.ok || cancelled) return;
        const data = (await res.json()) as { workspaces?: WorkspaceMembership[] };
        const list = data.workspaces ?? [];
        setWorkspaces(list);
        setActiveWorkspaceId((current) => current && list.some((w) => w.id === current)
          ? current
          : list[0]?.id ?? null);
      } catch {
        // ignore — Workspace tab will surface its own load failure
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [token, user]);

  // Persist activeWorkspaceId alongside the rest of the session.
  useEffect(() => {
    if (!user || !token) return;
    writePersistedSession({ user, token, activeWorkspaceId: activeWorkspaceId ?? undefined });
  }, [user, token, activeWorkspaceId]);

  function handleAuthSuccess(loggedInUser: User, sessionToken: string) {
    setUser(loggedInUser);
    setToken(sessionToken);
    writePersistedSession({ user: loggedInUser, token: sessionToken });
    setAuthModalMode(null);
    setView('workspace');
  }

  function handleEnterWorkspace(draftNotes?: string) {
    if (draftNotes) {
      setSandboxDraftNotes(draftNotes);
    }
    setView('workspace');
  }

  function handleSignOut() {
    setUser(null);
    setToken('');
    setWorkspaces([]);
    setActiveWorkspaceId(null);
    writePersistedSession(null);
    setSandboxDraftNotes(undefined);
    setView('website');
  }

  function handleWorkspacesChanged(next: WorkspaceMembership[]): void {
    setWorkspaces(next);
    setActiveWorkspaceId((current) => current && next.some((w) => w.id === current)
      ? current
      : next[0]?.id ?? null);
  }

  function handleActiveWorkspaceChanged(nextId: string): void {
    setActiveWorkspaceId(nextId);
  }

  // Same as handleAuthSuccess, but stays on the invite page so the user
  // can actually click Accept after signing up / signing in.
  function handleAuthSuccessOnInvitePage(user: User, sessionToken: string): void {
    setUser(user);
    setToken(sessionToken);
    writePersistedSession({ user, token: sessionToken });
    setAuthModalMode(null);
    // Note: deliberately does NOT change `view`. InviteRedeem re-renders
    // with the new sessionToken and offers the Accept button.
  }

  function handleUserUpdated(nextUser: User): void {
    setUser(nextUser);
  }

  function handleInviteRedeemed(workspaceId: string, _role: WorkspaceRole): void {
    // Add the new workspace to the list and activate it. Wipe the URL so
    // a refresh doesn't bounce the user back to the redemption page.
    setWorkspaces((prev) => {
      if (prev.some((w) => w.id === workspaceId)) return prev;
      // We don't know the joinedAt from the redeem response; refetch the
      // list so the new membership shows up with proper metadata.
      void fetch('/api/workspaces', { headers: { Authorization: `Bearer ${token}` } })
        .then((r) => (r.ok ? r.json() : null))
        .then((data: { workspaces?: WorkspaceMembership[] } | null) => {
          if (data?.workspaces) setWorkspaces(data.workspaces);
        });
      return prev;
    });
    setActiveWorkspaceId(workspaceId);
    setInviteToken(null);
    setView('workspace');
    if (window.location.pathname.startsWith('/invite/')) {
      window.history.replaceState(null, '', '/');
    }
  }

  return (
    <>
      {view === 'workspace' && user && token ? (
        <Workspace
          user={user}
          token={token}
          workspaces={workspaces}
          activeWorkspaceId={activeWorkspaceId}
          initialDraftNotes={sandboxDraftNotes}
          onBackToWebsite={() => setView('website')}
          onSignOut={handleSignOut}
          onWorkspacesChanged={handleWorkspacesChanged}
          onActiveWorkspaceChanged={handleActiveWorkspaceChanged}
          onUserUpdated={handleUserUpdated}
        />
      ) : view === 'invite' && inviteToken ? (
        <InviteRedeem
          token={inviteToken}
          currentUser={user}
          sessionToken={token}
          onAuthSuccess={handleAuthSuccessOnInvitePage}
          onRedeemed={handleInviteRedeemed}
          onBackToWebsite={() => {
            setInviteToken(null);
            if (window.location.pathname.startsWith('/invite/')) {
              window.history.replaceState(null, '', '/');
            }
            setView(user && token ? 'workspace' : 'website');
          }}
        />
      ) : (
        <>
          {oauthError && (
            <div className="fixed top-0 inset-x-0 z-30 px-4 pt-4">
              <div
                role="alert"
                className="max-w-md mx-auto px-4 py-3 text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg shadow-sm flex items-start justify-between gap-3"
              >
                <span>OAuth sign-in failed: {oauthError}</span>
                <button
                  type="button"
                  onClick={() => setOauthError(null)}
                  className="font-semibold underline whitespace-nowrap"
                >
                  Dismiss
                </button>
              </div>
            </div>
          )}
          <LandingWebsite
            currentUser={user}
            onOpenAuth={(mode) => setAuthModalMode(mode)}
            onEnterWorkspace={handleEnterWorkspace}
          />
        </>
      )}

      {authModalMode && view !== 'invite' && (
        <AuthModal
          initialMode={authModalMode}
          onClose={() => setAuthModalMode(null)}
          onSuccess={handleAuthSuccess}
        />
      )}
    </>
  );
}
