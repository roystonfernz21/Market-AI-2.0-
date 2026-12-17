import test from 'node:test';
import assert from 'node:assert/strict';
import {
  aggregateDailyToWeeklyBars,
  buildFyersAuthorizeUrl,
  buildFyersHistoryWindows,
  fromFyersSymbol,
  inspectFyersJwtToken,
  normalizeFyersToken,
  parseFyersDataSocketTick,
  parseFyersHistoryCandles,
  parseFyersQuotesResponse,
  toFyersSymbol,
} from './fyers';

test('toFyersSymbol and fromFyersSymbol round-trip NSE equities, indices, and Yahoo symbols', () => {
  assert.equal(toFyersSymbol('NIFTY'), 'NSE:NIFTY50-INDEX');
  assert.equal(toFyersSymbol('BANKNIFTY'), 'NSE:NIFTYBANK-INDEX');
  assert.equal(toFyersSymbol('INDIAVIX'), 'NSE:INDIAVIX-INDEX');
  assert.equal(toFyersSymbol('^NSEI'), 'NSE:NIFTY50-INDEX');
  assert.equal(toFyersSymbol('PATANJALI'), 'NSE:PATANJALI-EQ');
  assert.equal(toFyersSymbol('RELIANCE.NS'), 'NSE:RELIANCE-EQ');
  assert.equal(toFyersSymbol('NSE:TCS-EQ'), 'NSE:TCS-EQ');

  assert.equal(fromFyersSymbol('NSE:NIFTY50-INDEX'), 'NIFTY');
  assert.equal(fromFyersSymbol('NSE:NIFTYBANK-INDEX'), 'BANKNIFTY');
  assert.equal(fromFyersSymbol('NSE:INDIAVIX-INDEX'), 'INDIAVIX');
  assert.equal(fromFyersSymbol('NSE:PATANJALI-EQ'), 'PATANJALI');
  assert.equal(fromFyersSymbol('NSE:SBIN-BE'), 'SBIN');
});

test('buildFyersAuthorizeUrl encodes client_id, redirect_uri, response_type, and state accurately', () => {
  const url = buildFyersAuthorizeUrl({
    clientId: 'AB1234-100',
    redirectUri: 'https://example.run.app/auth/callback',
    state: 'deadbeef1234',
  });
  const parsed = new URL(url);
  assert.equal(parsed.origin, 'https://api-t1.fyers.in');
  assert.equal(parsed.pathname, '/api/v3/generate-authcode');
  assert.equal(parsed.searchParams.get('client_id'), 'AB1234-100');
  assert.equal(parsed.searchParams.get('redirect_uri'), 'https://example.run.app/auth/callback');
  assert.equal(parsed.searchParams.get('response_type'), 'code');
  assert.equal(parsed.searchParams.get('state'), 'deadbeef1234');
});

test('buildFyersHistoryWindows respects Fyers date-range limits for daily and intraday intervals', () => {
  const fixedNow = Date.UTC(2026, 11, 11, 6, 30, 0);
  const dailyWindows = buildFyersHistoryWindows('1d', fixedNow);
  assert.equal(dailyWindows.length, 2);
  assert.equal(dailyWindows[0].resolution, 'D');
  assert.equal(dailyWindows[1].resolution, 'D');
  assert.ok(dailyWindows[0].rangeTo < dailyWindows[1].rangeFrom);

  const intraday60 = buildFyersHistoryWindows('60m', fixedNow);
  assert.equal(intraday60.length, 1);
  assert.equal(intraday60[0].resolution, '60');

  const intraday15 = buildFyersHistoryWindows('15m', fixedNow);
  assert.equal(intraday15.length, 1);
  assert.equal(intraday15[0].resolution, '15');
});

test('parseFyersHistoryCandles and aggregateDailyToWeeklyBars parse OHLCV cleanly', () => {
  const raw = [
    [1796601600, 390.123, 396.5, 388.2, 394.4, 1200000],
    [1796688000, 394.4, 399.0, 391.0, 397.1, 1500000],
    [1796774400, 397.1, 398.0, 378.8, 380.0, 1700000],
    ['bad', 0, 0, 0, -5, 0],
  ];
  const daily = parseFyersHistoryCandles(raw, '1d');
  assert.equal(daily.length, 3);
  assert.equal(daily[0].open, 390.12);
  assert.equal(daily[2].close, 380);
  assert.equal(daily[2].volume, 1700000);

  const weekly = aggregateDailyToWeeklyBars(daily);
  assert.ok(weekly.length >= 1);
  assert.equal(weekly[weekly.length - 1].close, 380);
});

test('parseFyersQuotesResponse and parseFyersDataSocketTick emit valid LiveQuoteTick objects', () => {
  const restTicks = parseFyersQuotesResponse({
    s: 'ok',
    d: [
      {
        n: 'NSE:PATANJALI-EQ',
        s: 'ok',
        v: {
          lp: 380.25,
          prev_close_price: 393.3,
          ch: -13.05,
          chp: -3.32,
          high_price: 397.4,
          low_price: 378.8,
          volume: 1719184,
        },
      },
    ],
  });
  assert.equal(restTicks.length, 1);
  assert.equal(restTicks[0].symbol, 'PATANJALI');
  assert.equal(restTicks[0].price, 380.25);
  assert.equal(restTicks[0].source, 'FYERS_REST_QUOTE');

  const wsTick = parseFyersDataSocketTick({
    symbol: 'NSE:NIFTY50-INDEX',
    ltp: 25695.4,
    prev_close_price: 25719.45,
    high_price: 25754.2,
    low_price: 25640.1,
    vol_traded_today: 0,
  });
  assert.ok(wsTick);
  assert.equal(wsTick.symbol, 'NIFTY');
  assert.equal(wsTick.price, 25695.4);
  assert.equal(wsTick.change, -24.05);
  assert.equal(wsTick.source, 'FYERS_WS_1S');
});

function buildTestJwt(payload: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${header}.${body}.sig`;
}

test('normalizeFyersToken strips Bearer and APPID prefixes cleanly', () => {
  const rawJwt = buildTestJwt({ exp: 1999999999, hsm_key: 'hsm1' });
  assert.equal(normalizeFyersToken('AB1234-100', rawJwt), rawJwt);
  assert.equal(normalizeFyersToken('AB1234-100', `Bearer ${rawJwt}`), rawJwt);
  assert.equal(normalizeFyersToken('AB1234-100', `AB1234-100:${rawJwt}`), rawJwt);
  assert.equal(normalizeFyersToken('', `OTHERAPP-100:${rawJwt}`), rawJwt);
});

test('inspectFyersJwtToken flags valid, missing hsm_key, expired, and malformed tokens', () => {
  const nowMs = 1_750_000_000_000;
  const futureExp = Math.floor(nowMs / 1000) + 3600;
  const pastExp = Math.floor(nowMs / 1000) - 600;

  const fullJwt = buildTestJwt({ exp: futureExp, hsm_key: 'hsm-secret' });
  const resValid = inspectFyersJwtToken(`AB12-100:${fullJwt}`, 'AB12-100', nowMs);
  assert.equal(resValid.validFormat, true);
  assert.equal(resValid.expired, false);
  assert.equal(resValid.hasHsmKey, true);

  const noHsmJwt = buildTestJwt({ exp: futureExp });
  const resNoHsm = inspectFyersJwtToken(noHsmJwt, 'AB12-100', nowMs);
  assert.equal(resNoHsm.validFormat, true);
  assert.equal(resNoHsm.expired, false);
  assert.equal(resNoHsm.hasHsmKey, false);

  const expiredJwt = buildTestJwt({ exp: pastExp, hsm_key: 'hsm-secret' });
  const resExpired = inspectFyersJwtToken(expiredJwt, 'AB12-100', nowMs);
  assert.equal(resExpired.validFormat, true);
  assert.equal(resExpired.expired, true);

  const resMalformed = inspectFyersJwtToken('not-a-jwt-token', 'AB12-100', nowMs);
  assert.equal(resMalformed.validFormat, false);
});

test('buildFyersHistoryWindows chunks multi-year lookbacks into chronological 360-day ranges', () => {
  const fixedNow = Date.UTC(2026, 11, 11, 6, 30, 0);
  const windows3Y = buildFyersHistoryWindows('1d', fixedNow, 3);
  assert.equal(windows3Y.length, 3);
  assert.ok(windows3Y[0].rangeTo < windows3Y[1].rangeFrom);
  assert.ok(windows3Y[1].rangeTo < windows3Y[2].rangeFrom);

  const windows5Y = buildFyersHistoryWindows('1wk', fixedNow, 5);
  assert.equal(windows5Y.length, 5);
  assert.equal(windows5Y[0].resolution, 'D');
  assert.equal(windows5Y[4].resolution, 'D');
});

