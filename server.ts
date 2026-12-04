import http from 'http';
import { createHmac, timingSafeEqual } from 'crypto';
import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI, Type } from '@google/genai';
import { createServer as createViteServer } from 'vite';
import { WebSocket, WebSocketServer } from 'ws';
import {
  ALLOWED_SYMBOLS,
  NSE_FO_UNIVERSE,
  SECTOR_BENCHMARK_SYMBOLS,
  getInstrumentMeta,
} from './src/engine/nseUniverse';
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
  decodeYahooPricingData,
} from './src/engine/liveStream';
import {
  MarketNewsPayload,
  parseGoogleNewsRss,
  summarizeNewsSentiment,
} from './src/engine/newsSentiment';
import { MarketOverviewPayload, OhlcBar, SectorName } from './src/engine/types';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const YAHOO_HOST = 'https://query1.finance.yahoo.com';
const ALLOWED_INTERVALS = new Set(['1wk', '1d', '60m', '30m', '15m']);
const INTERVAL_DEFAULT_RANGE: Record<string, string> = {
  '1wk': '5y',
  '1d': '2y',
  '60m': '6mo',
  '30m': '60d',
  '15m': '60d',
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
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const url = `${YAHOO_HOST}/v8/finance/chart/${encodeURIComponent(
      yahooSymbol
    )}?range=${encodeURIComponent(range)}&interval=${encodeURIComponent(interval)}`;

    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) MarketLabNSE/1.0',
        Accept: 'application/json',
      },
    });
    if (!res.ok) return null;

    const json = (await res.json()) as YahooChartResponse;
    const series = json?.chart?.result?.[0];
    const timestamps = series?.timestamp;
    const quote = series?.indicators?.quote?.[0];
    if (!timestamps || !quote || timestamps.length < 30) return null;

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
      const isIntraday = interval === '60m' || interval === '30m' || interval === '15m';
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

    return bars.length >= 30 ? bars : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

let cachedOverview: { expiresAt: number; payload: MarketOverviewPayload } | null = null;

async function buildMarketOverview(forceRefresh = false): Promise<MarketOverviewPayload> {
  const now = Date.now();
  if (!forceRefresh && cachedOverview && cachedOverview.expiresAt > now) {
    return cachedOverview.payload;
  }

  const fallback = buildCompleteFallbackUniverse();
  const instruments: Record<string, OhlcBar[]> = { ...fallback.instruments };
  const sectorBenchmarks: Record<string, OhlcBar[]> = { ...fallback.sectorBenchmarks };

  let liveCount = 0;

  // Probe Nifty 50 first to check upstream reachability quickly without stalling
  const niftyProbe = await fetchYahooCandles('^NSEI', '2y', '1d');
  let indiaVix = 13.84;

  if (niftyProbe) {
    instruments['NIFTY'] = niftyProbe;
    liveCount++;

    // Fetch remaining 50 F&O instruments in bounded batches of 10 to stay fast and avoid throttling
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
      const bars = await fetchYahooCandles(ySym, '1y', '1d');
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

  const niftyBars = instruments['NIFTY'];
  const bankNiftyBars = instruments['BANKNIFTY'];

  const calcLastAndPct = (bars: OhlcBar[]) => {
    const last = bars[bars.length - 1];
    const prev = bars[Math.max(0, bars.length - 2)];
    const pct = prev.close > 0 ? ((last.close - prev.close) / prev.close) * 100 : 0;
    return {
      price: Number(last.close.toFixed(2)),
      changePct: Number(pct.toFixed(2)),
    };
  };

  const niftyStat = calcLastAndPct(niftyBars);
  const bankStat = calcLastAndPct(bankNiftyBars);

  let advances = 0;
  let declines = 0;
  for (const meta of NSE_FO_UNIVERSE) {
    if (meta.sector === 'Index') continue;
    const bars = instruments[meta.symbol];
    if (!bars || bars.length < 2) continue;
    if (bars[bars.length - 1].close >= bars[bars.length - 2].close) advances++;
    else declines++;
  }

  const payload: MarketOverviewPayload = {
    source: liveCount >= 8 ? 'NSE_YAHOO_LIVE' : 'CACHED_FALLBACK',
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

  cachedOverview = {
    expiresAt: now + 60_000,
    payload,
  };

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

function createSessionToken(user: MarketLabUser): string {
  const secret = process.env.SESSION_SECRET;
  if (!secret) throw new Error('SESSION_SECRET is not configured');
  const payload = Buffer.from(JSON.stringify({
    ...user,
    exp: Math.floor(Date.now() / 1000) + 60 * 60 * 24 * 7,
  })).toString('base64url');
  const signature = createHmac('sha256', secret).update(payload).digest('base64url');
  return `${payload}.${signature}`;
}

function verifySessionToken(token: string): MarketLabUser | null {
  try {
    const secret = process.env.SESSION_SECRET;
    if (!secret) return null;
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

async function startServer() {
  const app = express();
  const httpServer = http.createServer(app);
  const PORT = Number(process.env.PORT ?? 3000);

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

  let upstreamWs: WebSocket | null = null;
  let upstreamReconnectTimer: NodeJS.Timeout | null = null;
  let upstreamIdleCloseTimer: NodeJS.Timeout | null = null;
  let upstreamBackoffMs = 1000;
  let activeQuoteTimer: NodeJS.Timeout | null = null;
  let activeQuoteInFlight = false;
  let rotationCursor = 0;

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

  const closeUpstreamStream = () => {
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

        const existing = latestQuotes.get(symbol);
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
        if (symbolToYahoo.has(focus)) targetSymbols.add(focus);
      }

      // Rotate 4 additional F&O stocks each cycle so the full NSE universe stays fresh
      for (let i = 0; i < 4; i++) {
        const sym = FO_ROTATION_SYMBOLS[rotationCursor % FO_ROTATION_SYMBOLS.length];
        rotationCursor = (rotationCursor + 1) % FO_ROTATION_SYMBOLS.length;
        if (sym) targetSymbols.add(sym);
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
    connectUpstreamYahooStream();
    if (!activeQuoteTimer) {
      void runActiveRealQuoteCycle();
      activeQuoteTimer = setInterval(() => {
        void runActiveRealQuoteCycle();
      }, 1500);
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

  wss.on('connection', (client) => {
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
      void buildMarketOverview(false)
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
          if (ALLOWED_SYMBOLS.has(sym)) {
            clientFocusMap.set(client, sym);
            const ySym = symbolToYahoo.get(sym);
            if (ySym) {
              void fetchYahooLiveQuote(sym, ySym).then((tick) => {
                if (tick && wss.clients.size > 0) emitTicks([tick]);
              });
            }
          }
        }
      } catch {
        // Ignore malformed client frames
      }
    });

    const handleDisconnect = () => {
      clientFocusMap.delete(client);
      stopStreamingIfIdle();
    };

    client.on('close', handleDisconnect);
    client.on('error', handleDisconnect);
  });

  app.disable('x-powered-by');

  // Allow the GitHub Pages frontend (and local development) to call this API.
  const allowedOrigins = new Set(
    (process.env.CORS_ORIGINS ?? 'https://roystonfernz21.github.io,http://localhost:5173')
      .split(',')
      .map((origin) => origin.trim())
      .filter(Boolean)
  );

  app.use((req, res, next) => {
    const origin = req.headers.origin;
    if (origin && allowedOrigins.has(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type,Authorization');
    }

    if (req.method === 'OPTIONS') {
      if (origin && !allowedOrigins.has(origin)) {
        return res.sendStatus(403);
      }
      return res.sendStatus(204);
    }

    return next();
  });

  app.use(express.json({ limit: '256kb' }));

  app.post('/api/auth/login', (req, res) => {
    const id = typeof req.body?.id === 'string' ? req.body.id.trim() : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const accounts = [
      { id: 'Lenofs56@gmail.com', role: 'user' as const, env: 'MARKETLAB_USER1_PASSWORD' },
      { id: 'Roystonfernandes21@gmail.com', role: 'user' as const, env: 'MARKETLAB_USER2_PASSWORD' },
      { id: 'Admin', role: 'admin' as const, env: 'MARKETLAB_ADMIN_PASSWORD' },
    ];
    const account = accounts.find((entry) => entry.id.toLowerCase() === id.toLowerCase());
    if (!account || !securePasswordMatch(password, process.env[account.env])) {
      res.status(401).json({ error: 'Invalid ID or password.' });
      return;
    }
    try {
      const user = { id: account.id, role: account.role };
      res.setHeader('Cache-Control', 'no-store');
      res.json({ token: createSessionToken(user), user });
    } catch {
      res.status(503).json({ error: 'Authentication is not configured on the server.' });
    }
  });

  app.use('/api', (req, res, next) => {
    if (req.path === '/auth/login') return next();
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

  // Live NSE Market Overview (51 F&O instruments + sectoral indices)
  app.get('/api/market/overview', async (req, res) => {
    try {
      const force = req.query.refresh === '1';
      const data = await buildMarketOverview(force);
      seedQuotesFromOverview(data);
      res.setHeader('Cache-Control', 'no-store');
      res.json(data);
    } catch {
      res.status(500).json({ error: 'Unable to load NSE market snapshot.' });
    }
  });

  // Individual allowlisted instrument candles endpoint supporting 1wk, 1d, 60m, 30m, 15m
  const candleCache = new Map<string, { expiresAt: number; payload: { symbol: string; interval: string; source: string; candles: OhlcBar[] } }>();

  app.get('/api/market/candles', async (req, res) => {
    const symbol = typeof req.query.symbol === 'string' ? req.query.symbol.toUpperCase().trim() : '';
    const interval = typeof req.query.interval === 'string' ? req.query.interval.trim() : '1d';

    if (!ALLOWED_SYMBOLS.has(symbol)) {
      res.status(400).json({ error: 'Unsupported NSE symbol requested.' });
      return;
    }
    if (!ALLOWED_INTERVALS.has(interval)) {
      res.status(400).json({ error: 'Invalid chart interval parameter.' });
      return;
    }

    const cacheKey = `${symbol}:${interval}`;
    const cached = candleCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      res.json(cached.payload);
      return;
    }

    const meta = getInstrumentMeta(symbol);
    if (!meta) {
      res.status(404).json({ error: 'Instrument metadata not found.' });
      return;
    }

    const range = INTERVAL_DEFAULT_RANGE[interval] ?? '2y';
    const live = await fetchYahooCandles(meta.yahooSymbol, range, interval);
    if (live) {
      const payload = { symbol, interval, source: 'NSE_YAHOO_LIVE', candles: live };
      candleCache.set(cacheKey, { expiresAt: Date.now() + 60_000, payload });
      res.json(payload);
      return;
    }

    const fallbackBars = generateFallbackSeries(
      meta.symbol,
      meta.basePrice,
      meta.sector as SectorName,
      220,
      interval as '1wk' | '1d' | '60m' | '30m' | '15m'
    );
    const payload = { symbol, interval, source: 'CACHED_FALLBACK', candles: fallbackBars };
    candleCache.set(cacheKey, { expiresAt: Date.now() + 60_000, payload });
    res.json(payload);
  });

  // Multi-year Portfolio Backtest History (up to 5 years daily bars for top liquid NSE F&O universe + Nifty + sectors)
  const portfolioCache = new Map<
    number,
    {
      expiresAt: number;
      payload: {
        source: 'NSE_YAHOO_LIVE' | 'CACHED_FALLBACK';
        years: number;
        instruments: Record<string, OhlcBar[]>;
        sectorBenchmarks: Record<string, OhlcBar[]>;
      };
    }
  >();

  app.get('/api/market/portfolio-history', async (req, res) => {
    const rawYears = Number(req.query.years ?? 3);
    const years = [1, 2, 3, 5].includes(rawYears) ? rawYears : 3;

    const cached = portfolioCache.get(years);
    if (cached && cached.expiresAt > Date.now()) {
      res.json(cached.payload);
      return;
    }

    const range = `${years}y`;
    const fallbackBarsCount = Math.min(1260, years * 252 + 60);
    // Select Nifty 50 + top 24 liquid NSE F&O stocks spanning every sector for fast multi-year fetch
    const portfolioUniverse = NSE_FO_UNIVERSE.slice(0, 26);

    const instruments: Record<string, OhlcBar[]> = {};
    const sectorBenchmarks: Record<string, OhlcBar[]> = {};
    let liveCount = 0;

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

    // Fetch real multi-year daily history from Yahoo Finance in fast batches of 9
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

    const payload = {
      source: (liveCount >= 8 ? 'NSE_YAHOO_LIVE' : 'CACHED_FALLBACK') as
        | 'NSE_YAHOO_LIVE'
        | 'CACHED_FALLBACK',
      years,
      instruments,
      sectorBenchmarks,
    };

    portfolioCache.set(years, { expiresAt: Date.now() + 300_000, payload });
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
    const symbol = typeof req.query.symbol === 'string' ? req.query.symbol.toUpperCase().trim() : 'NIFTY';
    if (!ALLOWED_SYMBOLS.has(symbol)) {
      res.status(400).json({ error: 'Unsupported NSE symbol requested.' });
      return;
    }

    const now = Date.now();
    const meta = getInstrumentMeta(symbol);
    const stockQuery =
      symbol === 'NIFTY' || symbol === 'BANKNIFTY'
        ? `${meta?.name ?? symbol} NSE India stock market`
        : `${meta?.name ?? symbol} ${symbol} NSE share price stock news`;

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

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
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

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`MarketLab NSE Terminal running on http://localhost:${PORT}`);
  });
}

startServer();
