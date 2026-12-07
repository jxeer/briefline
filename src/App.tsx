import { useEffect, useState } from 'react';
import { AuthModal } from './components/AuthModal';
import { LandingWebsite } from './components/LandingWebsite';
import { Workspace } from './components/Workspace';
import type { User } from './types';

const STORAGE_KEY = 'briefline.session.v1';

// Persisted session shape: { user, token }. We keep both so the workspace
// can render immediately on mount while /api/auth/me re-validates the token.
interface PersistedSession {
  user: User;
  token: string;
}

function readPersistedSession(): PersistedSession | null {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PersistedSession>;
    if (!parsed?.user || !parsed?.token) return null;
    return { user: parsed.user, token: parsed.token };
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
  const [user, setUser] = useState<User | null>(initial?.user ?? null);
  const [token, setToken] = useState<string>(initial?.token ?? '');
  // Re-hydrating is true on first render when we have a persisted session;
  // we use it to skip the landing page and jump straight to the workspace
  // while /api/auth/me confirms the token is still valid.
  const [rehydrating, setRehydrating] = useState<boolean>(Boolean(initial));
  const [view, setView] = useState<'website' | 'workspace'>(initial ? 'workspace' : 'website');
  const [authModalMode, setAuthModalMode] = useState<'signup' | 'login' | null>(null);
  const [sandboxDraftNotes, setSandboxDraftNotes] = useState<string | undefined>(undefined);

  // On mount, if we restored a session from localStorage, validate the token
  // against /api/auth/me. On 401 we drop the stale session and fall back to
  // the landing page; on success we stay in the workspace.
  useEffect(() => {
    if (!initial) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch('/api/auth/me', {
          headers: { Authorization: `Bearer ${initial.token}` },
        });
        if (cancelled) return;
        if (res.status === 401) {
          writePersistedSession(null);
          setUser(null);
          setToken('');
          setView('website');
          return;
        }
        if (!res.ok) return;
        const data = (await res.json()) as { user?: User };
        if (cancelled || !data.user) return;
        // Server is the source of truth for user fields.
        setUser(data.user);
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
    writePersistedSession(null);
    setSandboxDraftNotes(undefined);
    setView('website');
  }

  return (
    <>
      {view === 'workspace' && user && token ? (
        <Workspace
          user={user}
          token={token}
          initialDraftNotes={sandboxDraftNotes}
          onBackToWebsite={() => setView('website')}
          onSignOut={handleSignOut}
        />
      ) : (
        <LandingWebsite
          currentUser={user}
          onOpenAuth={(mode) => setAuthModalMode(mode)}
          onEnterWorkspace={handleEnterWorkspace}
        />
      )}

      {authModalMode && (
        <AuthModal
          initialMode={authModalMode}
          onClose={() => setAuthModalMode(null)}
          onSuccess={handleAuthSuccess}
        />
      )}
    </>
  );
}
