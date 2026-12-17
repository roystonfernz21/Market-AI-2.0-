import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getFeedSourceForBroker,
  parseAngelCandlesResponse,
  parseAngelQuotesResponse,
  parseDhanCandlesResponse,
  parseDhanQuotesResponse,
  parseUpstoxCandlesResponse,
  parseUpstoxQuotesResponse,
  resample30mTo60mBars,
  toUpstoxInstrumentKey,
} from './brokerLiveClient';
import { fetchFyersHistoryCandles, fetchFyersQuotesBatch } from './fyersClient';

function makeFakeJwt(payload: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${header}.${body}.signature`;
}

test('getFeedSourceForBroker maps each broker to its explicit live MarketDataSource', () => {
  assert.equal(getFeedSourceForBroker('FYERS'), 'NSE_FYERS_LIVE');
  assert.equal(getFeedSourceForBroker('UPSTOX'), 'NSE_UPSTOX_LIVE');
  assert.equal(getFeedSourceForBroker('ANGEL_ONE'), 'NSE_ANGEL_LIVE');
  assert.equal(getFeedSourceForBroker('DHAN'), 'NSE_DHAN_LIVE');
  assert.equal(getFeedSourceForBroker(null), 'NSE_YAHOO_LIVE');
  assert.equal(getFeedSourceForBroker(undefined), 'NSE_YAHOO_LIVE');
});

test('toUpstoxInstrumentKey handles indices, valid NSE equity ISINs, and missing/invalid ISINs', () => {
  assert.equal(toUpstoxInstrumentKey('NIFTY'), 'NSE_INDEX|Nifty 50');
  assert.equal(toUpstoxInstrumentKey('banknifty'), 'NSE_INDEX|Nifty Bank');
  assert.equal(toUpstoxInstrumentKey('RELIANCE', 'INE002A01018'), 'NSE_EQ|INE002A01018');
  assert.equal(toUpstoxInstrumentKey('PATANJALI', 'ine619a01035'), 'NSE_EQ|INE619A01035');
  assert.equal(toUpstoxInstrumentKey('UNKNOWN'), null);
  assert.equal(toUpstoxInstrumentKey('BADISIN', 'NOT_AN_ISIN'), null);
});

test('parseUpstoxCandlesResponse and resample30mTo60mBars sort and aggregate OHLCV accurately', () => {
  const raw = [
    ['2026-12-10T10:15:00+05:30', 102, 106, 101, 105, 1200],
    ['2026-12-10T09:15:00+05:30', 100, 103, 99, 102, 1000],
    ['2026-12-10T09:45:00+05:30', 102, 105, 100.5, 104, 1500],
  ];
  const bars30 = parseUpstoxCandlesResponse(raw, '30m');
  assert.equal(bars30.length, 3);
  assert.equal(bars30[0].time, '2026-12-10 09:15');
  assert.equal(bars30[0].close, 102);
  assert.equal(bars30[2].time, '2026-12-10 10:15');

  const bars60 = resample30mTo60mBars(bars30);
  assert.equal(bars60.length, 2);
  assert.equal(bars60[0].time, '2026-12-10 09:15');
  assert.equal(bars60[0].open, 100);
  assert.equal(bars60[0].high, 105);
  assert.equal(bars60[0].low, 99);
  assert.equal(bars60[0].close, 104);
  assert.equal(bars60[0].volume, 2500);
});

test('parseUpstoxQuotesResponse emits UPSTOX_REST_QUOTE ticks across pipe and colon keys', () => {
  const ticks = parseUpstoxQuotesResponse(
    {
      status: 'success',
      data: {
        'NSE_INDEX:Nifty 50': {
          last_price: 25120.5,
          net_change: 110.5,
          volume: 0,
          ohlc: { high: 25180, low: 24980, close: 25010 },
        },
        'NSE_EQ|INE002A01018': {
          last_price: 1295.4,
          net_change: -4.6,
          volume: 5123400,
          ohlc: { high: 1310, low: 1290, close: 1300 },
        },
      },
    },
    [
      { sym: 'NIFTY', key: 'NSE_INDEX|Nifty 50' },
      { sym: 'RELIANCE', key: 'NSE_EQ|INE002A01018' },
    ],
    (sym) => `${sym}.NS`
  );

  assert.equal(ticks.length, 2);
  assert.equal(ticks[0].symbol, 'NIFTY');
  assert.equal(ticks[0].price, 25120.5);
  assert.equal(ticks[0].source, 'UPSTOX_REST_QUOTE');
  assert.equal(ticks[1].symbol, 'RELIANCE');
  assert.equal(ticks[1].change, -4.6);
  assert.equal(ticks[1].dayVolume, 5123400);
});

test('parseAngelCandlesResponse and parseAngelQuotesResponse parse SmartAPI payloads', () => {
  const candles = parseAngelCandlesResponse(
    {
      status: true,
      data: [
        ['2026-12-09T00:00:00+05:30', 500, 515, 495, 510, 900000],
        ['2026-12-10T00:00:00+05:30', 510, 525, 508, 520, 1100000],
      ],
    },
    '1d'
  );
  assert.equal(candles.length, 2);
  assert.equal(candles[0].time, '2026-12-09');
  assert.equal(candles[1].close, 520);

  const ticks = parseAngelQuotesResponse(
    {
      status: true,
      data: {
        fetched: [
          {
            symbolToken: '2885',
            ltp: 1298.75,
            close: 1285,
            netChange: 13.75,
            percentChange: 1.07,
            high: 1304,
            low: 1282,
            tradeVolume: 4200000,
          },
        ],
      },
    },
    new Map([['2885', 'RELIANCE']]),
    (sym) => `${sym}.NS`
  );
  assert.equal(ticks.length, 1);
  assert.equal(ticks[0].symbol, 'RELIANCE');
  assert.equal(ticks[0].source, 'ANGEL_REST_QUOTE');
  assert.equal(ticks[0].changePct, 1.07);
});

test('parseDhanCandlesResponse and parseDhanQuotesResponse parse DhanHQ payloads', () => {
  const candles = parseDhanCandlesResponse(
    {
      timestamp: [1796774400, 1796860800],
      open: [400, 405],
      high: [410, 415],
      low: [398, 402],
      close: [406, 412],
      volume: [250000, 310000],
    },
    '1d'
  );
  assert.equal(candles.length, 2);
  assert.equal(candles[0].close, 406);
  assert.equal(candles[1].volume, 310000);

  const ticks = parseDhanQuotesResponse(
    {
      status: 'success',
      data: {
        IDX_I: {
          '13': {
            last_price: 25240.25,
            net_change: 40.25,
            ohlc: { high: 25290, low: 25150, close: 25200 },
          },
        },
        NSE_EQ: {
          '11536': {
            last_price: 4120.5,
            volume: 1850000,
            ohlc: { high: 4140, low: 4080, close: 4100 },
          },
        },
      },
    },
    new Map([
      ['IDX_I:13', 'NIFTY'],
      ['NSE_EQ:11536', 'TCS'],
    ]),
    (sym) => `${sym}.NS`
  );
  assert.equal(ticks.length, 2);
  assert.equal(ticks[0].source, 'DHAN_REST_QUOTE');
  assert.equal(ticks[1].symbol, 'TCS');
  assert.equal(ticks[1].change, 20.5);
});

test('fetchFyersQuotesBatch chunks >50 symbols across multiple API requests and restores fetch', async () => {
  const originalFetch = globalThis.fetch;
  const requestedUrls: string[] = [];
  const validJwt = makeFakeJwt({
    exp: Math.floor(Date.now() / 1000) + 3600,
    hsm_key: 'demo-hsm',
  });

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    requestedUrls.push(url);
    const parsed = new URL(url);
    const syms = (parsed.searchParams.get('symbols') ?? '').split(',').filter(Boolean);
    return new Response(
      JSON.stringify({
        s: 'ok',
        d: syms.map((sym, idx) => ({
          n: sym,
          s: 'ok',
          v: {
            lp: 100 + idx,
            prev_close_price: 99 + idx,
            ch: 1,
            chp: 1.01,
            volume: 10000,
          },
        })),
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  }) as typeof fetch;

  try {
    const symbols = Array.from({ length: 55 }, (_, i) => `SYM${i + 1}`);
    const ticks = await fetchFyersQuotesBatch(
      symbols,
      (s) => `${s}.NS`,
      { clientId: 'TESTAPP-100', accessToken: `TESTAPP-100:${validJwt}` }
    );

    assert.equal(requestedUrls.length, 2);
    assert.equal(ticks.length, 55);
    assert.equal(ticks[0].source, 'FYERS_REST_QUOTE');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('fetchFyersHistoryCandles falls back to NSE -BE series when -EQ returns empty bars', async () => {
  const originalFetch = globalThis.fetch;
  const queriedSymbols: string[] = [];
  const validJwt = makeFakeJwt({
    exp: Math.floor(Date.now() / 1000) + 3600,
    hsm_key: 'demo-hsm',
  });

  const sampleBars = Array.from({ length: 24 }, (_, idx) => [
    1794000000 + idx * 86400,
    100 + idx,
    104 + idx,
    99 + idx,
    102 + idx,
    50000,
  ]);

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const parsed = new URL(String(input));
    const sym = parsed.searchParams.get('symbol') ?? '';
    queriedSymbols.push(sym);
    if (sym.endsWith('-BE')) {
      return new Response(JSON.stringify({ s: 'ok', candles: sampleBars }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response(JSON.stringify({ s: 'no_data', candles: [] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;

  try {
    const bars = await fetchFyersHistoryCandles(
      'RAREBE',
      '1d',
      'EQ',
      { clientId: 'TESTAPP-100', accessToken: validJwt },
      { years: 1 }
    );

    assert.ok(bars && bars.length >= 20);
    assert.ok(queriedSymbols.some((s) => s === 'NSE:RAREBE-EQ'));
    assert.ok(queriedSymbols.some((s) => s === 'NSE:RAREBE-BE'));
  } finally {
    globalThis.fetch = originalFetch;
  }
});
