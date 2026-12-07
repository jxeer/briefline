import crypto from 'node:crypto';

// ---------------------------------------------------------------------------
// Google OAuth helpers.
//
// Production: requires GOOGLE_CLIENT_ID + GOOGLE_CLIENT_SECRET. When unset
// isGoogleOAuthEnabled() is false and the UI hides the OAuth button.
//
// State tokens are now stateless: each /start redirect signs an
// HMAC-SHA256 over `{nonce, exp}` using SESSION_SECRET (the same key used
// for session tokens). The /callback verifies the HMAC and the expiry.
// This works on every serverless runtime without needing Redis or any
// in-process state store.
// ---------------------------------------------------------------------------

const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;

// Reuse the session secret so OAuth state and session tokens come from the
// same source. Falls back to a random per-process value (same convention as
// session tokens) so dev mode works without any setup.
const STATE_SECRET =
  process.env.SESSION_SECRET?.trim() || crypto.randomBytes(32).toString('hex');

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

// ---------------------------------------------------------------------------
// Stateless state tokens.
//
// Wire format: base64url(payloadJson).base64url(hmac(payloadJson))
// Payload: { nonce, exp } — exp is a unix-ms timestamp. nonce is 16 random
// bytes; we don't strictly need it (HMAC already protects integrity) but
// it makes the token string longer and reduces the chance of collision.
// ---------------------------------------------------------------------------

interface StatePayload {
  nonce: string;
  exp: number;
}

function signState(payload: StatePayload): string {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto
    .createHmac('sha256', STATE_SECRET)
    .update(body)
    .digest('base64url');
  return `${body}.${sig}`;
}

function verifyState(token: string): StatePayload | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [body, sig] = parts;
  const expectedSig = crypto
    .createHmac('sha256', STATE_SECRET)
    .update(body)
    .digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as StatePayload;
    if (typeof payload.exp !== 'number' || payload.exp < Date.now()) return null;
    return payload;
  } catch {
    return null;
  }
}

export function createOAuthState(): string {
  const payload: StatePayload = {
    nonce: crypto.randomBytes(16).toString('base64url'),
    exp: Date.now() + OAUTH_STATE_TTL_MS,
  };
  return signState(payload);
}

export function consumeOAuthState(state: string): boolean {
  return verifyState(state) !== null;
}

// Kept for tests that exercise the build/consume helpers directly.
export const __oauthInternals = { signState, verifyState };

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
