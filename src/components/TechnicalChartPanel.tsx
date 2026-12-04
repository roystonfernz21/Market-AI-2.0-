import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  Minus,
  MousePointer2,
  Pencil,
  Slash,
  Trash2,
  Type as TypeIcon,
  Undo2,
} from 'lucide-react';
import {
  ChartDrawing,
  ChartDrawingTool,
} from '../engine/customStrategy';
import {
  calculateEMA,
  calculateRSI,
  calculateVolumeProfile,
  detectRsiDivergences,
} from '../engine/indicators';
import { LiveQuoteTick, applyLiveTickToCandles } from '../engine/liveStream';
import {
  MarketNewsPayload,
  evaluateNewsTradeAlignment,
} from '../engine/newsSentiment';
import { runRoystonOrderFlow } from '../engine/roystonOrderFlow';
import { OhlcBar, TimeframeKey, TradeMode, TradeSignal } from '../engine/types';

interface TechnicalChartPanelProps {
  signal: TradeSignal;
  liveQuote?: LiveQuoteTick;
  tradeMode: TradeMode;
  timeframe: TimeframeKey;
  onTimeframeChange: (tf: TimeframeKey) => void;
  customCandles?: OhlcBar[] | null;
  loadingTimeframe?: boolean;
  newsData?: MarketNewsPayload | null;
  loadingNews?: boolean;
  onSendToRisk: (signal: TradeSignal) => void;
  onRunBacktestForSymbol: (symbol: string) => void;
}

const TIMEFRAMES: Array<{ key: TimeframeKey; label: string }> = [
  { key: '1W', label: '1W' },
  { key: '1D', label: '1D' },
  { key: '1H', label: '1H' },
  { key: '30M', label: '30m' },
  { key: '15M', label: '15m' },
];

export const TechnicalChartPanel: React.FC<TechnicalChartPanelProps> = ({
  signal,
  liveQuote,
  tradeMode,
  timeframe,
  onTimeframeChange,
  customCandles,
  loadingTimeframe = false,
  newsData = null,
  loadingNews = false,
  onSendToRisk,
  onRunBacktestForSymbol,
}) => {
  const [showRoystonFlow, setShowRoystonFlow] = useState(true);
  const [showYearlyPivots, setShowYearlyPivots] = useState(true);
  const [showVolumeProfile, setShowVolumeProfile] = useState(true);
  const [showTradeBox, setShowTradeBox] = useState(false);
  const [showNewsHeadlines, setShowNewsHeadlines] = useState(false);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  // Interactive Chart Draw & Annotate Layer state (persisted per symbol in localStorage)
  const [drawTool, setDrawTool] = useState<ChartDrawingTool>('CURSOR');
  const [drawColor, setDrawColor] = useState<string>('#38BDF8');
  const [drawings, setDrawings] = useState<ChartDrawing[]>([]);
  const [selectedDrawingId, setSelectedDrawingId] = useState<string | null>(null);
  const [draftLineStart, setDraftLineStart] = useState<{
    time: string;
    price: number;
  } | null>(null);
  const [draftCursorPoint, setDraftCursorPoint] = useState<{
    time: string;
    price: number;
  } | null>(null);
  const [freehandPoints, setFreehandPoints] = useState<Array<{ time: string; price: number }>>([]);
  const [isDrawingFreehand, setIsDrawingFreehand] = useState(false);
  const [pendingTextAnchor, setPendingTextAnchor] = useState<{
    time: string;
    price: number;
  } | null>(null);
  const [pendingTextValue, setPendingTextValue] = useState('');

  useEffect(() => {
    setDraftLineStart(null);
    setDraftCursorPoint(null);
    setFreehandPoints([]);
    setIsDrawingFreehand(false);
    setPendingTextAnchor(null);
    setPendingTextValue('');
    setSelectedDrawingId(null);
    try {
      const raw = window.localStorage.getItem(`marketlab_chart_drawings_v1_${signal.symbol}`);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          setDrawings(parsed as ChartDrawing[]);
          return;
        }
      }
    } catch {
      // Ignore storage read error
    }
    setDrawings([]);
  }, [signal.symbol]);

  const persistDrawings = (next: ChartDrawing[]) => {
    setDrawings(next);
    try {
      window.localStorage.setItem(
        `marketlab_chart_drawings_v1_${signal.symbol}`,
        JSON.stringify(next)
      );
    } catch {
      // Ignore storage quota error
    }
  };

  // Recompute technical overlays on alternate timeframe candles (1W/1H/30m/15m) or reuse precomputed 1D series
  const activeSeries = useMemo(() => {
    const useCustom = timeframe !== '1D' && customCandles && customCandles.length >= 25;
    if (!useCustom) {
      return {
        allCandles: signal.candles,
        ema20Full: signal.ema20Series,
        ema50Full: signal.ema50Series,
        rsiFull: signal.rsiSeries,
        vp: signal.volumeProfile,
        divergences: signal.divergences,
        royston: signal.royston,
      };
    }

    const closes = customCandles.map((c) => c.close);
    const ema20Full = calculateEMA(closes, 20);
    const ema50Full = calculateEMA(closes, 50);
    const rsiFull = calculateRSI(customCandles, 14);
    const vp = calculateVolumeProfile(customCandles, 22);
    const divergences = detectRsiDivergences(customCandles, rsiFull, 3);
    const royston = runRoystonOrderFlow(
      customCandles,
      rsiFull,
      ema50Full,
      signal.sectorQuadrant,
      3,
      3,
      200
    );

    return {
      allCandles: customCandles,
      ema20Full,
      ema50Full,
      rsiFull,
      vp,
      divergences,
      royston,
    };
  }, [signal, timeframe, customCandles]);

  const visibleCount = 90;
  const offset = Math.max(0, activeSeries.allCandles.length - visibleCount);

  const viewData = useMemo(() => {
    const baseCandles = activeSeries.allCandles.slice(offset);
    const candles = applyLiveTickToCandles(baseCandles, liveQuote);
    const ema20 = activeSeries.ema20Full.slice(offset);
    const ema50 = activeSeries.ema50Full.slice(offset);
    const rsi = activeSeries.rsiFull.slice(offset);

    let minP = Infinity;
    let maxP = -Infinity;
    for (const c of candles) {
      if (c.low < minP) minP = c.low;
      if (c.high > maxP) maxP = c.high;
    }

    if (showTradeBox) {
      minP = Math.min(minP, signal.stopLoss, signal.target1);
      maxP = Math.max(maxP, signal.stopLoss, signal.target1);
    }

    const pad = Math.max(1, (maxP - minP) * 0.1);
    minP -= pad;
    maxP += pad;

    return { candles, ema20, ema50, rsi, minP, maxP };
  }, [activeSeries, liveQuote, signal.stopLoss, signal.target1, offset, showTradeBox]);

  const width = 880;
  const priceHeight = 326;
  const rsiTop = 346;
  const rsiHeight = 94;
  const totalHeight = 462;
  const padLeft = 14;
  const padRight = 78;
  const vpWidth = 84;
  const plotWidth = width - padLeft - padRight;
  const candleAreaWidth = showVolumeProfile ? plotWidth - vpWidth - 10 : plotWidth;

  const { candles, ema20, ema50, rsi, minP, maxP } = viewData;
  const stepX = candles.length > 1 ? candleAreaWidth / candles.length : candleAreaWidth;
  const candleW = Math.max(2.5, Math.min(7.5, stepX * 0.64));

  const xAt = (idx: number) => padLeft + idx * stepX + stepX / 2;
  const yPrice = (price: number) => {
    const ratio = (price - minP) / Math.max(0.0001, maxP - minP);
    return priceHeight - ratio * (priceHeight - 24) - 12;
  };
  const priceFromY = (ySvg: number) => {
    const clampedY = Math.max(12, Math.min(priceHeight - 12, ySvg));
    const ratio = (priceHeight - 12 - clampedY) / Math.max(1, priceHeight - 24);
    return Number((minP + ratio * (maxP - minP)).toFixed(2));
  };
  const xForTime = (timeStr: string): number | null => {
    const idx = candles.findIndex((c) => c.time === timeStr);
    if (idx >= 0) return xAt(idx);
    // Match by YYYY-MM-DD prefix if timeframe switched
    const dayPrefix = timeStr.slice(0, 10);
    const approx = candles.findIndex((c) => c.time.slice(0, 10) >= dayPrefix);
    return approx >= 0 ? xAt(approx) : null;
  };
  const yRsi = (val: number) => {
    const clamped = Math.max(0, Math.min(100, val));
    return rsiTop + rsiHeight - (clamped / 100) * rsiHeight;
  };

  const buildPolyline = (series: (number | null)[], yFn: (v: number) => number) => {
    const pts: string[] = [];
    series.forEach((v, idx) => {
      if (v !== null && Number.isFinite(v)) {
        pts.push(`${xAt(idx).toFixed(1)},${yFn(v).toFixed(1)}`);
      }
    });
    return pts.join(' ');
  };

  const priceTicks = useMemo(() => {
    const ticks: number[] = [];
    const count = 5;
    for (let i = 0; i <= count; i++) {
      ticks.push(minP + ((maxP - minP) * i) / count);
    }
    return ticks;
  }, [minP, maxP]);

  const activeBarIdx = hoverIdx !== null ? hoverIdx : candles.length - 1;
  const activeBar = candles[activeBarIdx] ?? candles[candles.length - 1];
  const activeRsi = rsi[activeBarIdx] ?? signal.rsi14;
  const latestEma20 = ema20[ema20.length - 1] ?? signal.ema20;

  const actionColor =
    signal.action === 'BUY'
      ? 'text-[#089981]'
      : signal.action === 'SELL'
        ? 'text-[#F23645]'
        : 'text-[#F59E0B]';

  const vp = activeSeries.vp;
  const yp = activeSeries.royston.yearlyPivots;
  const greenDot = signal.royston.latestGreenDot;
  const redDot = signal.royston.latestRedDot;
  const rb = signal.rankBreakdown;

  const visiblePivotLines = useMemo(() => {
    const all = [
      { label: 'Y(R2)', price: yp.r2 },
      { label: 'Y(R1)', price: yp.r1 },
      { label: 'Y(P)', price: yp.pp },
      { label: 'Y(S1)', price: yp.s1 },
      { label: 'Y(S2)', price: yp.s2 },
    ];
    return all.filter((p) => p.price >= minP && p.price <= maxP);
  }, [yp, minP, maxP]);

  const stopDistPct =
    (Math.abs(signal.entryPrice - signal.stopLoss) / Math.max(1, signal.entryPrice)) * 100;
  const target1Pct =
    (Math.abs(signal.target1 - signal.entryPrice) / Math.max(1, signal.entryPrice)) * 100;
  const estEquityShares = Math.max(
    1,
    Math.floor(15_000 / Math.max(0.5, Math.abs(signal.entryPrice - signal.stopLoss)))
  );

  return (
    <section
      aria-label={`Royston1.0 Order Flow and Technical Chart for ${signal.symbol}`}
      className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-stretch"
    >
      {/* Left 8 cols: Royston1.0 Order Flow + Yearly Pivots + Volume Profile + RSI Chart */}
      <div className="xl:col-span-8 bg-[#111827] border border-[#1E293B] rounded-lg p-5 flex flex-col justify-between">
        <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-[#1E293B]">
          <div>
            <div className="flex items-baseline gap-3">
              <h2 className="text-lg font-semibold text-white tracking-tight">
                {signal.symbol}
              </h2>
              <span className="text-sm text-[#94A3B8]">{signal.name}</span>
              <span className="text-xs font-mono text-[#38BDF8]">
                {timeframe} · Royston1.0
              </span>
              {loadingTimeframe && (
                <span className="text-xs font-mono text-[#F59E0B]">Loading {timeframe}...</span>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2 text-xs text-[#94A3B8] mt-1 font-mono tabular-nums">
              <span className="text-white font-medium text-sm">
                ₹{(liveQuote?.price ?? signal.ltp).toLocaleString('en-IN', { minimumFractionDigits: 2 })}
              </span>
              <span
                className={
                  (liveQuote?.changePct ?? signal.changePct) >= 0
                    ? 'text-[#22C55E]'
                    : 'text-[#EF4444]'
                }
              >
                {(liveQuote?.changePct ?? signal.changePct) >= 0 ? '+' : ''}
                {(liveQuote?.changePct ?? signal.changePct).toFixed(2)}%
              </span>
              <span aria-hidden="true">·</span>
              <span>
                {signal.sector} ({signal.sectorQuadrant})
              </span>
              <span aria-hidden="true">·</span>
              <span>Lot {signal.lotSize.toLocaleString('en-IN')}</span>
              <span aria-hidden="true">·</span>
              <span>ATR ₹{signal.atr14.toFixed(2)}</span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Timeframe Switcher */}
            <div
              role="group"
              aria-label="Chart timeframe"
              className="flex items-center gap-1 p-1 bg-[#0B111A] border border-[#1E293B] rounded-md"
            >
              {TIMEFRAMES.map((tf) => (
                <button
                  key={tf.key}
                  type="button"
                  onClick={() => onTimeframeChange(tf.key)}
                  className={`px-2 py-1 text-xs font-mono font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                    timeframe === tf.key
                      ? 'bg-[#2563EB] text-white'
                      : 'text-[#94A3B8] hover:text-white'
                  }`}
                >
                  {tf.label}
                </button>
              ))}
            </div>

            {/* Interactive overlay toggles */}
            <div className="flex flex-wrap items-center gap-1 p-1 bg-[#0B111A] border border-[#1E293B] rounded-md">
              <button
                type="button"
                onClick={() => setShowRoystonFlow((v) => !v)}
                aria-pressed={showRoystonFlow}
                className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                  showRoystonFlow
                    ? 'bg-[#089981] text-white'
                    : 'text-[#94A3B8] hover:text-white'
                }`}
              >
                Royston Dots &amp; BOS
              </button>
              <button
                type="button"
                onClick={() => setShowYearlyPivots((v) => !v)}
                aria-pressed={showYearlyPivots}
                className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                  showYearlyPivots
                    ? 'bg-[#1E293B] text-[#F59E0B]'
                    : 'text-[#94A3B8] hover:text-white'
                }`}
              >
                Yearly Pivots
              </button>
              <button
                type="button"
                onClick={() => setShowVolumeProfile((v) => !v)}
                aria-pressed={showVolumeProfile}
                className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                  showVolumeProfile
                    ? 'bg-[#1E293B] text-white'
                    : 'text-[#94A3B8] hover:text-white'
                }`}
              >
                Volume Profile
              </button>
              <button
                type="button"
                onClick={() => setShowTradeBox((v) => !v)}
                aria-pressed={showTradeBox}
                className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                  showTradeBox
                    ? 'bg-[#1E293B] text-white'
                    : 'text-[#94A3B8] hover:text-white'
                }`}
              >
                SL / Target
              </button>
            </div>
          </div>
        </div>

        {/* Interactive Chart Drawing & Text Annotation Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-2 py-2 border-b border-[#1E293B] text-xs">
          <div className="flex flex-wrap items-center gap-1">
            {(
              [
                { id: 'CURSOR', label: 'Cursor', icon: <MousePointer2 className="w-3.5 h-3.5" /> },
                { id: 'TRENDLINE', label: 'Trendline', icon: <Slash className="w-3.5 h-3.5" /> },
                { id: 'HLINE', label: 'H-Line', icon: <Minus className="w-3.5 h-3.5" /> },
                { id: 'FREEHAND', label: 'Draw', icon: <Pencil className="w-3.5 h-3.5" /> },
                { id: 'TEXT', label: 'Text', icon: <TypeIcon className="w-3.5 h-3.5" /> },
              ] as const
            ).map((tool) => (
              <button
                key={tool.id}
                type="button"
                aria-pressed={drawTool === tool.id}
                onClick={() => {
                  setDrawTool(tool.id);
                  setDraftLineStart(null);
                  setPendingTextAnchor(null);
                  setSelectedDrawingId(null);
                }}
                className={`h-7 px-2.5 text-[11px] font-medium rounded border flex items-center gap-1.5 transition-colors whitespace-nowrap ${
                  drawTool === tool.id
                    ? 'bg-[#2563EB] border-[#38BDF8] text-white'
                    : 'bg-[#0B111A] border-[#1E293B] text-[#94A3B8] hover:text-white'
                }`}
              >
                {tool.icon}
                <span>{tool.label}</span>
              </button>
            ))}

            {/* Drawing color palette */}
            <div className="flex items-center gap-1 ml-1 pl-2 border-l border-[#1E293B]">
              {['#38BDF8', '#22C55E', '#F23645', '#F59E0B', '#E2E8F0'].map((col) => (
                <button
                  key={col}
                  type="button"
                  aria-label={`Select draw color ${col}`}
                  onClick={() => setDrawColor(col)}
                  className={`w-4 h-4 rounded-full border ${
                    drawColor === col ? 'border-white scale-110' : 'border-[#334155]'
                  }`}
                  style={{ backgroundColor: col }}
                />
              ))}
            </div>
          </div>

          <div className="flex items-center gap-1.5">
            {drawTool !== 'CURSOR' && (
              <span className="text-[11px] text-[#38BDF8] hidden sm:inline">
                {drawTool === 'TRENDLINE'
                  ? draftLineStart
                    ? 'Click 2nd point on chart'
                    : 'Click start & end points'
                  : drawTool === 'HLINE'
                    ? 'Click price level on chart'
                    : drawTool === 'FREEHAND'
                      ? 'Click & drag to sketch'
                      : 'Click chart to pin note'}
              </span>
            )}
            {selectedDrawingId && (
              <button
                type="button"
                onClick={() => {
                  persistDrawings(drawings.filter((d) => d.id !== selectedDrawingId));
                  setSelectedDrawingId(null);
                }}
                className="h-7 px-2 text-[11px] font-medium text-[#FCA5A5] bg-[#7F1D1D]/30 border border-[#DC2626]/40 rounded flex items-center gap-1"
              >
                <Trash2 className="w-3 h-3" />
                <span>Delete Selected</span>
              </button>
            )}
            <button
              type="button"
              disabled={drawings.length === 0}
              onClick={() => persistDrawings(drawings.slice(0, -1))}
              aria-label="Undo last chart drawing"
              className="h-7 px-2 text-[11px] text-[#CBD5E1] bg-[#0B111A] border border-[#1E293B] hover:border-[#334155] disabled:opacity-40 rounded flex items-center gap-1"
            >
              <Undo2 className="w-3 h-3" />
              <span>Undo</span>
            </button>
            <button
              type="button"
              disabled={drawings.length === 0}
              onClick={() => {
                persistDrawings([]);
                setSelectedDrawingId(null);
              }}
              className="h-7 px-2 text-[11px] text-[#94A3B8] hover:text-[#F23645] bg-[#0B111A] border border-[#1E293B] disabled:opacity-40 rounded"
            >
              Clear ({drawings.length})
            </button>
          </div>
        </div>

        {/* Inline Text Annotation Composer (replaces window.prompt) */}
        {pendingTextAnchor && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const text = pendingTextValue.trim();
              if (text) {
                persistDrawings([
                  ...drawings,
                  {
                    id: `DRW-${Date.now()}`,
                    type: 'TEXT',
                    xTime: pendingTextAnchor.time,
                    yPrice: pendingTextAnchor.price,
                    text: text.slice(0, 80),
                    color: drawColor,
                  },
                ]);
              }
              setPendingTextAnchor(null);
              setPendingTextValue('');
              setDrawTool('CURSOR');
            }}
            className="flex flex-wrap items-center gap-2 py-2 px-3 my-1 bg-[#0B111A] border border-[#38BDF8]/50 rounded-md text-xs"
          >
            <span className="font-mono text-[11px] text-[#38BDF8]">
              Note @ ₹{pendingTextAnchor.price} ({pendingTextAnchor.time}):
            </span>
            <input
              type="text"
              autoFocus
              aria-label="Chart annotation text"
              value={pendingTextValue}
              onChange={(e) => setPendingTextValue(e.target.value)}
              placeholder="Type your note (e.g. Breakout zone, Demand OB, Target)..."
              className="flex-1 min-w-[200px] h-7 px-2 bg-[#111827] border border-[#1E293B] rounded text-white focus:outline-none focus:border-[#38BDF8]"
            />
            <button
              type="submit"
              className="h-7 px-3 bg-[#2563EB] hover:bg-[#1D4ED8] text-white font-medium rounded"
            >
              Pin Note
            </button>
            <button
              type="button"
              onClick={() => {
                setPendingTextAnchor(null);
                setPendingTextValue('');
              }}
              className="h-7 px-2 text-[#94A3B8] hover:text-white"
            >
              Cancel
            </button>
          </form>
        )}

        {/* Active candle OHLCV telemetry strip */}
        <div className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-xs font-mono tabular-nums text-[#94A3B8]">
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-[#CBD5E1]">{activeBar?.time}</span>
            <span>O {activeBar?.open.toFixed(2)}</span>
            <span>H {activeBar?.high.toFixed(2)}</span>
            <span>L {activeBar?.low.toFixed(2)}</span>
            <span>C {activeBar?.close.toFixed(2)}</span>
            <span>Vol {activeBar ? (activeBar.volume / 100000).toFixed(2) : '0.00'}L</span>
          </div>
          <div className="flex items-center gap-3">
            <span className="text-[#38BDF8]">EMA20 {latestEma20.toFixed(1)}</span>
            <span className="text-[#F59E0B]">Y(P) {yp.pp.toFixed(1)}</span>
            <span className="text-[#089981]">POC {vp.poc.toFixed(1)}</span>
            <span className="text-[#CBD5E1]">RSI {activeRsi?.toFixed(1)}</span>
          </div>
        </div>

        {/* SVG Chart Viewport */}
        <div className="w-full overflow-x-auto">
          <svg
            data-testid="technical-chart-svg"
            viewBox={`0 0 ${width} ${totalHeight}`}
            className={`w-full h-auto min-w-[640px] select-none ${
              drawTool === 'CURSOR' ? 'cursor-crosshair' : 'cursor-cell'
            }`}
            onMouseLeave={() => {
              setHoverIdx(null);
              setDraftCursorPoint(null);
              if (isDrawingFreehand && freehandPoints.length >= 2) {
                persistDrawings([
                  ...drawings,
                  {
                    id: `DRW-${Date.now()}`,
                    type: 'FREEHAND',
                    points: freehandPoints,
                    color: drawColor,
                  },
                ]);
              }
              setIsDrawingFreehand(false);
              setFreehandPoints([]);
            }}
            onMouseDown={(e) => {
              const rect = e.currentTarget.getBoundingClientRect();
              const relX = ((e.clientX - rect.left) / rect.width) * width;
              const relY = ((e.clientY - rect.top) / rect.height) * totalHeight;
              if (relY > priceHeight) return;
              const idx = Math.max(0, Math.min(candles.length - 1, Math.floor((relX - padLeft) / stepX)));
              const bar = candles[idx];
              if (!bar) return;
              const price = priceFromY(relY);

              if (drawTool === 'HLINE') {
                persistDrawings([
                  ...drawings,
                  {
                    id: `DRW-${Date.now()}`,
                    type: 'HLINE',
                    yPrice: price,
                    color: drawColor,
                  },
                ]);
                setDrawTool('CURSOR');
              } else if (drawTool === 'TRENDLINE') {
                if (!draftLineStart) {
                  setDraftLineStart({ time: bar.time, price });
                } else {
                  persistDrawings([
                    ...drawings,
                    {
                      id: `DRW-${Date.now()}`,
                      type: 'TRENDLINE',
                      x1Time: draftLineStart.time,
                      y1Price: draftLineStart.price,
                      x2Time: bar.time,
                      y2Price: price,
                      color: drawColor,
                    },
                  ]);
                  setDraftLineStart(null);
                  setDraftCursorPoint(null);
                  setDrawTool('CURSOR');
                }
              } else if (drawTool === 'FREEHAND') {
                setIsDrawingFreehand(true);
                setFreehandPoints([{ time: bar.time, price }]);
              } else if (drawTool === 'TEXT') {
                setPendingTextAnchor({ time: bar.time, price });
                setPendingTextValue('');
              }
            }}
            onMouseMove={(e) => {
              const rect = e.currentTarget.getBoundingClientRect();
              const relX = ((e.clientX - rect.left) / rect.width) * width;
              const relY = ((e.clientY - rect.top) / rect.height) * totalHeight;
              const idx = Math.floor((relX - padLeft) / stepX);
              if (idx >= 0 && idx < candles.length) {
                setHoverIdx(idx);
                if (relY <= priceHeight) {
                  const pt = { time: candles[idx].time, price: priceFromY(relY) };
                  if (drawTool === 'TRENDLINE' && draftLineStart) {
                    setDraftCursorPoint(pt);
                  } else if (drawTool === 'FREEHAND' && isDrawingFreehand) {
                    setFreehandPoints((prev) => {
                      const last = prev[prev.length - 1];
                      if (last && last.time === pt.time && Math.abs(last.price - pt.price) < 0.05) {
                        return prev;
                      }
                      return [...prev, pt];
                    });
                  }
                }
              }
            }}
            onMouseUp={() => {
              if (drawTool === 'FREEHAND' && isDrawingFreehand) {
                if (freehandPoints.length >= 2) {
                  persistDrawings([
                    ...drawings,
                    {
                      id: `DRW-${Date.now()}`,
                      type: 'FREEHAND',
                      points: freehandPoints,
                      color: drawColor,
                    },
                  ]);
                }
                setIsDrawingFreehand(false);
                setFreehandPoints([]);
              }
            }}
          >
            {/* Horizontal Price Grid Lines */}
            {priceTicks.map((tick, i) => {
              const y = yPrice(tick);
              return (
                <g key={i}>
                  <line
                    x1={padLeft}
                    y1={y}
                    x2={width - padRight}
                    y2={y}
                    stroke="#1E293B"
                    strokeWidth="1"
                  />
                  <text
                    x={width - padRight + 8}
                    y={y + 4}
                    fill="#94A3B8"
                    fontSize="10"
                    fontFamily="IBM Plex Mono, monospace"
                  >
                    {tick.toFixed(tick >= 1000 ? 0 : 1)}
                  </text>
                </g>
              );
            })}

            {/* Royston1.0 Traditional Yearly Pivots (Orange Horizontal Lines) */}
            {showYearlyPivots &&
              visiblePivotLines.map((lvl) => {
                const y = yPrice(lvl.price);
                return (
                  <g key={lvl.label}>
                    <line
                      x1={padLeft}
                      y1={y}
                      x2={width - padRight}
                      y2={y}
                      stroke="#FF9800"
                      strokeOpacity={0.78}
                      strokeWidth="1.15"
                    />
                    <text
                      x={padLeft + 4}
                      y={y - 3.5}
                      fill="#FF9800"
                      fontSize="9.5"
                      fontWeight="600"
                      fontFamily="IBM Plex Mono, monospace"
                    >
                      {lvl.label} {lvl.price.toFixed(lvl.price >= 1000 ? 0 : 1)}
                    </text>
                  </g>
                );
              })}

            {/* Royston1.0 Active Order Blocks + 8-Row Internal Histogram with Orange POC */}
            {showRoystonFlow &&
              activeSeries.royston.activeOrderBlocks.map((ob) => {
                const localStart = Math.max(0, ob.startIndex - offset);
                const x1 = xAt(localStart);
                const xEnd = padLeft + candleAreaWidth;
                const yTop = yPrice(ob.high);
                const yBot = yPrice(ob.low);
                const rectH = Math.max(6, Math.abs(yBot - yTop));
                const rectY = Math.min(yTop, yBot);
                const css = ob.isBullish ? '#089981' : '#F23645';
                const rowH = rectH / 8;

                return (
                  <g key={ob.id}>
                    <rect
                      x={x1}
                      y={rectY}
                      width={Math.max(14, xEnd - x1)}
                      height={rectH}
                      fill={css}
                      fillOpacity={0.14}
                      stroke={css}
                      strokeOpacity={0.45}
                      strokeWidth="1"
                    />
                    {ob.rowWeights.map((w, rIdx) => {
                      const barLen = Math.min(48, w * 2.4);
                      const isPocRow = rIdx === ob.pocRowIndex;
                      return (
                        <rect
                          key={`${ob.id}-r-${rIdx}`}
                          x={xEnd + 2}
                          y={rectY + rIdx * rowH}
                          width={barLen}
                          height={Math.max(1.5, rowH - 0.6)}
                          fill={isPocRow ? '#FF9800' : css}
                          fillOpacity={isPocRow ? 0.85 : 0.55}
                        />
                      );
                    })}
                  </g>
                );
              })}

            {/* Royston1.0 BOS / CHoCH Volumetric Structure Break Lines & Labels */}
            {showRoystonFlow &&
              activeSeries.royston.structureBreaks.map((sb, idx) => {
                const sLocal = sb.startIndex - offset;
                const eLocal = sb.endIndex - offset;
                if (eLocal < 0 || sLocal >= candles.length) return null;
                const x1 = xAt(Math.max(0, sLocal));
                const x2 = xAt(Math.min(candles.length - 1, eLocal));
                const fillEndX = x1 + (x2 - x1) * sb.deltaPct;
                const y = yPrice(sb.level);
                const css = sb.isBullish ? '#089981' : '#F23645';

                return (
                  <g key={`sb-${idx}`}>
                    <line x1={x1} y1={y} x2={x2} y2={y} stroke={css} strokeOpacity={0.35} strokeWidth="2" />
                    <line x1={x1} y1={y} x2={fillEndX} y2={y} stroke={css} strokeWidth="2.2" />
                    <text
                      x={(x1 + x2) / 2}
                      y={sb.isBullish ? y - 4 : y + 10}
                      textAnchor="middle"
                      fill={css}
                      fontSize="8.5"
                      fontWeight="600"
                      fontFamily="IBM Plex Mono, monospace"
                    >
                      {sb.type}
                    </text>
                  </g>
                );
              })}

            {/* Stop-Loss and Target 1 Risk-Reward Box */}
            {showTradeBox && (
              <g>
                {(() => {
                  const boxStartX = xAt(Math.max(0, candles.length - 12));
                  const boxW = Math.max(24, padLeft + candleAreaWidth - boxStartX);
                  const yEntry = yPrice(signal.entryPrice);
                  const yStop = yPrice(signal.stopLoss);
                  const yT1 = yPrice(signal.target1);

                  return (
                    <>
                      <rect
                        x={boxStartX}
                        y={Math.min(yEntry, yT1)}
                        width={boxW}
                        height={Math.max(3, Math.abs(yT1 - yEntry))}
                        fill="rgba(8, 153, 129, 0.14)"
                        stroke="#089981"
                        strokeOpacity={0.6}
                        strokeWidth="1"
                      />
                      <rect
                        x={boxStartX}
                        y={Math.min(yEntry, yStop)}
                        width={boxW}
                        height={Math.max(3, Math.abs(yStop - yEntry))}
                        fill="rgba(242, 54, 69, 0.14)"
                        stroke="#F23645"
                        strokeOpacity={0.6}
                        strokeWidth="1"
                      />
                      <text
                        x={boxStartX + 4}
                        y={Math.min(yEntry, yT1) + 11}
                        fill="#089981"
                        fontSize="9.5"
                        fontFamily="IBM Plex Mono, monospace"
                      >
                        T1 {signal.target1.toFixed(1)}
                      </text>
                      <text
                        x={boxStartX + 4}
                        y={Math.max(yEntry, yStop) - 3}
                        fill="#F23645"
                        fontSize="9.5"
                        fontFamily="IBM Plex Mono, monospace"
                      >
                        SL {signal.stopLoss.toFixed(1)}
                      </text>
                    </>
                  );
                })()}
              </g>
            )}

            {/* Visible Range Volume Profile (Right-Aligned Bars + POC) */}
            {showVolumeProfile && (
              <g>
                <line
                  x1={padLeft}
                  y1={yPrice(vp.poc)}
                  x2={width - padRight}
                  y2={yPrice(vp.poc)}
                  stroke="#38BDF8"
                  strokeOpacity={0.5}
                  strokeWidth="1"
                  strokeDasharray="4 4"
                />
                {vp.bins.map((bin, bIdx) => {
                  const yTop = yPrice(bin.priceHigh);
                  const yBot = yPrice(bin.priceLow);
                  const h = Math.max(2, Math.abs(yBot - yTop) - 1);
                  const barW = (bin.pctOfMax / 100) * (vpWidth * 0.72);
                  const xRight = width - padRight - 2;
                  const isPoc = Math.abs(bin.priceMid - vp.poc) < 0.05;
                  return (
                    <rect
                      key={`vp-${bIdx}`}
                      x={xRight - barW}
                      y={Math.min(yTop, yBot)}
                      width={Math.max(1, barW)}
                      height={h}
                      fill={
                        isPoc
                          ? 'rgba(56, 189, 248, 0.65)'
                          : bin.inValueArea
                            ? 'rgba(59, 130, 246, 0.25)'
                            : 'rgba(100, 116, 139, 0.16)'
                      }
                    />
                  );
                })}
              </g>
            )}

            {/* EMA 20 and EMA 50 Lines */}
            <polyline
              fill="none"
              stroke="#38BDF8"
              strokeOpacity={0.75}
              strokeWidth="1.2"
              points={buildPolyline(ema20, yPrice)}
            />
            <polyline
              fill="none"
              stroke="#A78BFA"
              strokeOpacity={0.65}
              strokeWidth="1.2"
              points={buildPolyline(ema50, yPrice)}
            />

            {/* Candlesticks */}
            {candles.map((c, idx) => {
              const cx = xAt(idx);
              const isUp = c.close >= c.open;
              const color = isUp ? '#089981' : '#F23645';
              const yH = yPrice(c.high);
              const yL = yPrice(c.low);
              const yO = yPrice(c.open);
              const yC = yPrice(c.close);
              const bodyTop = Math.min(yO, yC);
              const bodyH = Math.max(1.5, Math.abs(yC - yO));

              return (
                <g key={`${c.time}-${idx}`}>
                  <line x1={cx} y1={yH} x2={cx} y2={yL} stroke={color} strokeWidth="1" />
                  <rect
                    x={cx - candleW / 2}
                    y={bodyTop}
                    width={candleW}
                    height={bodyH}
                    fill={color}
                  />
                </g>
              );
            })}

            {/* Royston1.0 GREEN DOT & RED DOT Manipulation Liquidity Raid Bubbles */}
            {showRoystonFlow &&
              (() => {
                const visibleDots = activeSeries.royston.allDots.filter((dot) => {
                  const localIdx = dot.barIndex - offset;
                  return localIdx >= 0 && localIdx < candles.length;
                });

                const labeledBarIndices = new Set<number>();
                const sortedForLabels = [...visibleDots].sort((a, b) => {
                  if (a.barsAgo === 0) return -1;
                  if (b.barsAgo === 0) return 1;
                  return b.volume - a.volume;
                });
                const acceptedPositions: number[] = [];
                for (const d of sortedForLabels) {
                  const localIdx = d.barIndex - offset;
                  if (acceptedPositions.every((p) => Math.abs(p - localIdx) >= 7)) {
                    acceptedPositions.push(localIdx);
                    labeledBarIndices.add(d.barIndex);
                  }
                }

                return visibleDots.map((dot, idx) => {
                  const localIdx = dot.barIndex - offset;
                  const cx = xAt(localIdx);
                  const cy = yPrice(dot.price);
                  const isGreen = dot.type === 'GREEN_DOT';
                  const fill = isGreen ? '#089981' : '#F23645';
                  const radius = Math.max(7, Math.min(18, 6 + dot.volScale * 12));
                  const showLabel = labeledBarIndices.has(dot.barIndex);

                  return (
                    <g key={`dot-${idx}`}>
                      <circle
                        cx={cx}
                        cy={cy}
                        r={radius}
                        fill={fill}
                        fillOpacity={0.62}
                        stroke={fill}
                        strokeWidth="1.4"
                      />
                      {showLabel && (
                        <text
                          x={cx}
                          y={isGreen ? cy + radius + 11 : cy - radius - 5}
                          textAnchor="middle"
                          fill="#FFFFFF"
                          fontSize="9"
                          fontWeight="600"
                          fontFamily="IBM Plex Mono, monospace"
                        >
                          {dot.formattedVolume}
                        </text>
                      )}
                    </g>
                  );
                });
              })()}

            {/* Divider between Price and RSI Pane */}
            <line
              x1={padLeft}
              y1={rsiTop - 10}
              x2={width - padRight}
              y2={rsiTop - 10}
              stroke="#1E293B"
              strokeWidth="1"
            />
            <text
              x={padLeft + 2}
              y={rsiTop + 8}
              fill="#94A3B8"
              fontSize="10"
              fontFamily="IBM Plex Mono, monospace"
            >
              RSI(14) &amp; Divergences
            </text>

            {[70, 50, 30].map((lvl) => {
              const y = yRsi(lvl);
              return (
                <g key={`rsi-${lvl}`}>
                  <line
                    x1={padLeft}
                    y1={y}
                    x2={width - padRight}
                    y2={y}
                    stroke="#1E293B"
                    strokeDasharray={lvl === 50 ? '2 4' : '4 3'}
                    strokeWidth="1"
                  />
                  <text
                    x={width - padRight + 8}
                    y={y + 3}
                    fill="#64748B"
                    fontSize="9.5"
                    fontFamily="IBM Plex Mono, monospace"
                  >
                    {lvl}
                  </text>
                </g>
              );
            })}

            <polyline
              fill="none"
              stroke="#E2E8F0"
              strokeWidth="1.5"
              points={buildPolyline(rsi, yRsi)}
            />

            {activeSeries.divergences.map((div, dIdx) => {
              const sLocal = div.startIndex - offset;
              const eLocal = div.endIndex - offset;
              if (sLocal < 0 || eLocal < 0 || eLocal >= candles.length) return null;
              const isBull =
                div.type === 'REGULAR_BULLISH' || div.type === 'HIDDEN_BULLISH';
              const stroke = isBull ? '#089981' : '#F23645';
              return (
                <g key={`div-${dIdx}`}>
                  <line
                    x1={xAt(sLocal)}
                    y1={yRsi(div.startRsi)}
                    x2={xAt(eLocal)}
                    y2={yRsi(div.endRsi)}
                    stroke={stroke}
                    strokeWidth="2"
                  />
                  <circle cx={xAt(eLocal)} cy={yRsi(div.endRsi)} r="3" fill={stroke} />
                </g>
              );
            })}

            {/* User Chart Draw & Edit Annotations Layer */}
            <g data-testid="chart-drawings-layer">
              {drawings.map((d) => {
                const isSelected = selectedDrawingId === d.id;
                const onSelect = (ev: React.MouseEvent) => {
                  if (drawTool === 'CURSOR') {
                    ev.stopPropagation();
                    setSelectedDrawingId(isSelected ? null : d.id);
                  }
                };
                if (d.type === 'HLINE') {
                  if (d.yPrice < minP || d.yPrice > maxP) return null;
                  const y = yPrice(d.yPrice);
                  return (
                    <g key={d.id} onClick={onSelect} className="cursor-pointer">
                      <line
                        x1={padLeft}
                        y1={y}
                        x2={width - padRight}
                        y2={y}
                        stroke={d.color}
                        strokeWidth={isSelected ? 2.4 : 1.6}
                        strokeDasharray="6 3"
                      />
                      <rect
                        x={width - padRight + 2}
                        y={y - 8}
                        width={62}
                        height={15}
                        rx={2}
                        fill={d.color}
                      />
                      <text
                        x={width - padRight + 6}
                        y={y + 3}
                        fill="#0B111A"
                        fontSize="9"
                        fontWeight="700"
                        fontFamily="IBM Plex Mono, monospace"
                      >
                        {d.yPrice.toFixed(1)}
                      </text>
                    </g>
                  );
                }
                if (d.type === 'TRENDLINE') {
                  const x1 = xForTime(d.x1Time);
                  const x2 = xForTime(d.x2Time);
                  if (x1 === null || x2 === null) return null;
                  const y1 = yPrice(d.y1Price);
                  const y2 = yPrice(d.y2Price);
                  return (
                    <g key={d.id} onClick={onSelect} className="cursor-pointer">
                      <line
                        x1={x1}
                        y1={y1}
                        x2={x2}
                        y2={y2}
                        stroke={d.color}
                        strokeWidth={isSelected ? 2.8 : 1.8}
                      />
                      <circle cx={x1} cy={y1} r={3} fill={d.color} />
                      <circle cx={x2} cy={y2} r={3} fill={d.color} />
                    </g>
                  );
                }
                if (d.type === 'FREEHAND') {
                  const pts = d.points
                    .map((p) => {
                      const px = xForTime(p.time);
                      return px !== null ? `${px.toFixed(1)},${yPrice(p.price).toFixed(1)}` : null;
                    })
                    .filter((p): p is string => p !== null);
                  if (pts.length < 2) return null;
                  return (
                    <polyline
                      key={d.id}
                      onClick={onSelect}
                      fill="none"
                      stroke={d.color}
                      strokeWidth={isSelected ? 2.8 : 1.8}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      points={pts.join(' ')}
                      className="cursor-pointer"
                    />
                  );
                }
                if (d.type === 'TEXT') {
                  const tx = xForTime(d.xTime);
                  if (tx === null) return null;
                  const ty = yPrice(d.yPrice);
                  const boxW = Math.min(220, Math.max(54, d.text.length * 6.2 + 12));
                  return (
                    <g key={d.id} onClick={onSelect} className="cursor-pointer">
                      <circle cx={tx} cy={ty} r={3} fill={d.color} />
                      <rect
                        x={tx + 6}
                        y={ty - 14}
                        width={boxW}
                        height={18}
                        rx={3}
                        fill="#0F172A"
                        fillOpacity={0.92}
                        stroke={isSelected ? '#FFFFFF' : d.color}
                        strokeWidth={isSelected ? 1.5 : 1}
                      />
                      <text
                        x={tx + 11}
                        y={ty - 2}
                        fill={d.color}
                        fontSize="10"
                        fontWeight="600"
                        fontFamily="IBM Plex Mono, monospace"
                      >
                        {d.text}
                      </text>
                    </g>
                  );
                }
                return null;
              })}

              {/* Live rubber-band preview for Trendline */}
              {drawTool === 'TRENDLINE' && draftLineStart && draftCursorPoint && (() => {
                const x1 = xForTime(draftLineStart.time);
                const x2 = xForTime(draftCursorPoint.time);
                if (x1 === null || x2 === null) return null;
                return (
                  <line
                    x1={x1}
                    y1={yPrice(draftLineStart.price)}
                    x2={x2}
                    y2={yPrice(draftCursorPoint.price)}
                    stroke={drawColor}
                    strokeWidth="1.6"
                    strokeDasharray="4 3"
                  />
                );
              })()}

              {/* Live preview for Freehand stroke */}
              {isDrawingFreehand && freehandPoints.length >= 2 && (
                <polyline
                  fill="none"
                  stroke={drawColor}
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  points={freehandPoints
                    .map((p) => {
                      const px = xForTime(p.time);
                      return px !== null ? `${px.toFixed(1)},${yPrice(p.price).toFixed(1)}` : '';
                    })
                    .filter(Boolean)
                    .join(' ')}
                />
              )}
            </g>

            {hoverIdx !== null && (
              <line
                x1={xAt(hoverIdx)}
                y1={12}
                x2={xAt(hoverIdx)}
                y2={rsiTop + rsiHeight}
                stroke="#475569"
                strokeDasharray="3 3"
                strokeWidth="1"
              />
            )}

            {[0, Math.floor(candles.length / 3), Math.floor((candles.length * 2) / 3), candles.length - 1].map(
              (idx, tPos, arr) => {
                const bar = candles[idx];
                if (!bar) return null;
                const anchor = tPos === 0 ? 'start' : tPos === arr.length - 1 ? 'end' : 'middle';
                return (
                  <text
                    key={`dt-${idx}`}
                    x={tPos === 0 ? padLeft : tPos === arr.length - 1 ? padLeft + candleAreaWidth : xAt(idx)}
                    y={totalHeight - 4}
                    fill="#64748B"
                    fontSize="9.5"
                    textAnchor={anchor}
                    fontFamily="IBM Plex Mono, monospace"
                  >
                    {bar.time.slice(5)}
                  </text>
                );
              }
            )}
          </svg>
        </div>
      </div>

      {/* Right 4 cols: Ranked Swing Verdict + Daily Signals + Structural 1H OB/Pivot SL & Targets */}
      <div className="xl:col-span-4 bg-[#111827] border border-[#1E293B] rounded-lg p-5 flex flex-col justify-between gap-4">
        <div className="space-y-3.5">
          <div className="flex items-start justify-between gap-3 pb-3 border-b border-[#1E293B]">
            <div className="min-w-0">
              <p className="text-xs text-[#94A3B8]">
                Swing Verdict · Rank <span className="text-white font-mono font-semibold">#{signal.rank}</span>{' '}
                (<span className="text-[#38BDF8] font-mono">{signal.rankScore}/100</span>)
              </p>
              <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5 mt-1">
                <span className={`text-2xl font-bold tracking-tight ${actionColor}`}>
                  {signal.action}
                </span>
                <span className="text-xs font-mono tabular-nums text-[#94A3B8] whitespace-nowrap">
                  Conf {signal.confidence}/100 · R:R {signal.riskReward}:1
                </span>
              </div>
            </div>
            <button
              type="button"
              onClick={() => onRunBacktestForSymbol(signal.symbol)}
              className="px-3 py-1.5 text-xs font-medium text-[#CBD5E1] bg-[#0B111A] border border-[#1E293B] rounded-md hover:border-[#334155] hover:text-white transition-colors whitespace-nowrap shrink-0"
            >
              Backtest Stock
            </button>
          </div>

          {/* 5-Pillar Daily Signal Breakdown (Always 1D Timeframe) */}
          <div className="pb-3 border-b border-[#1E293B] space-y-2 text-xs">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-[#CBD5E1]">1D Royston Dot</span>
              {greenDot && greenDot.barsAgo <= 5 && (!redDot || greenDot.barsAgo <= redDot.barsAgo) ? (
                <span className="font-mono font-semibold text-[#089981]">
                  GREEN {greenDot.barsAgo === 0 ? 'TODAY' : `${greenDot.barsAgo}D`} · {greenDot.accuracyGrade}
                </span>
              ) : redDot && redDot.barsAgo <= 5 ? (
                <span className="font-mono font-semibold text-[#F23645]">
                  RED {redDot.barsAgo === 0 ? 'TODAY' : `${redDot.barsAgo}D`} · {redDot.accuracyGrade}
                </span>
              ) : (
                <span className="font-mono text-[#64748B]">No 5D 1D dot</span>
              )}
            </div>

            <div className="flex items-center justify-between">
              <span className="font-semibold text-[#CBD5E1]">1D RSI Divergence</span>
              {signal.dailyDivBias === 'POSITIVE' ? (
                <span className="font-mono font-semibold text-[#089981]">
                  POSITIVE → LONG BIAS
                </span>
              ) : signal.dailyDivBias === 'NEGATIVE' ? (
                <span className="font-mono font-semibold text-[#F23645]">
                  NEGATIVE → SHORT BIAS
                </span>
              ) : (
                <span className="font-mono text-[#94A3B8]">
                  None (1D RSI {signal.rsi14.toFixed(1)})
                </span>
              )}
            </div>

            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-[#CBD5E1] whitespace-nowrap shrink-0">1D EMA Touch</span>
              <span
                title={signal.emaSignal.label}
                className={`font-mono text-right truncate ${
                  signal.emaSignal.type.startsWith('BULLISH')
                    ? 'text-[#089981] font-semibold'
                    : signal.emaSignal.type.startsWith('BEARISH')
                      ? 'text-[#F23645] font-semibold'
                      : 'text-[#94A3B8]'
                }`}
              >
                {signal.emaSignal.label}
              </span>
            </div>

            <div className="grid grid-cols-5 gap-1 pt-1 text-[10px] font-mono tabular-nums text-center">
              <div className="bg-[#0B111A] border border-[#1E293B] rounded py-1">
                <div className="text-[#64748B]">DOT</div>
                <div className="text-white font-semibold">{rb.dayDotScore}</div>
              </div>
              <div className="bg-[#0B111A] border border-[#1E293B] rounded py-1">
                <div className="text-[#64748B]">RSI</div>
                <div className="text-white font-semibold">{rb.dayRsiScore}</div>
              </div>
              <div className="bg-[#0B111A] border border-[#1E293B] rounded py-1">
                <div className="text-[#64748B]">REV</div>
                <div className="text-white font-semibold">{rb.dayEmaReversalScore}</div>
              </div>
              <div className="bg-[#0B111A] border border-[#1E293B] rounded py-1">
                <div className="text-[#64748B]">BRK</div>
                <div className="text-white font-semibold">{rb.dayEmaBreakoutScore}</div>
              </div>
              <div className="bg-[#0B111A] border border-[#1E293B] rounded py-1">
                <div className="text-[#64748B]">OB</div>
                <div className="text-white font-semibold">{rb.dayOrderBlockScore}</div>
              </div>
            </div>
          </div>

          {/* Entry / SL / Targets anchored to 1H OB + Yearly Pivots + Chart Highs/Lows */}
          <div className="grid grid-cols-2 gap-x-4 gap-y-2.5 text-xs font-mono tabular-nums pb-3 border-b border-[#1E293B]">
            <div>
              <span className="text-[#94A3B8] font-sans block">Entry Reference</span>
              <span className="text-sm font-semibold text-white">
                ₹{signal.entryPrice.toFixed(2)}
              </span>
              <span className="block font-sans text-[10px] text-[#38BDF8]">
                {signal.hourlyLevelsApplied ? '1H OB Levels Synced' : 'Daily Pivot / Swing Levels'}
              </span>
            </div>
            <div>
              <span className="text-[#94A3B8] font-sans block">Stop-Loss (ATR-Buffered)</span>
              <span className="text-sm font-semibold text-[#F23645]">
                ₹{signal.stopLoss.toFixed(2)}
              </span>
              <span className="block font-sans text-[10px] text-[#94A3B8] truncate" title={signal.stopLossSource}>
                {signal.stopLossSource}
              </span>
            </div>
            <div>
              <span className="text-[#94A3B8] font-sans block">Target 1 (50% + BE)</span>
              <span className="text-sm font-semibold text-[#089981]">
                ₹{signal.target1.toFixed(2)}
              </span>
              <span className="block font-sans text-[10px] text-[#94A3B8] truncate" title={signal.target1Source}>
                {signal.target1Source}
              </span>
            </div>
            <div>
              <span className="text-[#94A3B8] font-sans block">Target 2 (Runner)</span>
              <span className="text-sm font-semibold text-[#089981]">
                ₹{signal.target2.toFixed(2)}
              </span>
              <span className="block font-sans text-[10px] text-[#94A3B8] truncate" title={signal.target2Source}>
                {signal.target2Source}
              </span>
            </div>
          </div>

          {/* Live Internet Market News Sentiment Indicator (Overall Nifty 50 + Selected Stock) */}
          <div className="space-y-1.5 pb-3 border-b border-[#1E293B] text-xs">
            <div className="flex items-center justify-between">
              <h3 className="font-semibold text-[#CBD5E1]">Live News Sentiment</h3>
              {newsData && (
                <button
                  type="button"
                  onClick={() => setShowNewsHeadlines((v) => !v)}
                  className="text-[11px] font-mono text-[#38BDF8] hover:underline"
                >
                  {showNewsHeadlines ? 'Hide Headlines' : 'View Headlines'}
                </button>
              )}
            </div>

            {loadingNews && !newsData ? (
              <p className="text-[11px] text-[#94A3B8]">Fetching fresh Nifty &amp; {signal.symbol} news...</p>
            ) : newsData ? (
              (() => {
                const align = evaluateNewsTradeAlignment(
                  signal.action,
                  newsData.nifty.verdict,
                  newsData.stock.verdict
                );
                const badgeCol = (v: 'POSITIVE' | 'NEGATIVE' | 'NEUTRAL') =>
                  v === 'POSITIVE'
                    ? 'text-[#089981]'
                    : v === 'NEGATIVE'
                      ? 'text-[#F23645]'
                      : 'text-[#94A3B8]';

                return (
                  <div className="space-y-1.5">
                    <div className="grid grid-cols-2 gap-2 font-mono tabular-nums text-[11px]">
                      <div className="bg-[#0B111A] border border-[#1E293B] rounded px-2.5 py-1.5">
                        <span className="font-sans text-[10px] text-[#64748B] block">
                          Overall Nifty News
                        </span>
                        <span className={`font-semibold ${badgeCol(newsData.nifty.verdict)}`}>
                          {newsData.nifty.verdict} ({newsData.nifty.score >= 0 ? '+' : ''}
                          {newsData.nifty.score})
                        </span>
                      </div>
                      <div className="bg-[#0B111A] border border-[#1E293B] rounded px-2.5 py-1.5">
                        <span className="font-sans text-[10px] text-[#64748B] block">
                          {signal.symbol} News
                        </span>
                        <span className={`font-semibold ${badgeCol(newsData.stock.verdict)}`}>
                          {newsData.stock.verdict} ({newsData.stock.score >= 0 ? '+' : ''}
                          {newsData.stock.score})
                        </span>
                      </div>
                    </div>

                    <p
                      className={`text-[11px] font-medium ${
                        align.status === 'CONFIRMS'
                          ? 'text-[#089981]'
                          : align.status === 'WARNS'
                            ? 'text-[#F23645]'
                            : 'text-[#94A3B8]'
                      }`}
                    >
                      {align.label}
                    </p>

                    {showNewsHeadlines && (
                      <div className="pt-1 space-y-1.5 max-h-40 overflow-y-auto pr-1">
                        {[...newsData.stock.headlines.slice(0, 3), ...newsData.nifty.headlines.slice(0, 2)].map(
                          (item, idx) => (
                            <div
                              key={`${item.title}-${idx}`}
                              className="p-2 bg-[#0B111A] border border-[#1E293B] rounded text-[11px] leading-snug"
                            >
                              <div className="flex items-center justify-between gap-2 mb-0.5">
                                <span className="text-[#64748B] truncate">{item.source}</span>
                                <span className={`font-mono font-semibold shrink-0 ${badgeCol(item.sentiment)}`}>
                                  {item.sentiment}
                                </span>
                              </div>
                              <p className="text-[#CBD5E1]">{item.title}</p>
                            </div>
                          )
                        )}
                      </div>
                    )}
                  </div>
                );
              })()
            ) : (
              <p className="text-[11px] text-[#64748B]">News feed temporarily unavailable.</p>
            )}
          </div>

          {/* Symmetric Reverse Exit Rule & Confluence Checklist */}
          <div className="space-y-1.5 pb-3 border-b border-[#1E293B]">
            <h3 className="text-xs font-semibold text-[#CBD5E1]">Confluence &amp; Reverse Exit</h3>
            <ul className="space-y-1 text-xs text-[#CBD5E1]">
              {signal.reasons.slice(0, 2).map((reason, i) => (
                <li key={i} className="leading-snug">
                  {i + 1}. {reason}
                </li>
              ))}
            </ul>
            <p className="text-[11px] text-[#F59E0B] leading-snug pt-0.5">
              {signal.reverseExitRule}
            </p>
          </div>

          {/* Execution Instrument Card: Auto-Strike Option vs Cash Stock */}
          {tradeMode === 'OPTION' ? (
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold text-[#CBD5E1]">
                  {signal.optionIdea.strikeOffsetPct
                    ? `Option Strike (${signal.optionIdea.strikeOffsetPct}% Move Offset)`
                    : 'Auto-Picked Option Strike'}
                </h3>
                <span className="text-xs font-mono tabular-nums text-[#38BDF8]">
                  Delta {signal.optionIdea.delta.toFixed(2)}
                </span>
              </div>
              <p className="text-sm font-semibold text-white font-mono">
                {signal.optionIdea.contractLabel}
              </p>
              <div className="grid grid-cols-3 gap-2 text-xs font-mono tabular-nums text-[#94A3B8]">
                <div>
                  <span className="block font-sans text-[11px]">Est. Prem</span>
                  <span className="text-white">₹{signal.optionIdea.estimatedPremium}</span>
                </div>
                <div>
                  <span className="block font-sans text-[11px]">Cap / Lot</span>
                  <span className="text-white">
                    ₹{signal.optionIdea.capitalPerLot.toLocaleString('en-IN')}
                  </span>
                </div>
                <div>
                  <span className="block font-sans text-[11px]">Breakeven</span>
                  <span className="text-white">₹{signal.optionIdea.breakeven}</span>
                </div>
              </div>
              {signal.optionIdea.validation && (
                <div className="p-2 bg-[#0B111A] border border-[#1E293B] rounded text-[11px] font-mono tabular-nums space-y-1">
                  <div className="flex items-center justify-between text-[#94A3B8]">
                    <span>Exp: {signal.optionIdea.validation.expiryDate}</span>
                    <span
                      className={
                        signal.optionIdea.validation.isLiquid ? 'text-[#089981]' : 'text-[#F59E0B]'
                      }
                    >
                      {signal.optionIdea.validation.isLiquid ? 'LIQUIDITY PASS' : 'FALLBACK STRIKE'}
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-x-2 gap-y-0.5 text-[#CBD5E1]">
                    <span>Vol: {signal.optionIdea.validation.tradingVolume.toLocaleString('en-IN')}</span>
                    <span>OI: {signal.optionIdea.validation.openInterest.toLocaleString('en-IN')}</span>
                    <span>Spread: {signal.optionIdea.validation.bidAskSpreadPct}%</span>
                    <span>
                      IV: {signal.optionIdea.validation.impliedVolatilityPct}% · Θ ₹
                      {signal.optionIdea.validation.theta}
                    </span>
                  </div>
                  {signal.optionIdea.validation.fallbackReason && (
                    <p className="font-sans text-[10px] text-[#FDE68A] leading-snug pt-0.5">
                      {signal.optionIdea.validation.fallbackReason}
                    </p>
                  )}
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold text-[#CBD5E1]">Cash Equity Swing Setup</h3>
                <span className="text-xs font-mono tabular-nums text-[#089981]">
                  {signal.symbol} EQ
                </span>
              </div>
              <p className="text-sm font-semibold text-white font-mono">
                {estEquityShares} Shares @ ₹{signal.entryPrice.toFixed(2)}
              </p>
              <div className="grid grid-cols-3 gap-2 text-xs font-mono tabular-nums text-[#94A3B8]">
                <div>
                  <span className="block font-sans text-[11px]">SL Risk</span>
                  <span className="text-[#F23645]">-{stopDistPct.toFixed(1)}%</span>
                </div>
                <div>
                  <span className="block font-sans text-[11px]">T1 Move</span>
                  <span className="text-[#089981]">+{target1Pct.toFixed(1)}%</span>
                </div>
                <div>
                  <span className="block font-sans text-[11px]">Capital Req</span>
                  <span className="text-white">
                    ₹{Math.round((estEquityShares * signal.entryPrice) / 1000)}k
                  </span>
                </div>
              </div>
            </div>
          )}
        </div>

        <button
          type="button"
          onClick={() => onSendToRisk(signal)}
          className="w-full py-2.5 px-4 bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-sm font-medium rounded-md transition-colors flex items-center justify-center gap-2 whitespace-nowrap"
        >
          <span>
            {tradeMode === 'OPTION'
              ? 'Size Auto-Strike Option in Risk Manager'
              : 'Size Equity Shares in Risk Manager'}
          </span>
          <ArrowRight className="w-4 h-4" />
        </button>
      </div>
    </section>
  );
};
