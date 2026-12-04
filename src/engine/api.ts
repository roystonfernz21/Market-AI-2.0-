const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL ?? '').trim().replace(/\/+$/, '');
const WS_BASE_URL = (import.meta.env.VITE_WS_BASE_URL ?? '').trim().replace(/\/+$/, '');

export function apiUrl(path: string): string {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  return `${API_BASE_URL}${normalizedPath}`;
}

export function apiFetch(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  const token = window.sessionStorage.getItem('marketlab_auth_token');
  const headers = new Headers(init.headers ?? {});
  if (token) headers.set('Authorization', `Bearer ${token}`);
  return fetch(input, { ...init, headers });
}

export function marketWebSocketUrl(): string {
  const token = window.sessionStorage.getItem('marketlab_auth_token') ?? '';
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
  return `${url}?token=${encodeURIComponent(token)}`;
}
