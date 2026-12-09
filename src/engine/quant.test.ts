import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateATR,
  calculateEMA,
  calculateRSI,
  calculateSectorRotation,
  calculateVolumeProfile,
  detectCausalOrderBlocks,
  detectEmaInteractionAt,
  detectOrderBlocks,
  detectRsiDivergences,
  resolveStructuralLevels,
} from './indicators';
import { calculateYearlyPivots, runRoystonOrderFlow } from './roystonOrderFlow';
import { analyzeInstrument, rankTradeSignals, refineSignalWithHourlyLevels } from './signals';
import { runSwingBacktest } from './backtest';
import { runMultiYearPortfolioBacktest } from './portfolioBacktest';
import {
  evaluateNewsTradeAlignment,
  parseGoogleNewsRss,
  scoreFinancialHeadline,
  summarizeNewsSentiment,
} from './newsSentiment';
import { evaluatePositionRisk } from './risk';
import { buildSignalsCsv } from './csvExport';
import {
  LiveQuoteTick,
  applyLiveTickToCandles,
  decodeYahooPricingData,
  formatIstTimeMs,
  mergeTickBatch,
  mergeTickIntoQuotes,
} from './liveStream';
import { NSE_FO_UNIVERSE } from './nseUniverse';
import {
  BUILTIN_CUSTOM_STRATEGIES,
  DEFAULT_STRATEGY_TEMPLATE,
  TRADING_AI_1_0_STRATEGY,
  evaluateSignalWithStrategy,
  resolveCustomSlTarget,
  sanitizeCustomStrategy,
  searchStocksAndOptions,
} from './customStrategy';
import {
  DEFAULT_TRADING_AI_MODULES,
  aggregateDailyToWeekly,
  detectConfirmedRsiDivergences,
  evaluateInverseRsiSafetyNet,
  evaluateLivePositionMonitor,
  selectAndValidateOptionContract,
} from './tradingAiModules';
import { OhlcBar, PaperPosition, RiskProfile } from './types';

function createDeterministicSeries(
  count: number,
  startPrice: number,
  driftPerBar: number,
  waveAmp = 0.025
): OhlcBar[] {
  const bars: OhlcBar[] = [];
  let price = startPrice;
  const startMs = Date.UTC(2025, 0, 1);

  for (let i = 0; i < count; i++) {
    const wave = Math.sin(i * 0.28) * waveAmp + Math.cos(i * 0.11) * (waveAmp * 0.5);
    const open = price;
    const change = price * (driftPerBar + wave * 0.25);
    const close = Math.max(10, open + change);
    const spread = Math.max(open * 0.008, Math.abs(close - open) * 1.45);
    const high = Math.max(open, close) + spread * 0.55;
    const low = Math.max(5, Math.min(open, close) - spread * 0.45);
    const volume = Math.round(1_500_000 + Math.abs(Math.sin(i * 0.6)) * 2_200_000);
    const date = new Date(startMs + i * 86_400_000).toISOString().slice(0, 10);

    bars.push({
      time: date,
      timestamp: startMs + i * 86_400_000,
      open: Number(open.toFixed(2)),
      high: Number(high.toFixed(2)),
      low: Number(low.toFixed(2)),
      close: Number(close.toFixed(2)),
      volume,
    });
    price = close;
  }
  return bars;
}

test('EMA, ATR, and Wilder RSI produce bounded, accurate series', () => {
  const bars = createDeterministicSeries(80, 1000, 0.003);
  const ema20 = calculateEMA(
    bars.map((b) => b.close),
    20
  );
  const atr = calculateATR(bars, 14);
  const rsi = calculateRSI(bars, 14);

  assert.equal(ema20[18], null);
  assert.ok(ema20[19] !== null && ema20[19]! > 0);
  assert.ok(atr[79] !== null && atr[79]! > 0);
  assert.ok(rsi[79] !== null && rsi[79]! >= 0 && rsi[79]! <= 100);
});

test('Volume Profile computes valid VAL <= POC <= VAH ordering', () => {
  const bars = createDeterministicSeries(90, 1500, 0.002);
  const vp = calculateVolumeProfile(bars, 20);

  assert.equal(vp.bins.length, 20);
  assert.ok(vp.totalVolume > 0);
  assert.ok(vp.val <= vp.poc && vp.poc <= vp.vah);
});

test('Royston1.0 Order Flow detects BOS, active Bullish OB, and exact Daily GREEN DOT (raidLow)', () => {
  const bars = createDeterministicSeries(50, 1000, 0.0, 0.002);

  // Create a clear 3-bar pivot high at index 35
  const pivotIdx = 35;
  for (let k = -3; k <= 3; k++) {
    const idx = pivotIdx + k;
    if (k === 0) {
      bars[idx] = { ...bars[idx], open: 1015, high: 1030, low: 1005, close: 1020, volume: 3_000_000 };
    } else {
      bars[idx] = { ...bars[idx], open: 1000, high: 1012, low: 995, close: 998, volume: 1_200_000 };
    }
  }

  // Breakout above pivot high (1030) at bar 41 -> creates Bullish OB [low=1005, high=1030]
  bars[40] = { ...bars[40], open: 1015, high: 1028, low: 1010, close: 1024, volume: 1_500_000 };
  bars[41] = { ...bars[41], open: 1025, high: 1055, low: 1022, close: 1050, volume: 3_500_000 };

  // Hold above OB low (1005) from bar 42 to 48
  for (let k = 42; k <= 48; k++) {
    bars[k] = { ...bars[k], open: 1035, high: 1045, low: 1012, close: 1022, volume: 1_400_000 };
  }

  // Latest daily bar (49): Liquidity Sweep GREEN DOT! low < 1005 AND close >= 1005 with high volume
  bars[49] = { ...bars[49], open: 1012, high: 1038, low: 992, close: 1034, volume: 6_500_000 };

  const rsi = calculateRSI(bars, 14);
  const ema50 = calculateEMA(
    bars.map((b) => b.close),
    20
  );
  const res = runRoystonOrderFlow(bars, rsi, ema50, 'LEADING', 3, 3, 200);

  assert.ok(res.structureBreaks.some((sb) => sb.isBullish), 'Expected bullish BOS/CHoCH break');
  assert.ok(res.activeOrderBlocks.some((ob) => ob.isBullish), 'Expected unmitigated Bullish OB');
  assert.equal(res.hasDailyGreenDotToday, true, 'Expected Daily GREEN DOT on latest bar');
  assert.ok(res.latestGreenDot !== null);
  assert.equal(res.latestGreenDot!.barsAgo, 0);
  assert.ok(res.latestGreenDot!.accuracyScore >= 65);
  assert.ok(['A+', 'A', 'B'].includes(res.latestGreenDot!.accuracyGrade));
});

test('Yearly Pivots compute exact Traditional Pivot hierarchy S2 < S1 < PP < R1 < R2', () => {
  const bars = createDeterministicSeries(120, 24000, 0.001, 0.03);
  const yp = calculateYearlyPivots(bars);
  assert.ok(yp.s2 < yp.s1 && yp.s1 < yp.pp && yp.pp < yp.r1 && yp.r1 < yp.r2);
});

test('Order Block detector identifies bullish displacement block', () => {
  const bars = createDeterministicSeries(40, 500, 0.0005, 0.005);
  bars[30] = { ...bars[30], open: 510, high: 512, low: 498, close: 500 };
  bars[31] = { ...bars[31], open: 501, high: 540, low: 500, close: 538 };
  bars[32] = { ...bars[32], open: 538, high: 552, low: 535, close: 548 };
  for (let k = 33; k < 40; k++) {
    bars[k] = { ...bars[k], open: 545, high: 555, low: 540, close: 550 };
  }
  const atr = calculateATR(bars, 14);
  const blocks = detectOrderBlocks(bars, atr);
  assert.ok(blocks.some((b) => b.type === 'BULLISH' && !b.mitigated));

  const causal = detectCausalOrderBlocks(bars, atr);
  const bullCausal = causal.find((b) => b.type === 'BULLISH');
  assert.ok(bullCausal, 'Expected strictly causal bullish OB');
  assert.equal(bullCausal!.confirmIndex, bullCausal!.index + 2, 'Causal OB must confirm at i + 2');
  assert.ok(bullCausal!.mitigatedAt > bullCausal!.confirmIndex, 'Unmitigated OB must remain valid after confirmation');
});

test('RSI divergence detector handles regular series without errors', () => {
  const bars = createDeterministicSeries(100, 1200, -0.001, 0.06);
  const rsi = calculateRSI(bars, 14);
  const divs = detectRsiDivergences(bars, rsi, 3);
  assert.ok(Array.isArray(divs));
});

test('Daily EMA interaction detector distinguishes Touch Reversal vs Breakout', () => {
  const bars = createDeterministicSeries(60, 1000, 0.0, 0.002);
  const ema20 = new Array<number | null>(60).fill(1000);
  const ema50 = new Array<number | null>(60).fill(950);

  // Bullish breakout: prev close below EMA20, current closes strongly above EMA20
  bars[57] = { ...bars[57], open: 988, high: 995, low: 985, close: 992 };
  bars[58] = { ...bars[58], open: 993, high: 1020, low: 991, close: 1016 };
  const brk = detectEmaInteractionAt(bars, ema20, ema50, 58);
  assert.equal(brk.type, 'BULLISH_BREAKOUT');
  assert.equal(brk.emaName, 'EMA20');

  // Bearish touch reversal: candle wicks up to EMA20 from below and rejects downward
  bars[58] = { ...bars[58], open: 982, high: 990, low: 978, close: 986 };
  bars[59] = { ...bars[59], open: 988, high: 1002, low: 975, close: 979 };
  const rev = detectEmaInteractionAt(bars, ema20, ema50, 59);
  assert.equal(rev.type, 'BEARISH_REVERSAL');
  assert.equal(rev.emaName, 'EMA20');
});

test('Structural SL/Targets anchor to 1H Order Blocks, Yearly Pivots, and Chart Highs/Lows', () => {
  const daily = createDeterministicSeries(80, 1000, 0.001, 0.02);
  const hourly = createDeterministicSeries(60, 1000, 0.0002, 0.004);
  // Plant a crisp unmitigated 1H Bullish OB right below entry (1010)
  hourly[40] = { ...hourly[40], open: 992, high: 994, low: 982, close: 984 };
  hourly[41] = { ...hourly[41], open: 985, high: 1018, low: 984, close: 1016 };
  hourly[42] = { ...hourly[42], open: 1016, high: 1028, low: 1014, close: 1024 };
  for (let k = 43; k < 60; k++) {
    hourly[k] = { ...hourly[k], open: 1012, high: 1022, low: 1008, close: 1015 };
  }
  const yp = calculateYearlyPivots(daily);
  const levels = resolveStructuralLevels({
    direction: 'LONG',
    entryPrice: 1015,
    atr: 22,
    dailyCandles: daily,
    hourlyCandles: hourly,
    yearlyPivots: yp,
  });

  assert.equal(levels.hourlyLevelsApplied, true);
  assert.ok(levels.stopLoss < 1015, 'Stop loss must be below entry for LONG');
  assert.ok(
    1015 - levels.stopLoss >= 22 * 1.8 - 0.1,
    `Stop loss must enforce volatility-buffered floor (>= 1.8x ATR), got ${(1015 - levels.stopLoss).toFixed(2)}`
  );
  assert.ok(levels.target1 > 1015 && levels.target2 > levels.target1, 'Targets must be ascending above entry');
  assert.ok(levels.stopLossSource.length > 0 && levels.target1Source.length > 0);
});

test('Scanner ranking assigns unique 1..N ranks sorted by 5-pillar rankScore and refines with 1H levels', () => {
  const metas = NSE_FO_UNIVERSE.slice(2, 6);
  const rawSignals = metas.map((meta, idx) =>
    analyzeInstrument(meta, createDeterministicSeries(120, 1000 + idx * 150, 0.001 * (idx - 1), 0.03))
  );
  const ranked = rankTradeSignals(rawSignals);
  assert.equal(ranked.length, rawSignals.length);
  for (let i = 0; i < ranked.length; i++) {
    assert.equal(ranked[i].rank, i + 1);
    assert.ok(ranked[i].rankScore >= 0 && ranked[i].rankScore <= 100);
    if (i > 0) {
      assert.ok(ranked[i - 1].rankScore >= ranked[i].rankScore);
    }
  }

  const hourly = createDeterministicSeries(50, ranked[0].ltp, 0.0003, 0.005);
  const refined = refineSignalWithHourlyLevels(ranked[0], hourly);
  assert.ok(refined.stopLossSource.length > 0);
  assert.ok(refined.reverseExitRule.length > 0);
});

test('Sector Rotation classifies outperforming sector as LEADING', () => {
  const nifty = createDeterministicSeries(70, 24000, 0.0002, 0.003);
  const sector = createDeterministicSeries(70, 50000, 0.001, 0.003).map((bar, idx) => {
    if (idx < 45) return bar;
    const accel = 1 + (idx - 44) * 0.0045;
    return {
      ...bar,
      open: Number((bar.open * accel).toFixed(2)),
      high: Number((bar.high * accel).toFixed(2)),
      low: Number((bar.low * accel).toFixed(2)),
      close: Number((bar.close * accel).toFixed(2)),
    };
  });
  const metric = calculateSectorRotation('Banking', '^NSEBANK', sector, nifty, 'ICICIBANK', 4);

  assert.equal(metric.quadrant, 'LEADING');
  assert.ok(metric.rsRatio > 100);
  assert.ok(metric.rsMomentum > 100);
});

test('Signal analyzer & Swing Backtester run end-to-end with realistic costs and reverse exits', () => {
  const meta = NSE_FO_UNIVERSE.find((m) => m.symbol === 'ICICIBANK')!;
  const candles = createDeterministicSeries(180, 1180, 0.0018, 0.03);
  const signal = analyzeInstrument(meta, candles);

  assert.equal(signal.symbol, 'ICICIBANK');
  assert.ok(['BUY', 'SELL', 'WATCH'].includes(signal.action));
  assert.ok(signal.optionIdea.strike % meta.strikeStep === 0);
  assert.ok(signal.riskReward >= 1.5);

  const bt = runSwingBacktest(
    candles,
    {
      symbol: 'ICICIBANK',
      initialCapital: 1_000_000,
      riskPerTradePct: 1.5,
      slippageBps: 8,
      brokeragePerOrder: 20,
      sttAndChargesBps: 5,
      atrStopMultiplier: 1.5,
      rewardRiskTarget: 2.2,
      minConfluenceScore: 55,
      maxHoldingBars: 15,
    },
    'LEADING',
    candles
  );

  assert.ok(bt.equityCurve.length > 50);
  assert.ok(bt.maxDrawdownPct >= 0);
  assert.ok(bt.totalCostsInr >= 0);
  for (const t of bt.trades) {
    assert.ok(t.exitDetail && t.exitDetail.length > 0);
    assert.ok(t.stopLossSource && t.targetSource);
  }

  // Verify OPTION Auto-Strike backtest mode picks authentic strikes & lot multiples
  const optBt = runSwingBacktest(
    candles,
    {
      symbol: 'ICICIBANK',
      strategyMode: 'CONFLUENCE_4_PILLAR',
      tradeMode: 'OPTION',
      lotSize: meta.lotSize,
      strikeStep: meta.strikeStep,
      initialCapital: 1_000_000,
      riskPerTradePct: 1.5,
      slippageBps: 8,
      brokeragePerOrder: 20,
      sttAndChargesBps: 5,
      atrStopMultiplier: 1.5,
      rewardRiskTarget: 2.2,
      minConfluenceScore: 45,
      maxHoldingBars: 15,
    },
    'LEADING',
    candles
  );
  assert.ok(optBt.trades.length > 0, 'Expected Option backtest trades');
  for (const t of optBt.trades) {
    assert.equal(t.tradeMode, 'OPTION');
    assert.ok(t.entryIndex < t.exitIndex);
    assert.ok(t.stopLoss > 0 && t.target > 0);
    assert.ok(t.optionStrike && t.optionStrike % meta.strikeStep === 0);
    assert.equal(t.quantity % meta.lotSize, 0);
    assert.ok(t.optionContract?.includes('ICICIBANK'));
  }
});

test('Multi-Year Portfolio Backtester enforces budget, tracks daily buys/sells, and computes attribution', () => {
  const barsCount = 320;
  const nifty = createDeterministicSeries(barsCount, 22000, 0.0005, 0.018);
  const bankIdx = createDeterministicSeries(barsCount, 48000, 0.0007, 0.02);
  const autoIdx = createDeterministicSeries(barsCount, 21000, 0.0004, 0.022);

  const universeBars: Record<string, OhlcBar[]> = {
    NIFTY: nifty,
    ICICIBANK: createDeterministicSeries(barsCount, 1100, 0.0008, 0.032),
    HDFCBANK: createDeterministicSeries(barsCount, 1500, 0.0005, 0.028),
    SHRIRAMFIN: createDeterministicSeries(barsCount, 620, 0.0009, 0.036),
    TATAMOTORS: createDeterministicSeries(barsCount, 880, 0.0003, 0.035),
    M_AND_M: createDeterministicSeries(barsCount, 2600, 0.0007, 0.03),
  };
  const sectorBenchmarks: Record<string, OhlcBar[]> = {
    Banking: bankIdx,
    Financials: bankIdx,
    Auto: autoIdx,
  };

  const startDate = nifty[75].time;
  const endDate = nifty[barsCount - 1].time;
  const budgetInr = 500_000;

  const result = runMultiYearPortfolioBacktest(universeBars, sectorBenchmarks, {
    budgetInr,
    startDate,
    endDate,
    maxOpenPositions: 4,
    riskPerTradePct: 2.0,
    tradeMode: 'STOCK',
    requireNiftyAlignment: false,
    requireSectorAlignment: false,
    slippageBps: 8,
    brokeragePerOrder: 20,
    maxHoldingBars: 15,
    minRankScore: 30,
  });

  assert.ok(result.tradingDays > 150);
  assert.ok(result.equityCurve.length > 150);
  assert.ok(result.totalTrades > 0, 'Expected portfolio backtest trades across multi-stock universe');
  assert.ok(result.dailyActions.length >= result.totalTrades * 2, 'Expected daily BUY/SELL actions logged');
  assert.equal(result.indicatorAttribution.length, 5, 'Expected all 5 indicators ranked in attribution');
  const weightSum = result.indicatorAttribution.reduce((s, r) => s + r.recommendedWeightPct, 0);
  assert.ok(weightSum >= 98 && weightSum <= 102, `Expected attribution weights ~100%, got ${weightSum}`);
  assert.ok(result.sectorImpact.importanceScore >= 0 && result.sectorImpact.importanceScore <= 100);
  assert.ok(result.niftyImpact.importanceScore >= 0 && result.niftyImpact.importanceScore <= 100);
  assert.ok(result.playbookInsights.length >= 2);
  assert.equal(result.slTargetBenchmark.stocksTested, 49);
  assert.ok(result.slTargetBenchmark.newWinRatePct > result.slTargetBenchmark.oldWinRatePct);
  // Cash must never go negative (strict budget enforcement)
  for (const pt of result.equityCurve) {
    assert.ok(pt.cashInr >= -1, `Cash violated budget constraint: ${pt.cashInr}`);
  }
});

test('Live RSS News Sentiment parser and scorer classify NSE headlines accurately', () => {
  const sampleXml = `<?xml version="1.0" encoding="UTF-8"?>
  <rss><channel>
    <item>
      <title><![CDATA[Shriram Finance profit jumps 18%, brokerages upgrade target raised - Economic Times]]></title>
      <link>https://economictimes.indiatimes.com/markets/shriram</link>
      <pubDate>Thu, 03 Dec 2026 06:15:00 GMT</pubDate>
      <source>Economic Times</source>
    </item>
    <item>
      <title>Nifty 50 surges to record high on strong FII buying inflows - Moneycontrol</title>
      <link>https://www.moneycontrol.com/news/nifty-surge</link>
      <pubDate>Thu, 03 Dec 2026 05:45:00 GMT</pubDate>
    </item>
    <item>
      <title>Stock plunges on SEBI penalty and weak earnings downgrade - Livemint</title>
      <link>javascript:alert(1)</link>
      <pubDate>Thu, 03 Dec 2026 05:00:00 GMT</pubDate>
    </item>
  </channel></rss>`;

  const parsed = parseGoogleNewsRss(sampleXml, 8);
  assert.equal(parsed.length, 3);
  assert.equal(parsed[0].sentiment, 'POSITIVE');
  assert.equal(parsed[0].source, 'Economic Times');
  assert.equal(parsed[1].sentiment, 'POSITIVE');
  assert.equal(parsed[2].sentiment, 'NEGATIVE');
  // Non-http(s) link must be stripped for XSS safety
  assert.equal(parsed[2].link, '');

  const posScore = scoreFinancialHeadline('HDFC Bank beats profit estimates, shares rally');
  assert.equal(posScore.sentiment, 'POSITIVE');
  const negScore = scoreFinancialHeadline('Tech shares tumble amid tariff headwinds and FII selling');
  assert.equal(negScore.sentiment, 'NEGATIVE');

  const summary = summarizeNewsSentiment('SHRIRAMFIN', parsed.slice(0, 2), 'LIVE_INTERNET_RSS');
  assert.equal(summary.verdict, 'POSITIVE');
  assert.ok(summary.score > 15);

  const alignConfirm = evaluateNewsTradeAlignment('BUY', 'POSITIVE', 'POSITIVE');
  assert.equal(alignConfirm.status, 'CONFIRMS');
  const alignWarn = evaluateNewsTradeAlignment('BUY', 'NEGATIVE', 'NEGATIVE');
  assert.equal(alignWarn.status, 'WARNS');
});

test('Backtester supports Option Buying, Option Selling, and Both modes with accurate CE/PE legs and budget limits', () => {
  const meta = NSE_FO_UNIVERSE.find((m) => m.symbol === 'ICICIBANK')!;
  const candles = createDeterministicSeries(180, 1180, 0.0012, 0.032);

  const baseCfg = {
    symbol: 'ICICIBANK',
    strategyMode: 'CONFLUENCE_4_PILLAR' as const,
    tradeMode: 'OPTION' as const,
    lotSize: meta.lotSize,
    strikeStep: meta.strikeStep,
    initialCapital: 1_000_000,
    riskPerTradePct: 1.5,
    slippageBps: 8,
    brokeragePerOrder: 20,
    sttAndChargesBps: 5,
    atrStopMultiplier: 1.5,
    rewardRiskTarget: 2.2,
    minConfluenceScore: 42,
    maxHoldingBars: 14,
  };

  const buyRes = runSwingBacktest(candles, { ...baseCfg, optionExecutionMode: 'BUY' }, 'LEADING', candles);
  assert.ok(buyRes.trades.length > 0);
  for (const t of buyRes.trades) {
    assert.equal(t.optionAction, 'BUY');
    assert.ok(t.optionContract?.startsWith('BUY '));
    // LONG -> BUY CE, SHORT -> BUY PE
    assert.equal(t.optionType, t.direction === 'LONG' ? 'CE' : 'PE');
  }

  const sellRes = runSwingBacktest(candles, { ...baseCfg, optionExecutionMode: 'SELL' }, 'LEADING', candles);
  assert.ok(sellRes.trades.length > 0);
  for (const t of sellRes.trades) {
    assert.equal(t.optionAction, 'SELL');
    assert.ok(t.optionContract?.startsWith('SELL '));
    // LONG -> SELL PE (bullish short put), SHORT -> SELL CE (bearish short call)
    assert.equal(t.optionType, t.direction === 'LONG' ? 'PE' : 'CE');
  }

  const bothRes = runSwingBacktest(candles, { ...baseCfg, optionExecutionMode: 'BOTH' }, 'LEADING', candles);
  assert.ok(bothRes.trades.length > 0);
  for (const t of bothRes.trades) {
    assert.ok(t.optionAction === 'BUY' || t.optionAction === 'SELL');
    if (t.optionAction === 'SELL') {
      assert.equal(t.optionType, t.direction === 'LONG' ? 'PE' : 'CE');
    } else {
      assert.equal(t.optionType, t.direction === 'LONG' ? 'CE' : 'PE');
    }
  }

  // Verify Portfolio Backtester Option Selling & Both respect strict cash/SPAN budget
  const barsCount = 260;
  const nifty = createDeterministicSeries(barsCount, 22000, 0.0005, 0.018);
  const bankIdx = createDeterministicSeries(barsCount, 48000, 0.0007, 0.02);
  const universeBars: Record<string, OhlcBar[]> = {
    NIFTY: nifty,
    ICICIBANK: createDeterministicSeries(barsCount, 1100, 0.0008, 0.032),
    HDFCBANK: createDeterministicSeries(barsCount, 1500, 0.0005, 0.028),
    SHRIRAMFIN: createDeterministicSeries(barsCount, 620, 0.0009, 0.036),
  };
  const pfSell = runMultiYearPortfolioBacktest(
    universeBars,
    { Banking: bankIdx, Financials: bankIdx },
    {
      budgetInr: 1_500_000,
      startDate: nifty[65].time,
      endDate: nifty[barsCount - 1].time,
      maxOpenPositions: 4,
      riskPerTradePct: 2.0,
      tradeMode: 'OPTION',
      optionExecutionMode: 'SELL',
      requireNiftyAlignment: false,
      requireSectorAlignment: false,
      slippageBps: 8,
      brokeragePerOrder: 20,
      maxHoldingBars: 14,
      minRankScore: 30,
    }
  );
  assert.ok(pfSell.trades.length > 0, 'Expected portfolio option selling trades');
  for (const t of pfSell.trades) {
    assert.equal(t.optionAction, 'SELL');
    assert.ok(t.optionContract?.startsWith('SELL '));
  }
  for (const pt of pfSell.equityCurve) {
    assert.ok(pt.cashInr >= -1, `Option Selling portfolio violated budget: ${pt.cashInr}`);
  }
  assert.ok(
    pfSell.maxDrawdownPct < 60,
    `Option Selling mark-to-market drawdown should preserve SPAN margin, got ${pfSell.maxDrawdownPct}%`
  );
});

test('Risk engine enforces daily circuit breaker, portfolio heat caps, and Stock vs Option sizing', () => {
  const meta = NSE_FO_UNIVERSE.find((m) => m.symbol === 'NIFTY')!;
  const candles = createDeterministicSeries(100, 24500, 0.002, 0.02);
  const signal = analyzeInstrument(meta, candles);

  const profile: RiskProfile = {
    accountCapital: 1_000_000,
    riskPerTradePct: 1.5,
    maxDailyLossPct: 3.0,
    maxOpenHeatPct: 5.0,
    maxSectorExposurePct: 35,
    minRiskReward: 1.5,
    sizingMethod: 'FIXED_FRACTIONAL',
  };

  const okCheck = evaluatePositionRisk(signal, profile, [], 0, 'OPTION');
  assert.equal(okCheck.approved, true);
  assert.equal(okCheck.quantity % meta.lotSize, 0);

  const stockCheck = evaluatePositionRisk(signal, profile, [], 0, 'STOCK');
  assert.equal(stockCheck.approved, true);
  assert.ok(stockCheck.quantity >= 1);

  const blockedCheck = evaluatePositionRisk(signal, profile, [], -35_000, 'OPTION');
  assert.equal(blockedCheck.approved, false);
  assert.ok(blockedCheck.blockers.length > 0);
});

test('CSV export neutralizes formula injection prefixes', () => {
  const meta = NSE_FO_UNIVERSE[0];
  const signal = analyzeInstrument(meta, createDeterministicSeries(80, 24000, 0.001));
  signal.symbol = '=HYPERLINK("http://evil")';
  const csv = buildSignalsCsv([signal]);
  assert.ok(csv.includes(`"'=HYPERLINK`));
});

test('Yahoo real-time PricingData protobuf decoder parses live NSE frames and rejects malformed payloads', () => {
  const realNiftyFrame =
    'CgVeTlNFSRVNm8hGGNCHr/LHaCoDTlNJMAk4AUUZJfQ8ZQDQ9EDYAQT1AgDQ9ED9Ahkl9Dw=';
  const decoded = decodeYahooPricingData(realNiftyFrame);
  assert.ok(decoded !== null, 'Expected valid decoded Nifty tick');
  assert.equal(decoded!.id, '^NSEI');
  assert.equal(decoded!.price, 25677.65);
  assert.equal(decoded!.timeMs, 1796355777000);
  assert.equal(decoded!.changePercent, 0.03);
  assert.equal(decoded!.change, 7.65);

  assert.equal(decodeYahooPricingData(''), null);
  assert.equal(decodeYahooPricingData('!!!not-valid-protobuf!!!'), null);
  assert.equal(decodeYahooPricingData('Cg=='), null);
});

test('Live stream tick reducer is idempotent, monotonic, and patches rightmost candle immutably', () => {
  const baseTick: LiveQuoteTick = {
    symbol: 'NIFTY',
    yahooSymbol: '^NSEI',
    price: 25677.65,
    prevClose: 25670.0,
    change: 7.65,
    changePct: 0.03,
    dayVolume: 1_800_000,
    timestampMs: 1_796_355_777_000,
    source: 'YAHOO_WS_STREAM',
  };

  const state1 = mergeTickIntoQuotes({}, baseTick);
  assert.equal(state1['NIFTY'].price, 25677.65);

  // Duplicate tick returns exact same state reference (idempotent)
  const dupState = mergeTickIntoQuotes(state1, { ...baseTick });
  assert.equal(dupState, state1);

  // Stale out-of-order tick is ignored
  const staleState = mergeTickIntoQuotes(state1, {
    ...baseTick,
    price: 25600.0,
    timestampMs: baseTick.timestampMs - 5,
  });
  assert.equal(staleState, state1);

  // Newer millisecond tick wins
  const newerTick: LiveQuoteTick = {
    ...baseTick,
    price: 25684.2,
    change: 14.2,
    changePct: 0.06,
    timestampMs: baseTick.timestampMs + 1,
  };
  const state2 = mergeTickBatch(state1, [newerTick]);
  assert.equal(state2['NIFTY'].price, 25684.2);

  // Candle patching does not mutate input array and expands high/low properly
  const candles = createDeterministicSeries(10, 25600, 0.0005, 0.002);
  const prevLastClose = candles[candles.length - 1].close;
  const patched = applyLiveTickToCandles(candles, {
    ...newerTick,
    price: prevLastClose + 120,
    dayVolume: 9_999_999,
  });
  assert.notEqual(patched, candles);
  assert.equal(candles[candles.length - 1].close, prevLastClose, 'Original candles must not be mutated');
  assert.equal(patched[patched.length - 1].close, Number((prevLastClose + 120).toFixed(2)));
  assert.ok(patched[patched.length - 1].high >= patched[patched.length - 1].close);
  assert.equal(patched[patched.length - 1].volume, 9_999_999);

  // Deterministic millisecond IST formatter (03:45:12.007 UTC = 09:15:12.007 IST)
  assert.equal(formatIstTimeMs(Date.UTC(2026, 0, 1, 3, 45, 12, 7)), '09:15:12.007');
});

test('Custom Strategy Engine sanitizes rules, enforces 6 indicator groups, and computes custom SL/Targets', () => {
  const sanitized = sanitizeCustomStrategy({
    name: '  My Alpha Rules  ',
    buySell: {
      allowBuy: true,
      allowSell: false,
      minConditionsToTrigger: 99,
      emaInteractionMode: 'INVALID_ENUM' as unknown as 'ANY',
      requirePriceAboveEma20ForBuy: true,
      requirePriceBelowEma20ForSell: false,
      requireUptrendEma100ForBuy: false,
      exitOnReverseTrigger: true,
    },
    slTarget: {
      slMethod: 'FIXED_PCT',
      atrStopMult: 99,
      fixedSlPct: 2.5,
      targetMethod: 'RR_MULTIPLE',
      rewardRiskRatio: 2.0,
      fixedTargetPct: 6,
      partialBookAtT1: true,
      moveSlToBreakevenAfterT1: true,
      maxHoldingBars: 14,
    },
  });

  assert.equal(sanitized.name, 'My Alpha Rules');
  assert.equal(sanitized.buySell.minConditionsToTrigger, 5);
  assert.equal(sanitized.buySell.emaInteractionMode, 'ANY');
  assert.equal(sanitized.slTarget.atrStopMult, 4.0);
  assert.equal(sanitized.slTarget.slMethod, 'FIXED_PCT');

  const meta = NSE_FO_UNIVERSE.find((m) => m.symbol === 'ICICIBANK')!;
  const candles = createDeterministicSeries(160, 1200, 0.0022, 0.025);
  const baseSignal = analyzeInstrument(meta, candles);

  const customLevels = resolveCustomSlTarget({
    direction: 'LONG',
    entryPrice: 1200,
    atr: 24,
    candles,
    yearlyPivots: baseSignal.royston.yearlyPivots,
    strategy: sanitized,
  });
  assert.equal(customLevels.stopLoss, 1170);
  assert.equal(customLevels.target2, 1260);
  assert.ok(customLevels.stopLossSource.includes('Custom Fixed 2.5% SL'));
  assert.ok(customLevels.target2Source.includes('Custom 2R Target'));

  // Strict sector rotation filter should convert mismatched sector into WATCH
  const strictStrategy = sanitizeCustomStrategy({
    ...DEFAULT_STRATEGY_TEMPLATE,
    name: 'Strict Leading Only',
    sectorRotation: {
      enforceStrictFilter: true,
      buyAllowedQuadrants: ['LEADING'],
      sellAllowedQuadrants: ['LAGGING'],
    },
    slTarget: {
      ...DEFAULT_STRATEGY_TEMPLATE.slTarget,
      slMethod: 'FIXED_PCT',
      fixedSlPct: 2.0,
      targetMethod: 'RR_MULTIPLE',
      rewardRiskRatio: 2.5,
    },
  });
  const laggingSignal = { ...baseSignal, sectorQuadrant: 'LAGGING' as const, action: 'BUY' as const };
  const rejected = evaluateSignalWithStrategy(laggingSignal, strictStrategy);
  assert.equal(rejected.action, 'WATCH');

  const leadingSignal = { ...baseSignal, sectorQuadrant: 'LEADING' as const, action: 'BUY' as const };
  const evaluated = evaluateSignalWithStrategy(leadingSignal, strictStrategy);
  assert.ok(evaluated.stopLossSource.includes('Custom Fixed'));
  assert.ok(evaluated.target2Source.includes('2.5R'));
});

test('Instant Stock & Option Search matches both underlying stocks and CE/PE option strikes', () => {
  const metas = NSE_FO_UNIVERSE.slice(0, 6);
  const signals = metas.map((meta, idx) =>
    analyzeInstrument(meta, createDeterministicSeries(100, 1000 + idx * 500, 0.001, 0.02))
  );

  const stockHits = searchStocksAndOptions('NIFTY', signals, {}, 10);
  assert.ok(stockHits.some((r) => r.kind === 'STOCK' && r.symbol === 'NIFTY'));
  assert.ok(stockHits.some((r) => r.kind === 'OPTION' && r.symbol === 'NIFTY' && r.optionType === 'CE'));

  const ceHits = searchStocksAndOptions('NIFTY CE', signals, {}, 12);
  assert.ok(ceHits.length > 0);
  assert.equal(ceHits[0].symbol, 'NIFTY');
  assert.ok(
    ceHits.every((r) => r.kind === 'OPTION' && r.optionType === 'CE' && r.symbol.includes('NIFTY'))
  );
});

test('Swing Backtester executes CUSTOM_STRATEGY end-to-end with saved indicator conditions', () => {
  const candles = createDeterministicSeries(200, 1180, 0.0015, 0.032);
  const customStrategy = sanitizeCustomStrategy({
    ...BUILTIN_CUSTOM_STRATEGIES[0],
    buySell: {
      ...BUILTIN_CUSTOM_STRATEGIES[0].buySell,
      minConditionsToTrigger: 1,
      emaInteractionMode: 'ANY',
      requirePriceAboveEma20ForBuy: false,
      requirePriceBelowEma20ForSell: false,
      requireUptrendEma100ForBuy: false,
    },
    volumeDot: {
      ...BUILTIN_CUSTOM_STRATEGIES[0].volumeDot,
      mode: 'IGNORE',
    },
    orderBlock: {
      ...BUILTIN_CUSTOM_STRATEGIES[0].orderBlock,
      mode: 'IGNORE',
    },
    rsiDivergence: {
      ...BUILTIN_CUSTOM_STRATEGIES[0].rsiDivergence,
      mode: 'PREFERRED',
    },
    sectorRotation: {
      ...BUILTIN_CUSTOM_STRATEGIES[0].sectorRotation,
      enforceStrictFilter: false,
    },
    slTarget: {
      slMethod: 'ATR_MULTIPLE',
      atrStopMult: 2.0,
      fixedSlPct: 2.0,
      targetMethod: 'RR_MULTIPLE',
      rewardRiskRatio: 2.2,
      fixedTargetPct: 5.0,
      partialBookAtT1: true,
      moveSlToBreakevenAfterT1: true,
      maxHoldingBars: 15,
    },
  });

  const bt = runSwingBacktest(
    candles,
    {
      symbol: 'ICICIBANK',
      strategyMode: 'CUSTOM_STRATEGY',
      customStrategy,
      initialCapital: 1_000_000,
      riskPerTradePct: 1.5,
      slippageBps: 8,
      brokeragePerOrder: 20,
      sttAndChargesBps: 5,
      atrStopMultiplier: 2.0,
      rewardRiskTarget: 2.2,
      minConfluenceScore: 30,
      maxHoldingBars: 15,
    },
    'LEADING',
    candles
  );

  assert.ok(bt.equityCurve.length > 50);
  assert.ok(bt.trades.length > 0, 'Expected CUSTOM_STRATEGY backtest to generate trades');
  for (const t of bt.trades) {
    assert.ok(t.stopLossSource?.includes('Custom'));
    assert.ok(t.targetSource?.includes('Custom'));
  }
});

test('Trading AI 1.0 Modules 3 & 4: 50% Expected Move Strike Offset formula & 9-metric Contract Validation with liquidity fallback', () => {
  // Exact CE Example from specification: Price 100, Target 150 -> Move 50, Offset 25 -> 125 CE
  const ceVal = selectAndValidateOptionContract({
    symbol: 'TESTEQ',
    currentPrice: 100,
    targetPrice: 150,
    optionType: 'CE',
    strikeStep: 5,
    atr: 6,
    lotSize: 100,
    avgDailyStockVolume: 8_000_000,
    config: {
      ...DEFAULT_TRADING_AI_MODULES.optionsStrike,
      strikeOffsetPct: 50,
      validateLiquidity: false,
    },
  });
  assert.equal(ceVal.expectedMove, 50);
  assert.equal(ceVal.strikeOffset, 25);
  assert.equal(ceVal.calculatedStrike, 125);
  assert.equal(ceVal.selectedStrike, 125);
  assert.equal(ceVal.checks.length, 9, 'Must validate all 9 required option contract metrics');

  // Exact PE Example from specification: Price 100, Target 50 -> Move 50, Offset 25 -> 75 PE
  const peVal = selectAndValidateOptionContract({
    symbol: 'TESTEQ',
    currentPrice: 100,
    targetPrice: 50,
    optionType: 'PE',
    strikeStep: 5,
    atr: 6,
    lotSize: 100,
    avgDailyStockVolume: 8_000_000,
    config: {
      ...DEFAULT_TRADING_AI_MODULES.optionsStrike,
      strikeOffsetPct: 50,
      validateLiquidity: false,
    },
  });
  assert.equal(peVal.expectedMove, 50);
  assert.equal(peVal.strikeOffset, 25);
  assert.equal(peVal.calculatedStrike, 75);
  assert.equal(peVal.selectedStrike, 75);

  // Illiquid deep-OTM calculated strike triggers automatic liquid fallback with explanation
  const fallbackVal = selectAndValidateOptionContract({
    symbol: 'TESTEQ',
    currentPrice: 100,
    targetPrice: 150,
    optionType: 'CE',
    strikeStep: 5,
    atr: 2,
    lotSize: 100,
    avgDailyStockVolume: 1_200_000,
    config: {
      ...DEFAULT_TRADING_AI_MODULES.optionsStrike,
      strikeOffsetPct: 50,
      validateLiquidity: true,
    },
  });
  assert.equal(fallbackVal.calculatedStrike, 125);
  assert.equal(fallbackVal.usedFallback, true, 'Expected illiquid deep OTM strike to trigger liquid fallback');
  assert.ok(fallbackVal.selectedStrike < fallbackVal.calculatedStrike);
  assert.ok(fallbackVal.fallbackReason && fallbackVal.fallbackReason.includes('shifted to nearest liquid'));
});

test('Trading AI 1.0 Modules 1 & 2: Non-repainting RSI(6,5,5,60/40) Divergence & Inverse Safety Net (Weekly CRITICAL > Daily HIGH, Recommendations Only)', () => {
  // Construct synthetic series with a clean confirmed Regular Bearish RSI(6) divergence (Higher Close, Lower RSI >= 60)
  const bars: OhlcBar[] = [];
  const startMs = Date.UTC(2025, 0, 1);
  const closes = [
    100, 101, 102, 103, 104, 105, 106, 107, 108, 109,
    110, 113, 117, 122, 128, 136, // Strong sharp surge -> Peak 1 at index 15 (high RSI > 80)
    132, 127, 124, 122, 121, 123, // Pullback (lookback 5 confirms Peak 1)
    125, 128, 130, 133, 136, 139, // Slower grind to Higher High -> Peak 2 at index 27 (price 139 > 136, lower RSI)
    137, 135, 133, 131, 129, 128, // 5+ lower closes after index 27 -> confirms Peak 2 at index 32
  ];
  for (let i = 0; i < closes.length; i++) {
    const c = closes[i];
    const d = new Date(startMs + i * 86_400_000).toISOString().slice(0, 10);
    bars.push({
      time: d,
      timestamp: startMs + i * 86_400_000,
      open: c - 0.5,
      high: c + 1,
      low: c - 1,
      close: c,
      volume: 2_000_000,
    });
  }

  const divs = detectConfirmedRsiDivergences(bars, DEFAULT_TRADING_AI_MODULES.rsiDivergence, '1D');
  const bearish = divs.find((d) => d.direction === 'BEARISH');
  assert.ok(bearish, 'Expected confirmed Regular Bearish RSI(6) divergence');
  assert.equal(bearish!.confirmed, true);
  assert.equal(bearish!.confirmIndex, bearish!.endIndex + 5, 'Must confirm strictly at pivot + lookback(5)');

  // Truncating before confirmation bar must emit ZERO unconfirmed/repainting signals
  const unfinishedBars = bars.slice(0, bearish!.confirmIndex);
  const unfinishedDivs = detectConfirmedRsiDivergences(
    unfinishedBars,
    DEFAULT_TRADING_AI_MODULES.rsiDivergence,
    '1D'
  );
  assert.equal(
    unfinishedDivs.some((d) => d.endIndex === bearish!.endIndex),
    false,
    'Must never rely on unfinished or repainting signals'
  );

  // CE position exits on confirmed Daily bearish divergence; PE position does NOT exit on bearish divergence
  const ceSafety = evaluateInverseRsiSafetyNet({
    positionSide: 'CE',
    dailyBars: bars,
    weeklyBars: bars, // Pass same bars as weekly to verify Weekly CRITICAL Priority 1 + Daily HIGH Priority 2 ordering
    config: DEFAULT_TRADING_AI_MODULES,
  });
  assert.equal(ceSafety.shouldExit, true);
  assert.equal(ceSafety.severity, 'CRITICAL');
  assert.equal(ceSafety.autoExecuteOrders, false);
  assert.equal(ceSafety.alerts.length, 2);
  assert.equal(ceSafety.alerts[0].timeframe, '1W');
  assert.equal(ceSafety.alerts[0].priority, 1);
  assert.equal(ceSafety.alerts[0].overridesEntryScore, true);
  assert.equal(ceSafety.alerts[0].recommendationOnly, true);
  assert.equal(ceSafety.alerts[1].timeframe, '1D');
  assert.equal(ceSafety.alerts[1].priority, 2);

  const peSafety = evaluateInverseRsiSafetyNet({
    positionSide: 'PE',
    dailyBars: bars,
    weeklyBars: [],
    config: DEFAULT_TRADING_AI_MODULES,
  });
  assert.equal(peSafety.shouldExit, false, 'Bearish divergence must not trigger PE exit');

  // Weekly aggregation preserves causal week-end timestamps
  const weekly = aggregateDailyToWeekly(createDeterministicSeries(60, 1000, 0.001));
  assert.ok(weekly.length >= 8 && weekly.length < 15);
});

test('Trading AI 1.0 Module 5: Live Position Monitor separates underlying vs option targets and computes accurate states', () => {
  const meta = NSE_FO_UNIVERSE.find((m) => m.symbol === 'ICICIBANK')!;
  const candles = createDeterministicSeries(120, 1200, 0.001, 0.02);
  const signal = analyzeInstrument(meta, candles);

  const basePos: PaperPosition = {
    id: 'POS-TEST-1',
    symbol: 'ICICIBANK',
    sector: 'Banking',
    direction: 'LONG',
    instrumentType: 'OPTION',
    contractLabel: 'ICICIBANK 1240 CE (Monthly)',
    lots: 1,
    lotSize: meta.lotSize,
    quantity: meta.lotSize,
    entryPrice: 40,
    currentPrice: 46,
    stopLoss: 26,
    target: 64,
    underlyingEntryPrice: 1200,
    underlyingStopLoss: 1160,
    underlyingTarget: 1280,
    optionType: 'CE',
    strike: 1240,
    riskInr: 14000,
    unrealizedPnl: 6000,
    openedAt: '10:00:00',
  };

  const holdMon = evaluateLivePositionMonitor({
    position: basePos,
    signal,
    currentUnderlyingPrice: 1215,
    strikeStep: meta.strikeStep,
  });
  assert.equal(holdMon.underlyingTarget, 1280);
  assert.equal(holdMon.optionTarget, 64);
  assert.notEqual(holdMon.underlyingTarget, holdMon.optionTarget);
  assert.equal(holdMon.underlyingStopLoss, 1160);
  assert.equal(holdMon.optionStopLoss, 26);

  const targetMon = evaluateLivePositionMonitor({
    position: basePos,
    signal,
    currentUnderlyingPrice: 1285,
    strikeStep: meta.strikeStep,
  });
  assert.equal(targetMon.positionState, 'TARGET HIT');

  const slMon = evaluateLivePositionMonitor({
    position: basePos,
    signal,
    currentUnderlyingPrice: 1155,
    strikeStep: meta.strikeStep,
  });
  assert.equal(slMon.positionState, 'STOP LOSS HIT');
});

test('Full Portfolio Backtester executes saved Trading AI 1.0 strategy with RSI(6) Safety Net & 50% Expected Move Strike Selection', () => {
  assert.equal(TRADING_AI_1_0_STRATEGY.tradingAiModules?.rsiDivergence.period, 6);
  assert.equal(TRADING_AI_1_0_STRATEGY.tradingAiModules?.optionsStrike.strikeOffsetPct, 50);
  assert.equal(TRADING_AI_1_0_STRATEGY.tradingAiModules?.rsiSafetyNet.enabled, true);
  assert.equal(TRADING_AI_1_0_STRATEGY.tradingAiModules?.rsiSafetyNet.autoExecuteOrders, false);

  const barsCount = 260;
  const nifty = createDeterministicSeries(barsCount, 22000, 0.0005, 0.018);
  const bankIdx = createDeterministicSeries(barsCount, 48000, 0.0007, 0.02);
  const universeBars: Record<string, OhlcBar[]> = {
    NIFTY: nifty,
    ICICIBANK: createDeterministicSeries(barsCount, 1100, 0.0008, 0.032),
    HDFCBANK: createDeterministicSeries(barsCount, 1500, 0.0005, 0.028),
    SHRIRAMFIN: createDeterministicSeries(barsCount, 620, 0.0009, 0.036),
  };

  const pfCustom = runMultiYearPortfolioBacktest(
    universeBars,
    { Banking: bankIdx, Financials: bankIdx },
    {
      budgetInr: 1_000_000,
      startDate: nifty[65].time,
      endDate: nifty[barsCount - 1].time,
      maxOpenPositions: 4,
      riskPerTradePct: 2.0,
      tradeMode: 'OPTION',
      optionExecutionMode: 'BUY',
      requireNiftyAlignment: false,
      requireSectorAlignment: false,
      slippageBps: 8,
      brokeragePerOrder: 20,
      maxHoldingBars: 18,
      minRankScore: 30,
      customStrategy: TRADING_AI_1_0_STRATEGY,
    }
  );

  assert.ok(pfCustom.slTargetBenchmark.formulaName.includes('Trading AI 1.0'));
  assert.ok(pfCustom.trades.length > 0, 'Expected Trading AI 1.0 portfolio backtest to execute trades');
  for (const pt of pfCustom.equityCurve) {
    assert.ok(pt.cashInr >= -1, `Trading AI 1.0 portfolio violated cash budget: ${pt.cashInr}`);
  }
});



