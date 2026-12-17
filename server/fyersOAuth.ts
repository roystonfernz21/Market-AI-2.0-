import crypto from 'node:crypto';

export type OAuthBrokerProvider = 'FYERS' | 'UPSTOX';

const STATE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const MAX_PENDING_STATES = 500;
const FYERS_TOKEN_TTL_MS = 20 * 60 * 60 * 1000; // Broker daily tokens expire around 3:30–6:30 AM IST

interface PendingOAuthState {
  nonceHash: string;
  openerOrigin: string;
  redirectUri: string;
  userId?: string;
  broker: OAuthBrokerProvider;
  clientId?: string;
  secretKey?: string;
  expiresAt: number;
}

export interface FyersStoredSession {
  accessToken: string;
  clientId: string;
  profileName?: string;
  fyId?: string;
  connectedAt: number;
  expiresAt: number;
}

const LAUNCH_TTL_MS = 2 * 60 * 1000; // 2 minutes for popup redirect handoff
const MAX_PENDING_LAUNCHES = 500;

interface PendingOAuthLaunch {
  authorizeUrl: string;
  nonce: string;
  openerOrigin: string;
  provider: OAuthBrokerProvider;
  expiresAt: number;
}

const globalStore = globalThis as typeof globalThis & {
  __fyersPendingStates?: Map<string, PendingOAuthState>;
  __fyersPendingLaunches?: Map<string, PendingOAuthLaunch>;
  __fyersActiveSession?: FyersStoredSession | null;
};

const pendingStates = (globalStore.__fyersPendingStates ??= new Map());
const pendingLaunches = (globalStore.__fyersPendingLaunches ??= new Map());

export const FYERS_STATE_COOKIE_NAME = 'fyers_oauth_state_nonce';

export function getAppUrl(fallbackOrigin?: string): string {
  const raw =
    (process.env['APP_URL'] ?? '').trim() ||
    (process.env['RENDER_EXTERNAL_URL'] ?? '').trim() ||
    (fallbackOrigin ?? '').trim() ||
    'http://localhost:3000';
  return raw.replace(/\/+$/, '');
}

export function getExpectedAppOrigin(fallbackOrigin?: string): string {
  try {
    return new URL(getAppUrl(fallbackOrigin)).origin;
  } catch {
    return 'http://localhost:3000';
  }
}

export function getFyersRedirectUri(fallbackOrigin?: string): string {
  const explicit = (process.env['FYERS_REDIRECT_URI'] ?? '').trim().replace(/\/+$/, '');
  if (explicit) return explicit;
  return `${getAppUrl(fallbackOrigin)}/auth/callback`;
}

export function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

export function createFyersAppIdHash(clientId: string, secretKey: string): string {
  return sha256Hex(`${clientId.trim()}:${secretKey.trim()}`);
}

export function createFyersOAuthState(opts: {
  openerOrigin: string;
  redirectUri: string;
  userId?: string;
  broker?: OAuthBrokerProvider;
  clientId?: string;
  secretKey?: string;
}): {
  state: string;
  nonce: string;
} {
  const now = Date.now();
  for (const [key, entry] of pendingStates.entries()) {
    if (entry.expiresAt <= now) pendingStates.delete(key);
  }
  while (pendingStates.size >= MAX_PENDING_STATES) {
    const oldestKey = pendingStates.keys().next().value;
    if (!oldestKey) break;
    pendingStates.delete(oldestKey);
  }
  const state = crypto.randomBytes(32).toString('hex');
  const nonce = crypto.randomBytes(32).toString('hex');
  pendingStates.set(state, {
    nonceHash: sha256Hex(nonce),
    openerOrigin: opts.openerOrigin,
    redirectUri: opts.redirectUri,
    userId: opts.userId,
    broker: opts.broker ?? 'FYERS',
    clientId: opts.clientId,
    secretKey: opts.secretKey,
    expiresAt: now + STATE_TTL_MS,
  });
  return { state, nonce };
}

export function createFyersOAuthLaunch(opts: {
  authorizeUrl: string;
  nonce: string;
  openerOrigin: string;
  provider?: OAuthBrokerProvider;
}): string {
  const now = Date.now();
  for (const [key, entry] of pendingLaunches.entries()) {
    if (entry.expiresAt <= now) pendingLaunches.delete(key);
  }
  while (pendingLaunches.size >= MAX_PENDING_LAUNCHES) {
    const oldestKey = pendingLaunches.keys().next().value;
    if (!oldestKey) break;
    pendingLaunches.delete(oldestKey);
  }
  const token = crypto.randomBytes(32).toString('hex');
  pendingLaunches.set(token, {
    authorizeUrl: opts.authorizeUrl,
    nonce: opts.nonce,
    openerOrigin: opts.openerOrigin,
    provider: opts.provider ?? 'FYERS',
    expiresAt: now + LAUNCH_TTL_MS,
  });
  return token;
}

export function consumeFyersOAuthLaunch(
  token: string | undefined
): PendingOAuthLaunch | null {
  if (!token || !/^[a-f0-9]{64}$/i.test(token.trim())) return null;
  const cleanToken = token.trim();
  const entry = pendingLaunches.get(cleanToken);
  if (!entry) return null;
  pendingLaunches.delete(cleanToken); // Single-use popup launch token
  if (entry.expiresAt <= Date.now()) return null;
  return entry;
}

export function consumeFyersOAuthState(
  incomingState: string | undefined,
  cookieNonce: string | undefined
): {
  valid: boolean;
  openerOrigin?: string;
  redirectUri?: string;
  userId?: string;
  broker?: OAuthBrokerProvider;
  clientId?: string;
  secretKey?: string;
} {
  if (!incomingState || !cookieNonce) return { valid: false };
  const entry = pendingStates.get(incomingState);
  if (!entry) return { valid: false };
  pendingStates.delete(incomingState); // Single-use CSRF state
  if (entry.expiresAt <= Date.now()) return { valid: false };

  const expectedBuf = Buffer.from(entry.nonceHash, 'utf8');
  const actualBuf = Buffer.from(sha256Hex(cookieNonce), 'utf8');
  const matched =
    expectedBuf.length === actualBuf.length && crypto.timingSafeEqual(expectedBuf, actualBuf);
  if (!matched) return { valid: false };

  return {
    valid: true,
    openerOrigin: entry.openerOrigin,
    redirectUri: entry.redirectUri,
    userId: entry.userId,
    broker: entry.broker,
    clientId: entry.clientId,
    secretKey: entry.secretKey,
  };
}

export function saveFyersSession(
  session: Omit<FyersStoredSession, 'connectedAt' | 'expiresAt'>
): FyersStoredSession {
  const now = Date.now();
  const stored: FyersStoredSession = {
    ...session,
    connectedAt: now,
    expiresAt: now + FYERS_TOKEN_TTL_MS,
  };
  globalStore.__fyersActiveSession = stored;
  return stored;
}

export function getFyersSession(): FyersStoredSession | null {
  const session = globalStore.__fyersActiveSession ?? null;
  if (!session) return null;
  if (session.expiresAt <= Date.now()) {
    globalStore.__fyersActiveSession = null;
    return null;
  }
  return session;
}

export function clearFyersSession(): void {
  globalStore.__fyersActiveSession = null;
}

export function renderFyersCallbackHtml(
  success: boolean,
  targetOrigin: string,
  errorMessage?: string,
  provider: OAuthBrokerProvider = 'FYERS'
): string {
  const providerLabel = provider === 'UPSTOX' ? 'Upstox' : 'Fyers';
  const payload = success
    ? { type: 'OAUTH_AUTH_SUCCESS', provider }
    : {
        type: 'OAUTH_AUTH_ERROR',
        provider,
        error: errorMessage || `${providerLabel} authentication failed`,
      };
  const safeJson = JSON.stringify(payload).replace(/</g, '\\u003c');
  const safeOrigin = JSON.stringify(targetOrigin).replace(/</g, '\\u003c');
  const statusText = success
    ? `${providerLabel} connected and saved to your account! Live NSE data is now active. This window will close automatically.`
    : `${providerLabel} authentication could not be completed. You can close this window and try again.`;

  return `<!doctype html>
<html>
  <head><meta charset="utf-8" /><title>${providerLabel} OAuth Callback</title></head>
  <body style="font-family:system-ui,-apple-system,sans-serif;background:#0B111A;color:#E2E8F0;padding:24px;">
    <script>
      (function () {
        var msg = ${safeJson};
        var target = ${safeOrigin} || window.location.origin;
        if (window.opener) {
          try {
            window.opener.postMessage(msg, target);
          } catch (e) {
            window.opener.postMessage(msg, window.location.origin);
          }
          window.close();
        } else {
          window.location.href = '/';
        }
      })();
    </script>
    <p>${statusText}</p>
  </body>
</html>`;
}
