import crypto from 'node:crypto';

// ---------------------------------------------------------------------------
// Google OAuth helpers.
//
// The operator opts in by setting GOOGLE_CLIENT_ID + GOOGLE_CLIENT_SECRET.
// When unset, `isGoogleOAuthEnabled()` is false and the UI hides the
// "Sign in with Google" button. This module is a no-op without those env
// vars so a deployment that doesn't want OAuth isn't affected.
// ---------------------------------------------------------------------------

export function getGoogleOAuthConfig(): {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
} | null {
  const clientId = process.env.GOOGLE_CLIENT_ID?.trim();
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) return null;
  const redirectUri =
    process.env.GOOGLE_REDIRECT_URI?.trim() ||
    `${process.env.APP_URL?.trim() || 'http://localhost:3000'}/api/auth/oauth/google/callback`;
  return { clientId, clientSecret, redirectUri };
}

export function isGoogleOAuthEnabled(): boolean {
  return getGoogleOAuthConfig() !== null;
}

const STATE_TTL_MS = 10 * 60 * 1000;
const stateStore = new Map<string, { createdAt: number }>();

// Generate a 32-byte state token, store it for 10 minutes, and return it.
// Caller must include the state in the redirect URL; the callback handler
// validates the state via consumeOAuthState().
export function createOAuthState(): string {
  const state = crypto.randomBytes(32).toString('base64url');
  stateStore.set(state, { createdAt: Date.now() });
  // Sweep stale entries opportunistically.
  for (const [key, value] of stateStore) {
    if (Date.now() - value.createdAt > STATE_TTL_MS) stateStore.delete(key);
  }
  return state;
}

// Returns true if the state token was issued recently enough to trust.
// One-shot: deletes the entry on success so the same state can't be reused.
export function consumeOAuthState(state: string): boolean {
  const entry = stateStore.get(state);
  if (!entry) return false;
  stateStore.delete(state);
  if (Date.now() - entry.createdAt > STATE_TTL_MS) return false;
  return true;
}

export interface GoogleProfile {
  id: string;
  email: string;
  emailVerified: boolean;
  name: string;
  picture?: string;
}

interface GoogleTokenResponse {
  access_token?: string;
  id_token?: string;
  error?: string;
}

interface GoogleUserInfo {
  sub?: string;
  id?: string;
  email?: string;
  email_verified?: boolean;
  name?: string;
  picture?: string;
}

export async function exchangeGoogleCode(
  code: string,
  cfg: { clientId: string; clientSecret: string; redirectUri: string }
): Promise<GoogleProfile> {
  const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code,
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
      redirect_uri: cfg.redirectUri,
      grant_type: 'authorization_code',
    }),
  });
  const tokenData = (await tokenRes.json().catch(() => ({}))) as GoogleTokenResponse;
  if (!tokenRes.ok || !tokenData.access_token) {
    throw new Error(
      `Google token exchange failed: HTTP ${tokenRes.status} ${tokenData.error ?? ''}`.trim()
    );
  }

  const infoRes = await fetch('https://www.googleapis.com/oauth2/v2/userinfo', {
    headers: { Authorization: `Bearer ${tokenData.access_token}` },
  });
  if (!infoRes.ok) {
    throw new Error(`Google userinfo failed: HTTP ${infoRes.status}`);
  }
  const info = (await infoRes.json()) as GoogleUserInfo;
  const email = (info.email ?? '').trim().toLowerCase();
  if (!email) {
    throw new Error('Google account has no email on file.');
  }
  return {
    id: info.sub ?? info.id ?? '',
    email,
    emailVerified: Boolean(info.email_verified),
    name: (info.name ?? email.split('@')[0] ?? 'User').slice(0, 80),
    picture: info.picture,
  };
}

export function buildGoogleAuthUrl(
  cfg: { clientId: string; redirectUri: string },
  state: string
): string {
  const params = new URLSearchParams({
    response_type: 'code',
    client_id: cfg.clientId,
    redirect_uri: cfg.redirectUri,
    scope: 'openid email profile',
    access_type: 'online',
    prompt: 'select_account',
    state,
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
}
