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
  fromFyersSymbol,
  inspectFyersJwtToken,
  normalizeFyersToken,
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

const MAX_FYERS_QUOTES_PER_CALL = 50;
const FYERS_AUTH_ERROR_CODES = new Set([-15, -16, -17, -8, -99, 401, 403]);

function formatFyersErrorMessage(status: number, json: { s?: string; code?: number; message?: string } | null): string {
  if (json?.message && json.message.trim()) return json.message.trim();
  if (status === 401 || status === 403) {
    return 'Fyers rejected your token (HTTP 401/403). Please click Login / Refresh Fyers.';
  }
  return `Fyers API error (HTTP ${status || 'unknown'}).`;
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
  const cleanToken = normalizeFyersToken(cleanId, accessToken);
  if (!cleanId || !cleanToken) {
    return { ok: false, error: 'Client ID and Access Token are required.' };
  }

  const jwtCheck = inspectFyersJwtToken(cleanToken, cleanId);
  if (!jwtCheck.validFormat || jwtCheck.expired) {
    return { ok: false, error: jwtCheck.reason ?? 'Fyers token is invalid or expired.' };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5500);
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
      code?: number;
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
      error: formatFyersErrorMessage(profRes.status, profJson),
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

    const accessToken = normalizeFyersToken(creds.clientId, tokenJson.access_token);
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

async function fetchFyersHistorySingleSeries(
  fyersSym: string,
  interval: string,
  auth: FyersAuthCreds,
  years: number,
  onError?: (err: string) => void
): Promise<{ bars: OhlcBar[]; authFailed: boolean }> {
  const windows = buildFyersHistoryWindows(interval, Date.now(), years);
  const authHeader = `${auth.clientId}:${auth.accessToken}`;
  const barInterval = interval === '1wk' ? '1d' : interval;

  const windowResults = await Promise.all(
    windows.map(async (win) => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 7000);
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
            Authorization: authHeader,
            Accept: 'application/json',
          },
        });
        const json = (await res.json().catch(() => null)) as {
          s?: string;
          code?: number;
          message?: string;
          candles?: unknown[];
        } | null;

        if (
          res.status === 401 ||
          res.status === 403 ||
          (typeof json?.code === 'number' && FYERS_AUTH_ERROR_CODES.has(json.code))
        ) {
          onError?.(formatFyersErrorMessage(res.status, json));
          return { bars: [] as OhlcBar[], authFailed: true };
        }
        if (!res.ok || json?.s === 'error') {
          return { bars: [] as OhlcBar[], authFailed: false };
        }
        if (json?.s === 'ok' && Array.isArray(json.candles)) {
          return { bars: parseFyersHistoryCandles(json.candles, barInterval), authFailed: false };
        }
        return { bars: [] as OhlcBar[], authFailed: false };
      } catch {
        return { bars: [] as OhlcBar[], authFailed: false };
      } finally {
        clearTimeout(timer);
      }
    })
  );

  let authFailed = false;
  const dedup = new Map<number, OhlcBar>();
  for (const r of windowResults) {
    if (r.authFailed) authFailed = true;
    for (const bar of r.bars) {
      dedup.set(bar.timestamp, bar);
    }
  }
  const sorted = Array.from(dedup.values()).sort((a, b) => a.timestamp - b.timestamp);
  return { bars: sorted, authFailed };
}

export async function fetchFyersHistoryCandles(
  symbol: string,
  interval: string,
  series = 'EQ',
  explicitAuth?: FyersAuthCreds,
  opts?: { years?: number; onError?: (err: string) => void }
): Promise<OhlcBar[] | null> {
  const rawSession = explicitAuth ?? getFyersSession();
  if (!rawSession || !rawSession.clientId || !rawSession.accessToken) return null;

  const cleanId = rawSession.clientId.trim();
  const cleanToken = normalizeFyersToken(cleanId, rawSession.accessToken);
  if (!cleanId || !cleanToken) return null;

  const jwtCheck = inspectFyersJwtToken(cleanToken, cleanId);
  if (!jwtCheck.validFormat || jwtCheck.expired) {
    opts?.onError?.(jwtCheck.reason ?? 'Fyers access token has expired.');
    if (!explicitAuth) clearFyersSession();
    return null;
  }

  const years = opts?.years ?? 2;
  const auth: FyersAuthCreds = { clientId: cleanId, accessToken: cleanToken };
  const primaryFyersSym = toFyersSymbol(symbol, series);
  if (!primaryFyersSym) return null;

  let res = await fetchFyersHistorySingleSeries(primaryFyersSym, interval, auth, years, opts?.onError);
  if (res.authFailed) {
    if (!explicitAuth) clearFyersSession();
    return null;
  }

  // Fallback to BE series if EQ returned nothing for an equity symbol
  if (res.bars.length < 20 && series === 'EQ' && primaryFyersSym.endsWith('-EQ')) {
    const beSym = toFyersSymbol(symbol, 'BE');
    if (beSym && beSym !== primaryFyersSym) {
      const beRes = await fetchFyersHistorySingleSeries(beSym, interval, auth, years, opts?.onError);
      if (beRes.bars.length >= 20) {
        res = beRes;
      }
    }
  }

  if (res.bars.length < 20) return null;

  if (interval === '1wk') {
    const weekly = aggregateDailyToWeeklyBars(res.bars);
    return weekly.length >= 15 ? weekly : null;
  }
  return res.bars;
}

export async function fetchFyersQuotesBatch(
  symbols: string[],
  yahooLookup?: (symbol: string) => string,
  explicitAuth?: FyersAuthCreds,
  opts?: {
    seriesLookup?: (symbol: string) => string | undefined;
    onError?: (err: string) => void;
  }
): Promise<LiveQuoteTick[]> {
  const rawSession = explicitAuth ?? getFyersSession();
  if (!rawSession || !rawSession.clientId || !rawSession.accessToken || symbols.length === 0) return [];

  const cleanId = rawSession.clientId.trim();
  const cleanToken = normalizeFyersToken(cleanId, rawSession.accessToken);
  if (!cleanId || !cleanToken) return [];

  const jwtCheck = inspectFyersJwtToken(cleanToken, cleanId);
  if (!jwtCheck.validFormat || jwtCheck.expired) {
    opts?.onError?.(jwtCheck.reason ?? 'Fyers access token has expired.');
    if (!explicitAuth) clearFyersSession();
    return [];
  }

  const uniqueFyers = Array.from(
    new Set(
      symbols
        .map((s) => toFyersSymbol(s, opts?.seriesLookup?.(s) ?? 'EQ'))
        .filter(Boolean)
    )
  );
  if (uniqueFyers.length === 0) return [];

  const chunks: string[][] = [];
  for (let i = 0; i < uniqueFyers.length; i += MAX_FYERS_QUOTES_PER_CALL) {
    chunks.push(uniqueFyers.slice(i, i + MAX_FYERS_QUOTES_PER_CALL));
  }

  const authHeader = `${cleanId}:${cleanToken}`;
  const chunkResults = await Promise.all(
    chunks.map(async (chunk) => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 4500);
      try {
        const qs = new URLSearchParams({ symbols: chunk.join(',') });
        const res = await fetch(`${FYERS_QUOTES_URL}?${qs.toString()}`, {
          signal: controller.signal,
          headers: {
            Authorization: authHeader,
            Accept: 'application/json',
          },
        });
        const json = (await res.json().catch(() => null)) as {
          s?: string;
          code?: number;
          message?: string;
          d?: FyersRawQuoteItem[];
        } | null;

        if (
          res.status === 401 ||
          res.status === 403 ||
          (typeof json?.code === 'number' && FYERS_AUTH_ERROR_CODES.has(json.code))
        ) {
          opts?.onError?.(formatFyersErrorMessage(res.status, json));
          return { ticks: [] as LiveQuoteTick[], authFailed: true };
        }
        if (!res.ok || json?.s === 'error') {
          if (json?.message) opts?.onError?.(json.message);
          return { ticks: [] as LiveQuoteTick[], authFailed: false };
        }
        return {
          ticks: parseFyersQuotesResponse(json, yahooLookup),
          authFailed: false,
        };
      } catch {
        return { ticks: [] as LiveQuoteTick[], authFailed: false };
      } finally {
        clearTimeout(timer);
      }
    })
  );

  const ticks: LiveQuoteTick[] = [];
  let anyAuthFailed = false;
  for (const res of chunkResults) {
    if (res.authFailed) anyAuthFailed = true;
    ticks.push(...res.ticks);
  }
  if (anyAuthFailed && ticks.length === 0 && !explicitAuth) {
    clearFyersSession();
  }
  return ticks;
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
  const isIntraday =
    interval === '60m' ||
    interval === '30m' ||
    interval === '15m' ||
    interval === '5m' ||
    interval === '1m';
  if (interval === '1m') {
    endpoint = `https://groww.in/v1/api/charting_service/v2/chart/exchange/NSE/segment/CASH/${encodeURIComponent(upper)}/daily?intervalInMinutes=1&minimal=false`;
  } else if (interval === '5m') {
    endpoint = `https://groww.in/v1/api/charting_service/v2/chart/exchange/NSE/segment/CASH/${encodeURIComponent(upper)}/weekly?intervalInMinutes=5&minimal=false`;
  } else if (interval === '15m') {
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

const MAX_FYERS_STANDARD_SYMBOLS = 180;

export class FyersRealtimeStreamManager {
  private socket: FyersSocketLike | null = null;
  private connected = false;
  private activeTokenKey = '';
  private subscribedSymbols = new Set<string>();
  private lastTickAt: number | null = null;
  private lastError: string | null = null;
  private onTick: (tick: LiveQuoteTick) => void;
  private getExisting: (symbol: string) => LiveQuoteTick | undefined;
  private yahooLookup: (symbol: string) => string;
  private seriesLookup?: (symbol: string) => string | undefined;
  private onError?: (errorMsg: string) => void;
  private onConnect?: () => void;

  constructor(opts: {
    onTick: (tick: LiveQuoteTick) => void;
    getExisting: (symbol: string) => LiveQuoteTick | undefined;
    yahooLookup: (symbol: string) => string;
    seriesLookup?: (symbol: string) => string | undefined;
    onError?: (errorMsg: string) => void;
    onConnect?: () => void;
  }) {
    this.onTick = opts.onTick;
    this.getExisting = opts.getExisting;
    this.yahooLookup = opts.yahooLookup;
    this.seriesLookup = opts.seriesLookup;
    this.onError = opts.onError;
    this.onConnect = opts.onConnect;
  }

  public isConnected(): boolean {
    return this.connected && Boolean(this.activeTokenKey);
  }

  public getLastTickAt(): number | null {
    return this.lastTickAt;
  }

  public getLastError(): string | null {
    return this.lastError;
  }

  public getSubscribedCount(): number {
    return this.subscribedSymbols.size;
  }

  public ensureConnected(initialSymbols: string[], explicitAuth?: FyersAuthCreds | null): void {
    const rawSession = explicitAuth ?? getFyersSession();
    if (!rawSession || !rawSession.clientId || !rawSession.accessToken) {
      this.disconnect();
      return;
    }

    const cleanId = rawSession.clientId.trim();
    const cleanToken = normalizeFyersToken(cleanId, rawSession.accessToken);
    if (!cleanId || !cleanToken) {
      this.disconnect();
      return;
    }

    const jwtCheck = inspectFyersJwtToken(cleanToken, cleanId);
    if (!jwtCheck.validFormat || jwtCheck.expired || !jwtCheck.hasHsmKey) {
      this.lastError = jwtCheck.reason ?? 'Fyers token does not support live WebSocket streaming.';
      if (this.lastError) this.onError?.(this.lastError);
      if (jwtCheck.expired || !jwtCheck.validFormat) {
        this.disconnect();
        return;
      }
      // Valid non-expired token without hsm_key: skip DataSocket, let REST quote batching serve live prices
      return;
    }

    const tokenKey = `${cleanId}:${cleanToken}`;
    if (this.socket && this.activeTokenKey === tokenKey) {
      this.subscribeSymbols(initialSymbols);
      return;
    }

    this.disconnect();
    this.activeTokenKey = tokenKey;
    this.lastError = null;

    const initialList = Array.from(
      new Set(
        initialSymbols
          .map((s) => toFyersSymbol(s, this.seriesLookup?.(s) ?? 'EQ'))
          .filter(Boolean)
      )
    ).slice(0, MAX_FYERS_STANDARD_SYMBOLS);

    try {
      const SocketClass = FyersDataSocketCtor as unknown as {
        new (accessToken: string, logPath?: string, loggingFlag?: boolean): FyersSocketLike;
        instance?: unknown;
      };
      // CRITICAL: fyers-api-v3 HSM DataSocket stores a module-level singleton `DataSocket.instance`
      // that throws if `new` is called again after token update, reconnect, or user change.
      SocketClass.instance = undefined;

      const instance = new SocketClass(tokenKey, '', false);
      this.socket = instance;

      const processMsg = (raw: unknown) => {
        if (!raw || typeof raw !== 'object') return;
        const payload = raw as FyersSocketTickPayload;
        if (typeof payload.symbol !== 'string') return;
        const internalSym = fromFyersSymbol(payload.symbol) || payload.symbol;
        const existing = this.getExisting(internalSym);
        const tick = parseFyersDataSocketTick(payload, existing, this.yahooLookup);
        if (tick) {
          this.lastTickAt = tick.timestampMs;
          this.lastError = null;
          this.onTick(tick);
        }
      };

      instance.on('connect', () => {
        this.connected = true;
        this.lastError = null;
        this.onConnect?.();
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
        if (Array.isArray(msg)) {
          for (const item of msg) processMsg(item);
        } else {
          processMsg(msg);
        }
      });

      instance.on('error', (err: unknown) => {
        this.connected = false;
        const msg =
          typeof err === 'string'
            ? err
            : err && typeof err === 'object' && 'message' in err
              ? String((err as { message?: unknown }).message ?? 'Fyers socket error')
              : 'Fyers WebSocket connection error.';
        this.lastError = msg;
        this.onError?.(msg);
      });

      instance.on('close', () => {
        this.connected = false;
      });

      if (typeof instance.autoreconnect === 'function') {
        instance.autoreconnect(5);
      }
      instance.connect();
    } catch (err) {
      this.socket = null;
      this.connected = false;
      this.activeTokenKey = '';
      const msg = err instanceof Error ? err.message : 'Unable to initialize Fyers DataSocket.';
      this.lastError = msg;
      this.onError?.(msg);
    }
  }

  public subscribeSymbols(symbols: string[]): void {
    if (!this.socket || !this.connected) return;
    const toAdd: string[] = [];
    for (const raw of symbols) {
      const fSym = toFyersSymbol(raw, this.seriesLookup?.(raw) ?? 'EQ');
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

  public syncWatchedSymbols(coreSymbols: string[], watchedSymbols: string[]): void {
    if (!this.socket || !this.connected) return;
    const desiredSet = new Set<string>();
    const orderedDesired: string[] = [];
    for (const raw of [...coreSymbols, ...watchedSymbols]) {
      const fSym = toFyersSymbol(raw, this.seriesLookup?.(raw) ?? 'EQ');
      if (!fSym || desiredSet.has(fSym)) continue;
      desiredSet.add(fSym);
      orderedDesired.push(fSym);
      if (orderedDesired.length >= MAX_FYERS_STANDARD_SYMBOLS) break;
    }

    const toRemove: string[] = [];
    for (const existing of this.subscribedSymbols) {
      if (!desiredSet.has(existing)) {
        toRemove.push(existing);
      }
    }
    if (toRemove.length > 0 && typeof this.socket.unsubscribe === 'function') {
      try {
        this.socket.unsubscribe(toRemove);
      } catch {
        // Non-fatal
      }
      for (const s of toRemove) this.subscribedSymbols.delete(s);
    }

    const toAdd = orderedDesired.filter((s) => !this.subscribedSymbols.has(s));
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
    try {
      (FyersDataSocketCtor as unknown as { instance?: unknown }).instance = undefined;
    } catch {
      // Ignore singleton reset failure
    }
  }
}
