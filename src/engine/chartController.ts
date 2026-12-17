import { ChartDrawing } from './customStrategy';
import { OhlcBar } from './types';

export type ChartDisplayStyle = 'CANDLES' | 'HOLLOW' | 'HEIKIN_ASHI' | 'LINE' | 'AREA';
export type ChartScaleMode = 'AUTO' | 'LOG' | 'PCT';

export interface ChartViewport {
  visibleCount: number;
  rightOffsetBars: number; // 0 = pinned to live bar; > 0 = scrolled left N bars
  yScaleFactor: number; // 1 = auto fit, > 1 = compressed Y range (zoomed out Y), < 1 = stretched Y
  yPanOffsetPct: number; // vertical pan offset fraction
  scaleMode: ChartScaleMode;
  chartType: ChartDisplayStyle;
}

export interface ChartIndicatorConfig {
  ema9: { enabled: boolean; period: number; color: string };
  ema20: { enabled: boolean; period: number; color: string };
  ema50: { enabled: boolean; period: number; color: string };
  ema200: { enabled: boolean; period: number; color: string };
  sma: { enabled: boolean; period: number; color: string };
  bollinger: { enabled: boolean; period: number; stdDev: number; color: string };
  vwap: { enabled: boolean; color: string };
  supertrend: { enabled: boolean; period: number; multiplier: number };
  volume: { enabled: boolean };
  rsi: { enabled: boolean; period: number; overbought: number; oversold: number };
  macd: { enabled: boolean; fast: number; slow: number; signal: number };
  roystonFlow: { enabled: boolean };
  yearlyPivots: { enabled: boolean };
  volumeProfile: { enabled: boolean };
  tradeBox: { enabled: boolean };
}

export const DEFAULT_CHART_VIEWPORT: ChartViewport = {
  visibleCount: 90,
  rightOffsetBars: 0,
  yScaleFactor: 1,
  yPanOffsetPct: 0,
  scaleMode: 'AUTO',
  chartType: 'CANDLES',
};

export const DEFAULT_INDICATOR_CONFIG: ChartIndicatorConfig = {
  ema9: { enabled: false, period: 9, color: '#F59E0B' },
  ema20: { enabled: true, period: 20, color: '#38BDF8' },
  ema50: { enabled: true, period: 50, color: '#A78BFA' },
  ema200: { enabled: false, period: 200, color: '#F472B6' },
  sma: { enabled: false, period: 20, color: '#2DD4BF' },
  bollinger: { enabled: false, period: 20, stdDev: 2, color: '#60A5FA' },
  vwap: { enabled: false, color: '#FBBF24' },
  supertrend: { enabled: false, period: 10, multiplier: 3 },
  volume: { enabled: true },
  rsi: { enabled: true, period: 14, overbought: 70, oversold: 30 },
  macd: { enabled: false, fast: 12, slow: 26, signal: 9 },
  roystonFlow: { enabled: true },
  yearlyPivots: { enabled: true },
  volumeProfile: { enabled: true },
  tradeBox: { enabled: false },
};

export const MIN_VISIBLE_BARS = 12;

export function clampViewport(viewport: ChartViewport, totalBars: number): ChartViewport {
  const maxBars = Math.max(MIN_VISIBLE_BARS, totalBars);
  const visibleCount = Math.max(
    MIN_VISIBLE_BARS,
    Math.min(maxBars, Math.round(Number.isFinite(viewport.visibleCount) ? viewport.visibleCount : 90))
  );
  const maxRightOffset = Math.max(0, totalBars - Math.min(visibleCount, totalBars));
  const rightOffsetBars = Math.max(
    0,
    Math.min(
      maxRightOffset,
      Math.round(Number.isFinite(viewport.rightOffsetBars) ? viewport.rightOffsetBars : 0)
    )
  );
  const yScaleFactor = Math.max(
    0.35,
    Math.min(3.5, Number.isFinite(viewport.yScaleFactor) ? viewport.yScaleFactor : 1)
  );
  const yPanOffsetPct = Math.max(
    -0.8,
    Math.min(0.8, Number.isFinite(viewport.yPanOffsetPct) ? viewport.yPanOffsetPct : 0)
  );

  return {
    ...viewport,
    visibleCount,
    rightOffsetBars,
    yScaleFactor,
    yPanOffsetPct,
  };
}

export function computeVisibleWindow(
  totalBars: number,
  viewport: ChartViewport
): { startIdx: number; endIdx: number; count: number } {
  if (totalBars <= 0) {
    return { startIdx: 0, endIdx: 0, count: 0 };
  }
  const clamped = clampViewport(viewport, totalBars);
  const endIdx = Math.max(1, totalBars - clamped.rightOffsetBars);
  const startIdx = Math.max(0, endIdx - clamped.visibleCount);
  return {
    startIdx,
    endIdx,
    count: Math.max(0, endIdx - startIdx),
  };
}

/**
 * Zooms the chart around `anchorRatio` (0 = left edge, 1 = right edge).
 * When zooming near the live edge (rightOffsetBars === 0 && anchorRatio >= 0.75), stays pinned to the live bar.
 */
export function zoomViewportAtRatio(
  viewport: ChartViewport,
  totalBars: number,
  scaleFactor: number,
  anchorRatio = 0.5
): ChartViewport {
  if (totalBars <= 0) return viewport;
  const clamped = clampViewport(viewport, totalBars);
  const { startIdx, endIdx, count } = computeVisibleWindow(totalBars, clamped);
  if (count <= 0) return clamped;

  const targetCount = Math.max(
    MIN_VISIBLE_BARS,
    Math.min(totalBars, Math.round(clamped.visibleCount * scaleFactor))
  );
  if (targetCount === clamped.visibleCount) return clamped;

  // Stay pinned to live rightmost bar if already at live edge and zooming from right side
  if (clamped.rightOffsetBars === 0 && anchorRatio >= 0.72) {
    return clampViewport(
      {
        ...clamped,
        visibleCount: targetCount,
        rightOffsetBars: 0,
      },
      totalBars
    );
  }

  const ratio = Math.max(0, Math.min(1, anchorRatio));
  const anchorBar = startIdx + ratio * (endIdx - startIdx);
  const newStart = Math.round(anchorBar - ratio * targetCount);
  const newEnd = Math.min(totalBars, Math.max(targetCount, newStart + targetCount));
  const nextRightOffset = Math.max(0, totalBars - newEnd);

  return clampViewport(
    {
      ...clamped,
      visibleCount: targetCount,
      rightOffsetBars: nextRightOffset,
    },
    totalBars
  );
}

export function panViewportByBars(
  viewport: ChartViewport,
  totalBars: number,
  deltaRightOffsetBars: number
): ChartViewport {
  return clampViewport(
    {
      ...viewport,
      rightOffsetBars: viewport.rightOffsetBars + deltaRightOffsetBars,
    },
    totalBars
  );
}

export function computeYAxisRange(
  candles: OhlcBar[],
  viewport: ChartViewport,
  extraPrices: number[] = []
): { minP: number; maxP: number; baseClose: number } {
  if (candles.length === 0) {
    return { minP: 0, maxP: 100, baseClose: 100 };
  }
  const baseClose = Math.max(0.01, candles[0].close);
  const toVal = (p: number) =>
    viewport.scaleMode === 'PCT' ? ((p - baseClose) / baseClose) * 100 : p;

  let minP = Infinity;
  let maxP = -Infinity;
  for (const c of candles) {
    const lo = toVal(c.low);
    const hi = toVal(c.high);
    if (lo < minP) minP = lo;
    if (hi > maxP) maxP = hi;
  }
  for (const p of extraPrices) {
    if (!Number.isFinite(p)) continue;
    const v = toVal(p);
    if (v < minP) minP = v;
    if (v > maxP) maxP = v;
  }

  if (!Number.isFinite(minP) || !Number.isFinite(maxP)) {
    minP = 0;
    maxP = 100;
  }

  const rawSpan = Math.max(viewport.scaleMode === 'PCT' ? 0.5 : 0.5, maxP - minP);
  const mid = (minP + maxP) / 2 + rawSpan * viewport.yPanOffsetPct;
  const scaledHalfSpan = (rawSpan * 1.18 * viewport.yScaleFactor) / 2;

  return {
    minP: mid - scaledHalfSpan,
    maxP: mid + scaledHalfSpan,
    baseClose,
  };
}

export function toHeikinAshiCandles(candles: OhlcBar[]): OhlcBar[] {
  if (candles.length === 0) return [];
  const out: OhlcBar[] = [];
  let prevOpen = (candles[0].open + candles[0].close) / 2;
  let prevClose = (candles[0].open + candles[0].high + candles[0].low + candles[0].close) / 4;

  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    const haClose = (c.open + c.high + c.low + c.close) / 4;
    const haOpen = i === 0 ? prevOpen : (prevOpen + prevClose) / 2;
    const haHigh = Math.max(c.high, haOpen, haClose);
    const haLow = Math.min(c.low, haOpen, haClose);

    out.push({
      ...c,
      open: Number(haOpen.toFixed(2)),
      high: Number(haHigh.toFixed(2)),
      low: Number(haLow.toFixed(2)),
      close: Number(haClose.toFixed(2)),
    });

    prevOpen = haOpen;
    prevClose = haClose;
  }

  return out;
}

export function snapToNearestOhlc(
  bar: OhlcBar | undefined,
  rawPrice: number,
  maxDistance: number
): number {
  if (!bar) return Number(rawPrice.toFixed(2));
  const candidates = [bar.high, bar.low, bar.open, bar.close];
  let best = rawPrice;
  let bestDist = maxDistance;
  for (const cand of candidates) {
    const dist = Math.abs(cand - rawPrice);
    if (dist <= bestDist) {
      bestDist = dist;
      best = cand;
    }
  }
  return Number(best.toFixed(2));
}

export interface FibLevelRow {
  ratio: number;
  label: string;
  price: number;
  color: string;
}

const FIB_STEPS: Array<{ ratio: number; color: string }> = [
  { ratio: 0, color: '#94A3B8' },
  { ratio: 0.236, color: '#EF4444' },
  { ratio: 0.382, color: '#F59E0B' },
  { ratio: 0.5, color: '#22C55E' },
  { ratio: 0.618, color: '#38BDF8' },
  { ratio: 0.786, color: '#A78BFA' },
  { ratio: 1, color: '#94A3B8' },
];

export function computeFibLevels(y1Price: number, y2Price: number): FibLevelRow[] {
  const diff = y2Price - y1Price;
  return FIB_STEPS.map((s) => ({
    ratio: s.ratio,
    label: s.ratio.toFixed(3).replace(/0+$/, '').replace(/\.$/, ''),
    price: Number((y2Price - diff * s.ratio).toFixed(2)),
    color: s.color,
  }));
}

export function computePositionStats(drawing: {
  type: 'LONG_POSITION' | 'SHORT_POSITION';
  entryPrice: number;
  stopPrice: number;
  targetPrice: number;
}): {
  risk: number;
  reward: number;
  rrRatio: number;
  riskPct: number;
  rewardPct: number;
} {
  const entry = Math.max(0.01, drawing.entryPrice);
  const risk = Math.max(0.01, Math.abs(entry - drawing.stopPrice));
  const reward = Math.max(0.01, Math.abs(drawing.targetPrice - entry));
  return {
    risk: Number(risk.toFixed(2)),
    reward: Number(reward.toFixed(2)),
    rrRatio: Number((reward / risk).toFixed(2)),
    riskPct: Number(((risk / entry) * 100).toFixed(2)),
    rewardPct: Number(((reward / entry) * 100).toFixed(2)),
  };
}

export type DrawingHandleKey = 'p1' | 'p2' | 'price' | 'entry' | 'stop' | 'target' | 'anchor';

export function moveDrawingHandle(
  drawing: ChartDrawing,
  handle: DrawingHandleKey,
  nextTime: string,
  nextPrice: number
): ChartDrawing {
  if (drawing.locked) return drawing;
  const p = Number(nextPrice.toFixed(2));

  if (drawing.type === 'HLINE' && handle === 'price') {
    return { ...drawing, yPrice: p };
  }
  if (drawing.type === 'VLINE' && handle === 'anchor') {
    return { ...drawing, xTime: nextTime };
  }
  if (drawing.type === 'TEXT' && handle === 'anchor') {
    return { ...drawing, xTime: nextTime, yPrice: p };
  }
  if (
    drawing.type === 'TRENDLINE' ||
    drawing.type === 'RECTANGLE' ||
    drawing.type === 'FIB'
  ) {
    if (handle === 'p1') return { ...drawing, x1Time: nextTime, y1Price: p };
    if (handle === 'p2') return { ...drawing, x2Time: nextTime, y2Price: p };
  }
  if (drawing.type === 'LONG_POSITION' || drawing.type === 'SHORT_POSITION') {
    if (handle === 'entry') return { ...drawing, x1Time: nextTime, entryPrice: p };
    if (handle === 'target') return { ...drawing, x2Time: nextTime, targetPrice: p };
    if (handle === 'stop') return { ...drawing, x2Time: nextTime, stopPrice: p };
  }
  return drawing;
}

export function sanitizeIndicatorConfig(raw: unknown): ChartIndicatorConfig {
  if (!raw || typeof raw !== 'object') return DEFAULT_INDICATOR_CONFIG;
  const obj = raw as Partial<ChartIndicatorConfig>;
  return {
    ema9: { ...DEFAULT_INDICATOR_CONFIG.ema9, ...(obj.ema9 ?? {}) },
    ema20: { ...DEFAULT_INDICATOR_CONFIG.ema20, ...(obj.ema20 ?? {}) },
    ema50: { ...DEFAULT_INDICATOR_CONFIG.ema50, ...(obj.ema50 ?? {}) },
    ema200: { ...DEFAULT_INDICATOR_CONFIG.ema200, ...(obj.ema200 ?? {}) },
    sma: { ...DEFAULT_INDICATOR_CONFIG.sma, ...(obj.sma ?? {}) },
    bollinger: { ...DEFAULT_INDICATOR_CONFIG.bollinger, ...(obj.bollinger ?? {}) },
    vwap: { ...DEFAULT_INDICATOR_CONFIG.vwap, ...(obj.vwap ?? {}) },
    supertrend: { ...DEFAULT_INDICATOR_CONFIG.supertrend, ...(obj.supertrend ?? {}) },
    volume: { ...DEFAULT_INDICATOR_CONFIG.volume, ...(obj.volume ?? {}) },
    rsi: { ...DEFAULT_INDICATOR_CONFIG.rsi, ...(obj.rsi ?? {}) },
    macd: { ...DEFAULT_INDICATOR_CONFIG.macd, ...(obj.macd ?? {}) },
    roystonFlow: { ...DEFAULT_INDICATOR_CONFIG.roystonFlow, ...(obj.roystonFlow ?? {}) },
    yearlyPivots: { ...DEFAULT_INDICATOR_CONFIG.yearlyPivots, ...(obj.yearlyPivots ?? {}) },
    volumeProfile: { ...DEFAULT_INDICATOR_CONFIG.volumeProfile, ...(obj.volumeProfile ?? {}) },
    tradeBox: { ...DEFAULT_INDICATOR_CONFIG.tradeBox, ...(obj.tradeBox ?? {}) },
  };
}
