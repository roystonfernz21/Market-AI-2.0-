import assert from 'node:assert/strict';
import test from 'node:test';
import { generateFallbackSeries } from './fallbackFeed';
import {
  RRG_ALL_24_SECTORS,
  RRG_INDEX_DEFINITIONS,
  buildCatmullRomSegments,
  buildStockMojoRrgDataset,
  classifyRrgQuadrant,
  computeRrgSectorTrajectoryRows,
  computeRrgViewportBounds,
  computeStockMojoJdkRrgSeries,
  sliceRrgAtCursor,
} from './stockMojoRrg';
import { OhlcBar } from './types';

function makeSyntheticRrgSeries(): Record<string, OhlcBar[]> {
  const out: Record<string, OhlcBar[]> = {};
  for (const def of RRG_INDEX_DEFINITIONS) {
    out[def.id] = generateFallbackSeries(
      `RRG_${def.id}`,
      def.id === 'NIFTY' ? 25000 : def.id === 'SENSEX' ? 82000 : 18000,
      'Index',
      320,
      '1d'
    );
  }
  return out;
}

const syntheticRrgSeries = makeSyntheticRrgSeries();

test('RRG directory includes NIFTY plus all 24 StockMojo sectors/indices', () => {
  assert.equal(RRG_INDEX_DEFINITIONS.length, 25);
  assert.equal(RRG_ALL_24_SECTORS.length, 24);
  const labels = new Set(RRG_ALL_24_SECTORS.map((d) => d.label));
  for (const required of [
    'BANKNIFTY',
    'SENSEX',
    'FINNIFTY',
    'MIDCAP',
    'AUTO',
    'CAPITAL MRKT',
    'CHEMICALS',
    'COMMODITIES',
    'CONSR DURBL',
    'CONSUMPTION',
    'DEFENCE',
    'ENERGY',
    'FMCG',
    'HEALTHCARE',
    'INFRA',
    'IT',
    'MEDIA',
    'METAL',
    'OIL & GAS',
    'PHARMA',
    'PSU BANK',
    'PVT BANK',
    'REALTY',
    'SERVICES',
  ]) {
    assert.ok(labels.has(required), `Missing required StockMojo sector: ${required}`);
  }
});

test('computeStockMojoJdkRrgSeries matches exact SMA(10)/SMA(30) & Ratio/SMA(Ratio,10) math', () => {
  const bench: OhlcBar[] = [];
  const outperforming: OhlcBar[] = [];
  const start = new Date('2025-01-01T00:00:00Z').getTime();

  for (let i = 0; i < 60; i++) {
    const t = new Date(start + i * 86_400_000).toISOString().slice(0, 10);
    const bClose = 100;
    // Flat for first 30 days, then steadily accelerating outperformance
    const aClose = i < 30 ? 100 : 100 + (i - 29) * 0.8;
    bench.push({ time: t, timestamp: start + i * 86_400_000, open: bClose, high: bClose, low: bClose, close: bClose, volume: 1000 });
    outperforming.push({ time: t, timestamp: start + i * 86_400_000, open: aClose, high: aClose, low: aClose, close: aClose, volume: 1000 });
  }

  const pts = computeStockMojoJdkRrgSeries(outperforming, bench, 'DAILY');
  assert.ok(pts.length >= 20, 'Expected JdK points after 30+10 warmup bars');
  const last = pts[pts.length - 1];
  assert.ok(last.rsRatio > 102, `Expected strong outperforming RS-Ratio > 102, got ${last.rsRatio}`);
  assert.ok(last.rsMomentum > 100, `Expected positive RS-Momentum > 100, got ${last.rsMomentum}`);
  assert.equal(last.quadrant, 'LEADING');

  // Verify exact arithmetic on the final bar:
  const rs = outperforming.map((a, idx) => (a.close / bench[idx].close) * 100);
  const smaAt = (arr: number[], idx: number, p: number) =>
    arr.slice(idx - p + 1, idx + 1).reduce((s, v) => s + v, 0) / p;
  const expectedRatio = (smaAt(rs, 59, 10) / smaAt(rs, 59, 30)) * 100;
  assert.ok(Math.abs(last.rsRatio - expectedRatio) < 0.02);
});

test('buildStockMojoRrgDataset computes all 24 sectors in DAILY & WEEKLY modes and synchronizes trajectory table', () => {
  const daily = buildStockMojoRrgDataset({
    rrgSeries: syntheticRrgSeries,
    timeframe: 'DAILY',
    benchmark: 'NIFTY',
    scope: 'ALL_SECTORS',
  });

  assert.equal(daily.entities.length, 24, 'Expected all 24 StockMojo sectors vs Nifty 50');
  assert.equal(daily.benchmarkLabel, 'Nifty 50');
  assert.ok(daily.dates.length >= 180);

  const trajectoryRows = computeRrgSectorTrajectoryRows(daily);
  assert.equal(trajectoryRows.length, 24);
  const latestSnap = sliceRrgAtCursor(daily, daily.dates.length - 1, 10);
  for (const row of trajectoryRows) {
    const slice = latestSnap.slices.find((s) => s.id === row.id);
    assert.ok(slice, `Row ${row.id} must exist in latest RRG snapshot`);
    assert.equal(row.quadrant, slice.head.quadrant);
    assert.equal(row.rsRatio, slice.head.rsRatio);
    assert.equal(row.rsMomentum, slice.head.rsMomentum);
  }

  const weekly = buildStockMojoRrgDataset({
    rrgSeries: syntheticRrgSeries,
    timeframe: 'WEEKLY',
    benchmark: 'SENSEX',
    scope: 'ALL_SECTORS',
  });
  assert.equal(weekly.benchmarkLabel, 'Sensex');
  assert.ok(weekly.entities.length >= 23);
  assert.ok(daily.dates.length > weekly.dates.length);
});

test('buildStockMojoRrgDataset supports constituent drill-down and tail/zoom controls', () => {
  const constituents = ['HAL', 'BEL', 'MAZDOCK', 'BDL', 'SOLARINDS'].map((sym) => ({
    symbol: sym,
    name: sym,
    bars: generateFallbackSeries(sym, 1800, 'Index', 320, '1d'),
  }));

  const drill = buildStockMojoRrgDataset({
    rrgSeries: syntheticRrgSeries,
    constituentSeries: constituents,
    timeframe: 'DAILY',
    benchmark: 'SCOPE_INDEX',
    scope: 'DEFENCE',
  });

  assert.equal(drill.benchmarkLabel, 'Nifty India Defence');
  assert.equal(drill.entities.length, 5);
  assert.ok(drill.entities.every((e) => !e.isSector));

  const snapTail0 = sliceRrgAtCursor(drill, drill.dates.length - 1, 0);
  assert.ok(snapTail0.slices.every((s) => s.tail.length === 1));

  const snapTail12 = sliceRrgAtCursor(drill, drill.dates.length - 1, 12);
  assert.ok(snapTail12.slices.every((s) => s.tail.length <= 13));
  for (const s of snapTail12.slices) {
    assert.equal(s.head.quadrant, classifyRrgQuadrant(s.head.rsRatio, s.head.rsMomentum));
  }

  const normalBounds = computeRrgViewportBounds(snapTail12.slices, 1);
  const zoomedIn = computeRrgViewportBounds(snapTail12.slices, 1.8);
  assert.ok(normalBounds.minX < 100 && normalBounds.maxX > 100);
  assert.ok(zoomedIn.maxX - zoomedIn.minX < normalBounds.maxX - normalBounds.minX);
});

test('buildCatmullRomSegments produces N-1 smooth cubic bezier paths', () => {
  const segs = buildCatmullRomSegments([
    { x: 10, y: 10 },
    { x: 40, y: 25 },
    { x: 75, y: 15 },
    { x: 110, y: 50 },
  ]);
  assert.equal(segs.length, 3);
  assert.ok(segs.every((s) => s.startsWith('M ') && s.includes(' C ')));
});
