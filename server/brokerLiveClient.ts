import {
  aggregateDailyToWeeklyBars,
  normalizeFyersToken,
} from '../src/engine/fyers';
import { LiveQuoteTick } from '../src/engine/liveStream';
import { MarketDataSource, OhlcBar } from '../src/engine/types';
import {
  fetchFyersHistoryCandles,
  fetchFyersQuotesBatch,
  verifyFyersAccessToken,
} from './fyersClient';
import { SupportedBrokerId, UserBrokerRecord } from './userBrokerVault';

export const UPSTOX_AUTHORIZE_URL = 'https://api.upstox.com/v2/login/authorization/dialog';
export const UPSTOX_TOKEN_URL = 'https://api.upstox.com/v2/login/authorization/token';
export const UPSTOX_PROFILE_URL = 'https://api.upstox.com/v2/user/profile';
export const UPSTOX_QUOTES_URL = 'https://api.upstox.com/v2/market-quote/quotes';
export const UPSTOX_HISTORY_URL = 'https://api.upstox.com/v2/historical-candle';
export const UPSTOX_HISTORY_V3_URL = 'https://api.upstox.com/v3/historical-candle';

export const ANGEL_PROFILE_URL =
  'https://apiconnect.angelone.in/rest/secure/angelbroking/user/v1/getProfile';
export const ANGEL_QUOTES_URL =
  'https://apiconnect.angelone.in/rest/secure/angelbroking/market/v1/quote/';
export const ANGEL_CANDLES_URL =
  'https://apiconnect.angelone.in/rest/secure/angelbroking/historical/v1/getCandleData';
export const ANGEL_SCRIP_MASTER_URL =
  'https://margincalculator.angelbroking.com/OpenAPI_File/files/OpenAPIScripMaster.json';

export const DHAN_PROFILE_URL = 'https://api.dhan.co/v2/profile';
export const DHAN_QUOTE_URL = 'https://api.dhan.co/v2/marketfeed/quote';
export const DHAN_HISTORY_URL = 'https://api.dhan.co/v2/charts/historical';
export const DHAN_INTRADAY_URL = 'https://api.dhan.co/v2/charts/intraday';
export const DHAN_SCRIP_MASTER_URL = 'https://images.dhan.co/api-data/api-scrip-master.csv';

export function getBrokerDisplayName(broker: SupportedBrokerId | null): string {
  switch (broker) {
    case 'FYERS':
      return 'Fyers API v3';
    case 'UPSTOX':
      return 'Upstox API';
    case 'ANGEL_ONE':
      return 'Angel One SmartAPI';
    case 'DHAN':
      return 'DhanHQ v2';
    default:
      return 'Free Market Feed';
  }
}

export function getFeedSourceForBroker(broker: SupportedBrokerId | null | undefined): MarketDataSource {
  switch (broker) {
    case 'FYERS':
      return 'NSE_FYERS_LIVE';
    case 'UPSTOX':
      return 'NSE_UPSTOX_LIVE';
    case 'ANGEL_ONE':
      return 'NSE_ANGEL_LIVE';
    case 'DHAN':
      return 'NSE_DHAN_LIVE';
    default:
      return 'NSE_YAHOO_LIVE';
  }
}

export function buildUpstoxAuthorizeUrl(params: {
  clientId: string;
  redirectUri: string;
  state: string;
}): string {
  const qs = new URLSearchParams({
    response_type: 'code',
    client_id: params.clientId.trim(),
    redirect_uri: params.redirectUri.trim(),
    state: params.state,
  });
  return `${UPSTOX_AUTHORIZE_URL}?${qs.toString()}`;
}

export async function exchangeUpstoxAuthCode(params: {
  code: string;
  clientId: string;
  secretKey: string;
  redirectUri: string;
}): Promise<{ accessToken: string; profileName?: string; fyId?: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const body = new URLSearchParams({
      code: params.code,
      client_id: params.clientId.trim(),
      client_secret: params.secretKey.trim(),
      redirect_uri: params.redirectUri.trim(),
      grant_type: 'authorization_code',
    });

    const res = await fetch(UPSTOX_TOKEN_URL, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: body.toString(),
    });

    const json = (await res.json().catch(() => null)) as {
      access_token?: string;
      user_name?: string;
      user_id?: string;
      errors?: Array<{ message?: string }>;
      message?: string;
    } | null;

    if (!res.ok || !json?.access_token) {
      const errDetail = json?.errors?.[0]?.message || json?.message || 'Upstox rejected the authorization code.';
      throw new Error(errDetail);
    }

    return {
      accessToken: json.access_token,
      profileName: typeof json.user_name === 'string' ? json.user_name : undefined,
      fyId: typeof json.user_id === 'string' ? json.user_id : undefined,
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function verifyBrokerAccessToken(params: {
  broker: SupportedBrokerId;
  clientId: string;
  clientCode?: string;
  accessToken: string;
}): Promise<{ verified: boolean; profileName?: string; fyId?: string; note?: string }> {
  const { broker, clientId } = params;
  const cleanToken =
    broker === 'FYERS'
      ? normalizeFyersToken(clientId, params.accessToken)
      : params.accessToken.replace(/^bearer\s+/i, '').trim();

  if (!cleanToken) {
    return {
      verified: false,
      note: 'Credentials saved. Complete OAuth login or add a daily token to activate live broker streaming.',
    };
  }

  if (broker === 'FYERS') {
    const check = await verifyFyersAccessToken(clientId, cleanToken);
    return {
      verified: check.ok,
      profileName: check.profileName,
      fyId: check.fyId,
      note: check.ok ? 'Verified live with Fyers API v3.' : check.error,
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5500);
  try {
    if (broker === 'UPSTOX') {
      const res = await fetch(UPSTOX_PROFILE_URL, {
        signal: controller.signal,
        headers: {
          Authorization: `Bearer ${cleanToken}`,
          Accept: 'application/json',
        },
      });
      const json = (await res.json().catch(() => null)) as {
        status?: string;
        data?: { user_name?: string; user_id?: string };
        errors?: Array<{ message?: string }>;
      } | null;
      if (res.ok && json?.status === 'success') {
        return {
          verified: true,
          profileName: json.data?.user_name,
          fyId: json.data?.user_id,
          note: 'Verified live with Upstox API v2.',
        };
      }
      return {
        verified: false,
        note: json?.errors?.[0]?.message || 'Upstox rejected this token (complete OAuth login to refresh).',
      };
    }

    if (broker === 'ANGEL_ONE') {
      const res = await fetch(ANGEL_PROFILE_URL, {
        signal: controller.signal,
        headers: {
          Authorization: `Bearer ${cleanToken}`,
          'X-PrivateKey': clientId.trim(),
          'X-UserType': 'USER',
          'X-SourceID': 'WEB',
          'X-ClientLocalIP': '127.0.0.1',
          'X-ClientPublicIP': '127.0.0.1',
          'X-MACAddress': '00:00:00:00:00:00',
          Accept: 'application/json',
        },
      });
      const json = (await res.json().catch(() => null)) as {
        status?: boolean;
        message?: string;
        data?: { name?: string; clientcode?: string };
      } | null;
      if (res.ok && json?.status) {
        return {
          verified: true,
          profileName: json.data?.name,
          fyId: json.data?.clientcode ?? params.clientCode,
          note: 'Verified live with Angel One SmartAPI.',
        };
      }
      return {
        verified: false,
        note: json?.message || 'Angel One SmartAPI rejected this JWT token.',
      };
    }

    if (broker === 'DHAN') {
      const res = await fetch(DHAN_PROFILE_URL, {
        signal: controller.signal,
        headers: {
          'access-token': cleanToken,
          'client-id': clientId.trim(),
          Accept: 'application/json',
        },
      });
      const json = (await res.json().catch(() => null)) as {
        dhanClientId?: string;
        errorMessage?: string;
      } | null;
      if (res.ok && json?.dhanClientId) {
        return {
          verified: true,
          profileName: `Dhan ${json.dhanClientId}`,
          fyId: json.dhanClientId,
          note: 'Verified live with DhanHQ v2.',
        };
      }
      return {
        verified: false,
        note: json?.errorMessage || 'DhanHQ rejected this token (check 24h access token).',
      };
    }
  } catch (err) {
    return {
      verified: false,
      note: err instanceof Error ? err.message : 'Unable to reach broker verification endpoint right now.',
    };
  } finally {
    clearTimeout(timer);
  }

  return { verified: false };
}

// ==================== UPSTOX API V2 ADAPTER ====================

export const UPSTOX_INDEX_KEY_MAP: Record<string, string> = {
  NIFTY: 'NSE_INDEX|Nifty 50',
  BANKNIFTY: 'NSE_INDEX|Nifty Bank',
  INDIAVIX: 'NSE_INDEX|India VIX',
  FINNIFTY: 'NSE_INDEX|Nifty Fin Service',
  MIDCAP: 'NSE_INDEX|NIFTY MIDCAP 50',
  SENSEX: 'BSE_INDEX|SENSEX',
  AUTO: 'NSE_INDEX|Nifty Auto',
  IT: 'NSE_INDEX|Nifty IT',
  PHARMA: 'NSE_INDEX|Nifty Pharma',
  FMCG: 'NSE_INDEX|Nifty FMCG',
  METAL: 'NSE_INDEX|Nifty Metal',
  ENERGY: 'NSE_INDEX|Nifty Energy',
  REALTY: 'NSE_INDEX|Nifty Realty',
  INFRA: 'NSE_INDEX|Nifty Infra',
  MEDIA: 'NSE_INDEX|Nifty Media',
  PSU_BANK: 'NSE_INDEX|Nifty PSU Bank',
  PVT_BANK: 'NSE_INDEX|Nifty Pvt Bank',
  CONSUMPTION: 'NSE_INDEX|Nifty Consumption',
  COMMODITIES: 'NSE_INDEX|Nifty Commodities',
  SERVICES: 'NSE_INDEX|Nifty Serv Sector',
  HEALTHCARE: 'NSE_INDEX|Nifty Healthcare',
  OIL_GAS: 'NSE_INDEX|Nifty Oil & Gas',
  CONSR_DURBL: 'NSE_INDEX|Nifty Con Dur',
};

export function toUpstoxInstrumentKey(symbol: string, isin?: string): string | null {
  const s = symbol.trim().toUpperCase();
  if (!s) return null;
  if (UPSTOX_INDEX_KEY_MAP[s]) return UPSTOX_INDEX_KEY_MAP[s];
  if (isin && /^IN[A-Z0-9]{10}$/i.test(isin.trim())) {
    return `NSE_EQ|${isin.trim().toUpperCase()}`;
  }
  return null;
}

export function parseUpstoxCandlesResponse(rawCandles: unknown, interval: string): OhlcBar[] {
  if (!Array.isArray(rawCandles) || rawCandles.length === 0) return [];
  const isIntraday =
    interval === '60m' ||
    interval === '30m' ||
    interval === '15m' ||
    interval === '5m' ||
    interval === '1m';
  const seen = new Map<number, OhlcBar>();

  for (const row of rawCandles) {
    if (!Array.isArray(row) || row.length < 5) continue;
    const ts = Date.parse(String(row[0]));
    const open = Number(row[1]);
    const high = Number(row[2]);
    const low = Number(row[3]);
    const close = Number(row[4]);
    const volume = Number(row[5] ?? 0);

    if (
      !Number.isFinite(ts) ||
      ts <= 0 ||
      !Number.isFinite(open) ||
      !Number.isFinite(high) ||
      !Number.isFinite(low) ||
      !Number.isFinite(close) ||
      close <= 0
    ) {
      continue;
    }

    const istIso = new Date(ts + 5.5 * 3600_000).toISOString();
    const time = isIntraday ? istIso.slice(0, 16).replace('T', ' ') : istIso.slice(0, 10);
    seen.set(ts, {
      time,
      timestamp: ts,
      open: Number(open.toFixed(2)),
      high: Number(high.toFixed(2)),
      low: Number(low.toFixed(2)),
      close: Number(close.toFixed(2)),
      volume: Number.isFinite(volume) && volume > 0 ? Math.round(volume) : 0,
    });
  }

  return Array.from(seen.values()).sort((a, b) => a.timestamp - b.timestamp);
}

export function resample30mTo60mBars(bars30: OhlcBar[]): OhlcBar[] {
  if (bars30.length === 0) return [];
  const buckets = new Map<string, OhlcBar>();
  for (const bar of bars30) {
    // Anchor hourly candles on IST :15 market open slots (09:15, 10:15, ..., 15:15)
    const istMs = bar.timestamp + 5.5 * 3600_000;
    const d = new Date(istMs);
    const totalMins = d.getUTCHours() * 60 + d.getUTCMinutes();
    const slotOffset = Math.max(0, Math.floor((totalMins - (9 * 60 + 15)) / 60));
    const slotStartMins = 9 * 60 + 15 + slotOffset * 60;
    const hh = String(Math.floor(slotStartMins / 60)).padStart(2, '0');
    const mm = String(slotStartMins % 60).padStart(2, '0');
    const dayStr = d.toISOString().slice(0, 10);
    const bucketTime = `${dayStr} ${hh}:${mm}`;

    const existing = buckets.get(bucketTime);
    if (!existing) {
      buckets.set(bucketTime, { ...bar, time: bucketTime });
    } else {
      existing.high = Number(Math.max(existing.high, bar.high).toFixed(2));
      existing.low = Number(Math.min(existing.low, bar.low).toFixed(2));
      existing.close = bar.close;
      existing.volume += bar.volume;
    }
  }
  return Array.from(buckets.values()).sort((a, b) => a.timestamp - b.timestamp);
}

export function parseUpstoxQuotesResponse(
  payload: {
    status?: string;
    data?: Record<
      string,
      {
        symbol?: string;
        last_price?: number;
        net_change?: number;
        volume?: number;
        ohlc?: { open?: number; high?: number; low?: number; close?: number };
      }
    >;
  } | null,
  keys: Array<{ sym: string; key: string }>,
  yahooLookup: (symbol: string) => string
): LiveQuoteTick[] {
  if (!payload || payload.status !== 'success' || !payload.data) return [];
  const now = Date.now();
  const ticks: LiveQuoteTick[] = [];

  for (const item of keys) {
    const altKey = item.key.replace('|', ':');
    const entry = payload.data[item.key] ?? payload.data[altKey] ?? payload.data[`NSE_EQ:${item.sym}`];
    if (!entry) continue;

    const ltp = Number(entry.last_price);
    if (!Number.isFinite(ltp) || ltp <= 0) continue;

    const price = Number(ltp.toFixed(2));
    const prevRaw = Number(entry.ohlc?.close);
    const netChgRaw = Number(entry.net_change);
    const prevClose =
      Number.isFinite(prevRaw) && prevRaw > 0
        ? Number(prevRaw.toFixed(2))
        : Number.isFinite(netChgRaw)
          ? Number((price - netChgRaw).toFixed(2))
          : price;
    const change = Number.isFinite(netChgRaw)
      ? Number(netChgRaw.toFixed(2))
      : Number((price - prevClose).toFixed(2));
    const changePct = prevClose > 0 ? Number(((change / prevClose) * 100).toFixed(2)) : 0;

    const highRaw = Number(entry.ohlc?.high);
    const lowRaw = Number(entry.ohlc?.low);
    const volRaw = Number(entry.volume);

    ticks.push({
      symbol: item.sym,
      yahooSymbol: yahooLookup(item.sym),
      price,
      prevClose,
      change,
      changePct,
      dayHigh: Number.isFinite(highRaw) && highRaw > 0 ? Number(highRaw.toFixed(2)) : undefined,
      dayLow: Number.isFinite(lowRaw) && lowRaw > 0 ? Number(lowRaw.toFixed(2)) : undefined,
      dayVolume: Number.isFinite(volRaw) && volRaw >= 0 ? Math.round(volRaw) : undefined,
      timestampMs: now,
      source: 'UPSTOX_REST_QUOTE',
    });
  }

  return ticks;
}

async function fetchUpstoxCandles(
  accessToken: string,
  symbol: string,
  interval: string,
  opts?: { isin?: string; years?: number; onError?: (err: string) => void }
): Promise<OhlcBar[] | null> {
  const key = toUpstoxInstrumentKey(symbol, opts?.isin);
  if (!key) return null;

  const cleanToken = accessToken.replace(/^bearer\s+/i, '').trim();
  const headers = {
    Authorization: `Bearer ${cleanToken}`,
    Accept: 'application/json',
  };

  const toIstDate = (ms: number) => new Date(ms + 5.5 * 3600_000).toISOString().slice(0, 10);
  const nowMs = Date.now();
  const DAY_MS = 86_400_000;
  const toDate = toIstDate(nowMs);

  const isIntraday =
    interval === '1m' ||
    interval === '5m' ||
    interval === '15m' ||
    interval === '30m' ||
    interval === '60m';
  if (isIntraday) {
    const fromDate = toIstDate(
      nowMs - (interval === '60m' ? 85 : interval === '1m' ? 7 : interval === '5m' ? 20 : 45) * DAY_MS
    );
    const encodedKey = encodeURIComponent(key);

    if (interval === '1m' || interval === '5m' || interval === '15m') {
      const unitMin = interval === '1m' ? '1' : interval === '5m' ? '5' : '15';
      const urls = [
        `${UPSTOX_HISTORY_V3_URL}/${encodedKey}/minutes/${unitMin}/${toDate}/${fromDate}`,
        `${UPSTOX_HISTORY_V3_URL}/intraday/${encodedKey}/minutes/${unitMin}`,
      ];
      const merged: OhlcBar[] = [];
      for (const url of urls) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 5000);
        try {
          const res = await fetch(url, { signal: controller.signal, headers });
          if (res.status === 401 || res.status === 403) {
            opts?.onError?.('Upstox token expired or invalid (HTTP 401). Reconnect Upstox.');
            return null;
          }
          if (!res.ok) continue;
          const json = (await res.json().catch(() => null)) as { status?: string; data?: { candles?: unknown[] } } | null;
          if (json?.status === 'success' && Array.isArray(json.data?.candles)) {
            merged.push(...parseUpstoxCandlesResponse(json.data.candles, interval));
          }
        } catch {
          // Non-fatal
        } finally {
          clearTimeout(timer);
        }
      }
      if (merged.length >= 20) {
        const dedup = new Map<number, OhlcBar>();
        for (const b of merged) dedup.set(b.timestamp, b);
        return Array.from(dedup.values()).sort((a, b) => a.timestamp - b.timestamp);
      }
    }

    // 30m / 60m via v2 30minute historical + intraday
    const urls = [
      `${UPSTOX_HISTORY_URL}/${encodedKey}/30minute/${toDate}/${fromDate}`,
      `${UPSTOX_HISTORY_URL}/intraday/${encodedKey}/30minute`,
    ];
    const bars30: OhlcBar[] = [];
    for (const url of urls) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      try {
        const res = await fetch(url, { signal: controller.signal, headers });
        if (res.status === 401 || res.status === 403) {
          opts?.onError?.('Upstox token expired or invalid (HTTP 401). Reconnect Upstox.');
          return null;
        }
        if (!res.ok) continue;
        const json = (await res.json().catch(() => null)) as { status?: string; data?: { candles?: unknown[] } } | null;
        if (json?.status === 'success' && Array.isArray(json.data?.candles)) {
          bars30.push(...parseUpstoxCandlesResponse(json.data.candles, '30m'));
        }
      } catch {
        // Non-fatal
      } finally {
        clearTimeout(timer);
      }
    }
    if (bars30.length >= 20) {
      const dedup = new Map<number, OhlcBar>();
      for (const b of bars30) dedup.set(b.timestamp, b);
      const sorted = Array.from(dedup.values()).sort((a, b) => a.timestamp - b.timestamp);
      return interval === '60m' ? resample30mTo60mBars(sorted) : sorted;
    }
    return null;
  }

  // Daily / Weekly: fetch requested years (up to 5y)
  const years = Math.max(1, Math.min(5, Math.round(opts?.years ?? 2)));
  const fromDate = toIstDate(nowMs - years * 365 * DAY_MS);
  const encodedKey = encodeURIComponent(key);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6500);
  try {
    const res = await fetch(`${UPSTOX_HISTORY_URL}/${encodedKey}/day/${toDate}/${fromDate}`, {
      signal: controller.signal,
      headers,
    });
    if (res.status === 401 || res.status === 403) {
      opts?.onError?.('Upstox token expired or invalid (HTTP 401). Reconnect Upstox.');
      return null;
    }
    if (!res.ok) return null;
    const json = (await res.json().catch(() => null)) as { status?: string; data?: { candles?: unknown[] } } | null;
    if (json?.status !== 'success' || !Array.isArray(json.data?.candles)) return null;
    const daily = parseUpstoxCandlesResponse(json.data.candles, '1d');
    if (daily.length < 20) return null;
    if (interval === '1wk') {
      const weekly = aggregateDailyToWeeklyBars(daily);
      return weekly.length >= 15 ? weekly : null;
    }
    return daily;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchUpstoxQuotesBatch(
  accessToken: string,
  symbols: string[],
  yahooLookup: (symbol: string) => string,
  opts?: { isinLookup?: (symbol: string) => string | undefined; onError?: (err: string) => void }
): Promise<LiveQuoteTick[]> {
  const cleanToken = accessToken.replace(/^bearer\s+/i, '').trim();
  const keys: Array<{ sym: string; key: string }> = [];
  const seenKeys = new Set<string>();
  for (const raw of symbols) {
    const s = raw.toUpperCase().trim();
    const key = toUpstoxInstrumentKey(s, opts?.isinLookup?.(s));
    if (key && !seenKeys.has(key)) {
      seenKeys.add(key);
      keys.push({ sym: s, key });
    }
  }
  if (keys.length === 0) return [];

  const chunks: Array<Array<{ sym: string; key: string }>> = [];
  for (let i = 0; i < keys.length; i += 100) {
    chunks.push(keys.slice(i, i + 100));
  }

  const results = await Promise.all(
    chunks.map(async (chunk) => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 4500);
      try {
        const qs = new URLSearchParams({
          instrument_key: chunk.map((k) => k.key).join(','),
        });
        const res = await fetch(`${UPSTOX_QUOTES_URL}?${qs.toString()}`, {
          signal: controller.signal,
          headers: {
            Authorization: `Bearer ${cleanToken}`,
            Accept: 'application/json',
          },
        });
        if (res.status === 401 || res.status === 403) {
          opts?.onError?.('Upstox token expired or invalid (HTTP 401). Reconnect Upstox.');
          return [] as LiveQuoteTick[];
        }
        if (!res.ok) return [] as LiveQuoteTick[];
        const json = (await res.json().catch(() => null)) as Parameters<typeof parseUpstoxQuotesResponse>[0];
        return parseUpstoxQuotesResponse(json, chunk, yahooLookup);
      } catch {
        return [] as LiveQuoteTick[];
      } finally {
        clearTimeout(timer);
      }
    })
  );

  return results.flat();
}

// ==================== ANGEL ONE SMARTAPI ADAPTER ====================

const ANGEL_STATIC_INDEX_TOKENS: Record<string, { token: string; exchange: 'NSE' | 'BSE' }> = {
  NIFTY: { token: '99926000', exchange: 'NSE' },
  BANKNIFTY: { token: '99926009', exchange: 'NSE' },
  INDIAVIX: { token: '99926017', exchange: 'NSE' },
  FINNIFTY: { token: '99926037', exchange: 'NSE' },
  MIDCAP: { token: '99926074', exchange: 'NSE' },
  SENSEX: { token: '99919000', exchange: 'BSE' },
  AUTO: { token: '99926029', exchange: 'NSE' },
  IT: { token: '99926008', exchange: 'NSE' },
  PHARMA: { token: '99926023', exchange: 'NSE' },
  FMCG: { token: '99926021', exchange: 'NSE' },
  METAL: { token: '99926030', exchange: 'NSE' },
  ENERGY: { token: '99926020', exchange: 'NSE' },
  REALTY: { token: '99926018', exchange: 'NSE' },
  INFRA: { token: '99926019', exchange: 'NSE' },
  MEDIA: { token: '99926031', exchange: 'NSE' },
  PSU_BANK: { token: '99926025', exchange: 'NSE' },
  PVT_BANK: { token: '99926047', exchange: 'NSE' },
};

let angelTokenCache: { expiresAt: number; map: Map<string, string> } | null = null;
let angelTokenLoadInFlight: Promise<Map<string, string>> | null = null;

async function getAngelNseEquityTokenMap(): Promise<Map<string, string>> {
  const now = Date.now();
  if (angelTokenCache && angelTokenCache.expiresAt > now) {
    return angelTokenCache.map;
  }
  if (angelTokenLoadInFlight) return angelTokenLoadInFlight;

  angelTokenLoadInFlight = (async () => {
    const map = new Map<string, string>();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12_000);
    try {
      const res = await fetch(ANGEL_SCRIP_MASTER_URL, { signal: controller.signal });
      if (res.ok) {
        const list = (await res.json()) as Array<{
          token?: string;
          symbol?: string;
          name?: string;
          exch_seg?: string;
        }>;
        if (Array.isArray(list)) {
          for (const row of list) {
            if (row.exch_seg !== 'NSE' || !row.token || !row.symbol) continue;
            if (row.symbol.endsWith('-EQ') || row.symbol.endsWith('-BE') || row.symbol.endsWith('-SM')) {
              const base = (row.name || row.symbol.replace(/-(EQ|BE|SM)$/i, '')).toUpperCase().trim();
              if (!map.has(base) || row.symbol.endsWith('-EQ')) {
                map.set(base, row.token);
              }
            }
          }
        }
      }
    } catch {
      // Non-fatal
    } finally {
      clearTimeout(timer);
    }
    angelTokenCache = {
      expiresAt: Date.now() + (map.size > 500 ? 12 * 3600_000 : 120_000),
      map,
    };
    angelTokenLoadInFlight = null;
    return map;
  })();

  return angelTokenLoadInFlight;
}

export function parseAngelCandlesResponse(
  payload: { status?: boolean; data?: unknown[] } | null,
  interval: string
): OhlcBar[] {
  if (!payload || !payload.status || !Array.isArray(payload.data)) return [];
  const isIntraday =
    interval === '1m' ||
    interval === '5m' ||
    interval === '15m' ||
    interval === '30m' ||
    interval === '60m';
  const seen = new Map<number, OhlcBar>();

  for (const row of payload.data) {
    if (!Array.isArray(row) || row.length < 5) continue;
    const ts = Date.parse(String(row[0]));
    const open = Number(row[1]);
    const high = Number(row[2]);
    const low = Number(row[3]);
    const close = Number(row[4]);
    const volume = Number(row[5] ?? 0);
    if (!Number.isFinite(ts) || !Number.isFinite(close) || close <= 0) continue;

    const istIso = new Date(ts + 5.5 * 3600_000).toISOString();
    const time = isIntraday ? istIso.slice(0, 16).replace('T', ' ') : istIso.slice(0, 10);
    seen.set(ts, {
      time,
      timestamp: ts,
      open: Number(open.toFixed(2)),
      high: Number(high.toFixed(2)),
      low: Number(low.toFixed(2)),
      close: Number(close.toFixed(2)),
      volume: Number.isFinite(volume) && volume > 0 ? Math.round(volume) : 0,
    });
  }
  return Array.from(seen.values()).sort((a, b) => a.timestamp - b.timestamp);
}

export function parseAngelQuotesResponse(
  payload: {
    status?: boolean;
    data?: {
      fetched?: Array<{
        symbolToken?: string;
        ltp?: number;
        close?: number;
        netChange?: number;
        percentChange?: number;
        high?: number;
        low?: number;
        tradeVolume?: number;
      }>;
    };
  } | null,
  tokenToSym: Map<string, string>,
  yahooLookup: (symbol: string) => string
): LiveQuoteTick[] {
  const fetched = payload?.data?.fetched;
  if (!payload?.status || !Array.isArray(fetched)) return [];
  const now = Date.now();
  const ticks: LiveQuoteTick[] = [];

  for (const item of fetched) {
    const sym = item.symbolToken ? tokenToSym.get(String(item.symbolToken)) : undefined;
    const ltp = Number(item.ltp);
    if (!sym || !Number.isFinite(ltp) || ltp <= 0) continue;

    const price = Number(ltp.toFixed(2));
    const prevRaw = Number(item.close);
    const prevClose = Number.isFinite(prevRaw) && prevRaw > 0 ? Number(prevRaw.toFixed(2)) : price;
    const chgRaw = Number(item.netChange);
    const change = Number.isFinite(chgRaw) ? Number(chgRaw.toFixed(2)) : Number((price - prevClose).toFixed(2));
    const chpRaw = Number(item.percentChange);
    const changePct = Number.isFinite(chpRaw)
      ? Number(chpRaw.toFixed(2))
      : prevClose > 0
        ? Number(((change / prevClose) * 100).toFixed(2))
        : 0;
    const highRaw = Number(item.high);
    const lowRaw = Number(item.low);
    const volRaw = Number(item.tradeVolume);

    ticks.push({
      symbol: sym,
      yahooSymbol: yahooLookup(sym),
      price,
      prevClose,
      change,
      changePct,
      dayHigh: Number.isFinite(highRaw) && highRaw > 0 ? Number(highRaw.toFixed(2)) : undefined,
      dayLow: Number.isFinite(lowRaw) && lowRaw > 0 ? Number(lowRaw.toFixed(2)) : undefined,
      dayVolume: Number.isFinite(volRaw) && volRaw >= 0 ? Math.round(volRaw) : undefined,
      timestampMs: now,
      source: 'ANGEL_REST_QUOTE',
    });
  }
  return ticks;
}

function angelHeaders(clientId: string, accessToken: string): Record<string, string> {
  return {
    Authorization: `Bearer ${accessToken.replace(/^bearer\s+/i, '').trim()}`,
    'X-PrivateKey': clientId.trim(),
    'X-UserType': 'USER',
    'X-SourceID': 'WEB',
    'X-ClientLocalIP': '127.0.0.1',
    'X-ClientPublicIP': '127.0.0.1',
    'X-MACAddress': '00:00:00:00:00:00',
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
}

async function fetchAngelCandles(
  record: UserBrokerRecord,
  symbol: string,
  interval: string,
  opts?: { years?: number; onError?: (err: string) => void }
): Promise<OhlcBar[] | null> {
  if (!record.accessToken || !record.clientId) return null;
  const upper = symbol.trim().toUpperCase();
  const idxEntry = ANGEL_STATIC_INDEX_TOKENS[upper];
  const exchange: 'NSE' | 'BSE' = idxEntry?.exchange ?? 'NSE';
  let symboltoken: string | undefined = idxEntry?.token;
  if (!symboltoken) {
    const map = await getAngelNseEquityTokenMap();
    symboltoken = map.get(upper);
  }
  if (!symboltoken) return null;

  const formatAngelDt = (ms: number) => {
    const d = new Date(ms + 5.5 * 3600_000);
    return `${d.toISOString().slice(0, 10)} ${d.toISOString().slice(11, 16)}`;
  };
  const DAY_MS = 86_400_000;
  const nowMs = Date.now();
  const angelInterval =
    interval === '1m'
      ? 'ONE_MINUTE'
      : interval === '5m'
        ? 'FIVE_MINUTE'
        : interval === '15m'
          ? 'FIFTEEN_MINUTE'
          : interval === '30m'
            ? 'THIRTY_MINUTE'
            : interval === '60m'
              ? 'ONE_HOUR'
              : 'ONE_DAY';

  const lookbackDays =
    interval === '1m'
      ? 6
      : interval === '5m'
        ? 20
        : interval === '15m'
          ? 45
          : interval === '30m'
            ? 60
            : interval === '60m'
              ? 90
              : Math.min(2000, Math.max(360, (opts?.years ?? 2) * 365));

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6500);
  try {
    const res = await fetch(ANGEL_CANDLES_URL, {
      method: 'POST',
      signal: controller.signal,
      headers: angelHeaders(record.clientId, record.accessToken),
      body: JSON.stringify({
        exchange,
        symboltoken,
        interval: angelInterval,
        fromdate: formatAngelDt(nowMs - lookbackDays * DAY_MS),
        todate: formatAngelDt(nowMs),
      }),
    });
    if (res.status === 401 || res.status === 403) {
      opts?.onError?.('Angel One SmartAPI JWT expired or invalid.');
      return null;
    }
    if (!res.ok) return null;
    const json = (await res.json().catch(() => null)) as { status?: boolean; message?: string; data?: unknown[] } | null;
    if (json && json.status === false && json.message) {
      opts?.onError?.(json.message);
      return null;
    }
    const bars = parseAngelCandlesResponse(json, interval);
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

async function fetchAngelQuotesBatch(
  record: UserBrokerRecord,
  symbols: string[],
  yahooLookup: (symbol: string) => string,
  opts?: { onError?: (err: string) => void }
): Promise<LiveQuoteTick[]> {
  if (!record.accessToken || !record.clientId || symbols.length === 0) return [];
  const map = await getAngelNseEquityTokenMap();
  const tokenToSym = new Map<string, string>();
  const nseTokens: string[] = [];

  for (const raw of symbols) {
    const sym = raw.toUpperCase().trim();
    const idxEntry = ANGEL_STATIC_INDEX_TOKENS[sym];
    const token = idxEntry?.exchange === 'NSE' ? idxEntry.token : map.get(sym);
    if (token && !tokenToSym.has(token)) {
      tokenToSym.set(token, sym);
      nseTokens.push(token);
    }
  }
  if (nseTokens.length === 0) return [];

  const chunks: string[][] = [];
  for (let i = 0; i < nseTokens.length; i += 50) {
    chunks.push(nseTokens.slice(i, i + 50));
  }

  const results = await Promise.all(
    chunks.map(async (chunk) => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 4500);
      try {
        const res = await fetch(ANGEL_QUOTES_URL, {
          method: 'POST',
          signal: controller.signal,
          headers: angelHeaders(record.clientId, record.accessToken!),
          body: JSON.stringify({
            mode: 'FULL',
            exchangeTokens: { NSE: chunk },
          }),
        });
        if (res.status === 401 || res.status === 403) {
          opts?.onError?.('Angel One SmartAPI JWT expired or invalid.');
          return [] as LiveQuoteTick[];
        }
        if (!res.ok) return [] as LiveQuoteTick[];
        const json = (await res.json().catch(() => null)) as Parameters<typeof parseAngelQuotesResponse>[0];
        return parseAngelQuotesResponse(json, tokenToSym, yahooLookup);
      } catch {
        return [] as LiveQuoteTick[];
      } finally {
        clearTimeout(timer);
      }
    })
  );

  return results.flat();
}

// ==================== DHANHQ V2 ADAPTER ====================

const DHAN_STATIC_INDEX_IDS: Record<string, { id: string; segment: 'IDX_I' }> = {
  NIFTY: { id: '13', segment: 'IDX_I' },
  BANKNIFTY: { id: '25', segment: 'IDX_I' },
  INDIAVIX: { id: '21', segment: 'IDX_I' },
  FINNIFTY: { id: '27', segment: 'IDX_I' },
  MIDCAP: { id: '442', segment: 'IDX_I' },
  SENSEX: { id: '51', segment: 'IDX_I' },
};

let dhanMasterCache: { expiresAt: number; map: Map<string, string> } | null = null;
let dhanMasterInFlight: Promise<Map<string, string>> | null = null;

async function getDhanNseSecurityMap(): Promise<Map<string, string>> {
  const now = Date.now();
  if (dhanMasterCache && dhanMasterCache.expiresAt > now) {
    return dhanMasterCache.map;
  }
  if (dhanMasterInFlight) return dhanMasterInFlight;

  dhanMasterInFlight = (async () => {
    const map = new Map<string, string>();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12_000);
    try {
      const res = await fetch(DHAN_SCRIP_MASTER_URL, { signal: controller.signal });
      if (res.ok) {
        const text = await res.text();
        const lines = text.split(/\r?\n/);
        if (lines.length > 1) {
          const header = lines[0].split(',').map((h) => h.trim());
          const exchIdx = header.indexOf('SEM_EXM_EXCH_ID');
          const segIdx = header.indexOf('SEM_SEGMENT');
          const idIdx = header.indexOf('SEM_SMST_SECURITY_ID');
          const symIdx = header.indexOf('SEM_TRADING_SYMBOL');
          const instIdx = header.indexOf('SEM_INSTRUMENT_NAME');
          if (exchIdx >= 0 && idIdx >= 0 && symIdx >= 0) {
            for (let i = 1; i < lines.length; i++) {
              const cols = lines[i].split(',');
              if (cols[exchIdx] !== 'NSE') continue;
              const seg = segIdx >= 0 ? cols[segIdx] : 'E';
              const inst = instIdx >= 0 ? cols[instIdx] : '';
              if (seg !== 'E' && inst !== 'EQUITY') continue;
              const sym = (cols[symIdx] ?? '').trim().toUpperCase();
              const secId = (cols[idIdx] ?? '').trim();
              if (sym && secId && !map.has(sym)) {
                map.set(sym, secId);
              }
            }
          }
        }
      }
    } catch {
      // Non-fatal
    } finally {
      clearTimeout(timer);
    }
    dhanMasterCache = {
      expiresAt: Date.now() + (map.size > 500 ? 12 * 3600_000 : 120_000),
      map,
    };
    dhanMasterInFlight = null;
    return map;
  })();

  return dhanMasterInFlight;
}

export function parseDhanCandlesResponse(
  payload: {
    timestamp?: number[];
    open?: number[];
    high?: number[];
    low?: number[];
    close?: number[];
    volume?: number[];
  } | null,
  interval: string
): OhlcBar[] {
  if (!payload || !Array.isArray(payload.timestamp) || !Array.isArray(payload.close)) return [];
  const isIntraday =
    interval === '1m' ||
    interval === '5m' ||
    interval === '15m' ||
    interval === '30m' ||
    interval === '60m';
  const seen = new Map<number, OhlcBar>();
  const len = payload.timestamp.length;

  for (let i = 0; i < len; i++) {
    const rawTs = Number(payload.timestamp[i]);
    const open = Number(payload.open?.[i]);
    const high = Number(payload.high?.[i]);
    const low = Number(payload.low?.[i]);
    const close = Number(payload.close?.[i]);
    const volume = Number(payload.volume?.[i] ?? 0);
    if (!Number.isFinite(rawTs) || rawTs <= 0 || !Number.isFinite(close) || close <= 0) continue;

    const ms = rawTs < 1e12 ? rawTs * 1000 : rawTs;
    const istIso = new Date(ms + 5.5 * 3600_000).toISOString();
    const time = isIntraday ? istIso.slice(0, 16).replace('T', ' ') : istIso.slice(0, 10);
    seen.set(ms, {
      time,
      timestamp: ms,
      open: Number((Number.isFinite(open) ? open : close).toFixed(2)),
      high: Number((Number.isFinite(high) ? high : close).toFixed(2)),
      low: Number((Number.isFinite(low) ? low : close).toFixed(2)),
      close: Number(close.toFixed(2)),
      volume: Number.isFinite(volume) && volume > 0 ? Math.round(volume) : 0,
    });
  }
  return Array.from(seen.values()).sort((a, b) => a.timestamp - b.timestamp);
}

export function parseDhanQuotesResponse(
  payload: {
    status?: string;
    data?: Record<
      string,
      Record<
        string,
        {
          last_price?: number;
          net_change?: number;
          volume?: number;
          ohlc?: { open?: number; high?: number; low?: number; close?: number };
        }
      >
    >;
  } | null,
  segIdToSym: Map<string, string>,
  yahooLookup: (symbol: string) => string
): LiveQuoteTick[] {
  if (!payload?.data) return [];
  const now = Date.now();
  const ticks: LiveQuoteTick[] = [];

  for (const [seg, entries] of Object.entries(payload.data)) {
    if (!entries || typeof entries !== 'object') continue;
    for (const [secId, entry] of Object.entries(entries)) {
      const sym = segIdToSym.get(`${seg}:${secId}`);
      const ltp = Number(entry?.last_price);
      if (!sym || !Number.isFinite(ltp) || ltp <= 0) continue;

      const price = Number(ltp.toFixed(2));
      const prevRaw = Number(entry.ohlc?.close);
      const prevClose = Number.isFinite(prevRaw) && prevRaw > 0 ? Number(prevRaw.toFixed(2)) : price;
      const netRaw = Number(entry.net_change);
      const change = Number.isFinite(netRaw) ? Number(netRaw.toFixed(2)) : Number((price - prevClose).toFixed(2));
      const changePct = prevClose > 0 ? Number(((change / prevClose) * 100).toFixed(2)) : 0;
      const highRaw = Number(entry.ohlc?.high);
      const lowRaw = Number(entry.ohlc?.low);
      const volRaw = Number(entry.volume);

      ticks.push({
        symbol: sym,
        yahooSymbol: yahooLookup(sym),
        price,
        prevClose,
        change,
        changePct,
        dayHigh: Number.isFinite(highRaw) && highRaw > 0 ? Number(highRaw.toFixed(2)) : undefined,
        dayLow: Number.isFinite(lowRaw) && lowRaw > 0 ? Number(lowRaw.toFixed(2)) : undefined,
        dayVolume: Number.isFinite(volRaw) && volRaw >= 0 ? Math.round(volRaw) : undefined,
        timestampMs: now,
        source: 'DHAN_REST_QUOTE',
      });
    }
  }
  return ticks;
}

async function fetchDhanCandles(
  record: UserBrokerRecord,
  symbol: string,
  interval: string,
  opts?: { years?: number; onError?: (err: string) => void }
): Promise<OhlcBar[] | null> {
  if (!record.accessToken || !record.clientId) return null;
  const upper = symbol.trim().toUpperCase();
  const idxEntry = DHAN_STATIC_INDEX_IDS[upper];
  let securityId: string | undefined = idxEntry?.id;
  const exchangeSegment: 'IDX_I' | 'NSE_EQ' = idxEntry ? 'IDX_I' : 'NSE_EQ';
  const instrument = idxEntry ? 'INDEX' : 'EQUITY';

  if (!securityId) {
    const map = await getDhanNseSecurityMap();
    securityId = map.get(upper);
  }
  if (!securityId) return null;

  const isIntraday =
    interval === '1m' ||
    interval === '5m' ||
    interval === '15m' ||
    interval === '30m' ||
    interval === '60m';
  const nowMs = Date.now();
  const DAY_MS = 86_400_000;
  const toIstDate = (ms: number) => new Date(ms + 5.5 * 3600_000).toISOString().slice(0, 10);
  const toIstDt = (ms: number) => {
    const iso = new Date(ms + 5.5 * 3600_000).toISOString();
    return `${iso.slice(0, 10)} ${iso.slice(11, 19)}`;
  };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6500);
  try {
    const url = isIntraday ? DHAN_INTRADAY_URL : DHAN_HISTORY_URL;
    const lookbackDays = isIntraday
      ? interval === '60m'
        ? 85
        : interval === '1m'
          ? 6
          : interval === '5m'
            ? 20
            : 45
      : Math.max(360, (opts?.years ?? 2) * 365);

    const body = isIntraday
      ? {
          securityId,
          exchangeSegment,
          instrument,
          interval:
            interval === '1m'
              ? '1'
              : interval === '5m'
                ? '5'
                : interval === '15m'
                  ? '15'
                  : interval === '30m'
                    ? '30'
                    : '60',
          oi: false,
          fromDate: toIstDt(nowMs - lookbackDays * DAY_MS),
          toDate: toIstDt(nowMs),
        }
      : {
          securityId,
          exchangeSegment,
          instrument,
          expiryCode: 0,
          oi: false,
          fromDate: toIstDate(nowMs - lookbackDays * DAY_MS),
          toDate: toIstDate(nowMs),
        };

    const res = await fetch(url, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'access-token': record.accessToken.trim(),
        'client-id': record.clientId.trim(),
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(body),
    });
    if (res.status === 401 || res.status === 403) {
      opts?.onError?.('DhanHQ access token expired or invalid (HTTP 401).');
      return null;
    }
    if (!res.ok) return null;
    const json = (await res.json().catch(() => null)) as Parameters<typeof parseDhanCandlesResponse>[0];
    const bars = parseDhanCandlesResponse(json, interval);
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

async function fetchDhanQuotesBatch(
  record: UserBrokerRecord,
  symbols: string[],
  yahooLookup: (symbol: string) => string,
  opts?: { onError?: (err: string) => void }
): Promise<LiveQuoteTick[]> {
  if (!record.accessToken || !record.clientId || symbols.length === 0) return [];
  const map = await getDhanNseSecurityMap();
  const idxIds: number[] = [];
  const eqIds: number[] = [];
  const segIdToSym = new Map<string, string>();

  for (const raw of symbols) {
    const sym = raw.toUpperCase().trim();
    const idxEntry = DHAN_STATIC_INDEX_IDS[sym];
    if (idxEntry) {
      const numId = Number(idxEntry.id);
      if (Number.isInteger(numId) && !segIdToSym.has(`IDX_I:${idxEntry.id}`)) {
        idxIds.push(numId);
        segIdToSym.set(`IDX_I:${idxEntry.id}`, sym);
      }
      continue;
    }
    const secId = map.get(sym);
    const numId = secId ? Number(secId) : Number.NaN;
    if (secId && Number.isInteger(numId) && !segIdToSym.has(`NSE_EQ:${secId}`)) {
      eqIds.push(numId);
      segIdToSym.set(`NSE_EQ:${secId}`, sym);
    }
  }

  if (idxIds.length === 0 && eqIds.length === 0) return [];

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4500);
  try {
    const payloadBody: Record<string, number[]> = {};
    if (idxIds.length > 0) payloadBody['IDX_I'] = idxIds.slice(0, 500);
    if (eqIds.length > 0) payloadBody['NSE_EQ'] = eqIds.slice(0, 500);

    const res = await fetch(DHAN_QUOTE_URL, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'access-token': record.accessToken.trim(),
        'client-id': record.clientId.trim(),
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(payloadBody),
    });
    if (res.status === 401 || res.status === 403) {
      opts?.onError?.('DhanHQ access token expired or invalid (HTTP 401).');
      return [];
    }
    if (!res.ok) return [];
    const json = (await res.json().catch(() => null)) as Parameters<typeof parseDhanQuotesResponse>[0];
    return parseDhanQuotesResponse(json, segIdToSym, yahooLookup);
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

// ==================== UNIFIED MULTI-BROKER ROUTING ====================

export async function fetchUserBrokerCandles(
  record: UserBrokerRecord | null | undefined,
  symbol: string,
  interval: string,
  opts?: {
    series?: string;
    isin?: string;
    years?: number;
    onError?: (err: string) => void;
  }
): Promise<{ candles: OhlcBar[]; source: MarketDataSource } | null> {
  if (!record || !record.accessToken || !record.clientId) return null;

  if (record.broker === 'FYERS') {
    const bars = await fetchFyersHistoryCandles(symbol, interval, opts?.series ?? 'EQ', {
      clientId: record.clientId,
      accessToken: record.accessToken,
    }, {
      years: opts?.years,
      onError: opts?.onError,
    });
    if (bars && bars.length >= 20) {
      return { candles: bars, source: 'NSE_FYERS_LIVE' };
    }
  } else if (record.broker === 'UPSTOX') {
    const bars = await fetchUpstoxCandles(record.accessToken, symbol, interval, {
      isin: opts?.isin,
      years: opts?.years,
      onError: opts?.onError,
    });
    if (bars && bars.length >= 20) {
      return { candles: bars, source: 'NSE_UPSTOX_LIVE' };
    }
  } else if (record.broker === 'ANGEL_ONE') {
    const bars = await fetchAngelCandles(record, symbol, interval, {
      years: opts?.years,
      onError: opts?.onError,
    });
    if (bars && bars.length >= 20) {
      return { candles: bars, source: 'NSE_ANGEL_LIVE' };
    }
  } else if (record.broker === 'DHAN') {
    const bars = await fetchDhanCandles(record, symbol, interval, {
      years: opts?.years,
      onError: opts?.onError,
    });
    if (bars && bars.length >= 20) {
      return { candles: bars, source: 'NSE_DHAN_LIVE' };
    }
  }

  return null;
}

export async function fetchUserBrokerQuotesBatch(
  record: UserBrokerRecord | null | undefined,
  symbols: string[],
  yahooLookup: (symbol: string) => string,
  opts?: {
    seriesLookup?: (symbol: string) => string | undefined;
    isinLookup?: (symbol: string) => string | undefined;
    onError?: (err: string) => void;
  }
): Promise<LiveQuoteTick[]> {
  if (!record || !record.accessToken || !record.clientId || symbols.length === 0) return [];

  if (record.broker === 'FYERS') {
    return fetchFyersQuotesBatch(
      symbols,
      yahooLookup,
      {
        clientId: record.clientId,
        accessToken: record.accessToken,
      },
      {
        seriesLookup: opts?.seriesLookup,
        onError: opts?.onError,
      }
    );
  }

  if (record.broker === 'UPSTOX') {
    return fetchUpstoxQuotesBatch(record.accessToken, symbols, yahooLookup, {
      isinLookup: opts?.isinLookup,
      onError: opts?.onError,
    });
  }

  if (record.broker === 'ANGEL_ONE') {
    return fetchAngelQuotesBatch(record, symbols, yahooLookup, {
      onError: opts?.onError,
    });
  }

  if (record.broker === 'DHAN') {
    return fetchDhanQuotesBatch(record, symbols, yahooLookup, {
      onError: opts?.onError,
    });
  }

  return [];
}
