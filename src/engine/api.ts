const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL ?? '').trim().replace(/\/+$/, '');
const WS_BASE_URL = (import.meta.env.VITE_WS_BASE_URL ?? '').trim().replace(/\/+$/, '');

export function apiUrl(path: string): string {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  return `${API_BASE_URL}${normalizedPath}`;
}

export function marketWebSocketUrl(): string {
  if (WS_BASE_URL) {
    return `${WS_BASE_URL}/ws/market-stream`;
  }

  if (API_BASE_URL) {
    const wsOrigin = API_BASE_URL.replace(/^https:/i, 'wss:').replace(/^http:/i, 'ws:');
    return `${wsOrigin}/ws/market-stream`;
  }

  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${window.location.host}/ws/market-stream`;
}
