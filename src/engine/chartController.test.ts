import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_CHART_VIEWPORT,
  computeFibLevels,
  computePositionStats,
  computeVisibleWindow,
  computeYAxisRange,
  moveDrawingHandle,
  panViewportByBars,
  snapToNearestOhlc,
  toHeikinAshiCandles,
  zoomViewportAtRatio,
} from './chartController';
import {
  calculateBollingerBands,
  calculateMACD,
  calculateSMA,
  calculateSupertrend,
  calculateVWAP,
} from './indicators';
import { OhlcBar } from './types';

function makeBars(count = 120): OhlcBar[] {
  const bars: OhlcBar[] = [];
  let price = 1000;
  for (let i = 0; i < count; i++) {
    const delta = Math.sin(i * 0.25) * 12 + 2.5;
    const open = price;
    const close = Math.max(50, price + delta);
    const high = Math.max(open, close) + 8;
    const low = Math.max(10, Math.min(open, close) - 7);
    bars.push({
      time: `2026-01-${String((i % 28) + 1).padStart(2, '0')} 09:${String(15 + (i % 45)).padStart(2, '0')}`,
      timestamp: 1_767_000_000_000 + i * 300_000,
      open: Number(open.toFixed(2)),
      high: Number(high.toFixed(2)),
      low: Number(low.toFixed(2)),
      close: Number(close.toFixed(2)),
      volume: 100_000 + i * 1_500,
    });
    price = close;
  }
  return bars;
}

test('chart zoom & pan viewport clamps bounds and anchors around cursor ratio', () => {
  const total = 200;
  const win0 = computeVisibleWindow(total, DEFAULT_CHART_VIEWPORT);
  assert.equal(win0.startIdx, 110);
  assert.equal(win0.endIdx, 200);
  assert.equal(win0.count, 90);

  // Zoom in near live edge stays pinned to rightOffsetBars = 0
  const zoomedLive = zoomViewportAtRatio(DEFAULT_CHART_VIEWPORT, total, 0.5, 0.9);
  assert.equal(zoomedLive.visibleCount, 45);
  assert.equal(zoomedLive.rightOffsetBars, 0);

  // Pan left into history and clamp at boundary
  const panned = panViewportByBars(zoomedLive, total, 60);
  assert.equal(panned.rightOffsetBars, 60);
  const pannedMax = panViewportByBars(zoomedLive, total, 999);
  assert.equal(pannedMax.rightOffsetBars, total - 45);

  // Zooming out clamps at total bars
  const zoomedOut = zoomViewportAtRatio(panned, total, 10, 0.5);
  assert.equal(zoomedOut.visibleCount, 200);
  assert.equal(zoomedOut.rightOffsetBars, 0);
});

test('computeYAxisRange supports AUTO and PCT scale modes plus manual Y scaling', () => {
  const bars = makeBars(40);
  const auto = computeYAxisRange(bars, DEFAULT_CHART_VIEWPORT);
  assert.ok(auto.maxP > auto.minP);

  const pct = computeYAxisRange(bars, { ...DEFAULT_CHART_VIEWPORT, scaleMode: 'PCT' });
  assert.ok(pct.minP < 25 && pct.maxP > -25);

  const stretched = computeYAxisRange(bars, { ...DEFAULT_CHART_VIEWPORT, yScaleFactor: 0.5 });
  assert.ok(stretched.maxP - stretched.minP < auto.maxP - auto.minP);
});

test('toHeikinAshiCandles computes smooth Heikin Ashi candles matching input length', () => {
  const bars = makeBars(30);
  const ha = toHeikinAshiCandles(bars);
  assert.equal(ha.length, 30);
  assert.ok(ha[5].high >= Math.max(ha[5].open, ha[5].close));
  assert.ok(ha[5].low <= Math.min(ha[5].open, ha[5].close));
});

test('snapToNearestOhlc snaps within threshold and leaves out-of-range prices untouched', () => {
  const bar: OhlcBar = {
    time: '2026-06-01',
    timestamp: 1,
    open: 100,
    high: 110,
    low: 95,
    close: 105,
    volume: 1000,
  };
  assert.equal(snapToNearestOhlc(bar, 109.2, 1.5), 110);
  assert.equal(snapToNearestOhlc(bar, 102.3, 0.5), 102.3);
});

test('computeFibLevels, computePositionStats, and moveDrawingHandle compute accurate editable geometry', () => {
  const fibs = computeFibLevels(100, 200);
  assert.equal(fibs.length, 7);
  assert.equal(fibs[0].price, 200);
  assert.equal(fibs[3].price, 150);
  assert.equal(fibs[6].price, 100);

  const posStats = computePositionStats({
    type: 'LONG_POSITION',
    entryPrice: 100,
    stopPrice: 95,
    targetPrice: 115,
  });
  assert.equal(posStats.risk, 5);
  assert.equal(posStats.reward, 15);
  assert.equal(posStats.rrRatio, 3);

  const updated = moveDrawingHandle(
    {
      id: 'D1',
      type: 'TRENDLINE',
      x1Time: '2026-01-01',
      y1Price: 100,
      x2Time: '2026-01-05',
      y2Price: 120,
      color: '#38BDF8',
    },
    'p2',
    '2026-01-09',
    135.5
  );
  assert.equal(updated.type, 'TRENDLINE');
  if (updated.type === 'TRENDLINE') {
    assert.equal(updated.x2Time, '2026-01-09');
    assert.equal(updated.y2Price, 135.5);
  }
});

test('SMA, Bollinger Bands, VWAP, Supertrend, and MACD produce accurate bounded series', () => {
  const bars = makeBars(80);
  const closes = bars.map((b) => b.close);

  const sma20 = calculateSMA(closes, 20);
  assert.equal(sma20[18], null);
  assert.ok(typeof sma20[19] === 'number');

  const bb = calculateBollingerBands(closes, 20, 2);
  assert.ok(bb.upper[40]! > bb.basis[40]!);
  assert.ok(bb.basis[40]! > bb.lower[40]!);

  const vwap = calculateVWAP(bars);
  assert.ok(vwap.every((v) => typeof v === 'number' && v > 0));

  const st = calculateSupertrend(bars, 10, 3);
  assert.ok(typeof st.line[20] === 'number');
  assert.ok(st.direction[20] === 1 || st.direction[20] === -1);

  const macd = calculateMACD(closes, 12, 26, 9);
  assert.ok(typeof macd.macd[50] === 'number');
  assert.ok(typeof macd.signal[50] === 'number');
  assert.ok(typeof macd.histogram[50] === 'number');
});
