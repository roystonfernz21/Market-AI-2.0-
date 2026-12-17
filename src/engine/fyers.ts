import { LiveQuoteTick } from './liveStream';
import { OhlcBar } from './types';

export const FYERS_AUTHORIZE_URL = 'https://api-t1.fyers.in/api/v3/generate-authcode';
export const FYERS_VALIDATE_AUTH_URL = 'https://api-t1.fyers.in/api/v3/validate-authcode';
export const FYERS_QUOTES_URL = 'https://api-t1.fyers.in/data-api/v3/quotes';
export const FYERS_HISTORY_URL = 'https://api-t1.fyers.in/data-api/v3/history';
export const FYERS_PROFILE_URL = 'https://api-t1.fyers.in/api/v3/profile';

export const FYERS_INDEX_SYMBOL_MAP: Record<string, string> = {
  NIFTY: 'NSE:NIFTY50-INDEX',
  BANKNIFTY: 'NSE:NIFTYBANK-INDEX',
  INDIAVIX: 'NSE:INDIAVIX-INDEX',
  FINNIFTY: 'NSE:FINNIFTY-INDEX',
  MIDCAP: 'NSE:NIFTYMIDCAP50-INDEX',
  SENSEX: 'BSE:SENSEX-INDEX',
  AUTO: 'NSE:NIFTYAUTO-INDEX',
  IT: 'NSE:NIFTYIT-INDEX',
  PHARMA: 'NSE:NIFTYPHARMA-INDEX',
  FMCG: 'NSE:NIFTYFMCG-INDEX',
  METAL: 'NSE:NIFTYMETAL-INDEX',
  ENERGY: 'NSE:NIFTYENERGY-INDEX',
  REALTY: 'NSE:NIFTYREALTY-INDEX',
  INFRA: 'NSE:NIFTYINFRA-INDEX',
  MEDIA: 'NSE:NIFTYMEDIA-INDEX',
  PSU_BANK: 'NSE:NIFTYPSUBANK-INDEX',
  PVT_BANK: 'NSE:NIFTYPVTBANK-INDEX',
  CONSUMPTION: 'NSE:NIFTYCONSUMPTION-INDEX',
  COMMODITIES: 'NSE:NIFTYCOMMODITIES-INDEX',
  SERVICES: 'NSE:NIFTYSERVSECTOR-INDEX',
  HEALTHCARE: 'NSE:NIFTYHEALTHCARE-INDEX',
  OIL_GAS: 'NSE:NIFTYOILANDGAS-INDEX',
  CONSR_DURBL: 'NSE:NIFTYCONSRDURBL-INDEX',
};

const REVERSE_FYERS_INDEX_MAP: Record<string, string> = Object.fromEntries(
  Object.entries(FYERS_INDEX_SYMBOL_MAP).map(([sym, fSym]) => [fSym.toUpperCase(), sym])
);

const YAHOO_TO_FYERS_INDEX_MAP: Record<string, string> = {
  '^NSEI': 'NSE:NIFTY50-INDEX',
  '^NSEBANK': 'NSE:NIFTYBANK-INDEX',
  '^INDIAVIX': 'NSE:INDIAVIX-INDEX',
  '^BSESN': 'BSE:SENSEX-INDEX',
  '^CNXIT': 'NSE:NIFTYIT-INDEX',
  '^CNXAUTO': 'NSE:NIFTYAUTO-INDEX',
  '^CNXPHARMA': 'NSE:NIFTYPHARMA-INDEX',
  '^CNXFMCG': 'NSE:NIFTYFMCG-INDEX',
  '^CNXMETAL': 'NSE:NIFTYMETAL-INDEX',
  '^CNXENERGY': 'NSE:NIFTYENERGY-INDEX',
  '^CNXREALTY': 'NSE:NIFTYREALTY-INDEX',
  '^CNXINFRA': 'NSE:NIFTYINFRA-INDEX',
  '^CNXMEDIA': 'NSE:NIFTYMEDIA-INDEX',
  '^CNXPSUBANK': 'NSE:NIFTYPSUBANK-INDEX',
  '^CNXCONSUM': 'NSE:NIFTYCONSUMPTION-INDEX',
  '^CNXCMDT': 'NSE:NIFTYCOMMODITIES-INDEX',
  '^CNXSERVICE': 'NSE:NIFTYSERVSECTOR-INDEX',
  'NIFTY_FIN_SERVICE.NS': 'NSE:FINNIFTY-INDEX',
  'NIFTY_PVT_BANK.NS': 'NSE:NIFTYPVTBANK-INDEX',
  'NIFTY_HEALTHCARE.NS': 'NSE:NIFTYHEALTHCARE-INDEX',
  'NIFTY_OIL_AND_GAS.NS': 'NSE:NIFTYOILANDGAS-INDEX',
  'NIFTY_CONSR_DURBL.NS': 'NSE:NIFTYCONSRDURBL-INDEX',
};

/**
 * Convert an internal NSE symbol (e.g., NIFTY, RELIANCE, PATANJALI) or Yahoo symbol
 * into FYERS API v3 symbology (e.g., NSE:NIFTY50-INDEX, NSE:PATANJALI-EQ).
 */
export function toFyersSymbol(rawSymbol: string, series = 'EQ'): string {
  const cleaned = rawSymbol.trim().toUpperCase();
  if (!cleaned) return '';
  if (cleaned.startsWith('NSE:') || cleaned.startsWith('BSE:') || cleaned.startsWith('MCX:')) {
    return cleaned;
  }
  if (YAHOO_TO_FYERS_INDEX_MAP[cleaned]) {
    return YAHOO_TO_FYERS_INDEX_MAP[cleaned];
  }
  if (FYERS_INDEX_SYMBOL_MAP[cleaned]) {
    return FYERS_INDEX_SYMBOL_MAP[cleaned];
  }
  const stripped = cleaned.endsWith('.NS')
    ? cleaned.slice(0, -3)
    : cleaned.endsWith('.BO')
      ? cleaned.slice(0, -3)
      : cleaned;
  const exchange = cleaned.endsWith('.BO') ? 'BSE' : 'NSE';
  const normalizedSeries = (series || 'EQ').trim().toUpperCase();
  const suffix = ['EQ', 'BE', 'BZ', 'SM', 'ST'].includes(normalizedSeries) ? normalizedSeries : 'EQ';
  return `${exchange}:${stripped}-${suffix}`;
}

/**
 * Reverse-map a FYERS symbol (e.g., NSE:PATANJALI-EQ, NSE:NIFTY50-INDEX) back to
 * our internal symbol key (PATANJALI, NIFTY).
 */
export function fromFyersSymbol(fyersSymbol: string): string {
  const upper = fyersSymbol.trim().toUpperCase();
  if (!upper) return '';
  if (REVERSE_FYERS_INDEX_MAP[upper]) {
    return REVERSE_FYERS_INDEX_MAP[upper];
  }
  const colonIdx = upper.indexOf(':');
  const body = colonIdx >= 0 ? upper.slice(colonIdx + 1) : upper;
  return body.replace(/-(EQ|BE|BZ|SM|ST|INDEX|A|B)$/i, '');
}

export function normalizeFyersToken(clientId: string, rawToken: string): string {
  let clean = (rawToken ?? '').trim();
  if (!clean) return '';
  if (/^bearer\s+/i.test(clean)) {
    clean = clean.replace(/^bearer\s+/i, '').trim();
  }
  const cleanId = (clientId ?? '').trim();
  if (cleanId && clean.toUpperCase().startsWith(`${cleanId.toUpperCase()}:`)) {
    clean = clean.slice(cleanId.length + 1).trim();
  } else {
    const colonJwtIdx = clean.indexOf(':eyJ');
    if (colonJwtIdx > 0 && colonJwtIdx <= 40) {
      clean = clean.slice(colonJwtIdx + 1).trim();
    }
  }
  return clean;
}

export interface FyersJwtInspection {
  validFormat: boolean;
  expired: boolean;
  hasHsmKey: boolean;
  expMs?: number;
  reason?: string;
}

function decodeBase64UrlJson(segment: string): Record<string, unknown> | null {
  try {
    const normalized = segment.replace(/-/g, '+').replace(/_/g, '/');
    const pad = normalized.length % 4 === 0 ? '' : '='.repeat(4 - (normalized.length % 4));
    const jsonStr =
      typeof Buffer !== 'undefined'
        ? Buffer.from(`${normalized}${pad}`, 'base64').toString('utf8')
        : atob(`${normalized}${pad}`);
    const parsed = JSON.parse(jsonStr);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function inspectFyersJwtToken(
  rawToken: string,
  clientId = '',
  nowMs = Date.now()
): FyersJwtInspection {
  const token = normalizeFyersToken(clientId, rawToken);
  if (!token) {
    return { validFormat: false, expired: false, hasHsmKey: false, reason: 'Fyers access token is missing.' };
  }
  const parts = token.split('.');
  if (parts.length !== 3) {
    return {
      validFormat: false,
      expired: false,
      hasHsmKey: false,
      reason: 'Fyers access token format is invalid. Paste only the JWT token or reconnect via Login with Fyers.',
    };
  }
  const payload = decodeBase64UrlJson(parts[1]);
  if (!payload) {
    return {
      validFormat: false,
      expired: false,
      hasHsmKey: false,
      reason: 'Unable to decode Fyers JWT token payload.',
    };
  }
  const expSec = typeof payload.exp === 'number' ? payload.exp : Number(payload.exp);
  const expMs = Number.isFinite(expSec) && expSec > 0 ? expSec * 1000 : undefined;
  const expired = expMs !== undefined ? nowMs >= expMs : false;
  const hasHsmKey = typeof payload.hsm_key === 'string' && payload.hsm_key.trim().length > 0;

  if (expired) {
    return {
      validFormat: true,
      expired: true,
      hasHsmKey,
      expMs,
      reason: 'Your Fyers daily access token has expired. Click Login / Refresh Fyers to get today’s live token.',
    };
  }
  return {
    validFormat: true,
    expired: false,
    hasHsmKey,
    expMs,
    reason: hasHsmKey ? undefined : 'Fyers token does not contain a WebSocket hsm_key; falling back to Fyers REST live polling.',
  };
}

export function buildFyersAuthorizeUrl(params: {
  clientId: string;
  redirectUri: string;
  state: string;
}): string {
  const query = new URLSearchParams({
    client_id: params.clientId.trim(),
    redirect_uri: params.redirectUri.trim(),
    response_type: 'code',
    state: params.state,
  });
  return `${FYERS_AUTHORIZE_URL}?${query.toString()}`;
}

export interface FyersHistoryWindow {
  resolution: string;
  rangeFrom: string;
  rangeTo: string;
}

/**
 * Compute Fyers `/data-api/v3/history` resolution and chunked date windows
 * (YYYY-MM-DD) respecting Fyers's API limits (<= 366 days for Daily, <= 100 days for intraday).
 */
export function buildFyersHistoryWindows(
  interval: string,
  nowMs = Date.now(),
  lookbackYears = 2
): FyersHistoryWindow[] {
  const toIsoDate = (ms: number) => new Date(ms + 5.5 * 3600_000).toISOString().slice(0, 10);
  const DAY_MS = 86_400_000;

  if (
    interval === '1m' ||
    interval === '5m' ||
    interval === '15m' ||
    interval === '30m' ||
    interval === '60m'
  ) {
    const resolution =
      interval === '1m'
        ? '1'
        : interval === '5m'
          ? '5'
          : interval === '15m'
            ? '15'
            : interval === '30m'
              ? '30'
              : '60';
    const lookbackDays =
      interval === '60m' ? 95 : interval === '1m' ? 6 : interval === '5m' ? 20 : 55;
    return [
      {
        resolution,
        rangeFrom: toIsoDate(nowMs - lookbackDays * DAY_MS),
        rangeTo: toIsoDate(nowMs),
      },
    ];
  }

  // Daily ('1d') or Weekly ('1wk' resampled from daily): request N years in 360-day chunks (oldest -> newest)
  const chunkDays = 360;
  const numChunks = Math.max(1, Math.min(5, Math.round(lookbackYears)));
  const windows: FyersHistoryWindow[] = [];
  for (let i = numChunks; i >= 1; i--) {
    const fromMs = nowMs - i * chunkDays * DAY_MS;
    const toMs = i === 1 ? nowMs : nowMs - (i - 1) * chunkDays * DAY_MS - DAY_MS;
    windows.push({
      resolution: 'D',
      rangeFrom: toIsoDate(fromMs),
      rangeTo: toIsoDate(toMs),
    });
  }
  return windows;
}

/**
 * Parse Fyers history `candles` array: [[epochSec, open, high, low, close, volume], ...]
 */
export function parseFyersHistoryCandles(
  rawCandles: unknown,
  interval: string
): OhlcBar[] {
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
    const epochRaw = Number(row[0]);
    const open = Number(row[1]);
    const high = Number(row[2]);
    const low = Number(row[3]);
    const close = Number(row[4]);
    const volume = Number(row[5] ?? 0);

    if (
      !Number.isFinite(epochRaw) ||
      epochRaw <= 0 ||
      !Number.isFinite(open) ||
      !Number.isFinite(high) ||
      !Number.isFinite(low) ||
      !Number.isFinite(close) ||
      close <= 0
    ) {
      continue;
    }

    const ms = epochRaw < 1e12 ? epochRaw * 1000 : epochRaw;
    const istIso = new Date(ms + 5.5 * 3600_000).toISOString();
    const time = isIntraday ? istIso.slice(0, 16).replace('T', ' ') : istIso.slice(0, 10);

    seen.set(ms, {
      time,
      timestamp: ms,
      open: Number(open.toFixed(2)),
      high: Number(high.toFixed(2)),
      low: Number(low.toFixed(2)),
      close: Number(close.toFixed(2)),
      volume: Number.isFinite(volume) && volume > 0 ? Math.round(volume) : 0,
    });
  }

  return Array.from(seen.values()).sort((a, b) => a.timestamp - b.timestamp);
}

/**
 * Aggregate daily OHLCV bars into ISO Monday-anchored weekly bars (used when 1W chart is requested).
 */
export function aggregateDailyToWeeklyBars(dailyBars: OhlcBar[]): OhlcBar[] {
  if (dailyBars.length === 0) return [];
  const buckets = new Map<string, OhlcBar>();

  for (const bar of dailyBars) {
    const d = new Date(bar.timestamp + 5.5 * 3600_000);
    const day = d.getUTCDay(); // 0=Sun..6=Sat
    const diffToMonday = day === 0 ? -6 : 1 - day;
    const monday = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + diffToMonday));
    const weekKey = monday.toISOString().slice(0, 10);

    const existing = buckets.get(weekKey);
    if (!existing) {
      buckets.set(weekKey, { ...bar, time: weekKey });
    } else {
      existing.high = Number(Math.max(existing.high, bar.high).toFixed(2));
      existing.low = Number(Math.min(existing.low, bar.low).toFixed(2));
      existing.close = bar.close;
      existing.timestamp = bar.timestamp;
      existing.volume += bar.volume;
    }
  }

  return Array.from(buckets.values()).sort((a, b) => a.timestamp - b.timestamp);
}

export interface FyersRawQuoteItem {
  n?: string;
  s?: string;
  v?: {
    lp?: number;
    prev_close_price?: number;
    ch?: number;
    chp?: number;
    high_price?: number;
    low_price?: number;
    volume?: number;
    tt?: string | number;
  };
}

export function parseFyersQuotesResponse(
  payload: { s?: string; d?: FyersRawQuoteItem[] } | null | undefined,
  yahooLookup?: (symbol: string) => string
): LiveQuoteTick[] {
  if (!payload || payload.s !== 'ok' || !Array.isArray(payload.d)) return [];
  const ticks: LiveQuoteTick[] = [];
  const now = Date.now();

  for (const item of payload.d) {
    if (!item || item.s !== 'ok' || !item.n || !item.v) continue;
    const price = Number(item.v.lp);
    if (!Number.isFinite(price) || price <= 0) continue;

    const symbol = fromFyersSymbol(item.n);
    if (!symbol) continue;

    const prevRaw = Number(item.v.prev_close_price);
    const prevClose = Number.isFinite(prevRaw) && prevRaw > 0 ? Number(prevRaw.toFixed(2)) : Number(price.toFixed(2));
    const roundedPrice = Number(price.toFixed(2));
    const changeRaw = Number(item.v.ch);
    const change = Number.isFinite(changeRaw)
      ? Number(changeRaw.toFixed(2))
      : Number((roundedPrice - prevClose).toFixed(2));
    const chpRaw = Number(item.v.chp);
    const changePct = Number.isFinite(chpRaw)
      ? Number(chpRaw.toFixed(2))
      : prevClose > 0
        ? Number(((change / prevClose) * 100).toFixed(2))
        : 0;

    const highRaw = Number(item.v.high_price);
    const lowRaw = Number(item.v.low_price);
    const volRaw = Number(item.v.volume);

    ticks.push({
      symbol,
      yahooSymbol: yahooLookup ? yahooLookup(symbol) : `${symbol}.NS`,
      price: roundedPrice,
      prevClose,
      change,
      changePct,
      dayHigh: Number.isFinite(highRaw) && highRaw > 0 ? Number(highRaw.toFixed(2)) : undefined,
      dayLow: Number.isFinite(lowRaw) && lowRaw > 0 ? Number(lowRaw.toFixed(2)) : undefined,
      dayVolume: Number.isFinite(volRaw) && volRaw >= 0 ? Math.round(volRaw) : undefined,
      timestampMs: now,
      source: 'FYERS_REST_QUOTE',
    });
  }

  return ticks;
}

export interface FyersSocketTickPayload {
  symbol?: string;
  ltp?: number;
  prev_close_price?: number;
  ch?: number;
  chp?: number;
  high_price?: number;
  low_price?: number;
  vol_traded_today?: number;
  last_traded_time?: number;
  type?: string;
}

/**
 * Parse a live 1-second tick message emitted by `fyersDataSocket`.
 */
export function parseFyersDataSocketTick(
  msg: FyersSocketTickPayload | null | undefined,
  existing?: LiveQuoteTick,
  yahooLookup?: (symbol: string) => string
): LiveQuoteTick | null {
  if (!msg || typeof msg !== 'object' || typeof msg.symbol !== 'string') return null;
  const price = Number(msg.ltp);
  if (!Number.isFinite(price) || price <= 0) return null;

  const symbol = fromFyersSymbol(msg.symbol);
  if (!symbol) return null;

  const roundedPrice = Number(price.toFixed(2));
  const prevRaw = Number(msg.prev_close_price);
  const prevClose =
    Number.isFinite(prevRaw) && prevRaw > 0
      ? Number(prevRaw.toFixed(2))
      : existing?.prevClose && existing.prevClose > 0
        ? existing.prevClose
        : roundedPrice;

  const chRaw = Number(msg.ch);
  const change = Number.isFinite(chRaw)
    ? Number(chRaw.toFixed(2))
    : Number((roundedPrice - prevClose).toFixed(2));

  const chpRaw = Number(msg.chp);
  const changePct = Number.isFinite(chpRaw)
    ? Number(chpRaw.toFixed(2))
    : prevClose > 0
      ? Number(((change / prevClose) * 100).toFixed(2))
      : 0;

  const highRaw = Number(msg.high_price);
  const lowRaw = Number(msg.low_price);
  const volRaw = Number(msg.vol_traded_today);

  return {
    symbol,
    yahooSymbol: yahooLookup ? yahooLookup(symbol) : existing?.yahooSymbol ?? `${symbol}.NS`,
    price: roundedPrice,
    prevClose,
    change,
    changePct,
    dayHigh: Number.isFinite(highRaw) && highRaw > 0 ? Number(highRaw.toFixed(2)) : existing?.dayHigh,
    dayLow: Number.isFinite(lowRaw) && lowRaw > 0 ? Number(lowRaw.toFixed(2)) : existing?.dayLow,
    dayVolume:
      Number.isFinite(volRaw) && volRaw >= 0 ? Math.round(volRaw) : existing?.dayVolume,
    timestampMs: Date.now(),
    source: 'FYERS_WS_1S',
  };
}
