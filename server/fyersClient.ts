import { fyersDataSocket as FyersDataSocketCtor } from 'fyers-api-v3';
import {
  FYERS_HISTORY_URL,
  FYERS_PROFILE_URL,
  FYERS_QUOTES_URL,
  FYERS_VALIDATE_AUTH_URL,
  FyersRawQuoteItem,
  FyersSocketTickPayload,
  aggregateDailyToWeeklyBars,
  buildFyersHistoryWindows,
  parseFyersDataSocketTick,
  parseFyersHistoryCandles,
  parseFyersQuotesResponse,
  toFyersSymbol,
} from '../src/engine/fyers';
import { LiveQuoteTick } from '../src/engine/liveStream';
import { OhlcBar } from '../src/engine/types';
import {
  FyersStoredSession,
  clearFyersSession,
  createFyersAppIdHash,
  getFyersSession,
  saveFyersSession,
} from './fyersOAuth';

export interface FyersAuthCreds {
  clientId: string;
  accessToken: string;
}

export function isFyersConfigured(): boolean {
  const clientId = (process.env['FYERS_CLIENT_ID'] ?? '').trim();
  const secretKey = (process.env['FYERS_SECRET_KEY'] ?? '').trim();
  return clientId.length > 0 && secretKey.length > 0;
}

export function getFyersCredentials(): { clientId: string; secretKey: string } | null {
  const clientId = (process.env['FYERS_CLIENT_ID'] ?? '').trim();
  const secretKey = (process.env['FYERS_SECRET_KEY'] ?? '').trim();
  if (!clientId || !secretKey) return null;
  return { clientId, secretKey };
}

export async function verifyFyersAccessToken(
  clientId: string,
  accessToken: string
): Promise<{ ok: boolean; profileName?: string; fyId?: string; error?: string }> {
  const cleanId = clientId.trim();
  const cleanToken = accessToken.trim();
  if (!cleanId || !cleanToken) {
    return { ok: false, error: 'Client ID and Access Token are required.' };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const profRes = await fetch(FYERS_PROFILE_URL, {
      signal: controller.signal,
      headers: {
        Authorization: `${cleanId}:${cleanToken}`,
        Accept: 'application/json',
      },
    });
    const profJson = (await profRes.json().catch(() => null)) as {
      s?: string;
      message?: string;
      data?: { name?: string; fy_id?: string };
    } | null;

    if (profRes.ok && profJson?.s === 'ok') {
      return {
        ok: true,
        profileName: typeof profJson.data?.name === 'string' ? profJson.data.name : undefined,
        fyId: typeof profJson.data?.fy_id === 'string' ? profJson.data.fy_id : undefined,
      };
    }

    return {
      ok: false,
      error: profJson?.message || `Fyers returned HTTP ${profRes.status}.`,
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Unable to reach Fyers profile API.',
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function exchangeFyersAuthCode(
  authCode: string,
  overrideCreds?: { clientId: string; secretKey: string },
  saveGlobal = true
): Promise<FyersStoredSession> {
  const creds =
    overrideCreds && overrideCreds.clientId.trim() && overrideCreds.secretKey.trim()
      ? { clientId: overrideCreds.clientId.trim(), secretKey: overrideCreds.secretKey.trim() }
      : getFyersCredentials();

  if (!creds) {
    throw new Error(
      'Fyers App ID and Secret Key are required. Save them in Broker Setup or server environment.'
    );
  }

  const appIdHash = createFyersAppIdHash(creds.clientId, creds.secretKey);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);

  try {
    const tokenRes = await fetch(FYERS_VALIDATE_AUTH_URL, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        grant_type: 'authorization_code',
        appIdHash,
        code: authCode,
      }),
    });

    const tokenJson = (await tokenRes.json().catch(() => null)) as {
      s?: string;
      code?: number;
      message?: string;
      access_token?: string;
    } | null;

    if (!tokenRes.ok || !tokenJson?.access_token || tokenJson.s === 'error') {
      throw new Error(tokenJson?.message || 'Fyers rejected the authorization code.');
    }

    const accessToken = tokenJson.access_token;
    const profileCheck = await verifyFyersAccessToken(creds.clientId, accessToken);
    const now = Date.now();
    const sessionData: FyersStoredSession = {
      accessToken,
      clientId: creds.clientId,
      profileName: profileCheck.profileName,
      fyId: profileCheck.fyId,
      connectedAt: now,
      expiresAt: now + 20 * 60 * 60 * 1000,
    };

    if (saveGlobal) {
      return saveFyersSession({
        accessToken: sessionData.accessToken,
        clientId: sessionData.clientId,
        profileName: sessionData.profileName,
        fyId: sessionData.fyId,
      });
    }

    return sessionData;
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchFyersHistoryCandles(
  symbol: string,
  interval: string,
  series = 'EQ',
  explicitAuth?: FyersAuthCreds
): Promise<OhlcBar[] | null> {
  const session = explicitAuth ?? getFyersSession();
  if (!session || !session.clientId || !session.accessToken) return null;

  const fyersSym = toFyersSymbol(symbol, series);
  if (!fyersSym) return null;

  const windows = buildFyersHistoryWindows(interval);
  const allBars: OhlcBar[] = [];

  for (const win of windows) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6500);
    try {
      const qs = new URLSearchParams({
        symbol: fyersSym,
        resolution: win.resolution,
        date_format: '1',
        range_from: win.rangeFrom,
        range_to: win.rangeTo,
        cont_flag: '1',
      });
      const res = await fetch(`${FYERS_HISTORY_URL}?${qs.toString()}`, {
        signal: controller.signal,
        headers: {
          Authorization: `${session.clientId}:${session.accessToken}`,
          Accept: 'application/json',
        },
      });
      if (res.status === 401 || res.status === 403) {
        if (!explicitAuth) clearFyersSession();
        return null;
      }
      if (!res.ok) continue;

      const json = (await res.json().catch(() => null)) as {
        s?: string;
        candles?: unknown[];
      } | null;
      if (json?.s === 'ok' && Array.isArray(json.candles)) {
        allBars.push(...parseFyersHistoryCandles(json.candles, interval === '1wk' ? '1d' : interval));
      }
    } catch {
      // Non-fatal; allow failover to Yahoo / Groww
    } finally {
      clearTimeout(timer);
    }
  }

  if (allBars.length < 20) return null;

  const dedup = new Map<number, OhlcBar>();
  for (const bar of allBars) {
    dedup.set(bar.timestamp, bar);
  }
  const sorted = Array.from(dedup.values()).sort((a, b) => a.timestamp - b.timestamp);
  if (interval === '1wk') {
    const weekly = aggregateDailyToWeeklyBars(sorted);
    return weekly.length >= 20 ? weekly : null;
  }
  return sorted;
}

export async function fetchFyersQuotesBatch(
  symbols: string[],
  yahooLookup?: (symbol: string) => string,
  explicitAuth?: FyersAuthCreds
): Promise<LiveQuoteTick[]> {
  const session = explicitAuth ?? getFyersSession();
  if (!session || !session.clientId || !session.accessToken || symbols.length === 0) return [];

  const uniqueFyers = Array.from(
    new Set(symbols.map((s) => toFyersSymbol(s)).filter(Boolean))
  ).slice(0, 50);

  if (uniqueFyers.length === 0) return [];

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3500);
  try {
    const qs = new URLSearchParams({ symbols: uniqueFyers.join(',') });
    const res = await fetch(`${FYERS_QUOTES_URL}?${qs.toString()}`, {
      signal: controller.signal,
      headers: {
        Authorization: `${session.clientId}:${session.accessToken}`,
        Accept: 'application/json',
      },
    });
    if (res.status === 401 || res.status === 403) {
      if (!explicitAuth) clearFyersSession();
      return [];
    }
    if (!res.ok) return [];
    const json = (await res.json().catch(() => null)) as {
      s?: string;
      d?: FyersRawQuoteItem[];
    } | null;
    return parseFyersQuotesResponse(json, yahooLookup);
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Zero-key Groww Public Chart failover for NSE equities when broker API is disconnected
 * and Yahoo Finance throttles cloud IPs.
 */
export async function fetchGrowwEquityCandles(
  symbol: string,
  interval: string
): Promise<OhlcBar[] | null> {
  const upper = symbol.trim().toUpperCase();
  if (!upper || upper === 'NIFTY' || upper === 'BANKNIFTY' || upper === 'INDIAVIX' || upper.startsWith('^')) {
    return null;
  }

  let endpoint = '';
  const isIntraday = interval === '60m' || interval === '30m' || interval === '15m';
  if (interval === '15m') {
    endpoint = `https://groww.in/v1/api/charting_service/v2/chart/exchange/NSE/segment/CASH/${encodeURIComponent(upper)}/monthly?intervalInMinutes=15&minimal=false`;
  } else if (interval === '30m') {
    endpoint = `https://groww.in/v1/api/charting_service/v2/chart/exchange/NSE/segment/CASH/${encodeURIComponent(upper)}/monthly?intervalInMinutes=30&minimal=false`;
  } else if (interval === '60m') {
    endpoint = `https://groww.in/v1/api/charting_service/v2/chart/exchange/NSE/segment/CASH/${encodeURIComponent(upper)}/monthly?intervalInMinutes=60&minimal=false`;
  } else {
    endpoint = `https://groww.in/v1/api/charting_service/v2/chart/exchange/NSE/segment/CASH/${encodeURIComponent(upper)}/1y?intervalInDays=1&minimal=false`;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetch(endpoint, {
      signal: controller.signal,
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        Accept: 'application/json',
      },
    });
    if (!res.ok) return null;
    const json = (await res.json().catch(() => null)) as { candles?: unknown[] } | null;
    if (!Array.isArray(json?.candles) || json.candles.length < 20) return null;

    const bars = parseFyersHistoryCandles(json.candles, isIntraday ? interval : '1d');
    if (bars.length < 20) return null;
    if (interval === '1wk') {
      const weekly = aggregateDailyToWeeklyBars(bars);
      return weekly.length >= 15 ? weekly : null;
    }
    return bars;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

interface FyersSocketLike {
  on: (event: string, cb: (...args: unknown[]) => void) => void;
  subscribe: (symbols: string[], dataType?: boolean) => void;
  unsubscribe?: (symbols: string[]) => void;
  autoreconnect?: (retries?: number) => void;
  connect: () => void;
  close?: () => void;
  isConnected?: () => boolean;
}

const MAX_FYERS_STANDARD_SYMBOLS = 95;

export class FyersRealtimeStreamManager {
  private socket: FyersSocketLike | null = null;
  private connected = false;
  private activeTokenKey = '';
  private subscribedSymbols = new Set<string>();
  private lastTickAt: number | null = null;
  private onTick: (tick: LiveQuoteTick) => void;
  private getExisting: (symbol: string) => LiveQuoteTick | undefined;
  private yahooLookup: (symbol: string) => string;

  constructor(opts: {
    onTick: (tick: LiveQuoteTick) => void;
    getExisting: (symbol: string) => LiveQuoteTick | undefined;
    yahooLookup: (symbol: string) => string;
  }) {
    this.onTick = opts.onTick;
    this.getExisting = opts.getExisting;
    this.yahooLookup = opts.yahooLookup;
  }

  public isConnected(): boolean {
    return this.connected && Boolean(this.activeTokenKey);
  }

  public getLastTickAt(): number | null {
    return this.lastTickAt;
  }

  public getSubscribedCount(): number {
    return this.subscribedSymbols.size;
  }

  public ensureConnected(initialSymbols: string[], explicitAuth?: FyersAuthCreds | null): void {
    const session = explicitAuth ?? getFyersSession();
    if (!session || !session.clientId || !session.accessToken) {
      this.disconnect();
      return;
    }

    const tokenKey = `${session.clientId}:${session.accessToken}`;
    if (this.socket && this.activeTokenKey === tokenKey) {
      this.subscribeSymbols(initialSymbols);
      return;
    }

    this.disconnect();
    this.activeTokenKey = tokenKey;

    const initialList = Array.from(
      new Set(initialSymbols.map((s) => toFyersSymbol(s)).filter(Boolean))
    ).slice(0, MAX_FYERS_STANDARD_SYMBOLS);

    try {
      const SocketClass = FyersDataSocketCtor as unknown as {
        new (accessToken: string, logPath?: string, loggingFlag?: boolean): FyersSocketLike;
        getInstance?: (accessToken: string, logPath?: string, loggingFlag?: boolean) => FyersSocketLike;
      };
      const instance = new SocketClass(tokenKey, '', false);
      this.socket = instance;

      instance.on('connect', () => {
        this.connected = true;
        if (initialList.length > 0) {
          for (const sym of initialList) this.subscribedSymbols.add(sym);
          try {
            instance.subscribe(Array.from(this.subscribedSymbols));
          } catch {
            // Ignore subscribe race
          }
        }
      });

      instance.on('message', (msg: unknown) => {
        if (!msg || typeof msg !== 'object') return;
        const payload = msg as FyersSocketTickPayload;
        if (typeof payload.symbol !== 'string') return;
        const existing = this.getExisting(payload.symbol);
        const tick = parseFyersDataSocketTick(payload, existing, this.yahooLookup);
        if (tick) {
          this.lastTickAt = tick.timestampMs;
          this.onTick(tick);
        }
      });

      instance.on('error', () => {
        this.connected = false;
      });

      instance.on('close', () => {
        this.connected = false;
      });

      if (typeof instance.autoreconnect === 'function') {
        instance.autoreconnect(5);
      }
      instance.connect();
    } catch {
      this.socket = null;
      this.connected = false;
      this.activeTokenKey = '';
    }
  }

  public subscribeSymbols(symbols: string[]): void {
    if (!this.socket || !this.connected) return;
    const toAdd: string[] = [];
    for (const raw of symbols) {
      const fSym = toFyersSymbol(raw);
      if (!fSym || this.subscribedSymbols.has(fSym)) continue;
      if (this.subscribedSymbols.size + toAdd.length >= MAX_FYERS_STANDARD_SYMBOLS) break;
      toAdd.push(fSym);
    }
    if (toAdd.length === 0) return;
    for (const sym of toAdd) this.subscribedSymbols.add(sym);
    try {
      this.socket.subscribe(toAdd);
    } catch {
      // Non-fatal
    }
  }

  public disconnect(): void {
    this.connected = false;
    this.activeTokenKey = '';
    this.subscribedSymbols.clear();
    if (this.socket) {
      try {
        this.socket.close?.();
      } catch {
        // Ignore socket close error
      }
      this.socket = null;
    }
  }
}
