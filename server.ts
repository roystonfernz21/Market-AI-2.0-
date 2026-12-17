import fs from 'fs';
import http from 'http';
import { createHmac, randomBytes, scryptSync, timingSafeEqual } from 'crypto';
import express from 'express';
import cookieParser from 'cookie-parser';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI, Type } from '@google/genai';
import { createServer as createViteServer } from 'vite';
import { WebSocket, WebSocketServer } from 'ws';
import { buildFyersAuthorizeUrl } from './src/engine/fyers';
import {
  FYERS_STATE_COOKIE_NAME,
  OAuthBrokerProvider,
  clearFyersSession,
  consumeFyersOAuthLaunch,
  consumeFyersOAuthState,
  createFyersOAuthLaunch,
  createFyersOAuthState,
  getExpectedAppOrigin,
  getFyersRedirectUri,
  getFyersSession,
  renderFyersCallbackHtml,
} from './server/fyersOAuth';
import {
  FyersAuthCreds,
  FyersRealtimeStreamManager,
  exchangeFyersAuthCode,
  fetchFyersHistoryCandles,
  fetchFyersQuotesBatch,
  fetchGrowwEquityCandles,
  getFyersCredentials,
  isFyersConfigured,
} from './server/fyersClient';
import {
  UserBrokerRecord,
  clearBrokerRuntimeError,
  getBrokerRuntimeStatus,
  getUserBrokerVault,
  isSupportedBroker,
  resetBrokerRuntimeStatus,
  setBrokerRuntimeStatus,
  toPublicBrokerSummary,
} from './server/userBrokerVault';
import {
  buildUpstoxAuthorizeUrl,
  exchangeUpstoxAuthCode,
  fetchUserBrokerCandles,
  fetchUserBrokerQuotesBatch,
  getBrokerDisplayName,
  getFeedSourceForBroker,
  verifyBrokerAccessToken,
} from './server/brokerLiveClient';
import {
  ALLOWED_SYMBOLS,
  NSE_FO_UNIVERSE,
  SECTOR_BENCHMARK_SYMBOLS,
  getInstrumentMeta,
} from './src/engine/nseUniverse';
import {
  NseFullUniversePayload,
  NseUniverseSecurity,
  assembleNseFullUniverse,
  isValidNseSymbolFormat,
  parseNseBhavcopyCsv,
  parseNseEquityCsv,
  parseNseEtfCsv,
  parseNseIndustryCsv,
} from './src/engine/nseFullUniverse';
import { buildCompleteFallbackUniverse, generateFallbackSeries } from './src/engine/fallbackFeed';
import {
  CustomStrategyRuleSet,
  DEFAULT_STRATEGY_TEMPLATE,
  sanitizeCustomStrategy,
} from './src/engine/customStrategy';
import {
  LiveQuoteTick,
  StreamClientMessage,
  StreamServerMessage,
  applyLiveTickToCandles,
  decodeYahooPricingData,
} from './src/engine/liveStream';
import {
  MarketNewsPayload,
  parseGoogleNewsRss,
  summarizeNewsSentiment,
} from './src/engine/newsSentiment';
import {
  MarketDataSource,
  MarketOverviewPayload,
  OhlcBar,
  SectorName,
  isLiveMarketSource,
} from './src/engine/types';
import {
  RRG_INDEX_DEFINITIONS,
  RRG_INDEX_MAP,
  RrgConstituentsApiPayload,
  RrgSectorId,
  RrgSectorsApiPayload,
  buildCompositeBarsFromReturnChain,
} from './src/engine/stockMojoRrg';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const YAHOO_HOST = 'https://query1.finance.yahoo.com';
const ALLOWED_INTERVALS = new Set(['1wk', '1d', '60m', '30m', '15m', '5m', '1m']);
const INTERVAL_DEFAULT_RANGE: Record<string, string> = {
  '1wk': '5y',
  '1d': '2y',
  '60m': '6mo',
  '30m': '60d',
  '15m': '60d',
  '5m': '15d',
  '1m': '5d',
};

interface YahooChartResponse {
  chart?: {
    result?: Array<{
      meta?: {
        regularMarketPrice?: number;
        chartPreviousClose?: number;
        previousClose?: number;
        regularMarketDayHigh?: number;
        regularMarketDayLow?: number;
        regularMarketVolume?: number;
        regularMarketTime?: number;
      };
      timestamp?: number[];
      indicators?: {
        quote?: Array<{
          open?: Array<number | null>;
          high?: Array<number | null>;
          low?: Array<number | null>;
          close?: Array<number | null>;
          volume?: Array<number | null>;
        }>;
      };
    }>;
  };
}

async function fetchYahooLiveQuote(
  symbol: string,
  yahooSymbol: string
): Promise<LiveQuoteTick | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3000);
  try {
    const url = `${YAHOO_HOST}/v8/finance/chart/${encodeURIComponent(
      yahooSymbol
    )}?range=1d&interval=1m`;
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) MarketLabNSE/1.0',
        Accept: 'application/json',
      },
    });
    if (!res.ok) return null;

    const json = (await res.json()) as YahooChartResponse;
    const meta = json?.chart?.result?.[0]?.meta;
    const price = meta?.regularMarketPrice;
    if (typeof price !== 'number' || !Number.isFinite(price) || price <= 0) {
      return null;
    }

    const prevRaw = meta?.chartPreviousClose ?? meta?.previousClose ?? price;
    const prevClose =
      typeof prevRaw === 'number' && Number.isFinite(prevRaw) && prevRaw > 0
        ? Number(prevRaw.toFixed(2))
        : Number(price.toFixed(2));
    const roundedPrice = Number(price.toFixed(2));
    const change = Number((roundedPrice - prevClose).toFixed(2));
    const changePct = prevClose > 0 ? Number(((change / prevClose) * 100).toFixed(2)) : 0;

    return {
      symbol,
      yahooSymbol,
      price: roundedPrice,
      prevClose,
      change,
      changePct,
      dayHigh:
        typeof meta?.regularMarketDayHigh === 'number' && Number.isFinite(meta.regularMarketDayHigh)
          ? Number(meta.regularMarketDayHigh.toFixed(2))
          : undefined,
      dayLow:
        typeof meta?.regularMarketDayLow === 'number' && Number.isFinite(meta.regularMarketDayLow)
          ? Number(meta.regularMarketDayLow.toFixed(2))
          : undefined,
      dayVolume:
        typeof meta?.regularMarketVolume === 'number' && Number.isFinite(meta.regularMarketVolume)
          ? Math.max(0, Math.round(meta.regularMarketVolume))
          : undefined,
      timestampMs: Date.now(),
      source: 'YAHOO_QUOTE_POLL',
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchYahooCandles(
  yahooSymbol: string,
  range = '1y',
  interval = '1d'
): Promise<OhlcBar[] | null> {
  const hosts = [YAHOO_HOST, 'https://query2.finance.yahoo.com'];
  for (const host of hosts) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5500);
    try {
      const url = `${host}/v8/finance/chart/${encodeURIComponent(
        yahooSymbol
      )}?range=${encodeURIComponent(range)}&interval=${encodeURIComponent(interval)}`;

      const res = await fetch(url, {
        signal: controller.signal,
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) MarketLabNSE/1.0',
          Accept: 'application/json',
        },
      });
      if (!res.ok) continue;

      const json = (await res.json()) as YahooChartResponse;
      const series = json?.chart?.result?.[0];
      const timestamps = series?.timestamp;
      const quote = series?.indicators?.quote?.[0];
      if (!timestamps || !quote || timestamps.length < 20) continue;

      const bars: OhlcBar[] = [];
      for (let i = 0; i < timestamps.length; i++) {
        const open = quote.open?.[i];
        const high = quote.high?.[i];
        const low = quote.low?.[i];
        const close = quote.close?.[i];
        const volume = quote.volume?.[i] ?? 0;

        if (
          typeof open !== 'number' ||
          typeof high !== 'number' ||
          typeof low !== 'number' ||
          typeof close !== 'number' ||
          !Number.isFinite(close) ||
          close <= 0
        ) {
          continue;
        }

        const ms = timestamps[i] * 1000;
        const isIntraday =
          interval === '60m' ||
          interval === '30m' ||
          interval === '15m' ||
          interval === '5m' ||
          interval === '1m';
        const isoDate = isIntraday
          ? new Date(ms + 5.5 * 3600_000).toISOString().slice(0, 16).replace('T', ' ')
          : new Date(ms).toISOString().slice(0, 10);
        bars.push({
          time: isoDate,
          timestamp: ms,
          open: Number(open.toFixed(2)),
          high: Number(high.toFixed(2)),
          low: Number(low.toFixed(2)),
          close: Number(close.toFixed(2)),
          volume: Math.max(0, Math.round(volume)),
        });
      }

      if (bars.length >= 20) return bars;
    } catch {
      // Try next Yahoo host
    } finally {
      clearTimeout(timer);
    }
  }
  return null;
}

interface ActiveBrokerContext {
  userId?: string;
  userRecord: UserBrokerRecord | null;
  fyersFallback: ReturnType<typeof getFyersSession>;
  cacheScope: string;
  feedSource: MarketDataSource;
  activeBrokerLabel: string;
}

const SYMBOL_TO_RRG_INDEX_KEY: Partial<Record<string, string>> = {
  '^NSEI': 'NIFTY',
  '^NSEBANK': 'BANKNIFTY',
  '^INDIAVIX': 'INDIAVIX',
  '^BSESN': 'SENSEX',
  '^CNXAUTO': 'AUTO',
  '^CNXIT': 'IT',
  '^CNXPHARMA': 'PHARMA',
  '^CNXFMCG': 'FMCG',
  '^CNXMETAL': 'METAL',
  '^CNXENERGY': 'ENERGY',
  '^CNXREALTY': 'REALTY',
  '^CNXINFRA': 'INFRA',
  '^CNXMEDIA': 'MEDIA',
  '^CNXPSUBANK': 'PSU_BANK',
  '^CNXCONSUM': 'CONSUMPTION',
  '^CNXCMDT': 'COMMODITIES',
  '^CNXSERVICE': 'SERVICES',
  'NIFTY_FIN_SERVICE.NS': 'FINNIFTY',
  'NIFTY_PVT_BANK.NS': 'PVT_BANK',
  'NIFTY_HEALTHCARE.NS': 'HEALTHCARE',
  'NIFTY_OIL_AND_GAS.NS': 'OIL_GAS',
  'NIFTY_CONSR_DURBL.NS': 'CONSR_DURBL',
};

function normalizeBrokerLookupSymbol(symbol: string): string {
  const upper = symbol.trim().toUpperCase();
  return SYMBOL_TO_RRG_INDEX_KEY[upper] ?? upper;
}

function resolveActiveBrokerContext(userId?: string): ActiveBrokerContext {
  const vault = getUserBrokerVault();
  const userRecord = userId ? vault.getUserBroker(userId) : null;
  if (userRecord && userRecord.accessToken && userRecord.clientId) {
    return {
      userId: userRecord.userId,
      userRecord,
      fyersFallback: null,
      cacheScope: `broker:${userRecord.userId}:${userRecord.broker}:${userRecord.tokenSavedAt ?? 0}`,
      feedSource: getFeedSourceForBroker(userRecord.broker),
      activeBrokerLabel: getBrokerDisplayName(userRecord.broker),
    };
  }

  // If no explicit userId (e.g. startup warmup) or user hasn't saved a broker, check server Fyers session
  const fyersFallback = getFyersSession();
  if (fyersFallback) {
    return {
      userId,
      userRecord: null,
      fyersFallback,
      cacheScope: `fyers:global:${fyersFallback.connectedAt}`,
      feedSource: 'NSE_FYERS_LIVE',
      activeBrokerLabel: 'Fyers API v3',
    };
  }

  return {
    userId,
    userRecord: null,
    fyersFallback: null,
    cacheScope: 'public',
    feedSource: 'NSE_YAHOO_LIVE',
    activeBrokerLabel: 'Free Market Feed',
  };
}

function recordBrokerFailure(ctx: ActiveBrokerContext, msg: string): void {
  if (!ctx.userId || !msg) return;
  setBrokerRuntimeStatus(ctx.userId, {
    lastError: msg,
    lastErrorAt: Date.now(),
  });
}

function recordBrokerSuccess(ctx: ActiveBrokerContext, source: MarketDataSource, count?: number): void {
  if (!ctx.userId) return;
  clearBrokerRuntimeError(ctx.userId);
  setBrokerRuntimeStatus(ctx.userId, {
    lastLiveAt: Date.now(),
    lastFeedSource: source,
    ...(typeof count === 'number' ? { liveSymbolsCount: count } : {}),
  });
}

function lookupSymbolSeries(symbol: string): string {
  const sym = symbol.trim().toUpperCase();
  return nseUniverseSymbolMap.get(sym)?.series ?? 'EQ';
}

function lookupSymbolIsin(symbol: string): string | undefined {
  const sym = symbol.trim().toUpperCase();
  return nseUniverseSymbolMap.get(sym)?.isin;
}

async function fetchBrokerBarsForSymbol(
  ctx: ActiveBrokerContext,
  symbol: string,
  interval: string,
  years = 2
): Promise<{ candles: OhlcBar[]; source: MarketDataSource } | null> {
  const brokerSym = normalizeBrokerLookupSymbol(symbol);
  const series = lookupSymbolSeries(brokerSym);
  const isin = lookupSymbolIsin(brokerSym);

  if (ctx.userRecord) {
    const res = await fetchUserBrokerCandles(ctx.userRecord, brokerSym, interval, {
      series,
      isin,
      years,
      onError: (err) => recordBrokerFailure(ctx, err),
    });
    if (res && res.candles.length >= 20) {
      recordBrokerSuccess(ctx, res.source);
      return res;
    }
    return null;
  }

  if (ctx.fyersFallback) {
    const bars = await fetchFyersHistoryCandles(brokerSym, interval, series, {
      clientId: ctx.fyersFallback.clientId,
      accessToken: ctx.fyersFallback.accessToken,
    }, {
      years,
      onError: (err) => recordBrokerFailure(ctx, err),
    });
    if (bars && bars.length >= 20) {
      recordBrokerSuccess(ctx, 'NSE_FYERS_LIVE');
      return { candles: bars, source: 'NSE_FYERS_LIVE' };
    }
  }

  return null;
}

async function fetchBrokerQuotesForSymbols(
  ctx: ActiveBrokerContext,
  symbols: string[],
  yahooLookupFn: (sym: string) => string
): Promise<LiveQuoteTick[]> {
  if (symbols.length === 0) return [];
  if (ctx.userRecord) {
    const ticks = await fetchUserBrokerQuotesBatch(ctx.userRecord, symbols, yahooLookupFn, {
      seriesLookup: lookupSymbolSeries,
      isinLookup: lookupSymbolIsin,
      onError: (err) => recordBrokerFailure(ctx, err),
    });
    if (ticks.length > 0) {
      recordBrokerSuccess(ctx, ctx.feedSource, ticks.length);
    }
    return ticks;
  }

  if (ctx.fyersFallback) {
    const ticks = await fetchFyersQuotesBatch(
      symbols,
      yahooLookupFn,
      {
        clientId: ctx.fyersFallback.clientId,
        accessToken: ctx.fyersFallback.accessToken,
      },
      {
        seriesLookup: lookupSymbolSeries,
        onError: (err) => recordBrokerFailure(ctx, err),
      }
    );
    if (ticks.length > 0) {
      recordBrokerSuccess(ctx, 'NSE_FYERS_LIVE', ticks.length);
    }
    return ticks;
  }

  return [];
}

async function fetchLiveNseCandlesWithFailover(
  symbol: string,
  yahooSymbol: string,
  range: string,
  interval: string,
  userId?: string,
  years = 2
): Promise<{ candles: OhlcBar[]; source: MarketDataSource } | null> {
  const ctx = resolveActiveBrokerContext(userId);
  if (ctx.userRecord || ctx.fyersFallback) {
    const brokerResult = await fetchBrokerBarsForSymbol(ctx, symbol, interval, years);
    if (brokerResult && brokerResult.candles.length >= 20) {
      const latestTick = latestQuotes.get(symbol.toUpperCase().trim());
      const patched =
        latestTick && latestTick.source !== 'SNAPSHOT'
          ? applyLiveTickToCandles(brokerResult.candles, latestTick)
          : brokerResult.candles;
      return { candles: patched, source: brokerResult.source };
    }
  }

  const yahooBars = await fetchYahooCandles(yahooSymbol, range, interval);
  if (yahooBars && yahooBars.length >= 20) {
    return { candles: yahooBars, source: 'NSE_YAHOO_LIVE' };
  }

  const growwBars = await fetchGrowwEquityCandles(symbol, interval);
  if (growwBars && growwBars.length >= 20) {
    return { candles: growwBars, source: 'NSE_GROWW_LIVE' };
  }

  return null;
}

const cachedOverviewMap = new Map<string, { expiresAt: number; payload: MarketOverviewPayload }>();

// ==================== FULL NSE 2,700+ SECURITIES ARCHIVES SYNC ====================
const NSE_ARCHIVES_HOST = 'https://nsearchives.nseindia.com';
let cachedFullUniverse: { expiresAt: number; payload: NseFullUniversePayload } | null = null;
let fullUniverseInFlight: Promise<NseFullUniversePayload> | null = null;
const nseUniverseSymbolMap = new Map<string, NseUniverseSecurity>();

async function fetchNseArchiveText(pathSuffix: string, timeoutMs = 9000): Promise<string | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${NSE_ARCHIVES_HOST}${pathSuffix}`, {
      signal: controller.signal,
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        Accept: 'text/csv,text/plain,*/*',
      },
    });
    if (!res.ok) return null;
    const text = await res.text();
    return text.length > 40 ? text : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchLatestNseBhavcopyCsv(): Promise<string | null> {
  // Walk back up to 10 calendar days from current IST date to find the freshest official NSE session file
  const nowIst = new Date(Date.now() + 5.5 * 3600_000);
  for (let daysBack = 0; daysBack <= 10; daysBack++) {
    const d = new Date(nowIst.getTime() - daysBack * 86_400_000);
    const dd = String(d.getUTCDate()).padStart(2, '0');
    const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
    const yyyy = d.getUTCFullYear();
    const csv = await fetchNseArchiveText(
      `/products/content/sec_bhavdata_full_${dd}${mm}${yyyy}.csv`,
      7500
    );
    if (csv && csv.includes('PREV_CLOSE')) {
      return csv;
    }
  }
  return null;
}

function loadBundledNseMasterDirectory(): NseFullUniversePayload | null {
  const candidates = [
    path.resolve(__dirname, 'public', 'nse-master-directory.json'),
    path.resolve(__dirname, 'dist', 'nse-master-directory.json'),
  ];
  for (const filePath of candidates) {
    try {
      if (!fs.existsSync(filePath)) continue;
      const raw = fs.readFileSync(filePath, 'utf8');
      const parsed = JSON.parse(raw) as NseFullUniversePayload;
      if (parsed && Array.isArray(parsed.securities) && parsed.securities.length >= 1000) {
        return parsed;
      }
    } catch {
      // Try next candidate
    }
  }
  return null;
}

// Hydrate NSE symbol lookup map synchronously on startup from bundled official 3,487 directory
const initialBundledDirectory = loadBundledNseMasterDirectory();
if (initialBundledDirectory) {
  for (const sec of initialBundledDirectory.securities) {
    nseUniverseSymbolMap.set(sec.symbol, sec);
  }
}

async function fetchNseFullUniverse(forceRefresh = false): Promise<NseFullUniversePayload> {
  const now = Date.now();
  if (!forceRefresh && cachedFullUniverse && cachedFullUniverse.expiresAt > now) {
    return cachedFullUniverse.payload;
  }
  if (!forceRefresh && fullUniverseInFlight) {
    return fullUniverseInFlight;
  }

  const run = (async (): Promise<NseFullUniversePayload> => {
    const [equityCsv, etfCsv, smeCsv, industryCsv, bhavCsv] = await Promise.all([
      fetchNseArchiveText('/content/equities/EQUITY_L.csv', 10_000),
      fetchNseArchiveText('/content/equities/eq_etfseclist.csv', 8000),
      fetchNseArchiveText('/content/equities/SME_EQUITY_L.csv', 6000),
      fetchNseArchiveText('/content/indices/ind_niftytotalmarket_list.csv', 8000),
      fetchLatestNseBhavcopyCsv(),
    ]);

    const equities = equityCsv ? parseNseEquityCsv(equityCsv, 'EQ') : [];
    const etfs = etfCsv ? parseNseEtfCsv(etfCsv) : [];
    const sme = smeCsv ? parseNseEquityCsv(smeCsv, 'SME') : [];
    const industryMap = industryCsv ? parseNseIndustryCsv(industryCsv) : new Map<string, string>();
    const bhavParsed = bhavCsv
      ? parseNseBhavcopyCsv(bhavCsv)
      : { bhavcopyDate: null, rows: new Map() };

    const isLive = equities.length >= 500 || bhavParsed.rows.size >= 500;
    let payload: NseFullUniversePayload;

    if (isLive) {
      payload = assembleNseFullUniverse({
        equities,
        etfs,
        sme,
        industryMap,
        bhavcopyRows: bhavParsed.rows,
        bhavcopyDate: bhavParsed.bhavcopyDate,
        source: 'NSE_ARCHIVES_LIVE',
      });
    } else {
      // Cloud IPs (e.g. Render) may occasionally be throttled by NSE Archives — serve full 3,487 bundled official snapshot instead of collapsing to 51 F&O
      const bundled = loadBundledNseMasterDirectory();
      payload =
        bundled ??
        assembleNseFullUniverse({
          equities,
          etfs,
          sme,
          industryMap,
          bhavcopyRows: bhavParsed.rows,
          bhavcopyDate: bhavParsed.bhavcopyDate,
          source: 'CORE_FALLBACK',
        });
    }

    nseUniverseSymbolMap.clear();
    for (const sec of payload.securities) {
      nseUniverseSymbolMap.set(sec.symbol, sec);
    }

    cachedFullUniverse = {
      expiresAt: Date.now() + (isLive ? 15 * 60_000 : 2 * 60_000),
      payload,
    };

    return payload;
  })();

  fullUniverseInFlight = run;
  try {
    return await run;
  } finally {
    if (fullUniverseInFlight === run) {
      fullUniverseInFlight = null;
    }
  }
}

// ==================== STOCKMOJO 24-SECTOR RRG LIVE DATA & CONSTITUENT DRILL-DOWN ====================
const cachedRrgSectorsMap = new Map<string, { expiresAt: number; payload: RrgSectorsApiPayload }>();
const rrgSectorsInFlightMap = new Map<string, Promise<RrgSectorsApiPayload>>();
const cachedRrgConstituents = new Map<
  string,
  { expiresAt: number; payload: RrgConstituentsApiPayload }
>();
const rrgConstituentBarsCache = new Map<string, { expiresAt: number; bars: OhlcBar[] }>();

async function fetchCachedStockDailyBars(
  symbol: string,
  userId?: string
): Promise<OhlcBar[] | null> {
  const sym = symbol.toUpperCase().trim();
  const ctx = resolveActiveBrokerContext(userId);
  const cacheKey = `${ctx.cacheScope}:${sym}`;
  const cached = rrgConstituentBarsCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.bars;
  }

  const overviewCached = cachedOverviewMap.get(ctx.cacheScope);
  const fromOverview = overviewCached?.payload.instruments?.[sym];
  if (fromOverview && fromOverview.length >= 40 && isLiveMarketSource(overviewCached?.payload.source)) {
    rrgConstituentBarsCache.set(cacheKey, { expiresAt: Date.now() + 15 * 60_000, bars: fromOverview });
    return fromOverview;
  }

  if (ctx.userRecord || ctx.fyersFallback) {
    const brokerRes = await fetchBrokerBarsForSymbol(ctx, sym, '1d');
    if (brokerRes && brokerRes.candles.length >= 30) {
      rrgConstituentBarsCache.set(cacheKey, {
        expiresAt: Date.now() + 15 * 60_000,
        bars: brokerRes.candles,
      });
      return brokerRes.candles;
    }
  }

  const bars = await fetchYahooCandles(`${sym}.NS`, '2y', '1d');
  if (bars && bars.length >= 30) {
    rrgConstituentBarsCache.set(cacheKey, { expiresAt: Date.now() + 15 * 60_000, bars });
    return bars;
  }
  return null;
}

const OVERVIEW_TO_RRG_SECTOR_MAP: Partial<Record<RrgSectorId, string>> = {
  AUTO: 'Auto',
  IT: 'IT',
  PHARMA: 'Pharma',
  FMCG: 'FMCG',
  ENERGY: 'Energy',
  METAL: 'Metals',
  INFRA: 'Infra & Telecom',
  FINNIFTY: 'Financials',
};

async function fetchRrgSectorsSeries(
  forceRefresh = false,
  userId?: string
): Promise<RrgSectorsApiPayload> {
  const ctx = resolveActiveBrokerContext(userId);
  const scopeKey = ctx.cacheScope;
  const now = Date.now();
  const cached = cachedRrgSectorsMap.get(scopeKey);
  if (!forceRefresh && cached && cached.expiresAt > now) {
    return cached.payload;
  }
  const existingInFlight = rrgSectorsInFlightMap.get(scopeKey);
  if (!forceRefresh && existingInFlight) {
    return existingInFlight;
  }

  const run = (async (): Promise<RrgSectorsApiPayload> => {
    const series: Record<string, OhlcBar[]> = {};
    let liveCount = 0;
    let brokerLiveCount = 0;
    const hasBroker = Boolean(ctx.userRecord || ctx.fyersFallback);

    // 0. Instant zero-latency reuse from same-scope overview if live
    const scopedOverview = cachedOverviewMap.get(scopeKey);
    if (!forceRefresh && scopedOverview && isLiveMarketSource(scopedOverview.payload.source)) {
      const ov = scopedOverview.payload;
      if (ov.instruments.NIFTY?.length >= 40) {
        series.NIFTY = ov.instruments.NIFTY;
        liveCount++;
        if (ov.source !== 'NSE_YAHOO_LIVE') brokerLiveCount++;
      }
      if (ov.instruments.BANKNIFTY?.length >= 40) {
        series.BANKNIFTY = ov.instruments.BANKNIFTY;
        liveCount++;
        if (ov.source !== 'NSE_YAHOO_LIVE') brokerLiveCount++;
      }
      for (const [rrgId, secKey] of Object.entries(OVERVIEW_TO_RRG_SECTOR_MAP)) {
        if (!secKey) continue;
        const bars = ov.sectorBenchmarks[secKey];
        if (bars && bars.length >= 40) {
          series[rrgId] = bars;
          liveCount++;
          if (ov.source !== 'NSE_YAHOO_LIVE') brokerLiveCount++;
        }
      }
    }

    // 1. Fetch all direct index/ETF feeds (Active Broker FIRST, then Yahoo fallback) & composites in parallel
    const defsToFetch = RRG_INDEX_DEFINITIONS.filter((d) => !series[d.id]);
    const fetchedStocks = new Map<string, OhlcBar[]>();

    const indexJobs = defsToFetch.map((def) => async () => {
      if (hasBroker) {
        const brokerRes = await fetchBrokerBarsForSymbol(ctx, def.id, '1d');
        if (brokerRes && brokerRes.candles.length >= 40) {
          series[def.id] = brokerRes.candles;
          liveCount++;
          brokerLiveCount++;
          return;
        }
      }
      if (def.yahooSymbol) {
        const bars = await fetchYahooCandles(def.yahooSymbol, '2y', '1d');
        if (bars && bars.length >= 40) {
          series[def.id] = bars;
          liveCount++;
        }
      }
    });

    for (let i = 0; i < indexJobs.length; i += 10) {
      await Promise.allSettled(indexJobs.slice(i, i + 10).map((fn) => fn()));
    }

    // 2. Build live chain-compounded composites for indices not mapped directly (e.g., COMMODITIES, DEFENCE, CAPITAL_MRKT, CHEMICALS)
    const missingDefs = RRG_INDEX_DEFINITIONS.filter((d) => !series[d.id]);
    if (missingDefs.length > 0) {
      const extraSymbols = new Set<string>();
      for (const def of missingDefs) {
        for (const sym of def.fallbackConstituents.slice(0, 8)) {
          extraSymbols.add(sym);
        }
      }
      if (extraSymbols.size > 0) {
        const extraArr = Array.from(extraSymbols);
        for (let i = 0; i < extraArr.length; i += 10) {
          await Promise.allSettled(
            extraArr.slice(i, i + 10).map(async (sym) => {
              const bars = await fetchCachedStockDailyBars(sym, userId);
              if (bars && bars.length >= 40) {
                fetchedStocks.set(sym, bars);
              }
            })
          );
        }
      }

      for (const def of missingDefs) {
        const lists = def.fallbackConstituents
          .slice(0, 10)
          .map((sym) => fetchedStocks.get(sym))
          .filter((b): b is OhlcBar[] => Boolean(b));
        const composite = buildCompositeBarsFromReturnChain(lists, 2);
        if (composite) {
          series[def.id] = composite;
          liveCount++;
          if (hasBroker) brokerLiveCount++;
        }
      }
    }

    // 3. Deterministic offline fallback ONLY for any still-missing series when upstream is unreachable
    for (const def of RRG_INDEX_DEFINITIONS) {
      if (!series[def.id]) {
        series[def.id] = generateFallbackSeries(
          `RRG_${def.id}`,
          def.id === 'NIFTY' ? 24800 : def.id === 'SENSEX' ? 81500 : 18500,
          'Index',
          480,
          '1d'
        );
      }
    }

    const niftyBars = series.NIFTY ?? [];
    const lastTradeDate =
      niftyBars.length > 0
        ? niftyBars[niftyBars.length - 1].time
        : new Date().toISOString().slice(0, 10);

    const payloadSource: MarketDataSource =
      hasBroker && brokerLiveCount >= 10
        ? ctx.feedSource
        : liveCount >= 18
          ? 'NSE_YAHOO_LIVE'
          : 'CACHED_FALLBACK';

    const payload: RrgSectorsApiPayload = {
      source: payloadSource,
      asOf: new Date().toISOString(),
      lastTradeDate,
      series,
      liveCount,
    };

    cachedRrgSectorsMap.set(scopeKey, {
      expiresAt: Date.now() + (liveCount >= 18 ? 15 * 60_000 : 60_000),
      payload,
    });

    return payload;
  })();

  rrgSectorsInFlightMap.set(scopeKey, run);
  try {
    return await run;
  } finally {
    if (rrgSectorsInFlightMap.get(scopeKey) === run) {
      rrgSectorsInFlightMap.delete(scopeKey);
    }
  }
}

async function fetchRrgConstituents(
  indexId: RrgSectorId,
  userId?: string
): Promise<RrgConstituentsApiPayload> {
  const ctx = resolveActiveBrokerContext(userId);
  const cacheKey = `${ctx.cacheScope}:${indexId}`;
  const cached = cachedRrgConstituents.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.payload;
  }

  const def = RRG_INDEX_MAP[indexId];
  const symbols = def.fallbackConstituents.slice(0, 15);
  const constituents: Array<{ symbol: string; name: string; bars: OhlcBar[] }> = [];

  for (let i = 0; i < symbols.length; i += 8) {
    const batch = symbols.slice(i, i + 8);
    const settled = await Promise.allSettled(
      batch.map(async (sym) => {
        const bars = await fetchCachedStockDailyBars(sym, userId);
        if (bars && bars.length >= 30) {
          const coreMeta = getInstrumentMeta(sym);
          const univMeta = nseUniverseSymbolMap.get(sym);
          return {
            symbol: sym,
            name: coreMeta?.name ?? univMeta?.name ?? sym,
            bars,
          };
        }
        return null;
      })
    );
    for (const res of settled) {
      if (res.status === 'fulfilled' && res.value) {
        constituents.push(res.value);
      }
    }
  }

  // Fallback ONLY if live fetch returned fewer than 3 constituents
  if (constituents.length < 3) {
    for (const sym of symbols.slice(0, 8)) {
      if (constituents.some((c) => c.symbol === sym)) continue;
      constituents.push({
        symbol: sym,
        name: getInstrumentMeta(sym)?.name ?? sym,
        bars: generateFallbackSeries(sym, 1200, 'Index', 420, '1d'),
      });
    }
  }

  const payload: RrgConstituentsApiPayload = {
    indexId,
    indexLabel: def.fullName,
    asOf: new Date().toISOString(),
    constituents,
  };

  cachedRrgConstituents.set(cacheKey, {
    expiresAt: Date.now() + 15 * 60_000,
    payload,
  });

  return payload;
}

interface ResolvedNseInstrument {
  symbol: string;
  yahooSymbol: string;
  name: string;
  sector: SectorName;
  basePrice: number;
  lotSize: number;
  strikeStep: number;
}

async function resolveAnyNseInstrument(rawSymbol: string): Promise<ResolvedNseInstrument | null> {
  const symbol = rawSymbol.toUpperCase().trim();
  if (!symbol) return null;

  const core = getInstrumentMeta(symbol);
  if (core) {
    return {
      symbol: core.symbol,
      yahooSymbol: core.yahooSymbol,
      name: core.name,
      sector: core.sector,
      basePrice: core.basePrice,
      lotSize: core.lotSize,
      strikeStep: core.strikeStep,
    };
  }

  if (!isValidNseSymbolFormat(symbol)) return null;

  if (nseUniverseSymbolMap.size === 0) {
    await fetchNseFullUniverse(false);
  }

  const entry = nseUniverseSymbolMap.get(symbol);
  if (!entry) {
    // Allow newly listed NSE tickers with valid format to resolve via Yahoo .NS directly
    return {
      symbol,
      yahooSymbol: `${symbol}.NS`,
      name: symbol,
      sector: 'Infra & Telecom',
      basePrice: 500,
      lotSize: 1,
      strikeStep: 10,
    };
  }

  const basePrice = entry.ltp && entry.ltp > 0 ? entry.ltp : 500;
  const strikeStep = basePrice >= 5000 ? 100 : basePrice >= 1500 ? 50 : basePrice >= 400 ? 10 : 5;
  return {
    symbol: entry.symbol,
    yahooSymbol: entry.yahooSymbol,
    name: entry.name,
    sector: entry.sector,
    basePrice,
    lotSize: entry.marketLot || 1,
    strikeStep,
  };
}

async function buildMarketOverview(
  forceRefresh = false,
  userId?: string
): Promise<MarketOverviewPayload> {
  const ctx = resolveActiveBrokerContext(userId);
  const now = Date.now();
  const cached = cachedOverviewMap.get(ctx.cacheScope);
  if (!forceRefresh && cached && cached.expiresAt > now) {
    return cached.payload;
  }

  const fallback = buildCompleteFallbackUniverse();
  const instruments: Record<string, OhlcBar[]> = { ...fallback.instruments };
  const sectorBenchmarks: Record<string, OhlcBar[]> = { ...fallback.sectorBenchmarks };

  const hasBroker = Boolean(ctx.userRecord || ctx.fyersFallback);
  let liveCount = 0;
  let brokerLiveCount = 0;
  let indiaVix = 13.84;
  const quoteBySym = new Map<string, LiveQuoteTick>();

  // Step 1: If active broker is connected, fetch live broker quotes batch FIRST across ALL 51 F&O + VIX
  if (hasBroker) {
    const allSymbolsForQuote = Array.from(
      new Set(['NIFTY', 'BANKNIFTY', 'INDIAVIX', ...NSE_FO_UNIVERSE.map((m) => m.symbol)])
    );
    const brokerQuotes = await fetchBrokerQuotesForSymbols(
      ctx,
      allSymbolsForQuote,
      (sym) => getInstrumentMeta(sym)?.yahooSymbol ?? `${sym}.NS`
    );
    for (const q of brokerQuotes) {
      quoteBySym.set(q.symbol, q);
      latestQuotes.set(q.symbol, q);
    }
    const vixTick = quoteBySym.get('INDIAVIX');
    if (vixTick && vixTick.price > 0) {
      indiaVix = Number(vixTick.price.toFixed(2));
    }

    // Probe Nifty 50 daily bars via active broker
    const niftyBroker = await fetchBrokerBarsForSymbol(ctx, 'NIFTY', '1d');
    if (niftyBroker && niftyBroker.candles.length >= 20) {
      instruments['NIFTY'] = niftyBroker.candles;
      liveCount++;
      brokerLiveCount++;

      const remaining = NSE_FO_UNIVERSE.filter((m) => m.symbol !== 'NIFTY');
      for (let i = 0; i < remaining.length; i += 10) {
        const batch = remaining.slice(i, i + 10);
        await Promise.allSettled(
          batch.map(async (meta) => {
            const res = await fetchBrokerBarsForSymbol(ctx, meta.symbol, '1d');
            if (res && res.candles.length >= 20) {
              instruments[meta.symbol] = res.candles;
              liveCount++;
              brokerLiveCount++;
            }
          })
        );
      }

      // Sector benchmarks: try broker index history first, composite from live F&O constituent stocks, then Yahoo fallback
      const sectorJobs = Object.entries(SECTOR_BENCHMARK_SYMBOLS).map(async ([sector, ySym]) => {
        const brokerIdxRes = ySym ? await fetchBrokerBarsForSymbol(ctx, ySym, '1d') : null;
        if (brokerIdxRes && brokerIdxRes.candles.length >= 25) {
          sectorBenchmarks[sector] = brokerIdxRes.candles;
          return;
        }
        const constituentBars = NSE_FO_UNIVERSE.filter((m) => m.sector === sector)
          .map((m) => instruments[m.symbol])
          .filter((b): b is OhlcBar[] => Boolean(b && b.length >= 30));
        const composite = buildCompositeBarsFromReturnChain(constituentBars, 2);
        if (composite) {
          sectorBenchmarks[sector] = composite;
          return;
        }
        if (ySym) {
          const yBars = await fetchYahooCandles(ySym, '2y', '1d');
          if (yBars && yBars.length >= 25) {
            sectorBenchmarks[sector] = yBars;
          }
        }
      });

      const vixJob =
        vixTick && vixTick.price > 0
          ? Promise.resolve()
          : fetchBrokerBarsForSymbol(ctx, 'INDIAVIX', '1d').then((vixBars) => {
              if (vixBars && vixBars.candles.length > 0) {
                indiaVix = Number(vixBars.candles[vixBars.candles.length - 1].close.toFixed(2));
              }
            });

      await Promise.allSettled([...sectorJobs, vixJob]);
    }
  }

  // Step 2: Fallback to Yahoo Finance / Groww ONLY if broker was unavailable or returned < 8 live series
  if (liveCount < 8) {
    const niftyProbe = await fetchYahooCandles('^NSEI', '2y', '1d');
    if (niftyProbe) {
      instruments['NIFTY'] = niftyProbe;
      liveCount++;

      const remaining = NSE_FO_UNIVERSE.filter((m) => m.symbol !== 'NIFTY');
      for (let i = 0; i < remaining.length; i += 10) {
        const batch = remaining.slice(i, i + 10);
        await Promise.allSettled(
          batch.map(async (meta) => {
            const bars = await fetchYahooCandles(meta.yahooSymbol, '2y', '1d');
            if (bars) {
              instruments[meta.symbol] = bars;
              liveCount++;
            }
          })
        );
      }

      const sectorJobs = Object.entries(SECTOR_BENCHMARK_SYMBOLS).map(async ([sector, ySym]) => {
        if (!ySym) return;
        const bars = await fetchYahooCandles(ySym, '2y', '1d');
        if (bars) {
          sectorBenchmarks[sector] = bars;
        }
      });

      const vixJob = fetchYahooCandles('^INDIAVIX', '1mo', '1d').then((vixBars) => {
        if (vixBars && vixBars.length > 0) {
          indiaVix = Number(vixBars[vixBars.length - 1].close.toFixed(2));
        }
      });

      await Promise.allSettled([...sectorJobs, vixJob]);
    }
  }

  // Step 3: Overlay latest live broker/stream quotes onto rightmost OHLC bars so daily candles & signals track live LTP
  for (const sym of Object.keys(instruments)) {
    const q = quoteBySym.get(sym) ?? latestQuotes.get(sym);
    if (q && q.source !== 'SNAPSHOT') {
      instruments[sym] = applyLiveTickToCandles(instruments[sym], q);
    }
  }

  const niftyBars = instruments['NIFTY'];
  const bankNiftyBars = instruments['BANKNIFTY'];

  const calcLastAndPct = (sym: string, bars: OhlcBar[]) => {
    const q = quoteBySym.get(sym);
    if (q && q.price > 0) {
      return {
        price: Number(q.price.toFixed(2)),
        changePct: Number(q.changePct.toFixed(2)),
      };
    }
    const last = bars[bars.length - 1];
    const prev = bars[Math.max(0, bars.length - 2)];
    const pct = prev.close > 0 ? ((last.close - prev.close) / prev.close) * 100 : 0;
    return {
      price: Number(last.close.toFixed(2)),
      changePct: Number(pct.toFixed(2)),
    };
  };

  const niftyStat = calcLastAndPct('NIFTY', niftyBars);
  const bankStat = calcLastAndPct('BANKNIFTY', bankNiftyBars);

  let advances = 0;
  let declines = 0;
  for (const meta of NSE_FO_UNIVERSE) {
    if (meta.sector === 'Index') continue;
    const q = quoteBySym.get(meta.symbol);
    if (q && q.price > 0) {
      if (q.change >= 0) advances++;
      else declines++;
      continue;
    }
    const bars = instruments[meta.symbol];
    if (!bars || bars.length < 2) continue;
    if (bars[bars.length - 1].close >= bars[bars.length - 2].close) advances++;
    else declines++;
  }

  const source: MarketDataSource =
    hasBroker && brokerLiveCount >= 8
      ? ctx.feedSource
      : liveCount >= 8
        ? 'NSE_YAHOO_LIVE'
        : 'CACHED_FALLBACK';

  const payload: MarketOverviewPayload = {
    source,
    activeBroker: isLiveMarketSource(source) ? ctx.activeBrokerLabel : 'Fallback',
    asOf: new Date().toISOString(),
    niftyPrice: niftyStat.price,
    niftyChangePct: niftyStat.changePct,
    bankNiftyPrice: bankStat.price,
    bankNiftyChangePct: bankStat.changePct,
    indiaVix,
    advances,
    declines,
    instruments,
    sectorBenchmarks,
  };

  cachedOverviewMap.set(ctx.cacheScope, {
    expiresAt: now + (isLiveMarketSource(source) ? 45_000 : 20_000),
    payload,
  });

  return payload;
}

// Server-authoritative real-time quote map shared across all connected WebSocket clients
const latestQuotes = new Map<string, LiveQuoteTick>();
const yahooToSymbol = new Map<string, string>();
const symbolToYahoo = new Map<string, string>();

for (const meta of NSE_FO_UNIVERSE) {
  yahooToSymbol.set(meta.yahooSymbol, meta.symbol);
  symbolToYahoo.set(meta.symbol, meta.yahooSymbol);
}
yahooToSymbol.set('^INDIAVIX', 'INDIAVIX');
symbolToYahoo.set('INDIAVIX', '^INDIAVIX');

const ALL_STREAM_YAHOO_SYMBOLS = Array.from(yahooToSymbol.keys());
const FO_ROTATION_SYMBOLS = NSE_FO_UNIVERSE.filter(
  (m) => m.symbol !== 'NIFTY' && m.symbol !== 'BANKNIFTY'
).map((m) => m.symbol);

function seedQuotesFromOverview(payload: MarketOverviewPayload): void {
  const ts = Date.now();
  for (const meta of NSE_FO_UNIVERSE) {
    const bars = payload.instruments[meta.symbol];
    if (!bars || bars.length < 2) continue;
    const last = bars[bars.length - 1];
    const prev = bars[bars.length - 2];
    const existing = latestQuotes.get(meta.symbol);
    if (existing && existing.source !== 'SNAPSHOT' && existing.timestampMs > ts - 60_000) {
      continue;
    }
    const price = Number(last.close.toFixed(2));
    const prevClose = Number(prev.close.toFixed(2));
    const change = Number((price - prevClose).toFixed(2));
    const changePct = prevClose > 0 ? Number(((change / prevClose) * 100).toFixed(2)) : 0;
    latestQuotes.set(meta.symbol, {
      symbol: meta.symbol,
      yahooSymbol: meta.yahooSymbol,
      price,
      prevClose,
      change,
      changePct,
      dayHigh: last.high,
      dayLow: last.low,
      dayVolume: last.volume,
      timestampMs: ts,
      source: 'SNAPSHOT',
    });
  }

  const existingVix = latestQuotes.get('INDIAVIX');
  if (!existingVix || existingVix.source === 'SNAPSHOT') {
    latestQuotes.set('INDIAVIX', {
      symbol: 'INDIAVIX',
      yahooSymbol: '^INDIAVIX',
      price: payload.indiaVix,
      prevClose: payload.indiaVix,
      change: 0,
      changePct: 0,
      timestampMs: ts,
      source: 'SNAPSHOT',
    });
  }
}


type MarketLabUser = { id: string; role: 'user' | 'admin' };

const MARKETLAB_ACCOUNTS = [
  { id: 'Lenofs56@gmail.com', role: 'user' as const, env: 'MARKETLAB_USER1_PASSWORD' },
  { id: 'Roystonfernandes21@gmail.com', role: 'user' as const, env: 'MARKETLAB_USER2_PASSWORD' },
  { id: 'Admin', role: 'admin' as const, env: 'MARKETLAB_ADMIN_PASSWORD' },
];

// Ephemeral fallback ensures local/preview sessions work even before SESSION_SECRET is configured
const EPHEMERAL_SESSION_SECRET = randomBytes(32).toString('hex');

function getSessionSecret(): string {
  const configured = process.env.SESSION_SECRET?.trim();
  return configured && configured.length >= 16 ? configured : EPHEMERAL_SESSION_SECRET;
}

interface ClaimedPasswordHash {
  salt: string;
  hash: string;
}

const claimedPasswordHashes = new Map<string, ClaimedPasswordHash>();
let firstRunSetupLocked = false;

function hashPasswordScrypt(password: string, salt = randomBytes(16).toString('hex')): ClaimedPasswordHash {
  const hash = scryptSync(password, salt, 64).toString('hex');
  return { salt, hash };
}

function verifyClaimedPassword(password: string, stored: ClaimedPasswordHash | undefined): boolean {
  if (!stored) return false;
  const derived = scryptSync(password, stored.salt, 64);
  const expected = Buffer.from(stored.hash, 'hex');
  return derived.length === expected.length && timingSafeEqual(derived, expected);
}

function hasEnvPasswordsConfigured(): boolean {
  return MARKETLAB_ACCOUNTS.some((acc) => {
    const val = process.env[acc.env];
    return typeof val === 'string' && val.trim().length > 0;
  });
}

function createSessionToken(user: MarketLabUser): string {
  const secret = getSessionSecret();
  const payload = Buffer.from(JSON.stringify({
    ...user,
    exp: Math.floor(Date.now() / 1000) + 60 * 60 * 24 * 7,
  })).toString('base64url');
  const signature = createHmac('sha256', secret).update(payload).digest('base64url');
  return `${payload}.${signature}`;
}

function verifySessionToken(token: string): MarketLabUser | null {
  try {
    const secret = getSessionSecret();
    const [payload, signature] = token.split('.');
    if (!payload || !signature) return null;
    const expected = createHmac('sha256', secret).update(payload).digest();
    const actual = Buffer.from(signature, 'base64url');
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
    const decoded = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (!decoded.id || !['user', 'admin'].includes(decoded.role) || decoded.exp < Math.floor(Date.now() / 1000)) return null;
    return { id: decoded.id, role: decoded.role };
  } catch {
    return null;
  }
}

function securePasswordMatch(provided: string, expected: string | undefined): boolean {
  if (!expected) return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

function resolveListenPort(): number {
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--port' && argv[i + 1]) {
      const parsed = Number(argv[i + 1]);
      if (Number.isInteger(parsed) && parsed > 0 && parsed < 65536) return parsed;
    } else if (arg.startsWith('--port=')) {
      const parsed = Number(arg.slice('--port='.length));
      if (Number.isInteger(parsed) && parsed > 0 && parsed < 65536) return parsed;
    }
  }
  const envPort = Number(process.env.PORT);
  const nginxPort = Number(process.env.NGINX_PORT);
  const defaultAppPort = Number(process.env.DEFAULT_APP_PORT ?? 3000);
  // In AI Studio / Cloud Run dev containers, PORT=8080 belongs to nginx which proxies to port 3000
  if (
    process.env.NODE_ENV !== 'production' &&
    Number.isInteger(nginxPort) &&
    nginxPort > 0 &&
    envPort === nginxPort
  ) {
    return Number.isInteger(defaultAppPort) && defaultAppPort > 0 ? defaultAppPort : 3000;
  }
  if (Number.isInteger(envPort) && envPort > 0 && envPort < 65536) {
    return envPort;
  }
  return Number.isInteger(defaultAppPort) && defaultAppPort > 0 ? defaultAppPort : 3000;
}

async function startServer() {
  const app = express();
  const httpServer = http.createServer(app);
  const PORT = resolveListenPort();

  // Real-time WebSocket stream attached to the same HTTP server on port 3000
  const wss = new WebSocketServer({
    server: httpServer,
    path: '/ws/market-stream',
    verifyClient: (info, done) => {
      const requestUrl = new URL(info.req.url ?? '/', 'http://localhost');
      const token = requestUrl.searchParams.get('token') ?? '';
      const user = verifySessionToken(token);
      if (!user) return done(false, 401, 'Authentication required');
      (info.req as typeof info.req & { marketLabUser?: MarketLabUser }).marketLabUser = user;
      done(true);
    },
  });
  const clientFocusMap = new Map<WebSocket, string>();
  const clientWatchMap = new Map<WebSocket, string[]>();
  const clientUserMap = new Map<WebSocket, MarketLabUser>();

  const candleCache = new Map<
    string,
    {
      expiresAt: number;
      payload: {
        symbol: string;
        interval: string;
        source: string;
        candles: OhlcBar[];
        meta?: {
          name: string;
          sector: SectorName;
          lotSize: number;
          strikeStep: number;
          yahooSymbol: string;
        };
      };
    }
  >();

  const portfolioCache = new Map<
    string,
    {
      expiresAt: number;
      payload: {
        source: MarketDataSource;
        years: number;
        instruments: Record<string, OhlcBar[]>;
        sectorBenchmarks: Record<string, OhlcBar[]>;
      };
    }
  >();

  const clearAllMarketDataCaches = () => {
    candleCache.clear();
    cachedOverviewMap.clear();
    cachedRrgSectorsMap.clear();
    rrgSectorsInFlightMap.clear();
    cachedRrgConstituents.clear();
    rrgConstituentBarsCache.clear();
    portfolioCache.clear();
  };

  const resolveActiveBrokerForStreaming = (): {
    fyersAuth: FyersAuthCreds | null;
    userRecord: UserBrokerRecord | null;
    fyersUserIds: string[];
  } => {
    const vault = getUserBrokerVault();
    let firstFyers: { fyersAuth: FyersAuthCreds; userRecord: UserBrokerRecord } | null = null;
    const fyersUserIds: string[] = [];
    let fallbackRecord: UserBrokerRecord | null = null;

    for (const user of clientUserMap.values()) {
      const rec = vault.getUserBroker(user.id);
      if (!rec || !rec.accessToken || !rec.clientId) continue;
      if (rec.broker === 'FYERS') {
        if (!fyersUserIds.includes(user.id)) fyersUserIds.push(user.id);
        if (!firstFyers) {
          firstFyers = {
            fyersAuth: { clientId: rec.clientId, accessToken: rec.accessToken },
            userRecord: rec,
          };
        }
      } else if (!fallbackRecord) {
        fallbackRecord = rec;
      }
    }

    if (firstFyers) {
      return {
        fyersAuth: firstFyers.fyersAuth,
        userRecord: firstFyers.userRecord,
        fyersUserIds,
      };
    }

    if (fallbackRecord) {
      return { fyersAuth: null, userRecord: fallbackRecord, fyersUserIds: [] };
    }

    const globalFyers = getFyersSession();
    if (globalFyers) {
      return {
        fyersAuth: { clientId: globalFyers.clientId, accessToken: globalFyers.accessToken },
        userRecord: null,
        fyersUserIds: [],
      };
    }
    return { fyersAuth: null, userRecord: null, fyersUserIds: [] };
  };

  const recordStreamingBrokerError = (userIds: string[], msg: string) => {
    for (const uid of userIds) {
      setBrokerRuntimeStatus(uid, { lastError: msg, lastErrorAt: Date.now() });
    }
  };

  const recordStreamingBrokerSuccess = (
    userIds: string[],
    source: MarketDataSource,
    liveSymbolsCount?: number
  ) => {
    const nowMs = Date.now();
    for (const uid of userIds) {
      clearBrokerRuntimeError(uid);
      setBrokerRuntimeStatus(uid, {
        lastLiveAt: nowMs,
        lastFeedSource: source,
        ...(typeof liveSymbolsCount === 'number' ? { liveSymbolsCount } : {}),
      });
    }
  };

  let upstreamWs: WebSocket | null = null;
  let upstreamReconnectTimer: NodeJS.Timeout | null = null;
  let upstreamIdleCloseTimer: NodeJS.Timeout | null = null;
  let upstreamBackoffMs = 1000;
  let activeQuoteTimer: NodeJS.Timeout | null = null;
  let activeQuoteInFlight = false;
  let rotationCursor = 0;
  let lastStreamTelemetryMs = 0;

  const broadcastMessage = (msg: StreamServerMessage) => {
    if (wss.clients.size === 0) return;
    const raw = JSON.stringify(msg);
    for (const client of wss.clients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(raw);
      }
    }
  };

  const emitTicks = (ticks: LiveQuoteTick[]) => {
    if (ticks.length === 0) return;
    for (const tick of ticks) {
      latestQuotes.set(tick.symbol, tick);
    }
    broadcastMessage({
      type: 'tick:batch',
      serverTimeMs: Date.now(),
      ticks,
    });
  };

  const fyersStream = new FyersRealtimeStreamManager({
    onTick: (tick) => {
      if (wss.clients.size > 0) {
        emitTicks([tick]);
      } else {
        latestQuotes.set(tick.symbol, tick);
      }
      const nowMs = Date.now();
      if (nowMs - lastStreamTelemetryMs > 5000) {
        lastStreamTelemetryMs = nowMs;
        const { fyersUserIds } = resolveActiveBrokerForStreaming();
        if (fyersUserIds.length > 0) {
          recordStreamingBrokerSuccess(fyersUserIds, 'NSE_FYERS_LIVE');
        }
      }
    },
    getExisting: (sym) => latestQuotes.get(sym),
    yahooLookup: (sym) => symbolToYahoo.get(sym) ?? `${sym}.NS`,
    seriesLookup: lookupSymbolSeries,
    onConnect: () => {
      const { fyersUserIds } = resolveActiveBrokerForStreaming();
      if (fyersUserIds.length > 0) {
        recordStreamingBrokerSuccess(fyersUserIds, 'NSE_FYERS_LIVE');
      }
    },
    onError: (msg) => {
      const { fyersUserIds } = resolveActiveBrokerForStreaming();
      if (fyersUserIds.length > 0) {
        recordStreamingBrokerError(fyersUserIds, msg);
      }
    },
  });

  const closeUpstreamStream = () => {
    fyersStream.disconnect();
    if (upstreamReconnectTimer) {
      clearTimeout(upstreamReconnectTimer);
      upstreamReconnectTimer = null;
    }
    if (upstreamWs) {
      try {
        upstreamWs.removeAllListeners();
        upstreamWs.close();
      } catch {
        // Ignore close race
      }
      upstreamWs = null;
    }
  };

  const connectUpstreamYahooStream = () => {
    if (wss.clients.size === 0) return;
    if (
      upstreamWs &&
      (upstreamWs.readyState === WebSocket.OPEN || upstreamWs.readyState === WebSocket.CONNECTING)
    ) {
      return;
    }

    try {
      const ws = new WebSocket('wss://streamer.finance.yahoo.com');
      upstreamWs = ws;

      ws.on('open', () => {
        upstreamBackoffMs = 1000;
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ subscribe: ALL_STREAM_YAHOO_SYMBOLS }));
        }
      });

      ws.on('message', (data) => {
        const rawStr = typeof data === 'string' ? data : data.toString('utf8');
        const decoded = decodeYahooPricingData(rawStr);
        if (!decoded) return;

        const symbol = yahooToSymbol.get(decoded.id);
        if (!symbol) return;

        // When an active broker live tick updated this symbol in the last 3s, don't overwrite with Yahoo
        const existing = latestQuotes.get(symbol);
        if (
          existing &&
          (existing.source === 'FYERS_WS_1S' ||
            existing.source === 'FYERS_REST_QUOTE' ||
            existing.source === 'UPSTOX_REST_QUOTE' ||
            existing.source === 'ANGEL_REST_QUOTE' ||
            existing.source === 'DHAN_REST_QUOTE') &&
          Date.now() - existing.timestampMs < 3500
        ) {
          return;
        }

        const price = decoded.price;
        const prevClose =
          decoded.previousClose && decoded.previousClose > 0
            ? decoded.previousClose
            : existing?.prevClose && existing.prevClose > 0
              ? existing.prevClose
              : decoded.change !== undefined
                ? Number((price - decoded.change).toFixed(2))
                : price;

        const change =
          decoded.change !== undefined
            ? decoded.change
            : Number((price - prevClose).toFixed(2));
        const changePct =
          decoded.changePercent !== undefined
            ? decoded.changePercent
            : prevClose > 0
              ? Number(((change / prevClose) * 100).toFixed(2))
              : 0;

        const tick: LiveQuoteTick = {
          symbol,
          yahooSymbol: decoded.id,
          price,
          prevClose,
          change,
          changePct,
          dayHigh: decoded.dayHigh ?? existing?.dayHigh,
          dayLow: decoded.dayLow ?? existing?.dayLow,
          dayVolume: decoded.dayVolume ?? existing?.dayVolume,
          timestampMs: Date.now(),
          source: 'YAHOO_WS_STREAM',
        };

        emitTicks([tick]);
      });

      const scheduleReconnect = () => {
        if (upstreamWs === ws) {
          upstreamWs = null;
        }
        if (wss.clients.size === 0) return;
        if (upstreamReconnectTimer) return;
        const delay = upstreamBackoffMs;
        upstreamBackoffMs = Math.min(15_000, upstreamBackoffMs * 2);
        upstreamReconnectTimer = setTimeout(() => {
          upstreamReconnectTimer = null;
          connectUpstreamYahooStream();
        }, delay);
      };

      ws.on('close', scheduleReconnect);
      ws.on('error', scheduleReconnect);
    } catch {
      upstreamWs = null;
    }
  };

  const runActiveRealQuoteCycle = async () => {
    if (activeQuoteInFlight || wss.clients.size === 0) return;
    activeQuoteInFlight = true;
    try {
      const targetSymbols = new Set<string>(['NIFTY', 'BANKNIFTY', 'INDIAVIX']);
      for (const focus of clientFocusMap.values()) {
        if (focus) targetSymbols.add(focus);
      }
      const watchedSymbols: string[] = [];
      const watchedSeen = new Set<string>();
      for (const list of clientWatchMap.values()) {
        for (const sym of list) {
          if (!watchedSeen.has(sym)) {
            watchedSeen.add(sym);
            watchedSymbols.push(sym);
          }
        }
      }

      const allCoreAndFocus = Array.from(
        new Set([...Array.from(targetSymbols), ...FO_ROTATION_SYMBOLS, ...watchedSymbols])
      ).slice(0, 180);
      const { fyersAuth, userRecord, fyersUserIds } = resolveActiveBrokerForStreaming();

      // If any connected user has Fyers API v3 saved (or server Fyers session is active), use 1s DataSocket + chunked batch quotes across ALL symbols
      if (fyersAuth) {
        fyersStream.ensureConnected(allCoreAndFocus, fyersAuth);
        fyersStream.syncWatchedSymbols(
          [...Array.from(targetSymbols), ...FO_ROTATION_SYMBOLS],
          watchedSymbols
        );

        const nowMs = Date.now();
        const staleSymbols = allCoreAndFocus.filter((sym) => {
          const existing = latestQuotes.get(sym);
          const staleWindow = watchedSeen.has(sym) ? 950 : 2500;
          return (
            !existing ||
            existing.source === 'SNAPSHOT' ||
            existing.source !== 'FYERS_WS_1S' ||
            nowMs - existing.timestampMs > staleWindow
          );
        });

        if (!fyersStream.isConnected() || staleSymbols.length > 0) {
          const batchList = staleSymbols.length > 0 ? staleSymbols : allCoreAndFocus;
          const fyersTicks = await fetchFyersQuotesBatch(
            batchList,
            (sym) => symbolToYahoo.get(sym) ?? `${sym}.NS`,
            fyersAuth,
            {
              seriesLookup: lookupSymbolSeries,
              onError: (msg) => recordStreamingBrokerError(fyersUserIds, msg),
            }
          );
          if (fyersTicks.length > 0) {
            recordStreamingBrokerSuccess(fyersUserIds, 'NSE_FYERS_LIVE', fyersTicks.length);
            if (wss.clients.size > 0) emitTicks(fyersTicks);
            return;
          }
        } else {
          return;
        }
      } else if (userRecord && userRecord.accessToken) {
        const brokerTicks = await fetchUserBrokerQuotesBatch(
          userRecord,
          allCoreAndFocus,
          (sym) => symbolToYahoo.get(sym) ?? `${sym}.NS`,
          {
            seriesLookup: lookupSymbolSeries,
            isinLookup: lookupSymbolIsin,
            onError: (msg) =>
              setBrokerRuntimeStatus(userRecord.userId, {
                lastError: msg,
                lastErrorAt: Date.now(),
              }),
          }
        );
        if (brokerTicks.length > 0) {
          clearBrokerRuntimeError(userRecord.userId);
          setBrokerRuntimeStatus(userRecord.userId, {
            lastLiveAt: Date.now(),
            lastFeedSource: getFeedSourceForBroker(userRecord.broker),
            liveSymbolsCount: brokerTicks.length,
          });
          if (wss.clients.size > 0) emitTicks(brokerTicks);
          return;
        }
      }

      // Rotate additional F&O + watched All-NSE stocks each cycle on free fallback
      for (let i = 0; i < 4; i++) {
        const sym = FO_ROTATION_SYMBOLS[rotationCursor % FO_ROTATION_SYMBOLS.length];
        if (sym) targetSymbols.add(sym);
        if (watchedSymbols.length > 0) {
          const wSym = watchedSymbols[rotationCursor % watchedSymbols.length];
          if (wSym) {
            targetSymbols.add(wSym);
            if (!symbolToYahoo.has(wSym)) symbolToYahoo.set(wSym, `${wSym}.NS`);
          }
        }
        rotationCursor = (rotationCursor + 1) % Math.max(1, FO_ROTATION_SYMBOLS.length);
      }

      const settled = await Promise.allSettled(
        Array.from(targetSymbols).map(async (sym) => {
          const ySym = symbolToYahoo.get(sym);
          if (!ySym) return null;
          return fetchYahooLiveQuote(sym, ySym);
        })
      );

      const ticks: LiveQuoteTick[] = [];
      for (const res of settled) {
        if (res.status === 'fulfilled' && res.value) {
          ticks.push(res.value);
        }
      }

      if (ticks.length > 0 && wss.clients.size > 0) {
        emitTicks(ticks);
      }
    } finally {
      activeQuoteInFlight = false;
    }
  };

  const ensureStreamingActive = () => {
    if (upstreamIdleCloseTimer) {
      clearTimeout(upstreamIdleCloseTimer);
      upstreamIdleCloseTimer = null;
    }
    const { fyersAuth } = resolveActiveBrokerForStreaming();
    if (fyersAuth) {
      fyersStream.ensureConnected(
        [
          'NIFTY',
          'BANKNIFTY',
          'INDIAVIX',
          ...Array.from(clientFocusMap.values()),
          ...FO_ROTATION_SYMBOLS,
        ],
        fyersAuth
      );
    } else {
      fyersStream.disconnect();
    }
    connectUpstreamYahooStream();
    if (!activeQuoteTimer) {
      void runActiveRealQuoteCycle();
      activeQuoteTimer = setInterval(() => {
        void runActiveRealQuoteCycle();
      }, 1000);
    }
  };

  const stopStreamingIfIdle = () => {
    if (wss.clients.size > 0) return;
    if (activeQuoteTimer) {
      clearInterval(activeQuoteTimer);
      activeQuoteTimer = null;
    }
    if (!upstreamIdleCloseTimer) {
      upstreamIdleCloseTimer = setTimeout(() => {
        upstreamIdleCloseTimer = null;
        if (wss.clients.size === 0) {
          closeUpstreamStream();
        }
      }, 20_000);
    }
  };

  wss.on('connection', (client, req) => {
    const wsUser = (req as typeof req & { marketLabUser?: MarketLabUser }).marketLabUser;
    if (wsUser) {
      clientUserMap.set(client, wsUser);
    }
    clientFocusMap.set(client, 'NIFTY');
    ensureStreamingActive();

    const sendSnapshot = () => {
      if (client.readyState !== WebSocket.OPEN) return;
      const quotesObj: Record<string, LiveQuoteTick> = {};
      for (const [sym, tick] of latestQuotes.entries()) {
        quotesObj[sym] = tick;
      }
      const snapshot: StreamServerMessage = {
        type: 'stream:snapshot',
        serverTimeMs: Date.now(),
        quotes: quotesObj,
      };
      client.send(JSON.stringify(snapshot));
    };

    if (latestQuotes.size === 0) {
      void buildMarketOverview(false, wsUser?.id)
        .then((overview) => {
          seedQuotesFromOverview(overview);
          sendSnapshot();
        })
        .catch(() => {
          sendSnapshot();
        });
    } else {
      sendSnapshot();
    }

    client.on('message', (raw) => {
      try {
        const parsed = JSON.parse(String(raw)) as Partial<StreamClientMessage>;
        if (
          parsed.type === 'stream:subscribe' &&
          typeof parsed.focusSymbol === 'string'
        ) {
          const sym = parsed.focusSymbol.toUpperCase().trim();
          const rawWatch = Array.isArray(parsed.watchSymbols) ? parsed.watchSymbols : [];
          const cleanWatch = Array.from(
            new Set(
              rawWatch
                .filter((s): s is string => typeof s === 'string')
                .map((s) => s.toUpperCase().trim())
                .filter((s) => isValidNseSymbolFormat(s))
            )
          ).slice(0, 50);
          if (Array.isArray(parsed.watchSymbols)) {
            clientWatchMap.set(client, cleanWatch);
          }

          void resolveAnyNseInstrument(sym).then(async (resolved) => {
            if (!resolved) return;
            clientFocusMap.set(client, resolved.symbol);
            if (!symbolToYahoo.has(resolved.symbol)) {
              symbolToYahoo.set(resolved.symbol, resolved.yahooSymbol);
              yahooToSymbol.set(resolved.yahooSymbol, resolved.symbol);
              if (upstreamWs && upstreamWs.readyState === WebSocket.OPEN) {
                upstreamWs.send(JSON.stringify({ subscribe: [resolved.yahooSymbol] }));
              }
            }
            const clientUser = clientUserMap.get(client);
            const ctx = resolveActiveBrokerContext(clientUser?.id);
            const batchForSubscribe = Array.from(new Set([resolved.symbol, ...cleanWatch]));
            if (ctx.userRecord || ctx.fyersFallback) {
              if (
                (ctx.userRecord?.broker === 'FYERS' && ctx.userRecord.accessToken) ||
                ctx.fyersFallback
              ) {
                fyersStream.syncWatchedSymbols(
                  [resolved.symbol, ...FO_ROTATION_SYMBOLS],
                  cleanWatch
                );
              }
              const ticks = await fetchBrokerQuotesForSymbols(
                ctx,
                batchForSubscribe,
                (s) => symbolToYahoo.get(s) ?? `${s}.NS`
              );
              if (ticks.length > 0) {
                if (wss.clients.size > 0) emitTicks(ticks);
                return;
              }
            }
            const yahooTick = await fetchYahooLiveQuote(resolved.symbol, resolved.yahooSymbol);
            if (yahooTick && wss.clients.size > 0) emitTicks([yahooTick]);
          });
        }
      } catch {
        // Ignore malformed client frames
      }
    });

    const handleDisconnect = () => {
      clientFocusMap.delete(client);
      clientWatchMap.delete(client);
      clientUserMap.delete(client);
      stopStreamingIfIdle();
    };

    client.on('close', handleDisconnect);
    client.on('error', handleDisconnect);
  });

  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use(cookieParser());

  const normalizeOrigin = (value: string): string =>
    value.trim().replace(/\/+$/, '').toLowerCase();

  // Allow the GitHub Pages frontend, Capacitor native apps, and local dev to call this API.
  const allowedOrigins = new Set(
    (
      process.env.CORS_ORIGINS ??
      'https://roystonfernz21.github.io,http://localhost:5173,http://localhost:3000,capacitor://localhost,https://localhost,http://localhost'
    )
      .split(',')
      .map(normalizeOrigin)
      .filter(Boolean)
  );
  allowedOrigins.add(normalizeOrigin('https://roystonfernz21.github.io'));
  allowedOrigins.add(normalizeOrigin(getExpectedAppOrigin()));

  const isAllowedOrigin = (origin: string | undefined): boolean => {
    if (!origin) return true;
    return allowedOrigins.has(normalizeOrigin(origin));
  };

  const getRequestPublicOrigin = (req: express.Request): string | undefined => {
    const rawHost =
      (typeof req.headers['x-forwarded-host'] === 'string' && req.headers['x-forwarded-host']) ||
      req.get('host') ||
      '';
    const host = rawHost.split(',')[0].trim();
    if (!host || !/^[a-z0-9.-]+(:\d{1,5})?$/i.test(host)) return undefined;
    const rawProto =
      (typeof req.headers['x-forwarded-proto'] === 'string' && req.headers['x-forwarded-proto']) ||
      req.protocol ||
      'https';
    const proto = rawProto.split(',')[0].trim().toLowerCase() === 'http' ? 'http' : 'https';
    return `${proto}://${host}`;
  };

  app.use((req, res, next) => {
    const origin = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';
    if (origin && isAllowedOrigin(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,DELETE,OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type,Authorization');
    }

    if (req.method === 'OPTIONS') {
      if (origin && !isAllowedOrigin(origin)) {
        return res.sendStatus(403);
      }
      return res.sendStatus(204);
    }

    return next();
  });

  app.use(express.json({ limit: '256kb' }));

  const getCookieOptions = (isHttps: boolean) => ({
    httpOnly: true,
    secure: isHttps,
    sameSite: (isHttps ? 'none' : 'lax') as 'none' | 'lax',
    path: '/auth/callback',
  });

  // First-party popup launch endpoint so browsers set OAuth state cookie first-party on API origin
  app.get('/auth/start', (req, res) => {
    const token = typeof req.query['token'] === 'string' ? req.query['token'] : undefined;
    const launch = consumeFyersOAuthLaunch(token);
    const reqOrigin = getRequestPublicOrigin(req);
    const fallbackTarget = getExpectedAppOrigin(reqOrigin);

    if (!launch) {
      res
        .status(400)
        .type('html')
        .send(
          renderFyersCallbackHtml(
            false,
            fallbackTarget,
            'Broker OAuth launch link expired. Please click Login again.'
          )
        );
      return;
    }

    const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https';
    res.cookie(FYERS_STATE_COOKIE_NAME, launch.nonce, {
      httpOnly: true,
      secure: Boolean(isHttps),
      sameSite: 'lax',
      path: '/auth/callback',
      maxAge: 10 * 60 * 1000,
    });
    res.redirect(302, launch.authorizeUrl);
  });

  // Multi-Broker OAuth 2.0 callback handler (Fyers API v3 & Upstox API, with and without trailing slash)
  app.get(['/auth/callback', '/auth/callback/'], async (req, res) => {
    const authCode =
      (typeof req.query['auth_code'] === 'string' && req.query['auth_code'].trim()) ||
      (typeof req.query['code'] === 'string' && req.query['code'].trim()) ||
      undefined;
    const state = typeof req.query['state'] === 'string' ? req.query['state'] : undefined;
    const errorParam =
      (typeof req.query['error'] === 'string' && req.query['error']) ||
      (req.query['s'] === 'error' && typeof req.query['message'] === 'string'
        ? req.query['message']
        : undefined);
    const cookieNonce = req.cookies?.[FYERS_STATE_COOKIE_NAME] as string | undefined;
    const isHttps = Boolean(req.secure || req.headers['x-forwarded-proto'] === 'https');

    res.clearCookie(FYERS_STATE_COOKIE_NAME, getCookieOptions(isHttps));
    res.clearCookie(FYERS_STATE_COOKIE_NAME, {
      httpOnly: true,
      secure: isHttps,
      sameSite: 'lax',
      path: '/auth/callback',
    });

    const stateCheck = consumeFyersOAuthState(state, cookieNonce);
    const targetOrigin = stateCheck.openerOrigin || getExpectedAppOrigin(getRequestPublicOrigin(req));
    const provider: OAuthBrokerProvider = stateCheck.broker ?? 'FYERS';

    if (errorParam || !authCode || !stateCheck.valid) {
      res
        .status(400)
        .type('html')
        .send(
          renderFyersCallbackHtml(
            false,
            targetOrigin,
            errorParam || 'Invalid or expired broker OAuth state. Please try connecting again.',
            provider
          )
        );
      return;
    }

    try {
      const vault = getUserBrokerVault();
      if (provider === 'UPSTOX') {
        if (!stateCheck.clientId || !stateCheck.secretKey || !stateCheck.redirectUri) {
          throw new Error('Upstox API Key and Secret Key are required to complete OAuth.');
        }
        const exchanged = await exchangeUpstoxAuthCode({
          code: authCode,
          clientId: stateCheck.clientId,
          secretKey: stateCheck.secretKey,
          redirectUri: stateCheck.redirectUri,
        });
        if (stateCheck.userId) {
          vault.upsertUserBroker(stateCheck.userId, {
            broker: 'UPSTOX',
            clientId: stateCheck.clientId,
            secretKey: stateCheck.secretKey,
            accessToken: exchanged.accessToken,
            profileName: exchanged.profileName,
            fyId: exchanged.fyId,
            autoConnect: true,
          });
        }
      } else {
        const overrideCreds =
          stateCheck.clientId && stateCheck.secretKey
            ? { clientId: stateCheck.clientId, secretKey: stateCheck.secretKey }
            : undefined;
        const session = await exchangeFyersAuthCode(
          authCode,
          overrideCreds,
          !stateCheck.userId
        );
        if (stateCheck.userId) {
          vault.upsertUserBroker(stateCheck.userId, {
            broker: 'FYERS',
            clientId: session.clientId,
            secretKey: stateCheck.secretKey,
            accessToken: session.accessToken,
            profileName: session.profileName,
            fyId: session.fyId,
            autoConnect: true,
          });
        }
      }

      if (stateCheck.userId) {
        resetBrokerRuntimeStatus(stateCheck.userId);
        setBrokerRuntimeStatus(stateCheck.userId, {
          lastLiveAt: Date.now(),
          lastFeedSource: getFeedSourceForBroker(provider),
        });
      }
      clearAllMarketDataCaches();
      fyersStream.disconnect();
      if (wss.clients.size > 0) {
        ensureStreamingActive();
      }
      res.status(200).type('html').send(renderFyersCallbackHtml(true, targetOrigin, undefined, provider));
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Broker token exchange failed.';
      // Never return 502/503/504 from /auth/callback (Nginx intercepts those with warmup.html)
      res.status(500).type('html').send(renderFyersCallbackHtml(false, targetOrigin, msg, provider));
    }
  });

  app.get('/api/auth/status', (_req, res) => {
    const configuredViaEnv = hasEnvPasswordsConfigured();
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      needsSetup: !configuredViaEnv && !firstRunSetupLocked,
      configuredViaEnv,
      accounts: MARKETLAB_ACCOUNTS.map((a) => ({ id: a.id, role: a.role })),
    });
  });

  app.post('/api/auth/setup', (req, res) => {
    if (hasEnvPasswordsConfigured() || firstRunSetupLocked) {
      res.status(409).json({ error: 'Workspace credentials are already configured.' });
      return;
    }
    const adminPassword = typeof req.body?.adminPassword === 'string' ? req.body.adminPassword : '';
    const user1Password = typeof req.body?.user1Password === 'string' ? req.body.user1Password : '';
    const user2Password = typeof req.body?.user2Password === 'string' ? req.body.user2Password : '';

    if (adminPassword.length < 6) {
      res.status(400).json({ error: 'Admin password must be at least 6 characters.' });
      return;
    }
    if (user1Password && user1Password.length < 6) {
      res.status(400).json({ error: 'User 1 password must be at least 6 characters if provided.' });
      return;
    }
    if (user2Password && user2Password.length < 6) {
      res.status(400).json({ error: 'User 2 password must be at least 6 characters if provided.' });
      return;
    }

    claimedPasswordHashes.set('Admin', hashPasswordScrypt(adminPassword));
    if (user1Password) {
      claimedPasswordHashes.set('Lenofs56@gmail.com', hashPasswordScrypt(user1Password));
    }
    if (user2Password) {
      claimedPasswordHashes.set('Roystonfernandes21@gmail.com', hashPasswordScrypt(user2Password));
    }
    firstRunSetupLocked = true;

    const user: MarketLabUser = { id: 'Admin', role: 'admin' };
    res.setHeader('Cache-Control', 'no-store');
    res.json({ token: createSessionToken(user), user });
  });

  app.post('/api/auth/login', (req, res) => {
    const id = typeof req.body?.id === 'string' ? req.body.id.trim() : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const account = MARKETLAB_ACCOUNTS.find((entry) => entry.id.toLowerCase() === id.toLowerCase());
    if (!account) {
      res.status(401).json({ error: 'Invalid ID or password.' });
      return;
    }

    const envExpected = process.env[account.env];
    const matched =
      envExpected && envExpected.trim().length > 0
        ? securePasswordMatch(password, envExpected)
        : verifyClaimedPassword(password, claimedPasswordHashes.get(account.id));

    if (!matched) {
      res.status(401).json({ error: 'Invalid ID or password.' });
      return;
    }

    const user: MarketLabUser = { id: account.id, role: account.role };
    res.setHeader('Cache-Control', 'no-store');
    res.json({ token: createSessionToken(user), user });
  });

  app.use('/api', (req, res, next) => {
    if (
      req.path === '/auth/login' ||
      req.path === '/auth/status' ||
      req.path === '/auth/setup'
    ) {
      return next();
    }
    const header = req.headers.authorization ?? '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : '';
    const user = verifySessionToken(token);
    if (!user) {
      res.status(401).json({ error: 'Authentication required. Please sign in again.' });
      return;
    }
    (req as typeof req & { marketLabUser?: MarketLabUser }).marketLabUser = user;
    next();
  });

  app.get('/api/auth/me', (req, res) => {
    const user = (req as typeof req & { marketLabUser?: MarketLabUser }).marketLabUser;
    res.json({ user });
  });

  app.get('/health', (_req, res) => {
    res.json({ status: 'ok', service: 'MarketLab API' });
  });

  const buildUserBrokerConfigResponse = (user: MarketLabUser, publicOrigin?: string) => {
    const vault = getUserBrokerVault();
    const record = vault.getUserBroker(user.id);
    const summary = toPublicBrokerSummary(record);
    const globalFyers = getFyersSession();
    const serverCreds = getFyersCredentials();

    const userConnected = Boolean(record?.accessToken);
    const usingServerFallback = !record && Boolean(globalFyers);
    const connected = userConnected || usingServerFallback;

    let feedMode:
      | 'FYERS_1S'
      | 'UPSTOX_LIVE'
      | 'ANGEL_ONE_LIVE'
      | 'DHAN_LIVE'
      | 'YAHOO_FALLBACK' = 'YAHOO_FALLBACK';
    if (record?.accessToken) {
      if (record.broker === 'FYERS') feedMode = 'FYERS_1S';
      else if (record.broker === 'UPSTOX') feedMode = 'UPSTOX_LIVE';
      else if (record.broker === 'ANGEL_ONE') feedMode = 'ANGEL_ONE_LIVE';
      else if (record.broker === 'DHAN') feedMode = 'DHAN_LIVE';
    } else if (usingServerFallback) {
      feedMode = 'FYERS_1S';
    }

    const runtime = getBrokerRuntimeStatus(user.id);
    return {
      ...summary,
      userId: user.id,
      connected,
      usingServerFallback,
      streamActive: feedMode === 'FYERS_1S' && fyersStream.isConnected(),
      subscribedCount: fyersStream.getSubscribedCount(),
      lastTickAt: fyersStream.getLastTickAt(),
      feedMode,
      lastBrokerError: runtime.lastError,
      lastBrokerErrorAt: runtime.lastErrorAt,
      lastLiveQuoteAt: runtime.lastLiveAt ?? fyersStream.getLastTickAt(),
      activeFeedSource:
        runtime.lastFeedSource ??
        (connected ? getFeedSourceForBroker(record?.broker ?? 'FYERS') : 'NSE_YAHOO_LIVE'),
      redirectUri: getFyersRedirectUri(publicOrigin),
      serverFyersFallbackAvailable: Boolean(serverCreds),
      serverFyersClientIdHint: serverCreds
        ? `${serverCreds.clientId.slice(0, 4)}…${serverCreds.clientId.slice(-4)}`
        : undefined,
      profileName: summary.profileName ?? (usingServerFallback ? globalFyers?.profileName : undefined),
      fyId: summary.fyId ?? (usingServerFallback ? globalFyers?.fyId : undefined),
    };
  };

  // Per-User Multi-Broker Vault Endpoints (Fyers API v3, Upstox API, Angel One SmartAPI, DhanHQ v2)
  app.get('/api/broker/config', (req, res) => {
    const user = (req as typeof req & { marketLabUser?: MarketLabUser }).marketLabUser!;
    res.setHeader('Cache-Control', 'no-store');
    res.json(buildUserBrokerConfigResponse(user, getRequestPublicOrigin(req)));
  });

  app.post('/api/broker/config', async (req, res) => {
    const reqOrigin = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';
    if (reqOrigin && !isAllowedOrigin(reqOrigin)) {
      res.status(403).json({ error: 'Forbidden origin' });
      return;
    }

    const user = (req as typeof req & { marketLabUser?: MarketLabUser }).marketLabUser!;
    const body = (req.body ?? {}) as Record<string, unknown>;
    const broker = body.broker;
    const clientId = typeof body.clientId === 'string' ? body.clientId.trim() : '';
    const secretKey = typeof body.secretKey === 'string' ? body.secretKey.trim() : undefined;
    const clientCode = typeof body.clientCode === 'string' ? body.clientCode.trim() : undefined;
    const accessToken = typeof body.accessToken === 'string' ? body.accessToken.trim() : undefined;
    const autoConnect = typeof body.autoConnect === 'boolean' ? body.autoConnect : true;
    const verifyToken = body.verifyToken !== false;

    if (!isSupportedBroker(broker)) {
      res.status(400).json({ error: 'Unsupported broker selected.' });
      return;
    }
    if (!clientId || clientId.length < 3 || clientId.length > 120) {
      res.status(400).json({ error: 'Please enter a valid Broker App ID / Client ID.' });
      return;
    }
    if (secretKey && secretKey.length > 256) {
      res.status(400).json({ error: 'Secret key is too long.' });
      return;
    }
    if (accessToken && accessToken.length > 4096) {
      res.status(400).json({ error: 'Access token is too long.' });
      return;
    }

    const vault = getUserBrokerVault();
    const saved = vault.upsertUserBroker(user.id, {
      broker,
      clientId,
      secretKey,
      clientCode,
      accessToken,
      autoConnect,
    });

    let verification: { verified: boolean; note?: string } = {
      verified: false,
      note: 'Broker details encrypted and saved to your account.',
    };

    resetBrokerRuntimeStatus(user.id);
    if (saved.accessToken && verifyToken) {
      const check = await verifyBrokerAccessToken({
        broker: saved.broker,
        clientId: saved.clientId,
        clientCode: saved.clientCode,
        accessToken: saved.accessToken,
      });
      verification = { verified: check.verified, note: check.note };
      if (check.verified) {
        clearBrokerRuntimeError(user.id);
        setBrokerRuntimeStatus(user.id, {
          lastLiveAt: Date.now(),
          lastFeedSource: getFeedSourceForBroker(saved.broker),
        });
      } else if (check.note && !/unreachable|network/i.test(check.note)) {
        setBrokerRuntimeStatus(user.id, {
          lastError: check.note,
          lastErrorAt: Date.now(),
        });
      }
      if (check.profileName || check.fyId) {
        vault.updateUserToken(user.id, {
          accessToken: saved.accessToken,
          profileName: check.profileName,
          fyId: check.fyId,
        });
      }
    }

    clearAllMarketDataCaches();
    fyersStream.disconnect();
    if (wss.clients.size > 0) {
      ensureStreamingActive();
    }

    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ok: true,
      config: buildUserBrokerConfigResponse(user, getRequestPublicOrigin(req)),
      verification,
    });
  });

  app.get('/api/broker/oauth/url', (req, res) => {
    const user = (req as typeof req & { marketLabUser?: MarketLabUser }).marketLabUser!;
    const vault = getUserBrokerVault();
    const userRecord = vault.getUserBroker(user.id);
    const requestedBroker =
      typeof req.query.broker === 'string' ? req.query.broker.toUpperCase().trim() : undefined;

    const provider: OAuthBrokerProvider =
      requestedBroker === 'UPSTOX' || (!requestedBroker && userRecord?.broker === 'UPSTOX')
        ? 'UPSTOX'
        : 'FYERS';

    let clientId = '';
    let secretKey = '';
    if (userRecord && userRecord.broker === provider && userRecord.clientId && userRecord.secretKey) {
      clientId = userRecord.clientId;
      secretKey = userRecord.secretKey;
    } else if (provider === 'FYERS') {
      const serverCreds = getFyersCredentials();
      if (serverCreds) {
        clientId = serverCreds.clientId;
        secretKey = serverCreds.secretKey;
      }
    }

    const publicOrigin = getRequestPublicOrigin(req);
    const redirectUri = getFyersRedirectUri(publicOrigin);
    if (!clientId || !secretKey) {
      res.status(400).json({
        error:
          provider === 'UPSTOX'
            ? 'Save your Upstox API Key and API Secret first, then click Login with Upstox.'
            : 'Save your Fyers App ID and Secret Key first (they will stay saved for your account), then click Login with Fyers.',
        redirectUri,
      });
      return;
    }

    const reqOrigin = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';
    const openerOrigin =
      reqOrigin && isAllowedOrigin(reqOrigin) ? reqOrigin : getExpectedAppOrigin(publicOrigin);
    const { state, nonce } = createFyersOAuthState({
      openerOrigin,
      redirectUri,
      userId: user.id,
      broker: provider,
      clientId,
      secretKey,
    });
    const authorizeUrl =
      provider === 'UPSTOX'
        ? buildUpstoxAuthorizeUrl({ clientId, redirectUri, state })
        : buildFyersAuthorizeUrl({ clientId, redirectUri, state });
    const launchToken = createFyersOAuthLaunch({
      authorizeUrl,
      nonce,
      openerOrigin,
      provider,
    });
    const publicBase = publicOrigin ?? getExpectedAppOrigin(publicOrigin);
    const launchUrl = `${publicBase.replace(/\/+$/, '')}/auth/start?token=${encodeURIComponent(launchToken)}`;

    const isHttps = Boolean(req.secure || req.headers['x-forwarded-proto'] === 'https');
    res.cookie(FYERS_STATE_COOKIE_NAME, nonce, {
      ...getCookieOptions(isHttps),
      maxAge: 10 * 60 * 1000,
    });
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      broker: provider,
      url: authorizeUrl,
      launchUrl,
      redirectUri,
    });
  });

  app.post('/api/broker/disconnect', (req, res) => {
    const reqOrigin = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';
    if (reqOrigin && !isAllowedOrigin(reqOrigin)) {
      res.status(403).json({ error: 'Forbidden origin' });
      return;
    }
    const user = (req as typeof req & { marketLabUser?: MarketLabUser }).marketLabUser!;
    const vault = getUserBrokerVault();
    if (vault.getUserBroker(user.id)) {
      vault.clearUserToken(user.id);
    } else {
      clearFyersSession();
    }
    resetBrokerRuntimeStatus(user.id);
    clearAllMarketDataCaches();
    fyersStream.disconnect();
    if (wss.clients.size > 0) {
      ensureStreamingActive();
    }
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true, config: buildUserBrokerConfigResponse(user, getRequestPublicOrigin(req)) });
  });

  const handleRemoveUserBroker = (req: express.Request, res: express.Response) => {
    const reqOrigin = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';
    if (reqOrigin && !isAllowedOrigin(reqOrigin)) {
      res.status(403).json({ error: 'Forbidden origin' });
      return;
    }
    const user = (req as typeof req & { marketLabUser?: MarketLabUser }).marketLabUser!;
    getUserBrokerVault().deleteUserBroker(user.id);
    resetBrokerRuntimeStatus(user.id);
    clearAllMarketDataCaches();
    fyersStream.disconnect();
    if (wss.clients.size > 0) {
      ensureStreamingActive();
    }
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true, config: buildUserBrokerConfigResponse(user, getRequestPublicOrigin(req)) });
  };

  app.delete('/api/broker/config', handleRemoveUserBroker);
  app.post('/api/broker/remove', handleRemoveUserBroker);

  // Legacy Fyers API v3 endpoints (backed by per-user vault + server fallback)
  app.get('/api/fyers/status', (req, res) => {
    const user = (req as typeof req & { marketLabUser?: MarketLabUser }).marketLabUser!;
    const cfg = buildUserBrokerConfigResponse(user, getRequestPublicOrigin(req));
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      configured: cfg.configured || cfg.serverFyersFallbackAvailable,
      connected: cfg.connected,
      streamActive: cfg.streamActive,
      subscribedCount: cfg.subscribedCount,
      profileName: cfg.profileName,
      fyId: cfg.fyId,
      clientIdHint: cfg.clientIdMasked || cfg.serverFyersClientIdHint,
      redirectUri: cfg.redirectUri,
      lastTickAt: cfg.lastTickAt,
      feedMode: cfg.feedMode === 'FYERS_1S' ? 'FYERS_1S' : 'YAHOO_FALLBACK',
    });
  });

  app.get('/api/fyers/auth/url', (req, res) => {
    const user = (req as typeof req & { marketLabUser?: MarketLabUser }).marketLabUser!;
    const userRecord = getUserBrokerVault().getUserBroker(user.id);
    const serverCreds = getFyersCredentials();
    const creds =
      userRecord?.broker === 'FYERS' && userRecord.clientId && userRecord.secretKey
        ? { clientId: userRecord.clientId, secretKey: userRecord.secretKey }
        : serverCreds;

    const publicOrigin = getRequestPublicOrigin(req);
    const redirectUri = getFyersRedirectUri(publicOrigin);
    if (!creds) {
      res.status(400).json({
        error: 'Save your Fyers App ID and Secret Key in Broker Setup first.',
        redirectUri,
      });
      return;
    }

    const reqOrigin = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';
    const openerOrigin =
      reqOrigin && isAllowedOrigin(reqOrigin) ? reqOrigin : getExpectedAppOrigin(publicOrigin);
    const { state, nonce } = createFyersOAuthState({
      openerOrigin,
      redirectUri,
      userId: user.id,
      broker: 'FYERS',
      clientId: creds.clientId,
      secretKey: creds.secretKey,
    });
    const authorizeUrl = buildFyersAuthorizeUrl({
      clientId: creds.clientId,
      redirectUri,
      state,
    });
    const launchToken = createFyersOAuthLaunch({
      authorizeUrl,
      nonce,
      openerOrigin,
      provider: 'FYERS',
    });
    const publicBase = publicOrigin ?? getExpectedAppOrigin(publicOrigin);
    const launchUrl = `${publicBase.replace(/\/+$/, '')}/auth/start?token=${encodeURIComponent(launchToken)}`;

    const isHttps = Boolean(req.secure || req.headers['x-forwarded-proto'] === 'https');
    res.cookie(FYERS_STATE_COOKIE_NAME, nonce, {
      ...getCookieOptions(isHttps),
      maxAge: 10 * 60 * 1000,
    });
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      url: authorizeUrl,
      launchUrl,
      redirectUri,
    });
  });

  app.post('/api/fyers/disconnect', (req, res) => {
    const reqOrigin = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';
    if (reqOrigin && !isAllowedOrigin(reqOrigin)) {
      res.status(403).json({ error: 'Forbidden origin' });
      return;
    }
    const user = (req as typeof req & { marketLabUser?: MarketLabUser }).marketLabUser!;
    const vault = getUserBrokerVault();
    if (vault.getUserBroker(user.id)) {
      vault.clearUserToken(user.id);
    } else {
      clearFyersSession();
    }
    resetBrokerRuntimeStatus(user.id);
    fyersStream.disconnect();
    clearAllMarketDataCaches();
    if (wss.clients.size > 0) {
      ensureStreamingActive();
    }
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true });
  });

  // Live NSE Market Overview (51 F&O instruments + sectoral indices)
  app.get('/api/market/overview', async (req, res) => {
    try {
      const reqUser = (req as typeof req & { marketLabUser?: MarketLabUser }).marketLabUser;
      const force = req.query.refresh === '1';
      const data = await buildMarketOverview(force, reqUser?.id);
      seedQuotesFromOverview(data);
      res.setHeader('Cache-Control', 'no-store');
      res.json(data);
    } catch {
      res.status(500).json({ error: 'Unable to load NSE market snapshot.' });
    }
  });

  // Live Full NSE Universe (3,487+ Listed Equities, ETFs & Official Latest Bhavcopy + Active Broker Live Quotes Overlay)
  app.get('/api/market/nse-universe', async (req, res) => {
    try {
      const reqUser = (req as typeof req & { marketLabUser?: MarketLabUser }).marketLabUser;
      const force = req.query.refresh === '1';
      const base = await fetchNseFullUniverse(force);
      const ctx = resolveActiveBrokerContext(reqUser?.id);
      const activeBroker = ctx.userRecord?.broker ?? (ctx.fyersFallback ? 'FYERS' : undefined);

      const overlayQuotes = new Map<string, LiveQuoteTick>();
      for (const [sym, tick] of latestQuotes.entries()) {
        if (tick.price > 0) overlayQuotes.set(sym, tick);
      }

      if (ctx.userRecord || ctx.fyersFallback) {
        const topLiquidSymbols = base.securities
          .filter((s) => s.securityType !== 'INDEX')
          .slice(0, 150)
          .map((s) => s.symbol);
        const foEquitySymbols = NSE_FO_UNIVERSE.filter((m) => m.sector !== 'Index').map((m) => m.symbol);
        const quoteTargets = Array.from(new Set([...foEquitySymbols, ...topLiquidSymbols])).slice(0, 150);

        const brokerQuotes = await fetchBrokerQuotesForSymbols(
          ctx,
          quoteTargets,
          (sym) => getInstrumentMeta(sym)?.yahooSymbol ?? `${sym}.NS`
        );
        for (const q of brokerQuotes) {
          overlayQuotes.set(q.symbol, q);
          latestQuotes.set(q.symbol, q);
        }
      }

      let advances = 0;
      let declines = 0;
      let unchanged = 0;
      let pricedCount = 0;
      let liveQuoteCount = 0;
      const securities = base.securities.map((sec) => {
        const q = overlayQuotes.get(sec.symbol);
        if (q && q.price > 0 && q.source !== 'SNAPSHOT') {
          liveQuoteCount++;
        }
        const updated =
          q && q.price > 0
            ? {
                ...sec,
                ltp: q.price,
                prevClose: q.prevClose > 0 ? q.prevClose : sec.prevClose,
                change: q.change,
                changePct: q.changePct,
                high: q.dayHigh && q.dayHigh > 0 ? q.dayHigh : sec.high,
                low: q.dayLow && q.dayLow > 0 ? q.dayLow : sec.low,
                volume: q.dayVolume && q.dayVolume > 0 ? q.dayVolume : sec.volume,
              }
            : sec;
        if (updated.ltp !== null && updated.ltp > 0) pricedCount++;
        if (updated.changePct !== null) {
          if (updated.changePct > 0.01) advances++;
          else if (updated.changePct < -0.01) declines++;
          else unchanged++;
        }
        return updated;
      });

      res.setHeader('Cache-Control', 'no-store');
      res.json({
        ...base,
        activeBroker,
        liveFeedSource: ctx.feedSource,
        liveQuoteCount,
        pricedCount,
        advances,
        declines,
        unchanged,
        securities,
      });
    } catch {
      res.status(500).json({ error: 'Unable to load full NSE securities directory.' });
    }
  });

  // On-demand live broker quotes for any visible page / searched subset (up to 50 NSE symbols)
  app.post('/api/market/nse-quotes', async (req, res) => {
    try {
      const reqUser = (req as typeof req & { marketLabUser?: MarketLabUser }).marketLabUser;
      const rawSymbols: unknown[] = Array.isArray(req.body?.symbols) ? req.body.symbols : [];
      const symbols: string[] = Array.from(
        new Set(
          rawSymbols
            .filter((s: unknown): s is string => typeof s === 'string')
            .map((s: string) => s.toUpperCase().trim())
            .filter((s: string) => isValidNseSymbolFormat(s))
        )
      ).slice(0, 50);

      if (symbols.length === 0) {
        res.status(400).json({ error: 'Provide between 1 and 50 valid NSE symbols.' });
        return;
      }

      if (nseUniverseSymbolMap.size === 0) {
        await fetchNseFullUniverse(false);
      }

      const ctx = resolveActiveBrokerContext(reqUser?.id);
      const activeBroker = ctx.userRecord?.broker ?? (ctx.fyersFallback ? 'FYERS' : undefined);

      if (ctx.userRecord || ctx.fyersFallback) {
        const brokerQuotes = await fetchBrokerQuotesForSymbols(
          ctx,
          symbols,
          (sym) => getInstrumentMeta(sym)?.yahooSymbol ?? `${sym}.NS`
        );
        for (const q of brokerQuotes) {
          latestQuotes.set(q.symbol, q);
        }
        if (
          (ctx.userRecord?.broker === 'FYERS' && ctx.userRecord.accessToken) ||
          ctx.fyersFallback
        ) {
          fyersStream.subscribeSymbols(symbols);
        }
        res.setHeader('Cache-Control', 'no-store');
        res.json({
          source: ctx.feedSource,
          activeBroker,
          quotes: brokerQuotes,
        });
        return;
      }

      // Free market fallback when no broker API is active on this account (up to 20 symbols per batch)
      const fallbackTargets = symbols.slice(0, 20);
      const settled = await Promise.allSettled(
        fallbackTargets.map((sym) =>
          fetchYahooLiveQuote(sym, getInstrumentMeta(sym)?.yahooSymbol ?? `${sym}.NS`)
        )
      );
      const quotes: LiveQuoteTick[] = [];
      for (const r of settled) {
        if (r.status === 'fulfilled' && r.value) {
          latestQuotes.set(r.value.symbol, r.value);
          quotes.push(r.value);
        }
      }
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        source: 'NSE_YAHOO_LIVE',
        activeBroker: undefined,
        quotes,
      });
    } catch {
      res.status(500).json({ error: 'Unable to fetch live NSE batch quotes.' });
    }
  });

  // StockMojo 24-Sector + NIFTY Benchmark Live RRG Daily Series
  app.get('/api/market/rrg-sectors', async (req, res) => {
    try {
      const reqUser = (req as typeof req & { marketLabUser?: MarketLabUser }).marketLabUser;
      const force = req.query.refresh === '1';
      const data = await fetchRrgSectorsSeries(force, reqUser?.id);
      res.setHeader('Cache-Control', 'no-store');
      res.json(data);
    } catch {
      res.status(500).json({ error: 'Unable to load NSE 24-sector RRG rotation series.' });
    }
  });

  // Live Constituent Drill-Down Series for any of the 25 StockMojo Indices/Sectors
  app.get('/api/market/rrg-constituents', async (req, res) => {
    const rawId = typeof req.query.indexId === 'string' ? req.query.indexId.toUpperCase().trim() : '';
    if (!rawId || !Object.prototype.hasOwnProperty.call(RRG_INDEX_MAP, rawId)) {
      res.status(400).json({ error: 'Invalid NSE RRG index identifier requested.' });
      return;
    }
    try {
      const reqUser = (req as typeof req & { marketLabUser?: MarketLabUser }).marketLabUser;
      const data = await fetchRrgConstituents(rawId as RrgSectorId, reqUser?.id);
      res.setHeader('Cache-Control', 'no-store');
      res.json(data);
    } catch {
      res.status(500).json({ error: 'Unable to load constituent rotation series.' });
    }
  });

  // Individual NSE instrument candles endpoint supporting ALL 3,487+ verified NSE securities across 1wk, 1d, 60m, 30m, 15m
  app.get('/api/market/candles', async (req, res) => {
    const symbol = typeof req.query.symbol === 'string' ? req.query.symbol.toUpperCase().trim() : '';
    const interval = typeof req.query.interval === 'string' ? req.query.interval.trim() : '1d';

    if (!ALLOWED_INTERVALS.has(interval)) {
      res.status(400).json({ error: 'Invalid chart interval parameter.' });
      return;
    }

    const meta = await resolveAnyNseInstrument(symbol);
    if (!meta) {
      res.status(400).json({ error: 'Unsupported NSE symbol requested.' });
      return;
    }

    const reqUser = (req as typeof req & { marketLabUser?: MarketLabUser }).marketLabUser;
    const ctx = resolveActiveBrokerContext(reqUser?.id);
    const cacheKey = `${ctx.cacheScope}:${meta.symbol}:${interval}`;
    const cached = candleCache.get(cacheKey);
    const force = req.query.refresh === '1';
    if (!force && cached && cached.expiresAt > Date.now()) {
      res.json(cached.payload);
      return;
    }

    const range = INTERVAL_DEFAULT_RANGE[interval] ?? '2y';
    const live = await fetchLiveNseCandlesWithFailover(
      meta.symbol,
      meta.yahooSymbol,
      range,
      interval,
      reqUser?.id
    );
    if (live) {
      const payload = {
        symbol: meta.symbol,
        interval,
        source: live.source,
        candles: live.candles,
        meta: {
          name: meta.name,
          sector: meta.sector,
          lotSize: meta.lotSize,
          strikeStep: meta.strikeStep,
          yahooSymbol: meta.yahooSymbol,
        },
      };
      candleCache.set(cacheKey, { expiresAt: Date.now() + 60_000, payload });
      res.json(payload);
      return;
    }

    const fallbackBars = generateFallbackSeries(
      meta.symbol,
      meta.basePrice,
      meta.sector,
      220,
      interval as '1wk' | '1d' | '60m' | '30m' | '15m' | '5m' | '1m'
    );
    const payload = {
      symbol: meta.symbol,
      interval,
      source: 'CACHED_FALLBACK',
      candles: fallbackBars,
      meta: {
        name: meta.name,
        sector: meta.sector,
        lotSize: meta.lotSize,
        strikeStep: meta.strikeStep,
        yahooSymbol: meta.yahooSymbol,
      },
    };
    candleCache.set(cacheKey, { expiresAt: Date.now() + 60_000, payload });
    res.json(payload);
  });

  // Batch candles endpoint so users can load 5–25 stocks from the 3,487 NSE directory into all tools at once
  app.post('/api/market/candles-batch', async (req, res) => {
    const rawSymbols = Array.isArray(req.body?.symbols) ? req.body.symbols : [];
    const interval = typeof req.body?.interval === 'string' ? req.body.interval.trim() : '1d';
    if (!ALLOWED_INTERVALS.has(interval)) {
      res.status(400).json({ error: 'Invalid chart interval parameter.' });
      return;
    }

    const uniqueSymbols: string[] = [];
    const seen = new Set<string>();
    for (const s of rawSymbols) {
      if (typeof s !== 'string') continue;
      const sym = s.toUpperCase().trim();
      if (!sym || seen.has(sym) || !isValidNseSymbolFormat(sym)) continue;
      seen.add(sym);
      uniqueSymbols.push(sym);
      if (uniqueSymbols.length >= 25) break;
    }

    if (uniqueSymbols.length === 0) {
      res.status(400).json({ error: 'Provide between 1 and 25 valid NSE symbols.' });
      return;
    }

    const range = INTERVAL_DEFAULT_RANGE[interval] ?? '2y';
    const items: Array<{
      symbol: string;
      source: string;
      candles: OhlcBar[];
      meta: {
        name: string;
        sector: SectorName;
        lotSize: number;
        strikeStep: number;
        yahooSymbol: string;
      };
    }> = [];

    const reqUser = (req as typeof req & { marketLabUser?: MarketLabUser }).marketLabUser;
    const ctx = resolveActiveBrokerContext(reqUser?.id);
    const cachePrefix = ctx.cacheScope;

    for (let i = 0; i < uniqueSymbols.length; i += 8) {
      const slice = uniqueSymbols.slice(i, i + 8);
      await Promise.allSettled(
        slice.map(async (sym) => {
          const meta = await resolveAnyNseInstrument(sym);
          if (!meta) return;
          const cacheKey = `${cachePrefix}:${meta.symbol}:${interval}`;
          const cached = candleCache.get(cacheKey);
          if (cached && cached.expiresAt > Date.now() && cached.payload.candles.length >= 30) {
            items.push({
              symbol: meta.symbol,
              source: cached.payload.source,
              candles: cached.payload.candles,
              meta: cached.payload.meta ?? {
                name: meta.name,
                sector: meta.sector,
                lotSize: meta.lotSize,
                strikeStep: meta.strikeStep,
                yahooSymbol: meta.yahooSymbol,
              },
            });
            return;
          }
          const live = await fetchLiveNseCandlesWithFailover(
            meta.symbol,
            meta.yahooSymbol,
            range,
            interval,
            reqUser?.id
          );
          if (live && live.candles.length >= 20) {
            const payload = {
              symbol: meta.symbol,
              interval,
              source: live.source,
              candles: live.candles,
              meta: {
                name: meta.name,
                sector: meta.sector,
                lotSize: meta.lotSize,
                strikeStep: meta.strikeStep,
                yahooSymbol: meta.yahooSymbol,
              },
            };
            candleCache.set(cacheKey, { expiresAt: Date.now() + 60_000, payload });
            items.push({
              symbol: meta.symbol,
              source: payload.source,
              candles: live.candles,
              meta: payload.meta,
            });
          }
        })
      );
    }

    res.setHeader('Cache-Control', 'no-store');
    res.json({ interval, loadedCount: items.length, items });
  });

  // Multi-year Portfolio Backtest History (up to 5 years daily bars for top liquid NSE F&O universe + Nifty + sectors)
  app.get('/api/market/portfolio-history', async (req, res) => {
    const reqUser = (req as typeof req & { marketLabUser?: MarketLabUser }).marketLabUser;
    const ctx = resolveActiveBrokerContext(reqUser?.id);
    const rawYears = Number(req.query.years ?? 3);
    const years = [1, 2, 3, 5].includes(rawYears) ? rawYears : 3;
    const force = req.query.refresh === '1';

    const portfolioKey = `${ctx.cacheScope}:${years}`;
    const cached = portfolioCache.get(portfolioKey);
    if (!force && cached && cached.expiresAt > Date.now()) {
      res.json(cached.payload);
      return;
    }

    const range = `${years}y`;
    const fallbackBarsCount = Math.min(1260, years * 252 + 60);
    // Select Nifty 50 + top 25 liquid NSE F&O stocks spanning every sector for fast multi-year fetch
    const portfolioUniverse = NSE_FO_UNIVERSE.slice(0, 26);

    const instruments: Record<string, OhlcBar[]> = {};
    const sectorBenchmarks: Record<string, OhlcBar[]> = {};
    let liveCount = 0;
    let brokerLiveCount = 0;
    const hasBroker = Boolean(ctx.userRecord || ctx.fyersFallback);

    // Populate deterministic multi-year fallback baseline first
    for (const meta of portfolioUniverse) {
      instruments[meta.symbol] = generateFallbackSeries(
        meta.symbol,
        meta.basePrice,
        meta.sector as SectorName,
        fallbackBarsCount,
        '1d'
      );
    }
    for (const sector of Object.keys(SECTOR_BENCHMARK_SYMBOLS)) {
      sectorBenchmarks[sector] = generateFallbackSeries(
        `SEC_${sector}`,
        22000,
        sector as SectorName,
        fallbackBarsCount,
        '1d'
      );
    }

    if (hasBroker) {
      const niftyBroker = await fetchBrokerBarsForSymbol(ctx, 'NIFTY', '1d', years);
      if (niftyBroker && niftyBroker.candles.length >= 120) {
        instruments['NIFTY'] = niftyBroker.candles;
        liveCount++;
        brokerLiveCount++;

        const rest = portfolioUniverse.filter((m) => m.symbol !== 'NIFTY');
        for (let i = 0; i < rest.length; i += 8) {
          const batch = rest.slice(i, i + 8);
          await Promise.allSettled(
            batch.map(async (meta) => {
              const resBars = await fetchBrokerBarsForSymbol(ctx, meta.symbol, '1d', years);
              if (resBars && resBars.candles.length >= 120) {
                instruments[meta.symbol] = resBars.candles;
                liveCount++;
                brokerLiveCount++;
              }
            })
          );
        }

        await Promise.allSettled(
          Object.entries(SECTOR_BENCHMARK_SYMBOLS).map(async ([sector, ySym]) => {
            const brokerIdxRes = ySym ? await fetchBrokerBarsForSymbol(ctx, ySym, '1d', years) : null;
            if (brokerIdxRes && brokerIdxRes.candles.length >= 120) {
              sectorBenchmarks[sector] = brokerIdxRes.candles;
              return;
            }
            const constituentBars = portfolioUniverse
              .filter((m) => m.sector === sector)
              .map((m) => instruments[m.symbol])
              .filter((b): b is OhlcBar[] => Boolean(b && b.length >= 60));
            const composite = buildCompositeBarsFromReturnChain(constituentBars, years);
            if (composite) {
              sectorBenchmarks[sector] = composite;
              return;
            }
            if (ySym) {
              const yBars = await fetchYahooCandles(ySym, range, '1d');
              if (yBars && yBars.length >= 120) {
                sectorBenchmarks[sector] = yBars;
              }
            }
          })
        );
      }
    }

    // Fallback to Yahoo Finance ONLY if active broker unavailable or returned < 8 live series
    if (liveCount < 8) {
      const niftyMulti = await fetchYahooCandles('^NSEI', range, '1d');
      if (niftyMulti && niftyMulti.length >= 120) {
        instruments['NIFTY'] = niftyMulti;
        liveCount++;

        const rest = portfolioUniverse.filter((m) => m.symbol !== 'NIFTY');
        for (let i = 0; i < rest.length; i += 9) {
          const batch = rest.slice(i, i + 9);
          await Promise.allSettled(
            batch.map(async (meta) => {
              const bars = await fetchYahooCandles(meta.yahooSymbol, range, '1d');
              if (bars && bars.length >= 120) {
                instruments[meta.symbol] = bars;
                liveCount++;
              }
            })
          );
        }

        await Promise.allSettled(
          Object.entries(SECTOR_BENCHMARK_SYMBOLS).map(async ([sector, ySym]) => {
            if (!ySym) return;
            const bars = await fetchYahooCandles(ySym, range, '1d');
            if (bars && bars.length >= 120) {
              sectorBenchmarks[sector] = bars;
            }
          })
        );
      }
    }

    const source: MarketDataSource =
      hasBroker && brokerLiveCount >= 8
        ? ctx.feedSource
        : liveCount >= 8
          ? 'NSE_YAHOO_LIVE'
          : 'CACHED_FALLBACK';

    const payload = {
      source,
      years,
      instruments,
      sectorBenchmarks,
    };

    portfolioCache.set(portfolioKey, { expiresAt: Date.now() + 300_000, payload });
    res.setHeader('Cache-Control', 'no-store');
    res.json(payload);
  });

  // Live Internet Financial News Sentiment (Overall Nifty 50 + Selected NSE Stock via Google News RSS + Yahoo RSS fallback)
  let niftyNewsCache: { expiresAt: number; summary: ReturnType<typeof summarizeNewsSentiment> } | null = null;
  const stockNewsCache = new Map<
    string,
    { expiresAt: number; summary: ReturnType<typeof summarizeNewsSentiment> }
  >();

  async function fetchLiveRssUrl(url: string, timeoutMs = 8000): Promise<string | null> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        signal: controller.signal,
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
          Accept: 'application/rss+xml, application/xml, text/xml, */*',
        },
      });
      if (!res.ok) return null;
      return await res.text();
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  async function fetchLiveNewsHeadlines(query: string, yahooSymbol?: string) {
    const googleUrl = `https://news.google.com/rss/search?q=${encodeURIComponent(
      query
    )}&hl=en-IN&gl=IN&ceid=IN:en`;
    const xml = await fetchLiveRssUrl(googleUrl, 8000);
    if (xml) {
      const parsed = parseGoogleNewsRss(xml, 8);
      if (parsed.length > 0) return parsed;
    }
    // Secondary live internet RSS fallback via Yahoo Finance RSS
    if (yahooSymbol) {
      const yahooUrl = `https://feeds.finance.yahoo.com/rss/2.0/headline?s=${encodeURIComponent(
        yahooSymbol
      )}&region=IN&lang=en-IN`;
      const yXml = await fetchLiveRssUrl(yahooUrl, 6000);
      if (yXml) {
        const parsed = parseGoogleNewsRss(yXml, 8);
        if (parsed.length > 0) return parsed;
      }
    }
    return [];
  }

  app.get('/api/market/news', async (req, res) => {
    const symbolRaw = typeof req.query.symbol === 'string' ? req.query.symbol.toUpperCase().trim() : 'NIFTY';
    const meta = await resolveAnyNseInstrument(symbolRaw);
    if (!meta) {
      res.status(400).json({ error: 'Unsupported NSE symbol requested.' });
      return;
    }
    const symbol = meta.symbol;

    const now = Date.now();
    const stockQuery =
      symbol === 'NIFTY' || symbol === 'BANKNIFTY'
        ? `${meta.name} NSE India stock market`
        : `${meta.name} ${symbol} NSE share price stock news`;

    const needNifty = !niftyNewsCache || niftyNewsCache.expiresAt <= now;
    const cachedStock = stockNewsCache.get(symbol);
    const needStock = !cachedStock || cachedStock.expiresAt <= now;

    const [niftyHeadlines, stockHeadlines] = await Promise.all([
      needNifty
        ? fetchLiveNewsHeadlines('Nifty 50 NSE Sensex India stock market', '^NSEI')
        : Promise.resolve(null),
      needStock
        ? fetchLiveNewsHeadlines(stockQuery, meta?.yahooSymbol)
        : Promise.resolve(null),
    ]);

    let niftySummary = niftyNewsCache?.summary;
    if (niftyHeadlines !== null) {
      niftySummary = summarizeNewsSentiment(
        'Overall Nifty 50 / India Market',
        niftyHeadlines,
        niftyHeadlines.length > 0 ? 'LIVE_INTERNET_RSS' : 'UNAVAILABLE'
      );
      // Only cache non-empty live results so transient errors recover immediately
      if (niftyHeadlines.length > 0) {
        niftyNewsCache = { expiresAt: now + 180_000, summary: niftySummary };
      }
    }
    if (!niftySummary) {
      niftySummary = summarizeNewsSentiment('Overall Nifty 50 / India Market', [], 'UNAVAILABLE');
    }

    let stockSummary = cachedStock?.summary;
    if (stockHeadlines !== null) {
      stockSummary = summarizeNewsSentiment(
        `${symbol} (${meta?.name ?? symbol})`,
        stockHeadlines,
        stockHeadlines.length > 0 ? 'LIVE_INTERNET_RSS' : 'UNAVAILABLE'
      );
      if (stockHeadlines.length > 0) {
        stockNewsCache.set(symbol, { expiresAt: now + 180_000, summary: stockSummary });
      }
    }
    if (!stockSummary) {
      stockSummary = summarizeNewsSentiment(`${symbol} (${meta?.name ?? symbol})`, [], 'UNAVAILABLE');
    }

    const payload: MarketNewsPayload = {
      symbol,
      nifty: niftySummary,
      stock: stockSummary,
    };

    res.json(payload);
  });

  // Server-side Gemini Strategy Coach: converts trader's natural-language indicator rules into an executable CustomStrategyRuleSet
  app.post('/api/strategy/teach', async (req, res) => {
    const body = req.body as {
      instruction?: unknown;
      currentStrategy?: unknown;
    };
    const instruction =
      typeof body?.instruction === 'string' ? body.instruction.trim() : '';

    if (instruction.length < 6 || instruction.length > 2500) {
      res.status(400).json({
        error: 'Please enter a clear trading rule description (between 6 and 2500 characters).',
      });
      return;
    }

    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      res.status(503).json({
        error:
          'GEMINI_API_KEY is not configured on the server. Configure it in Settings > Secrets to use Gemini Strategy Coach.',
      });
      return;
    }

    const baseStrategy: CustomStrategyRuleSet = sanitizeCustomStrategy(
      body?.currentStrategy,
      DEFAULT_STRATEGY_TEMPLATE
    );

    try {
      const ai = new GoogleGenAI({
        apiKey,
        httpOptions: {
          headers: {
            'User-Agent': 'aistudio-build',
          },
        },
      });

      const prompt = [
        `Current Strategy JSON (update or refine based on the trader's new teaching):`,
        JSON.stringify(baseStrategy, null, 2),
        ``,
        `Trader's Teaching Instruction:`,
        instruction,
      ].join('\n');

      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: prompt,
        config: {
          systemInstruction:
            'You are a quantitative NSE F&O strategy architect inside MarketLab NSE. Translate the trader’s plain-English trading rules into an exact, executable JSON strategy configuration covering Buy/Sell triggers, Volume Dot (Royston 1D Green/Red Dot), RSI & RSI Divergence, Order Blocks, Sector Rotation quadrants (LEADING, IMPROVING, WEAKENING, LAGGING), and Stop-Loss / Target parameters. Respect every constraint the trader specifies, preserve unmentioned fields from the current strategy, and summarize clearly what triggers BUY, what triggers SELL, and how SL/Target/Exits work.',
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              name: { type: Type.STRING },
              description: { type: Type.STRING },
              coachSummary: {
                type: Type.STRING,
                description:
                  'Concise 2-3 sentence confirmation explaining the Buy triggers, Sell triggers, filters, and SL/Target rules configured.',
              },
              ruleChecklist: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
                description: '4 to 6 short bullet strings summarizing the active rules.',
              },
              buySell: {
                type: Type.OBJECT,
                properties: {
                  allowBuy: { type: Type.BOOLEAN },
                  allowSell: { type: Type.BOOLEAN },
                  minConditionsToTrigger: { type: Type.INTEGER },
                  requirePriceAboveEma20ForBuy: { type: Type.BOOLEAN },
                  requirePriceBelowEma20ForSell: { type: Type.BOOLEAN },
                  requireUptrendEma100ForBuy: { type: Type.BOOLEAN },
                  emaInteractionMode: { type: Type.STRING },
                  exitOnReverseTrigger: { type: Type.BOOLEAN },
                },
              },
              volumeDot: {
                type: Type.OBJECT,
                properties: {
                  mode: { type: Type.STRING },
                  maxBarsAgo: { type: Type.INTEGER },
                  minGrade: { type: Type.STRING },
                  minVolumeRatio: { type: Type.NUMBER },
                },
              },
              rsiDivergence: {
                type: Type.OBJECT,
                properties: {
                  mode: { type: Type.STRING },
                  buyRsiMin: { type: Type.INTEGER },
                  buyRsiMax: { type: Type.INTEGER },
                  sellRsiMin: { type: Type.INTEGER },
                  sellRsiMax: { type: Type.INTEGER },
                  useRsi2Pullback: { type: Type.BOOLEAN },
                },
              },
              orderBlock: {
                type: Type.OBJECT,
                properties: {
                  mode: { type: Type.STRING },
                  maxDistancePct: { type: Type.NUMBER },
                  requireUnmitigated: { type: Type.BOOLEAN },
                },
              },
              sectorRotation: {
                type: Type.OBJECT,
                properties: {
                  enforceStrictFilter: { type: Type.BOOLEAN },
                  buyAllowedQuadrants: {
                    type: Type.ARRAY,
                    items: { type: Type.STRING },
                  },
                  sellAllowedQuadrants: {
                    type: Type.ARRAY,
                    items: { type: Type.STRING },
                  },
                },
              },
              slTarget: {
                type: Type.OBJECT,
                properties: {
                  slMethod: { type: Type.STRING },
                  atrStopMult: { type: Type.NUMBER },
                  fixedSlPct: { type: Type.NUMBER },
                  targetMethod: { type: Type.STRING },
                  rewardRiskRatio: { type: Type.NUMBER },
                  fixedTargetPct: { type: Type.NUMBER },
                  partialBookAtT1: { type: Type.BOOLEAN },
                  moveSlToBreakevenAfterT1: { type: Type.BOOLEAN },
                  maxHoldingBars: { type: Type.INTEGER },
                },
              },
            },
          },
        },
      });

      const rawText = (response.text ?? '').trim();
      if (!rawText) {
        res.status(502).json({ error: 'Gemini returned an empty response. Please try again.' });
        return;
      }

      const parsed = JSON.parse(rawText) as Record<string, unknown>;
      const strategy = sanitizeCustomStrategy(
        {
          ...parsed,
          id: baseStrategy.id,
          createdAt: baseStrategy.createdAt,
          createdBy: 'GEMINI_TAUGHT',
          teachingPrompt: instruction,
        },
        baseStrategy
      );

      const checklist = Array.isArray(parsed.ruleChecklist)
        ? parsed.ruleChecklist.filter((x): x is string => typeof x === 'string').slice(0, 6)
        : [];

      res.json({
        strategy,
        coachSummary:
          typeof parsed.coachSummary === 'string' && parsed.coachSummary.trim()
            ? parsed.coachSummary.trim()
            : `Updated "${strategy.name}" with your Buy/Sell, indicator, and SL/Target conditions.`,
        ruleChecklist: checklist,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to reach Gemini API.';
      res.status(502).json({ error: msg });
    }
  });

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  if (process.env.NODE_ENV !== 'production') {
    const disableHmr = process.env.DISABLE_HMR === 'true' || Boolean(process.env.K_SERVICE);
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: disableHmr ? false : undefined,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  httpServer.on('error', (err) => {
    console.error('MarketLab HTTP server error:', err);
    process.exit(1);
  });

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`MarketLab NSE Terminal running on http://localhost:${PORT}`);
    // Pre-warm the 2,700+ official NSE securities directory and 24-sector RRG cache in background
    void fetchNseFullUniverse(false).catch(() => {
      // Non-fatal warmup fallback
    });
    setTimeout(() => {
      void fetchRrgSectorsSeries(false).catch(() => {
        // Non-fatal warmup fallback
      });
    }, 1500);
  });
}

startServer().catch((err) => {
  console.error('Failed to start MarketLab server:', err);
  process.exit(1);
});
