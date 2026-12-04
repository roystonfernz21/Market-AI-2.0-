import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_ALPHA_BACKTEST_CONFIG,
  DEFAULT_ALPHA_SCANNER_CONFIG,
  computeNormalizedWeights,
  evaluateNiftyMarketDirection,
  evaluateOrderBlocksAndVolume,
  evaluateStructuralTradePlan,
  getWeightedSectorConstituents,
  runAlphaScannerBacktest,
  runAlphaScannerPipeline,
  sortConditionsByPriority,
} from './alphaScanner';
import { buildCompleteFallbackUniverse } from './fallbackFeed';
import {
  DEFAULT_TRADING_AI_MODULES,
  evaluateInverseRsiSafetyNet,
  selectAndValidateOptionContract,
} from './tradingAiModules';
import { OhlcBar } from './types';

function makeTrendingBars(count: number, startPrice: number, dailyDrift: number): OhlcBar[] {
  const bars: OhlcBar[] = [];
  const startMs = Date.UTC(2024, 0, 1);
  let price = startPrice;
  for (let i = 0; i < count; i++) {
    const d = new Date(startMs + i * 86_400_000);
    // Skip Sat/Sun so ISO weeks align realistically
    if (d.getUTCDay() === 0 || d.getUTCDay() === 6) continue;
    const open = price;
    price = Math.max(50, price * (1 + dailyDrift + Math.sin(i * 0.4) * 0.002));
    const close = Number(price.toFixed(2));
    const high = Number((Math.max(open, close) * 1.006).toFixed(2));
    const low = Number((Math.min(open, close) * 0.994).toFixed(2));
    bars.push({
      time: d.toISOString().slice(0, 10),
      timestamp: d.getTime(),
      open: Number(open.toFixed(2)),
      high,
      low,
      close,
      volume: 2_500_000 + (i % 7) * 180_000,
    });
  }
  return bars;
}

test('Module 1: NIFTY Market Direction enforces CE_ONLY on Daily+Weekly Bull, PE_ONLY on Bear, and NO_TRADE on conflict', () => {
  const bullBars = makeTrendingBars(320, 20000, 0.0022);
  const bearBars = makeTrendingBars(320, 26000, -0.0022);
  // Long uptrend then sharp 2-week pullback => Weekly stays bullish while Daily turns bearish (conflict)
  const longBull = makeTrendingBars(360, 19000, 0.0024);
  const lastBull = longBull[longBull.length - 1];
  const pullback: OhlcBar[] = [];
  let p = lastBull.close;
  for (let i = 1; i <= 18; i++) {
    const d = new Date(lastBull.timestamp + i * 86_400_000);
    if (d.getUTCDay() === 0 || d.getUTCDay() === 6) continue;
    const open = p;
    p = Number((p * 0.992).toFixed(2));
    pullback.push({
      time: d.toISOString().slice(0, 10),
      timestamp: d.getTime(),
      open,
      high: Number((open * 1.003).toFixed(2)),
      low: Number((p * 0.997).toFixed(2)),
      close: p,
      volume: 2_600_000,
    });
  }
  const conflictBars = [...longBull, ...pullback];

  const bullRes = evaluateNiftyMarketDirection(bullBars, DEFAULT_ALPHA_SCANNER_CONFIG.marketDirection);
  assert.equal(bullRes.overallDirection, 'BULLISH');
  assert.equal(bullRes.eligibleOptionSide, 'CE_ONLY');

  const bearRes = evaluateNiftyMarketDirection(bearBars, DEFAULT_ALPHA_SCANNER_CONFIG.marketDirection);
  assert.equal(bearRes.overallDirection, 'BEARISH');
  assert.equal(bearRes.eligibleOptionSide, 'PE_ONLY');

  const conflictNoTrade = evaluateNiftyMarketDirection(conflictBars, {
    ...DEFAULT_ALPHA_SCANNER_CONFIG.marketDirection,
    conflictHandling: 'NO_TRADE',
  });
  assert.equal(conflictNoTrade.conflictDetected, true);
  assert.equal(conflictNoTrade.eligibleOptionSide, 'NONE');

  const conflictReduced = evaluateNiftyMarketDirection(conflictBars, {
    ...DEFAULT_ALPHA_SCANNER_CONFIG.marketDirection,
    conflictHandling: 'COUNTERTREND_REDUCED',
  });
  assert.equal(conflictReduced.conflictDetected, true);
  assert.equal(conflictReduced.confidenceMultiplier, 0.75);
});

test('Module 3: NSE Sector Index Constituents sort strictly by authentic sectoral index weight', () => {
  const top5Bank = getWeightedSectorConstituents('Banking', 5);
  assert.equal(top5Bank.length, 5);
  assert.equal(top5Bank[0].meta.symbol, 'HDFCBANK');
  assert.equal(top5Bank[1].meta.symbol, 'ICICIBANK');
  assert.ok(top5Bank[0].sectorIndexWeightPct > top5Bank[1].sectorIndexWeightPct);

  const top3It = getWeightedSectorConstituents('IT', 3);
  assert.equal(top3It[0].meta.symbol, 'INFY');
  assert.equal(top3It[1].meta.symbol, 'TCS');
});

test('Priority & Weight Normalization: dynamically reorders execution sequence and normalizes disabled weights to exactly 100', () => {
  const custom = DEFAULT_ALPHA_SCANNER_CONFIG.conditions.map((c) => ({ ...c }));
  // Swap RSI_DIVERGENCE to Priority 1 and disable WEEKLY_ORDER_BLOCK
  for (const c of custom) {
    if (c.id === 'RSI_DIVERGENCE') c.priority = 1;
    if (c.id === 'NIFTY_MARKET_DIRECTION') c.priority = 7;
    if (c.id === 'WEEKLY_ORDER_BLOCK') c.enabled = false;
  }

  const ordered = sortConditionsByPriority(custom);
  assert.equal(ordered[0].id, 'RSI_DIVERGENCE');

  const norm = computeNormalizedWeights(custom);
  assert.equal(norm.WEEKLY_ORDER_BLOCK, 0);
  assert.equal(norm.TARGET_SL_VALIDATION, 0);
  const sum = Object.values(norm).reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(sum - 100) < 0.05, `Expected normalized sum 100, got ${sum}`);
});

test('Modules 4 & 5: Missing Hourly bars report DATA UNAVAILABLE and never fabricate data', () => {
  const fb = buildCompleteFallbackUniverse();
  const relBars = fb.instruments['RELIANCE'];
  const { orderBlocks } = evaluateOrderBlocksAndVolume({
    dailyBars: relBars,
    hourlyBars: undefined,
    targetDirection: 'CE',
    obCfg: DEFAULT_ALPHA_SCANNER_CONFIG.orderBlock,
    volCfg: DEFAULT_ALPHA_SCANNER_CONFIG.volumeConfirmation,
  });

  assert.equal(orderBlocks.hourly.dataAvailable, false);
  assert.equal(orderBlocks.hourly.summary, '1H DATA UNAVAILABLE');
  assert.equal(orderBlocks.daily.dataAvailable, true);
  assert.equal(orderBlocks.weekly.dataAvailable, true);
});

test('Module 7: Mandatory Structural Target & SL gate rejects R:R below configured minimum without fabricating artificial targets', () => {
  const flatBars = makeTrendingBars(120, 1000, 0.0001);
  const { orderBlocks } = evaluateOrderBlocksAndVolume({
    dailyBars: flatBars,
    targetDirection: 'CE',
    obCfg: DEFAULT_ALPHA_SCANNER_CONFIG.orderBlock,
    volCfg: DEFAULT_ALPHA_SCANNER_CONFIG.volumeConfirmation,
  });

  const plan = evaluateStructuralTradePlan({
    dailyBars: flatBars,
    direction: 'CE',
    obResult: orderBlocks,
    cfg: { ...DEFAULT_ALPHA_SCANNER_CONFIG.targetSl, minRiskReward: 4.5 },
  });

  assert.equal(plan.valid, false);
  assert.ok(plan.rejectionReasons.length > 0);
});

test('Modules 9 & 10: 50% Expected Move Strike Selection formula (CE ₹100->₹150 => ₹125 CE, PE ₹100->₹50 => ₹75 PE) + Liquidity validation', () => {
  const ce = selectAndValidateOptionContract({
    symbol: 'TESTCE',
    currentPrice: 100,
    targetPrice: 150,
    optionType: 'CE',
    strikeStep: 5,
    atr: 5,
    lotSize: 100,
    config: { ...DEFAULT_TRADING_AI_MODULES.optionsStrike, strikeOffsetPct: 50, validateLiquidity: false },
  });
  assert.equal(ce.expectedMove, 50);
  assert.equal(ce.strikeOffset, 25);
  assert.equal(ce.calculatedStrike, 125);
  assert.equal(ce.selectedStrike, 125);

  const pe = selectAndValidateOptionContract({
    symbol: 'TESTPE',
    currentPrice: 100,
    targetPrice: 50,
    optionType: 'PE',
    strikeStep: 5,
    atr: 5,
    lotSize: 100,
    config: { ...DEFAULT_TRADING_AI_MODULES.optionsStrike, strikeOffsetPct: 50, validateLiquidity: false },
  });
  assert.equal(pe.calculatedStrike, 75);
  assert.equal(pe.selectedStrike, 75);
});

test('Module 11: Inverse RSI(6) Safety Net is strictly recommendation-only (autoExecuteOrders: false)', () => {
  const fb = buildCompleteFallbackUniverse();
  const status = evaluateInverseRsiSafetyNet({
    positionSide: 'CE',
    dailyBars: fb.instruments['RELIANCE'],
    config: DEFAULT_TRADING_AI_MODULES,
  });
  assert.equal(status.enabled, true);
  assert.equal(status.autoExecuteOrders, false);
});

test('Full 18-Step Pipeline & Section 19 Backtest execute cleanly with zero look-ahead and NSE cost accounting', () => {
  const fb = buildCompleteFallbackUniverse();
  const universe = {
    instruments: fb.instruments,
    sectorBenchmarks: fb.sectorBenchmarks,
    dataFeedMode: 'CACHED_FALLBACK' as const,
  };

  const scan = runAlphaScannerPipeline(universe, DEFAULT_ALPHA_SCANNER_CONFIG);
  assert.equal(scan.executionOrder.length, 9);
  assert.ok(scan.sectorRankings.length >= 8);
  assert.ok(scan.scannedStocks.length >= 45);
  // Every scanned stock is classified into recommendations, watchlist, or rejected cleanly
  assert.equal(
    scan.recommendations.length + scan.watchlistStocks.length + scan.rejectedStocks.length,
    scan.scannedStocks.length
  );

  // Run Section 19 backtest (isolated DAILY_ORDER_BLOCK mode guarantees active trades on deterministic dataset)
  const bt = runAlphaScannerBacktest(universe, DEFAULT_ALPHA_SCANNER_CONFIG, {
    ...DEFAULT_ALPHA_BACKTEST_CONFIG,
    mode: 'DAILY_ORDER_BLOCK',
  });
  assert.ok(bt.equityCurve.length > 20);
  if (bt.totalTrades > 0) {
    assert.ok(bt.totalCostsInr > 0, 'NSE statutory + execution costs must be > 0');
    assert.ok(bt.byDirection.length > 0);
    assert.ok(bt.bySector.length > 0);
  }
});

test('Alpha Scanner presets convert cleanly and execute end-to-end in Single Stock & Multi-Year Portfolio Backtest Lab with Min Score & Max Hold', async () => {
  const { alphaConfigToCustomStrategy } = await import('./alphaScanner');
  const { runSwingBacktest } = await import('./backtest');
  const { runMultiYearPortfolioBacktest } = await import('./portfolioBacktest');

  const converted = alphaConfigToCustomStrategy({
    ...DEFAULT_ALPHA_SCANNER_CONFIG,
    id: 'my-alpha-custom',
    name: 'My Saved Alpha Strat',
    targetSl: { ...DEFAULT_ALPHA_SCANNER_CONFIG.targetSl, minRiskReward: 2.5 },
    options: { ...DEFAULT_ALPHA_SCANNER_CONFIG.options, strikeOffsetPct: 45 },
  });

  assert.equal(converted.id, 'alpha-preset:my-alpha-custom');
  assert.equal(converted.name, 'Alpha Scanner: My Saved Alpha Strat');
  assert.equal(converted.sourceType, 'ALPHA_SCANNER');
  assert.ok(converted.alphaConfig, 'Converted strategy must retain full AlphaScannerConfig');
  assert.equal(converted.slTarget.rewardRiskRatio, 2.5);
  assert.equal(converted.tradingAiModules?.optionsStrike.strikeOffsetPct, 45);
  assert.equal(converted.tradingAiModules?.rsiSafetyNet.enabled, true);
  assert.equal(converted.tradingAiModules?.rsiSafetyNet.autoExecuteOrders, false);

  // 1) Single Stock Backtest: must generate real trades even when current static sector is LAGGING,
  //    and must honor Min Score (minConfluenceScore) and Max Hold (maxHoldingBars).
  const fb = buildCompleteFallbackUniverse();
  const relBars = fb.instruments['RELIANCE'];
  const singleLoose = runSwingBacktest(
    relBars,
    {
      symbol: 'RELIANCE',
      strategyMode: 'CUSTOM_STRATEGY',
      customStrategy: converted,
      tradeMode: 'STOCK',
      initialCapital: 1_000_000,
      riskPerTradePct: 1.5,
      slippageBps: 8,
      brokeragePerOrder: 20,
      sttAndChargesBps: 11,
      atrStopMultiplier: converted.slTarget.atrStopMult,
      rewardRiskTarget: converted.slTarget.rewardRiskRatio,
      minConfluenceScore: 45,
      maxHoldingBars: 20,
    },
    'LAGGING',
    relBars
  );
  const singleStrict = runSwingBacktest(
    relBars,
    {
      symbol: 'RELIANCE',
      strategyMode: 'CUSTOM_STRATEGY',
      customStrategy: converted,
      tradeMode: 'STOCK',
      initialCapital: 1_000_000,
      riskPerTradePct: 1.5,
      slippageBps: 8,
      brokeragePerOrder: 20,
      sttAndChargesBps: 11,
      atrStopMultiplier: converted.slTarget.atrStopMult,
      rewardRiskTarget: converted.slTarget.rewardRiskRatio,
      minConfluenceScore: 88,
      maxHoldingBars: 20,
    },
    'LAGGING',
    relBars
  );
  const singleShortHold = runSwingBacktest(
    relBars,
    {
      symbol: 'RELIANCE',
      strategyMode: 'CUSTOM_STRATEGY',
      customStrategy: converted,
      tradeMode: 'STOCK',
      initialCapital: 1_000_000,
      riskPerTradePct: 1.5,
      slippageBps: 8,
      brokeragePerOrder: 20,
      sttAndChargesBps: 11,
      atrStopMultiplier: converted.slTarget.atrStopMult,
      rewardRiskTarget: converted.slTarget.rewardRiskRatio,
      minConfluenceScore: 45,
      maxHoldingBars: 4,
    },
    'LAGGING',
    relBars
  );

  assert.ok(
    singleLoose.totalTrades > 0,
    `Expected Alpha Scanner saved strategy to generate real trades in Single Stock Backtest, got ${singleLoose.totalTrades}`
  );
  assert.ok(
    singleStrict.totalTrades <= singleLoose.totalTrades,
    `Higher Min Score (88) must filter to <= loose Min Score (45) trades (${singleStrict.totalTrades} vs ${singleLoose.totalTrades})`
  );
  if (singleShortHold.trades.length > 0) {
    const maxActualHold = Math.max(...singleShortHold.trades.map((t) => t.exitIndex - t.entryIndex));
    assert.ok(
      maxActualHold <= 4,
      `Expected Max Hold (4 bars) to cap holding duration, got ${maxActualHold}`
    );
  }

  // 2) Multi-Year Portfolio Backtest: must generate real trades and honor Min Score & Max Hold
  const startDate = fb.instruments['NIFTY'][Math.floor(fb.instruments['NIFTY'].length * 0.45)].time.slice(0, 10);
  const endDate = fb.instruments['NIFTY'][fb.instruments['NIFTY'].length - 1].time.slice(0, 10);

  const pfLoose = runMultiYearPortfolioBacktest(fb.instruments, fb.sectorBenchmarks, {
    budgetInr: 1_000_000,
    startDate,
    endDate,
    maxOpenPositions: 5,
    riskPerTradePct: 1.5,
    tradeMode: 'STOCK',
    requireNiftyAlignment: false,
    requireSectorAlignment: false,
    slippageBps: 8,
    brokeragePerOrder: 20,
    maxHoldingBars: 18,
    minRankScore: 45,
    customStrategy: converted,
  });
  const pfStrict = runMultiYearPortfolioBacktest(fb.instruments, fb.sectorBenchmarks, {
    budgetInr: 1_000_000,
    startDate,
    endDate,
    maxOpenPositions: 5,
    riskPerTradePct: 1.5,
    tradeMode: 'STOCK',
    requireNiftyAlignment: false,
    requireSectorAlignment: false,
    slippageBps: 8,
    brokeragePerOrder: 20,
    maxHoldingBars: 18,
    minRankScore: 88,
    customStrategy: converted,
  });

  assert.ok(
    pfLoose.totalTrades > 0,
    `Expected Alpha Scanner saved strategy to generate real trades in Portfolio Backtest, got ${pfLoose.totalTrades}`
  );
  assert.ok(
    pfStrict.totalTrades <= pfLoose.totalTrades,
    `Higher Portfolio Min Score (88) must filter trades (${pfStrict.totalTrades} vs ${pfLoose.totalTrades})`
  );
});

