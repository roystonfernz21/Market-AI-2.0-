import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  NSE_FO_UNIVERSE,
  computeStrikeStep,
  getAllActiveInstrumentMetas,
  getInstrumentMeta,
  registerDynamicInstrumentMeta,
  registerNseUniverseDirectory,
} from './nseUniverse';
import {
  NseFullUniversePayload,
  NseUniverseSecurity,
  filterAndSortNseUniverse,
  mergeLiveQuotesIntoUniverse,
} from './nseFullUniverse';
import {
  DEFAULT_ALPHA_SCANNER_CONFIG,
  runAlphaScannerPipeline,
} from './alphaScanner';
import { buildCompleteFallbackUniverse } from './fallbackFeed';
import { buildMarketPulseSnapshot } from './marketPulse';
import { analyzeInstrument, rankTradeSignals } from './signals';
import { runMultiYearPortfolioBacktest } from './portfolioBacktest';
import { InstrumentMeta, OhlcBar, SectorName } from './types';

function makeSyntheticBars(basePrice: number, count = 260, drift = 0.0015): OhlcBar[] {
  const bars: OhlcBar[] = [];
  let price = basePrice;
  const start = new Date('2025-01-01T00:00:00Z');
  for (let i = 0; i < count; i++) {
    const dt = new Date(start.getTime() + i * 86_400_000);
    const wave = Math.sin(i / 7) * 0.014;
    const open = Number(price.toFixed(2));
    const close = Number((price * (1 + drift + wave)).toFixed(2));
    const high = Number((Math.max(open, close) * 1.012).toFixed(2));
    const low = Number((Math.min(open, close) * 0.988).toFixed(2));
    bars.push({
      time: dt.toISOString().slice(0, 10),
      timestamp: dt.getTime(),
      open,
      high,
      low,
      close,
      volume: 1_200_000 + (i % 9) * 150_000,
    });
    price = close;
  }
  return bars;
}

test('bundled public/nse-master-directory.json contains 2,700+ official NSE securities with prices', () => {
  const snapshotPath = path.resolve(process.cwd(), 'public/nse-master-directory.json');
  assert.equal(fs.existsSync(snapshotPath), true, 'public/nse-master-directory.json must exist');

  const raw = JSON.parse(fs.readFileSync(snapshotPath, 'utf8')) as NseFullUniversePayload;
  assert.ok(raw.totalCount >= 2700, `Expected >= 2,700 NSE securities, got ${raw.totalCount}`);
  assert.equal(raw.securities.length, raw.totalCount);
  assert.ok(raw.pricedCount >= 2500, `Expected >= 2,500 priced securities, got ${raw.pricedCount}`);

  const bySymbol = new Map(raw.securities.map((s) => [s.symbol, s]));
  for (const requiredSym of ['RELIANCE', 'TCS', 'MAZDOCK', 'CDSL', 'SUZLON', 'NIFTYBEES']) {
    const found = bySymbol.get(requiredSym);
    assert.ok(found, `Expected ${requiredSym} in bundled NSE directory`);
    assert.ok((found?.ltp ?? 0) > 0, `Expected positive Bhavcopy LTP for ${requiredSym}`);
  }

  // Registering directory enables metadata lookup for any of the 3,487 NSE stocks
  registerNseUniverseDirectory(raw.securities);
  const mazdockMeta = getInstrumentMeta('MAZDOCK');
  assert.ok(mazdockMeta, 'getInstrumentMeta should resolve non-F&O NSE stock MAZDOCK');
  assert.equal(mazdockMeta?.symbol, 'MAZDOCK');
  assert.equal(mazdockMeta?.yahooSymbol, 'MAZDOCK.NS');
  assert.ok((mazdockMeta?.strikeStep ?? 0) > 0);

  const filtered = filterAndSortNseUniverse(raw.securities, {
    search: 'CDSL',
    sortBy: 'turnover',
    sortDir: 'desc',
  });
  assert.ok(filtered.some((s) => s.symbol === 'CDSL'));
});

test('dynamic NSE stocks link into Alpha Scanner, Market Pulse, and Multi-Year Portfolio Backtest', () => {
  const fb = buildCompleteFallbackUniverse();
  const customMeta: InstrumentMeta = {
    symbol: 'MAZDOCK',
    yahooSymbol: 'MAZDOCK.NS',
    name: 'Mazagon Dock Shipbuilders Limited',
    sector: 'Infra & Telecom' as SectorName,
    lotSize: 1,
    strikeStep: computeStrikeStep(2450),
    weightInPortfolio: 5,
    basePrice: 2450,
  };
  const customBars = makeSyntheticBars(1800, 320, 0.0018);

  registerDynamicInstrumentMeta(customMeta);
  const allMetas = getAllActiveInstrumentMetas([customMeta]);
  assert.ok(allMetas.length > NSE_FO_UNIVERSE.length);
  assert.ok(allMetas.some((m) => m.symbol === 'MAZDOCK'));

  const instruments: Record<string, OhlcBar[]> = {
    ...fb.instruments,
    MAZDOCK: customBars,
  };

  // 1. Alpha 18-Step Scanner evaluates the dynamically loaded non-F&O NSE stock
  const alphaOut = runAlphaScannerPipeline(
    {
      instruments,
      sectorBenchmarks: fb.sectorBenchmarks,
      extraMetas: [customMeta],
      asOf: new Date().toISOString(),
      dataFeedMode: 'LIVE_REALTIME',
    },
    DEFAULT_ALPHA_SCANNER_CONFIG
  );
  const scannedMazdock = alphaOut.scannedStocks.find((r) => r.symbol === 'MAZDOCK');
  assert.ok(scannedMazdock, 'Alpha Scanner must score dynamically loaded NSE stock MAZDOCK');
  assert.equal(scannedMazdock?.stockRotation.isTopWeightedConstituent, true);

  // 2. Market Pulse includes dynamically loaded stock in Order Flow & populates fullNseBreadth
  const sampleUniverse: NseFullUniversePayload = {
    source: 'NSE_ARCHIVES_LIVE',
    fetchedAt: new Date().toISOString(),
    bhavcopyDate: '09-Dec-2026',
    totalCount: 3487,
    equityCount: 3117,
    etfCount: 368,
    pricedCount: 3476,
    advances: 1920,
    declines: 1480,
    unchanged: 76,
    industries: ['Aerospace & Defense', 'Capital Markets'],
    securities: [
      {
        symbol: 'MAZDOCK',
        yahooSymbol: 'MAZDOCK.NS',
        name: 'Mazagon Dock Shipbuilders Limited',
        series: 'EQ',
        securityType: 'EQ',
        isin: 'INE249Z01020',
        listingDate: '12-OCT-2020',
        marketLot: 1,
        faceValue: 5,
        industry: 'Aerospace & Defense',
        sector: 'Infra & Telecom',
        isFoCore: false,
        ltp: 2450,
        prevClose: 2300,
        open: 2320,
        high: 2475,
        low: 2310,
        change: 150,
        changePct: 6.52,
        volume: 3_400_000,
        turnoverLakhs: 83_300,
        trades: 145_000,
        deliveryQty: 2_200_000,
        deliveryPct: 64.7,
        tradeDate: '09-Dec-2026',
      },
      {
        symbol: 'CDSL',
        yahooSymbol: 'CDSL.NS',
        name: 'Central Depository Services (India) Limited',
        series: 'EQ',
        securityType: 'EQ',
        isin: 'INE736A01011',
        listingDate: '30-JUN-2017',
        marketLot: 1,
        faceValue: 10,
        industry: 'Capital Markets',
        sector: 'Financials',
        isFoCore: false,
        ltp: 1520,
        prevClose: 1580,
        open: 1575,
        high: 1585,
        low: 1510,
        change: -60,
        changePct: -3.8,
        volume: 1_900_000,
        turnoverLakhs: 28_880,
        trades: 72_000,
        deliveryQty: 1_150_000,
        deliveryPct: 60.5,
        tradeDate: '09-Dec-2026',
      },
    ] as NseUniverseSecurity[],
  };

  const signals = rankTradeSignals(
    [...NSE_FO_UNIVERSE.slice(0, 8), customMeta]
      .filter((m) => (instruments[m.symbol]?.length ?? 0) >= 30)
      .map((m) => analyzeInstrument(m, instruments[m.symbol]))
  );

  const pulse = buildMarketPulseSnapshot({
    marketData: {
      source: 'NSE_YAHOO_LIVE',
      asOf: new Date().toISOString(),
      niftyPrice: 24500,
      niftyChangePct: 0.45,
      bankNiftyPrice: 52800,
      bankNiftyChangePct: 0.62,
      indiaVix: 13.8,
      advances: 34,
      declines: 15,
      instruments,
      sectorBenchmarks: fb.sectorBenchmarks,
    },
    signals,
    sectors: [],
    extraMetas: [customMeta],
    fullUniverse: sampleUniverse,
  });

  assert.ok(
    pulse.orderFlowRows.some((r) => r.symbol === 'MAZDOCK'),
    'Market Pulse Order Flow should include dynamically loaded NSE stock MAZDOCK'
  );
  assert.ok(pulse.fullNseBreadth, 'Market Pulse should populate fullNseBreadth when fullUniverse is provided');
  assert.equal(pulse.fullNseBreadth?.totalCount, 3487);
  assert.equal(pulse.fullNseBreadth?.topGainers[0]?.symbol, 'MAZDOCK');
  assert.equal(pulse.fullNseBreadth?.topLosers[0]?.symbol, 'CDSL');
  assert.equal(pulse.fullNseBreadth?.highDeliveryCount, 2);

  // 3. Multi-Year Portfolio Backtest executes cleanly with non-F&O stock in universeBars
  const portfolioRes = runMultiYearPortfolioBacktest(
    {
      NIFTY: fb.instruments.NIFTY,
      RELIANCE: fb.instruments.RELIANCE,
      MAZDOCK: customBars,
    },
    fb.sectorBenchmarks,
    {
      budgetInr: 1_000_000,
      startDate: '2025-04-01',
      endDate: '2025-11-15',
      maxOpenPositions: 3,
      riskPerTradePct: 2,
      tradeMode: 'STOCK',
      requireNiftyAlignment: false,
      requireSectorAlignment: false,
      slippageBps: 5,
      brokeragePerOrder: 20,
      maxHoldingBars: 15,
      minRankScore: 55,
    }
  );
  assert.ok(portfolioRes.equityCurve.length > 0, 'Portfolio backtest should produce an equity curve');
  assert.ok(Number.isFinite(portfolioRes.finalEquity), 'Portfolio final equity must be finite');
});

test('buildBhavcopyAnchoredSeries anchors final bars to official NSE Bhavcopy OHLCV without errors', async () => {
  const { buildBhavcopyAnchoredSeries } = await import('./fallbackFeed');
  const bars = buildBhavcopyAnchoredSeries({
    symbol: 'ZYDUSLIFE',
    sector: 'Pharma',
    ltp: 982.45,
    prevClose: 968.1,
    open: 970.0,
    high: 988.2,
    low: 966.5,
    volume: 1_850_000,
    barsCount: 260,
  });

  assert.equal(bars.length, 260);
  const prev = bars[bars.length - 2];
  const last = bars[bars.length - 1];
  assert.equal(prev.close, 968.1);
  assert.equal(last.open, 970.0);
  assert.equal(last.high, 988.2);
  assert.equal(last.low, 966.5);
  assert.equal(last.close, 982.45);
  assert.equal(last.volume, 1_850_000);
  for (let i = 1; i < bars.length; i++) {
    assert.ok(bars[i].timestamp > bars[i - 1].timestamp, 'Timestamps must be strictly increasing');
    assert.ok(bars[i].high >= Math.max(bars[i].open, bars[i].close));
    assert.ok(bars[i].low <= Math.min(bars[i].open, bars[i].close));
  }
});

test('mergeLiveQuotesIntoUniverse overlays broker ticks, updates breadth/liveQuoteCount, and is idempotent', () => {
  const baseUniverse: NseFullUniversePayload = {
    source: 'NSE_ARCHIVES_LIVE',
    fetchedAt: '2026-12-16T09:15:00.000Z',
    bhavcopyDate: '16-Dec-2026',
    totalCount: 2,
    equityCount: 2,
    etfCount: 0,
    pricedCount: 2,
    advances: 1,
    declines: 1,
    unchanged: 0,
    industries: ['FMCG', 'IT'],
    securities: [
      {
        symbol: 'PATANJALI',
        yahooSymbol: 'PATANJALI.NS',
        name: 'Patanjali Foods Ltd',
        series: 'EQ',
        securityType: 'EQ',
        isin: 'INE619A01035',
        listingDate: '01-JAN-2002',
        marketLot: 1,
        faceValue: 2,
        sector: 'FMCG',
        industry: 'FMCG',
        isFoCore: false,
        ltp: 1800,
        prevClose: 1820,
        open: 1815,
        high: 1825,
        low: 1795,
        change: -20,
        changePct: -1.1,
        volume: 500_000,
        turnoverLakhs: 9000,
        trades: 12000,
        deliveryQty: 300_000,
        deliveryPct: 60,
        tradeDate: '16-Dec-2026',
      },
      {
        symbol: 'TCS',
        yahooSymbol: 'TCS.NS',
        name: 'Tata Consultancy Services',
        series: 'EQ',
        securityType: 'EQ',
        isin: 'INE467B01029',
        listingDate: '25-AUG-2004',
        marketLot: 1,
        faceValue: 1,
        sector: 'IT',
        industry: 'IT',
        isFoCore: true,
        ltp: 4100,
        prevClose: 4050,
        open: 4060,
        high: 4110,
        low: 4055,
        change: 50,
        changePct: 1.23,
        volume: 1_200_000,
        turnoverLakhs: 49200,
        trades: 45000,
        deliveryQty: 700_000,
        deliveryPct: 58.3,
        tradeDate: '16-Dec-2026',
      },
    ],
  };

  const liveQuotes = {
    PATANJALI: {
      symbol: 'PATANJALI',
      yahooSymbol: 'PATANJALI.NS',
      price: 1850,
      prevClose: 1820,
      change: 30,
      changePct: 1.65,
      dayHigh: 1855,
      dayLow: 1795,
      dayVolume: 820_000,
      timestampMs: 1_750_000_000_000,
      source: 'FYERS_WS_1S' as const,
    },
  };

  const merged = mergeLiveQuotesIntoUniverse(baseUniverse, liveQuotes, undefined, {
    activeBroker: 'FYERS',
    liveFeedSource: 'NSE_FYERS_LIVE',
  });

  assert.equal(merged.activeBroker, 'FYERS');
  assert.equal(merged.liveFeedSource, 'NSE_FYERS_LIVE');
  assert.equal(merged.liveQuoteCount, 1);
  assert.equal(merged.advances, 2);
  assert.equal(merged.declines, 0);
  assert.equal(merged.securities[0].ltp, 1850);
  assert.equal(merged.securities[0].change, 30);
  assert.equal(merged.securities[0].changePct, 1.65);
  assert.equal(merged.securities[0].volume, 820_000);

  // Calling again with identical quotes/meta preserves exact reference
  const second = mergeLiveQuotesIntoUniverse(merged, liveQuotes, undefined, {
    activeBroker: 'FYERS',
    liveFeedSource: 'NSE_FYERS_LIVE',
  });
  assert.equal(second, merged);
});

