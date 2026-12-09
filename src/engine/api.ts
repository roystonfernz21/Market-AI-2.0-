const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL ?? '').trim().replace(/\/+$/, '');
const WS_BASE_URL = (import.meta.env.VITE_WS_BASE_URL ?? '').trim().replace(/\/+$/, '');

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

export function apiUrl(path: string): string {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  return `${API_BASE_URL}${normalizedPath}`;
}

export function apiFetch(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers ?? {});
  if (inMemoryAuthToken) {
    headers.set('Authorization', `Bearer ${inMemoryAuthToken}`);
  }
  return fetch(input, { ...init, headers });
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
