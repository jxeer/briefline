import { useEffect, useState } from 'react';
import { Loader2, Users } from 'lucide-react';
import type { InvitePreview, User } from '../types';
import { AuthModal } from './AuthModal';

interface InviteRedeemProps {
  token: string;
  currentUser: User | null;
  sessionToken: string;
  onAuthSuccess: (user: User, token: string) => void;
  onRedeemed: (workspaceId: string, role: 'owner' | 'admin' | 'member') => void;
  onBackToWebsite: () => void;
}

type Status =
  | { kind: 'loading' }
  | { kind: 'not_found' }
  | { kind: 'expired'; preview: InvitePreview }
  | { kind: 'consumed'; preview: InvitePreview }
  | { kind: 'ready'; preview: InvitePreview; alreadyMember: boolean }
  | { kind: 'redeeming' }
  | { kind: 'redeemed'; workspaceId: string; role: 'owner' | 'admin' | 'member' }
  | { kind: 'error'; message: string };

export function InviteRedeem({
  token,
  currentUser,
  sessionToken,
  onAuthSuccess,
  onRedeemed,
  onBackToWebsite,
}: InviteRedeemProps) {
  const [status, setStatus] = useState<Status>({ kind: 'loading' });
  const [authMode, setAuthMode] = useState<'signup' | 'login' | null>(null);

  // Fetch the invite preview on mount.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`/api/invites/${encodeURIComponent(token)}`);
        if (cancelled) return;
        if (res.status === 404) {
          setStatus({ kind: 'not_found' });
          return;
        }
        const data = (await res.json()) as { invite?: InvitePreview };
        if (!data.invite) {
          setStatus({ kind: 'not_found' });
          return;
        }
        const preview = data.invite;
        if (preview.status === 'expired') {
          setStatus({ kind: 'expired', preview });
          return;
        }
        if (preview.status === 'consumed') {
          setStatus({ kind: 'consumed', preview });
          return;
        }
        // Active. If signed in, check whether the user is already a member.
        let alreadyMember = false;
        if (sessionToken) {
          const me = await fetch('/api/workspaces', {
            headers: { Authorization: `Bearer ${sessionToken}` },
          });
          if (!cancelled && me.ok) {
            const ws = (await me.json()) as {
              workspaces?: Array<{ id: string }>;
            };
            const list = ws.workspaces ?? [];
            // We don't yet know the workspaceId from the preview; fall back
            // to fetching it indirectly via the redeem probe if needed.
            // For now, set alreadyMember=false and let the redeem call
            // surface the 409 conflict if it actually applies.
            alreadyMember = false;
            void list; // unused for now
          }
        }
        if (!cancelled) setStatus({ kind: 'ready', preview, alreadyMember });
      } catch {
        if (!cancelled) setStatus({ kind: 'error', message: 'Network error.' });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [token, sessionToken]);

  async function handleRedeem(): Promise<void> {
    if (status.kind !== 'ready') return;
    setStatus({ kind: 'redeeming' });
    try {
      const res = await fetch(`/api/invites/${encodeURIComponent(token)}/redeem`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${sessionToken}` },
      });
      const data = (await res.json()) as {
        workspaceId?: string;
        role?: 'owner' | 'admin' | 'member';
        error?: string;
      };
      if (!res.ok || !data.workspaceId || !data.role) {
        if (res.status === 409) {
          setStatus({
            kind: 'error',
            message: 'You are already a member of that workspace.',
          });
        } else if (res.status === 410) {
          setStatus({
            kind: 'error',
            message: data.error || 'This invite is no longer valid.',
          });
        } else if (res.status === 404) {
          setStatus({ kind: 'not_found' });
        } else {
          setStatus({ kind: 'error', message: data.error || 'Could not accept invite.' });
        }
        return;
      }
      setStatus({
        kind: 'redeemed',
        workspaceId: data.workspaceId,
        role: data.role,
      });
      onRedeemed(data.workspaceId, data.role);
    } catch {
      setStatus({ kind: 'error', message: 'Network error while accepting invite.' });
    }
  }

  function handleAuthSuccess(user: User, token: string) {
    setAuthMode(null);
    onAuthSuccess(user, token);
    // After auth, fall back to the 'loading' state so the useEffect re-runs
    // (it depends on sessionToken). The fetched preview will then surface
    // the Accept button now that currentUser is set.
    setStatus({ kind: 'loading' });
  }

  // After auth completes, the parent's sessionToken will change which
  // re-runs the useEffect above. So we don't need extra logic here.

  const preview =
    status.kind === 'expired' ||
    status.kind === 'consumed' ||
    status.kind === 'ready'
      ? status.preview
      : null;

  return (
    <div className="min-h-screen bg-[#FAFAFA] text-neutral-900 flex items-center justify-center px-4 py-12">
      <div className="w-full max-w-md space-y-4">
        <button
          type="button"
          onClick={onBackToWebsite}
          className="text-xs text-neutral-500 hover:text-neutral-900"
        >
          ← Back to Briefline
        </button>
        <div className="bg-white border border-neutral-200 rounded-xl p-8 space-y-5 text-center">
          <div className="w-12 h-12 mx-auto rounded-full bg-[#1D4ED8]/10 flex items-center justify-center">
            <Users className="w-6 h-6 text-[#1D4ED8]" />
          </div>

          {status.kind === 'loading' && (
            <>
              <Loader2 className="w-5 h-5 mx-auto animate-spin text-neutral-400" />
              <p className="text-sm text-neutral-500">Loading invite...</p>
            </>
          )}

          {status.kind === 'not_found' && (
            <>
              <h1 className="font-display text-xl font-bold text-neutral-900">
                Invite not found
              </h1>
              <p className="text-sm text-neutral-600">
                This invite link is invalid or has been removed. Ask the person who sent
                it to generate a new one.
              </p>
            </>
          )}

          {status.kind === 'expired' && preview && (
            <>
              <h1 className="font-display text-xl font-bold text-neutral-900">
                Invite expired
              </h1>
              <p className="text-sm text-neutral-600">
                The invite to{' '}
                <span className="font-semibold">{preview.workspaceName}</span> from{' '}
                <span className="font-semibold">{preview.inviterName}</span> expired on{' '}
                {new Date(preview.expiresAt).toLocaleDateString()}. Ask the inviter for a
                new link.
              </p>
            </>
          )}

          {status.kind === 'consumed' && preview && (
            <>
              <h1 className="font-display text-xl font-bold text-neutral-900">
                Invite already used
              </h1>
              <p className="text-sm text-neutral-600">
                The invite to{' '}
                <span className="font-semibold">{preview.workspaceName}</span> has already
                been redeemed.
              </p>
            </>
          )}

          {status.kind === 'ready' && preview && (
            <>
              <h1 className="font-display text-xl font-bold text-neutral-900">
                Join {preview.workspaceName}
              </h1>
              <p className="text-sm text-neutral-600">
                <span className="font-semibold">{preview.inviterName}</span> invited you to
                join as a{' '}
                <span className="font-mono uppercase text-xs px-1.5 py-0.5 rounded bg-neutral-100 text-neutral-700">
                  {preview.invitedRole}
                </span>
                .
              </p>
              <p className="text-xs text-neutral-400">
                Expires {new Date(preview.expiresAt).toLocaleDateString()}
              </p>
              {currentUser ? (
                <button
                  type="button"
                  onClick={handleRedeem}
                  className="w-full px-3.5 py-2.5 text-sm font-semibold text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-lg"
                >
                  Accept invite
                </button>
              ) : (
                <div className="space-y-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setAuthMode('signup')}
                    className="w-full px-3.5 py-2.5 text-sm font-semibold text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-lg"
                  >
                    Sign up to accept
                  </button>
                  <button
                    type="button"
                    onClick={() => setAuthMode('login')}
                    className="w-full px-3.5 py-2 text-sm font-medium text-neutral-700 bg-white border border-neutral-300 hover:bg-neutral-50 rounded-lg"
                  >
                    Sign in to accept
                  </button>
                </div>
              )}
            </>
          )}

          {status.kind === 'redeeming' && (
            <>
              <Loader2 className="w-5 h-5 mx-auto animate-spin text-neutral-400" />
              <p className="text-sm text-neutral-500">Joining workspace...</p>
            </>
          )}

          {status.kind === 'redeemed' && (
            <>
              <h1 className="font-display text-xl font-bold text-emerald-700">
                You're in!
              </h1>
              <p className="text-sm text-neutral-600">
                Redirecting you to the workspace...
              </p>
            </>
          )}

          {status.kind === 'error' && (
            <>
              <h1 className="font-display text-xl font-bold text-red-700">
                Couldn't accept invite
              </h1>
              <p className="text-sm text-neutral-600">{status.message}</p>
            </>
          )}
        </div>
      </div>

      {authMode && (
        <AuthModal
          initialMode={authMode}
          onClose={() => setAuthMode(null)}
          onSuccess={handleAuthSuccess}
        />
      )}
    </div>
  );
}
