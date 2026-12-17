const metaEnv = (import.meta as unknown as { env?: Record<string, string | undefined> }).env ?? {};
const API_BASE_URL = (metaEnv.VITE_API_BASE_URL ?? '').trim().replace(/\/+$/, '');
const WS_BASE_URL = (metaEnv.VITE_WS_BASE_URL ?? '').trim().replace(/\/+$/, '');

// Keep auth Bearer token and active account namespace strictly in JS memory
// rather than persisting secrets in localStorage or sessionStorage.
let inMemoryAuthToken = '';
let inMemoryUserNamespace = 'guest';

export function setAuthSession(token: string, userId: string): void {
  inMemoryAuthToken = token;
  inMemoryUserNamespace = userId.trim() || 'guest';
}

export function clearAuthSession(): void {
  inMemoryAuthToken = '';
  inMemoryUserNamespace = 'guest';
}

export function getAuthToken(): string {
  return inMemoryAuthToken;
}

export function getActiveUserNamespace(): string {
  return inMemoryUserNamespace;
}

export function getApiBaseUrl(): string {
  return API_BASE_URL;
}

export function apiUrl(path: string, baseOverride?: string): string {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  const base = (baseOverride ?? API_BASE_URL).trim().replace(/\/+$/, '');
  return `${base}${normalizedPath}`;
}

export function resolveBrokerCallbackUrl(
  serverRedirectUri?: string,
  baseOverride?: string,
  originOverride?: string
): string {
  const apiCallback = apiUrl('/auth/callback', baseOverride);
  const hasRemoteApi = /^https?:\/\//i.test(apiCallback);
  const cleanServerUri = typeof serverRedirectUri === 'string' ? serverRedirectUri.trim() : '';

  if (cleanServerUri) {
    const serverIsLocalhost = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/i.test(cleanServerUri);
    if (!serverIsLocalhost || !hasRemoteApi) {
      return cleanServerUri;
    }
  }

  if (hasRemoteApi) {
    return apiCallback;
  }

  const origin =
    originOverride ?? (typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3000');
  return `${origin.replace(/\/+$/, '')}/auth/callback`;
}

export function isNetworkFetchError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const msg = err.message.toLowerCase();
  return (
    err.name === 'TypeError' &&
    (msg.includes('failed to fetch') ||
      msg.includes('load failed') ||
      msg.includes('networkerror') ||
      msg.includes('network request failed'))
  );
}

export function formatNetworkErrorMessage(
  err: unknown,
  fallback = 'Request failed.',
  baseOverride?: string
): string {
  if (isNetworkFetchError(err)) {
    const base = (baseOverride ?? API_BASE_URL).trim().replace(/\/+$/, '');
    if (base) {
      return `Unable to reach the MarketLab API (${base}). If the backend just woke up or restarted, wait 10–15 seconds and click Save again.`;
    }
    return 'Unable to reach the MarketLab server. Check your connection and try again.';
  }
  return err instanceof Error && err.message.trim() ? err.message : fallback;
}

const RETRYABLE_GATEWAY_STATUSES = new Set([502, 503, 504]);

async function wakeRemoteBackend(baseUrl: string, signal?: AbortSignal | null): Promise<void> {
  if (!baseUrl || signal?.aborted) return;
  try {
    await fetch(`${baseUrl}/health`, { method: 'GET', cache: 'no-store', signal });
  } catch {
    // Best-effort wake ping before retry
  }
  if (!signal?.aborted) {
    await new Promise((resolve) => setTimeout(resolve, 900));
  }
}

export async function apiFetch(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers ?? {});
  if (inMemoryAuthToken) {
    headers.set('Authorization', `Bearer ${inMemoryAuthToken}`);
  }
  const requestInit: RequestInit = { ...init, headers };

  try {
    const response = await fetch(input, requestInit);
    if (API_BASE_URL && RETRYABLE_GATEWAY_STATUSES.has(response.status) && !init.signal?.aborted) {
      await wakeRemoteBackend(API_BASE_URL, init.signal);
      return fetch(input, requestInit);
    }
    return response;
  } catch (err) {
    if (API_BASE_URL && isNetworkFetchError(err) && !init.signal?.aborted) {
      await wakeRemoteBackend(API_BASE_URL, init.signal);
      return fetch(input, requestInit);
    }
    throw err;
  }
}

export function marketWebSocketUrl(): string {
  let url: string;
  if (WS_BASE_URL) {
    url = `${WS_BASE_URL}/ws/market-stream`;
  } else if (API_BASE_URL) {
    const wsOrigin = API_BASE_URL.replace(/^https:/i, 'wss:').replace(/^http:/i, 'ws:');
    url = `${wsOrigin}/ws/market-stream`;
  } else {
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    url = `${protocol}//${window.location.host}/ws/market-stream`;
  }
  return `${url}?token=${encodeURIComponent(inMemoryAuthToken)}`;
}
