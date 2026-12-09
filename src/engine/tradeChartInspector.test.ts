import test from 'node:test';
import assert from 'node:assert/strict';
import { buildCompleteFallbackUniverse } from './fallbackFeed';
import { runMultiYearPortfolioBacktest } from './portfolioBacktest';
import { buildPortfolioTradeChartData } from './tradeChartInspector';

test('Portfolio ledger links Daily Buy/Sell actions to trades and builds full Stock + Option + Sector + All-Indicator chart payload', () => {
  const universe = buildCompleteFallbackUniverse();
  const nifty = universe.instruments['NIFTY'];
  const startDate = nifty[60].time.slice(0, 10);
  const endDate = nifty[nifty.length - 1].time.slice(0, 10);

  const pf = runMultiYearPortfolioBacktest(universe.instruments, universe.sectorBenchmarks, {
    budgetInr: 1_000_000,
    startDate,
    endDate,
    maxOpenPositions: 5,
    riskPerTradePct: 1.5,
    tradeMode: 'OPTION',
    optionExecutionMode: 'BUY',
    requireNiftyAlignment: false,
    requireSectorAlignment: false,
    slippageBps: 8,
    brokeragePerOrder: 20,
    maxHoldingBars: 18,
    minRankScore: 36,
  });

  assert.ok(pf.dailyActions.length > 0, 'Expected daily portfolio actions');
  assert.ok(pf.trades.length > 0, 'Expected closed portfolio trades');

  // Every daily action must carry a tradeId that resolves to a closed or open trade
  const allTrades = [...pf.trades, ...(pf.openPositionsSnapshot ?? [])];
  const tradeMap = new Map(allTrades.map((t) => [t.id, t]));
  for (const act of pf.dailyActions) {
    assert.ok(act.tradeId, 'Each daily action should include tradeId');
    assert.ok(tradeMap.has(act.tradeId), `tradeId ${act.tradeId} should resolve cleanly`);
  }

  const sampleTrade = pf.trades[0];
  const data = buildPortfolioTradeChartData({
    trade: sampleTrade,
    symbolBars: universe.instruments[sampleTrade.symbol] ?? [],
    sectorBars: universe.sectorBenchmarks[sampleTrade.sector] ?? [],
    niftyBars: universe.instruments['NIFTY'] ?? [],
  });

  assert.ok(data.candles.length >= 10, 'Expected visible underlying candles around trade');
  assert.ok(data.entryLocalIdx >= 0 && data.entryLocalIdx < data.candles.length);
  assert.ok(data.exitLocalIdx >= data.entryLocalIdx && data.exitLocalIdx < data.candles.length);
  assert.equal(data.optionChart.bars.length, data.candles.length, 'Option bars must align 1:1 with underlying candles');
  assert.equal(data.optionChart.isSimulatedReference, false, 'Option trade should not be marked simulated reference');
  assert.ok(data.optionChart.entryPremium > 0 && data.optionChart.exitPremium > 0);
  assert.ok(['RISING', 'FALLING', 'SIDEWAYS'].includes(data.sectorMovement.direction));
  assert.equal(data.sectorMovement.sector, sampleTrade.sector);
  assert.equal(data.sectorMovement.series.length, data.candles.length);
  assert.ok(data.systemIndicators.length >= 10, 'Must expose all system indicators in snapshot');
  assert.ok(
    data.systemIndicators.some((i) => i.name.includes('Sector Rotation')),
    'Must include Sector Rotation & Direction indicator'
  );
  assert.ok(
    data.systemIndicators.some((i) => i.name.includes('Royston')),
    'Must include Royston Volume Dot indicator'
  );
  assert.ok(
    data.systemIndicators.some((i) => i.name.includes('RSI(6)')),
    'Must include RSI(6) Safety Net indicator'
  );
});
