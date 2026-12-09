import assert from 'node:assert/strict';
import test from 'node:test';
import { buildCompleteFallbackUniverse } from './fallbackFeed';
import { calculateSectorRotation } from './indicators';
import { buildMarketPulseSnapshot } from './marketPulse';
import { NSE_FO_UNIVERSE, SECTOR_BENCHMARK_SYMBOLS } from './nseUniverse';
import { analyzeInstrument, rankTradeSignals } from './signals';
import { MarketOverviewPayload, SectorName, SectorRotationMetric, TradeSignal } from './types';

function makeFixture(): {
  marketData: MarketOverviewPayload;
  signals: TradeSignal[];
  sectors: SectorRotationMetric[];
} {
  const fb = buildCompleteFallbackUniverse();
  const niftyBars = fb.instruments['NIFTY'];
  const bankBars = fb.instruments['BANKNIFTY'];

  const sectorList: SectorRotationMetric[] = [];
  const sectorMap = new Map<SectorName, SectorRotationMetric>();
  for (const sector of Object.keys(SECTOR_BENCHMARK_SYMBOLS) as SectorName[]) {
    const bench = fb.sectorBenchmarks[sector];
    const constituents = NSE_FO_UNIVERSE.filter((m) => m.sector === sector);
    if (bench && bench.length >= 25 && niftyBars.length >= 25) {
      const m = calculateSectorRotation(
        sector,
        SECTOR_BENCHMARK_SYMBOLS[sector] ?? '^NSEI',
        bench,
        niftyBars,
        constituents[0]?.symbol ?? 'NIFTY',
        constituents.length
      );
      sectorList.push(m);
      sectorMap.set(sector, m);
    }
  }

  const rawSignals: TradeSignal[] = [];
  for (const meta of NSE_FO_UNIVERSE) {
    const bars = fb.instruments[meta.symbol];
    if (!bars || bars.length < 30) continue;
    rawSignals.push(analyzeInstrument(meta, bars, sectorMap.get(meta.sector)));
  }

  const marketData: MarketOverviewPayload = {
    source: 'CACHED_FALLBACK',
    asOf: '2026-04-01T10:00:00.000Z',
    niftyPrice: niftyBars[niftyBars.length - 1].close,
    niftyChangePct: 0.65,
    bankNiftyPrice: bankBars[bankBars.length - 1].close,
    bankNiftyChangePct: 0.42,
    indiaVix: 14.2,
    advances: 30,
    declines: 19,
    instruments: fb.instruments,
    sectorBenchmarks: fb.sectorBenchmarks,
  };

  return {
    marketData,
    signals: rankTradeSignals(rawSignals),
    sectors: sectorList,
  };
}

test('buildMarketPulseSnapshot computes valid mood score, expected index ranges, and VIX profile', () => {
  const { marketData, signals, sectors } = makeFixture();
  const pulse = buildMarketPulseSnapshot({ marketData, signals, sectors });

  assert.ok(pulse.moodScore >= 1 && pulse.moodScore <= 99, 'Mood score must stay within 1..99');
  assert.ok(pulse.headlineNarrative.length > 20, 'Narrative headline must be populated');

  // NIFTY and BANKNIFTY expected range ordering
  for (const r of [pulse.niftyRange, pulse.bankNiftyRange]) {
    assert.ok(r.putWallStrike <= r.expectedLow, `${r.symbol} put wall <= expectedLow`);
    assert.ok(r.expectedLow < r.spot, `${r.symbol} expectedLow < spot`);
    assert.ok(r.spot < r.expectedHigh, `${r.symbol} spot < expectedHigh`);
    assert.ok(r.expectedHigh <= r.callWallStrike, `${r.symbol} expectedHigh <= callWallStrike`);
    assert.ok(r.spotPositionPct >= 0 && r.spotPositionPct <= 100);
  }

  // VIX implied daily move formula check: 14.2 / sqrt(252) ~= 0.89
  const expectedDaily = Number((14.2 / Math.sqrt(252)).toFixed(2));
  assert.equal(pulse.vixProfile.impliedDailyMovePct, expectedDaily);
  assert.equal(pulse.vixProfile.regime, 'NORMAL');
  assert.equal(pulse.vixProfile.sparkline30D.length, 30);
});

test('buildMarketPulseSnapshot reconciles breadth, money flow totals, and sector drill-down', () => {
  const { marketData, signals, sectors } = makeFixture();
  const pulse = buildMarketPulseSnapshot({ marketData, signals, sectors });

  assert.equal(
    pulse.breadth.advances + pulse.breadth.declines + pulse.breadth.unchanged,
    pulse.breadth.total
  );
  assert.ok(pulse.breadth.total >= 45, 'Covers all non-index NSE F&O stocks');
  assert.ok(pulse.sectorFlows.length >= 8, 'Covers all major NSE sectors');

  const diff = Math.abs(
    pulse.moneyFlow.inflowCr - pulse.moneyFlow.outflowCr - pulse.moneyFlow.netFlowCr
  );
  assert.ok(diff < 0.25, 'Net money flow equals inflow minus outflow');

  assert.equal(pulse.orderFlowRows.length, pulse.breadth.total);
  assert.equal(pulse.topInflows.length, 5);
  assert.equal(pulse.topOutflows.length, 5);
  assert.ok(
    pulse.orderFlowRows[0].netFlowCr >= pulse.orderFlowRows[pulse.orderFlowRows.length - 1].netFlowCr,
    'Order flow rows sorted by net money flow descending'
  );
});
