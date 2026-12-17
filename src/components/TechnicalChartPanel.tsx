import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  ChevronDown,
  Lock,
  Maximize2,
  Minimize2,
  SlidersHorizontal,
  Trash2,
  Unlock,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  ChartDisplayStyle,
  ChartIndicatorConfig,
  ChartScaleMode,
  ChartViewport,
  DEFAULT_CHART_VIEWPORT,
  DEFAULT_INDICATOR_CONFIG,
  DrawingHandleKey,
  clampViewport,
  computeFibLevels,
  computePositionStats,
  computeVisibleWindow,
  computeYAxisRange,
  moveDrawingHandle,
  panViewportByBars,
  sanitizeIndicatorConfig,
  snapToNearestOhlc,
  toHeikinAshiCandles,
  zoomViewportAtRatio,
} from '../engine/chartController';
import { ChartDrawing, ChartDrawingTool } from '../engine/customStrategy';
import {
  calculateBollingerBands,
  calculateEMA,
  calculateMACD,
  calculateRSI,
  calculateSMA,
  calculateSupertrend,
  calculateVWAP,
  calculateVolumeProfile,
  detectRsiDivergences,
} from '../engine/indicators';
import { LiveQuoteTick, applyLiveTickToCandles, formatIstTimeMs } from '../engine/liveStream';
import { MarketNewsPayload, evaluateNewsTradeAlignment } from '../engine/newsSentiment';
import { runRoystonOrderFlow } from '../engine/roystonOrderFlow';
import { OhlcBar, TimeframeKey, TradeMode, TradeSignal } from '../engine/types';
import { ChartDrawingSidebar } from './chart/ChartDrawingSidebar';
import { ChartIndicatorsModal } from './chart/ChartIndicatorsModal';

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
  { key: '1M', label: '1m' },
  { key: '5M', label: '5m' },
  { key: '15M', label: '15m' },
  { key: '30M', label: '30m' },
  { key: '1H', label: '1H' },
  { key: '1D', label: '1D' },
  { key: '1W', label: '1W' },
];

const CHART_STYLES: Array<{ id: ChartDisplayStyle; label: string }> = [
  { id: 'CANDLES', label: 'Candles' },
  { id: 'HOLLOW', label: 'Hollow' },
  { id: 'HEIKIN_ASHI', label: 'Heikin Ashi' },
  { id: 'LINE', label: 'Line' },
  { id: 'AREA', label: 'Area' },
];

const DRAW_COLORS = ['#38BDF8', '#22C55E', '#F23645', '#F59E0B', '#A78BFA', '#E2E8F0'];
const INDICATORS_STORAGE_KEY = 'marketlab_tv_indicators_v1';

function loadSavedIndicators(): ChartIndicatorConfig {
  try {
    const raw = window.localStorage.getItem(INDICATORS_STORAGE_KEY);
    if (raw) return sanitizeIndicatorConfig(JSON.parse(raw));
  } catch {
    // Ignore storage read error
  }
  return DEFAULT_INDICATOR_CONFIG;
}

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
  const [indicatorConfig, setIndicatorConfig] = useState<ChartIndicatorConfig>(() =>
    loadSavedIndicators()
  );
  const [indicatorsModalOpen, setIndicatorsModalOpen] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [showNewsHeadlines, setShowNewsHeadlines] = useState(false);

  // TradingView-style Viewport State (zoom, pan, Y-scale drag, scale mode, chart style)
  const [viewport, setViewport] = useState<ChartViewport>(DEFAULT_CHART_VIEWPORT);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [hoverSvgY, setHoverSvgY] = useState<number | null>(null);

  // Interactive Drawing Tools & Selection State (persisted per symbol)
  const [drawTool, setDrawTool] = useState<ChartDrawingTool>('CURSOR');
  const [drawColor, setDrawColor] = useState<string>('#38BDF8');
  const [magnetEnabled, setMagnetEnabled] = useState<boolean>(false);
  const [drawings, setDrawings] = useState<ChartDrawing[]>([]);
  const [selectedDrawingId, setSelectedDrawingId] = useState<string | null>(null);
  const [draftStart, setDraftStart] = useState<{ time: string; price: number } | null>(null);
  const [draftCursor, setDraftCursor] = useState<{ time: string; price: number } | null>(null);
  const [freehandPoints, setFreehandPoints] = useState<Array<{ time: string; price: number }>>([]);
  const [isDrawingFreehand, setIsDrawingFreehand] = useState(false);
  const [pendingTextAnchor, setPendingTextAnchor] = useState<{
    time: string;
    price: number;
  } | null>(null);
  const [pendingTextValue, setPendingTextValue] = useState('');

  // Drag Refs (horizontal pan, Y-axis scale stretch, drawing handle drag)
  const svgContainerRef = useRef<HTMLDivElement | null>(null);
  const panDragRef = useRef<{
    active: boolean;
    startClientX: number;
    startRightOffset: number;
  } | null>(null);
  const yAxisDragRef = useRef<{
    active: boolean;
    startClientY: number;
    startYScaleFactor: number;
  } | null>(null);
  const handleDragRef = useRef<{
    drawingId: string;
    handle: DrawingHandleKey;
  } | null>(null);

  const updateIndicators = useCallback((next: ChartIndicatorConfig) => {
    setIndicatorConfig(next);
    try {
      window.localStorage.setItem(INDICATORS_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage error
    }
  }, []);

  const persistDrawings = useCallback(
    (next: ChartDrawing[]) => {
      setDrawings(next);
      try {
        window.localStorage.setItem(
          `marketlab_chart_drawings_v1_${signal.symbol}`,
          JSON.stringify(next)
        );
      } catch {
        // Ignore storage error
      }
    },
    [signal.symbol]
  );

  // Load saved drawings & reset draft state when symbol changes
  useEffect(() => {
    setDraftStart(null);
    setDraftCursor(null);
    setFreehandPoints([]);
    setIsDrawingFreehand(false);
    setPendingTextAnchor(null);
    setPendingTextValue('');
    setSelectedDrawingId(null);
    setViewport((prev) => ({ ...prev, rightOffsetBars: 0, yScaleFactor: 1, yPanOffsetPct: 0 }));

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

  // Reset pan to latest bar when switching timeframe
  useEffect(() => {
    setViewport((prev) => ({ ...prev, rightOffsetBars: 0 }));
  }, [timeframe]);

  // Full technical series on active timeframe + live tick merged onto latest candle
  const activeSeries = useMemo(() => {
    const useCustom = timeframe !== '1D' && customCandles && customCandles.length >= 20;
    const rawCandles = useCustom ? customCandles : signal.candles;
    const allCandles = applyLiveTickToCandles(rawCandles, liveQuote);

    const closes = allCandles.map((c) => c.close);
    const ema9Full = calculateEMA(closes, indicatorConfig.ema9.period);
    const ema20Full = calculateEMA(closes, indicatorConfig.ema20.period);
    const ema50Full = calculateEMA(closes, indicatorConfig.ema50.period);
    const ema200Full = calculateEMA(closes, indicatorConfig.ema200.period);
    const smaFull = calculateSMA(closes, indicatorConfig.sma.period);
    const bbFull = calculateBollingerBands(
      closes,
      indicatorConfig.bollinger.period,
      indicatorConfig.bollinger.stdDev
    );
    const vwapFull = calculateVWAP(allCandles);
    const supertrendFull = calculateSupertrend(
      allCandles,
      indicatorConfig.supertrend.period,
      indicatorConfig.supertrend.multiplier
    );
    const rsiFull = calculateRSI(allCandles, indicatorConfig.rsi.period);
    const macdFull = calculateMACD(
      closes,
      indicatorConfig.macd.fast,
      indicatorConfig.macd.slow,
      indicatorConfig.macd.signal
    );

    const vp = calculateVolumeProfile(allCandles, 22);
    const divergences = detectRsiDivergences(allCandles, rsiFull, 3);
    const royston =
      !useCustom && !liveQuote
        ? signal.royston
        : runRoystonOrderFlow(
            allCandles,
            rsiFull,
            ema50Full,
            signal.sectorQuadrant,
            3,
            3,
            200
          );

    return {
      allCandles,
      ema9Full,
      ema20Full,
      ema50Full,
      ema200Full,
      smaFull,
      bbFull,
      vwapFull,
      supertrendFull,
      rsiFull,
      macdFull,
      vp,
      divergences,
      royston,
    };
  }, [signal, timeframe, customCandles, liveQuote, indicatorConfig]);

  const totalBars = activeSeries.allCandles.length;
  const clampedViewport = useMemo(
    () => clampViewport(viewport, totalBars),
    [viewport, totalBars]
  );
  const { startIdx, endIdx } = useMemo(
    () => computeVisibleWindow(totalBars, clampedViewport),
    [totalBars, clampedViewport]
  );

  const viewData = useMemo(() => {
    const rawSlice = activeSeries.allCandles.slice(startIdx, endIdx);
    const displayCandles =
      clampedViewport.chartType === 'HEIKIN_ASHI'
        ? toHeikinAshiCandles(rawSlice)
        : rawSlice;

    const ema9 = activeSeries.ema9Full.slice(startIdx, endIdx);
    const ema20 = activeSeries.ema20Full.slice(startIdx, endIdx);
    const ema50 = activeSeries.ema50Full.slice(startIdx, endIdx);
    const ema200 = activeSeries.ema200Full.slice(startIdx, endIdx);
    const sma = activeSeries.smaFull.slice(startIdx, endIdx);
    const bbUpper = activeSeries.bbFull.upper.slice(startIdx, endIdx);
    const bbMiddle = activeSeries.bbFull.basis.slice(startIdx, endIdx);
    const bbLower = activeSeries.bbFull.lower.slice(startIdx, endIdx);
    const vwap = activeSeries.vwapFull.slice(startIdx, endIdx);
    const supertrendLine = activeSeries.supertrendFull.line.slice(startIdx, endIdx);
    const supertrendDir = activeSeries.supertrendFull.direction.slice(startIdx, endIdx);
    const rsi = activeSeries.rsiFull.slice(startIdx, endIdx);
    const macdLine = activeSeries.macdFull.macd.slice(startIdx, endIdx);
    const macdSignal = activeSeries.macdFull.signal.slice(startIdx, endIdx);
    const macdHist = activeSeries.macdFull.histogram.slice(startIdx, endIdx);

    const extraPrices: number[] = [];
    if (indicatorConfig.tradeBox.enabled) {
      extraPrices.push(signal.stopLoss, signal.target1);
    }

    const { minP, maxP, baseClose } = computeYAxisRange(
      displayCandles,
      clampedViewport,
      extraPrices
    );

    const toDisplayVal = (p: number) =>
      clampedViewport.scaleMode === 'PCT' ? ((p - baseClose) / baseClose) * 100 : p;
    const fromDisplayVal = (val: number) =>
      clampedViewport.scaleMode === 'PCT' ? baseClose * (1 + val / 100) : val;

    return {
      rawSlice,
      candles: displayCandles,
      ema9,
      ema20,
      ema50,
      ema200,
      sma,
      bbUpper,
      bbMiddle,
      bbLower,
      vwap,
      supertrendLine,
      supertrendDir,
      rsi,
      macdLine,
      macdSignal,
      macdHist,
      minP,
      maxP,
      baseClose,
      toDisplayVal,
      fromDisplayVal,
    };
  }, [
    activeSeries,
    startIdx,
    endIdx,
    clampedViewport,
    indicatorConfig.tradeBox.enabled,
    signal.stopLoss,
    signal.target1,
  ]);

  // SVG Layout geometry (dynamic stacked panes based on active RSI & MACD sub-panes)
  const showRsiPane = indicatorConfig.rsi.enabled;
  const showMacdPane = indicatorConfig.macd.enabled;
  const width = 940;
  const padLeft = 14;
  const padRight = 80;
  const vpWidth = 82;
  const priceHeight = showRsiPane && showMacdPane ? 290 : showRsiPane || showMacdPane ? 330 : 410;
  const rsiHeight = showRsiPane ? 86 : 0;
  const macdHeight = showMacdPane ? 86 : 0;
  const rsiTop = priceHeight + 18;
  const macdTop = rsiTop + (showRsiPane ? rsiHeight + 18 : 0);
  const totalHeight =
    priceHeight + (showRsiPane ? rsiHeight + 18 : 0) + (showMacdPane ? macdHeight + 18 : 0) + 24;

  const plotWidth = width - padLeft - padRight;
  const candleAreaWidth = indicatorConfig.volumeProfile.enabled
    ? plotWidth - vpWidth - 10
    : plotWidth;

  const { candles, minP, maxP, toDisplayVal, fromDisplayVal } = viewData;
  const stepX = candles.length > 0 ? candleAreaWidth / candles.length : candleAreaWidth;
  const candleW = Math.max(1.8, Math.min(12, stepX * 0.66));

  const xAt = (idx: number) => padLeft + idx * stepX + stepX / 2;

  const yPrice = useCallback(
    (rawPrice: number) => {
      const val = toDisplayVal(rawPrice);
      if (clampedViewport.scaleMode === 'LOG') {
        const safeMin = Math.log(Math.max(0.01, minP));
        const safeMax = Math.log(Math.max(0.02, maxP));
        const safeVal = Math.log(Math.max(0.01, val));
        const ratio = (safeVal - safeMin) / Math.max(0.0001, safeMax - safeMin);
        return priceHeight - ratio * (priceHeight - 24) - 12;
      }
      const ratio = (val - minP) / Math.max(0.0001, maxP - minP);
      return priceHeight - ratio * (priceHeight - 24) - 12;
    },
    [toDisplayVal, clampedViewport.scaleMode, minP, maxP, priceHeight]
  );

  const priceFromY = useCallback(
    (ySvg: number) => {
      const clampedY = Math.max(12, Math.min(priceHeight - 12, ySvg));
      const ratio = (priceHeight - 12 - clampedY) / Math.max(1, priceHeight - 24);
      let displayVal: number;
      if (clampedViewport.scaleMode === 'LOG') {
        const safeMin = Math.log(Math.max(0.01, minP));
        const safeMax = Math.log(Math.max(0.02, maxP));
        displayVal = Math.exp(safeMin + ratio * (safeMax - safeMin));
      } else {
        displayVal = minP + ratio * (maxP - minP);
      }
      return Number(fromDisplayVal(displayVal).toFixed(2));
    },
    [priceHeight, clampedViewport.scaleMode, minP, maxP, fromDisplayVal]
  );

  const xForTime = (timeStr: string): number | null => {
    const exact = candles.findIndex((c) => c.time === timeStr);
    if (exact >= 0) return xAt(exact);
    const dayPrefix = timeStr.slice(0, 10);
    const approx = candles.findIndex((c) => c.time.slice(0, 10) >= dayPrefix);
    return approx >= 0 ? xAt(approx) : null;
  };

  const yRsi = (val: number) => {
    const clamped = Math.max(0, Math.min(100, val));
    return rsiTop + rsiHeight - (clamped / 100) * rsiHeight;
  };

  const macdRange = useMemo(() => {
    let maxAbs = 0.5;
    for (let i = 0; i < candles.length; i++) {
      const a = Math.abs(viewData.macdLine[i] ?? 0);
      const b = Math.abs(viewData.macdSignal[i] ?? 0);
      const h = Math.abs(viewData.macdHist[i] ?? 0);
      maxAbs = Math.max(maxAbs, a, b, h);
    }
    return maxAbs * 1.15;
  }, [candles.length, viewData.macdLine, viewData.macdSignal, viewData.macdHist]);

  const yMacd = (val: number) => {
    const mid = macdTop + macdHeight / 2;
    return mid - (val / macdRange) * (macdHeight / 2 - 4);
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
      const displayVal = minP + ((maxP - minP) * i) / count;
      ticks.push(fromDisplayVal(displayVal));
    }
    return ticks;
  }, [minP, maxP, fromDisplayVal]);

  const maxVisibleVol = useMemo(() => {
    let m = 1;
    for (const c of candles) {
      if (c.volume > m) m = c.volume;
    }
    return m;
  }, [candles]);

  // Attach non-passive wheel listener for smooth TradingView zoom anchored at pointer
  useEffect(() => {
    const el = svgContainerRef.current;
    if (!el) return;
    const onWheel = (ev: WheelEvent) => {
      ev.preventDefault();
      const rect = el.getBoundingClientRect();
      const relRatio = Math.max(0.05, Math.min(0.95, (ev.clientX - rect.left) / Math.max(1, rect.width)));
      const factor = ev.deltaY < 0 ? 0.85 : 1.18;
      setViewport((prev) => zoomViewportAtRatio(prev, totalBars, factor, relRatio));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [totalBars]);

  // Keyboard shortcuts for Escape, Delete, Fullscreen exit
  useEffect(() => {
    const onKeyDown = (ev: KeyboardEvent) => {
      const tag = (ev.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (ev.key === 'Escape') {
        if (isFullscreen) setIsFullscreen(false);
        setDrawTool('CURSOR');
        setDraftStart(null);
        setDraftCursor(null);
        setPendingTextAnchor(null);
        setSelectedDrawingId(null);
      } else if ((ev.key === 'Delete' || ev.key === 'Backspace') && selectedDrawingId) {
        ev.preventDefault();
        persistDrawings(drawings.filter((d) => d.id !== selectedDrawingId));
        setSelectedDrawingId(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isFullscreen, selectedDrawingId, drawings, persistDrawings]);

  const applyRangePreset = (presetBars: number) => {
    setViewport((prev) =>
      clampViewport(
        {
          ...prev,
          visibleCount: Math.min(totalBars, presetBars),
          rightOffsetBars: 0,
        },
        totalBars
      )
    );
  };

  const resolveSnappedPrice = (bar: OhlcBar | undefined, rawPrice: number) => {
    if (!magnetEnabled) return rawPrice;
    const rawSpan = Math.max(1, fromDisplayVal(maxP) - fromDisplayVal(minP));
    return snapToNearestOhlc(bar, rawPrice, rawSpan * 0.06);
  };

  const activeBarIdx = hoverIdx !== null && hoverIdx < candles.length ? hoverIdx : candles.length - 1;
  const activeBar = candles[activeBarIdx] ?? candles[candles.length - 1];
  const latestRawBar = viewData.rawSlice[viewData.rawSlice.length - 1] ?? activeSeries.allCandles[activeSeries.allCandles.length - 1];
  const activeRsi = viewData.rsi[activeBarIdx] ?? signal.rsi14;
  const latestEma20 = viewData.ema20[activeBarIdx] ?? signal.ema20;
  const latestVwap = viewData.vwap[activeBarIdx];
  const latestMacd = viewData.macdLine[activeBarIdx];

  const yp = activeSeries.royston.yearlyPivots;
  const visiblePivotLines = useMemo(() => {
    const all = [
      { label: 'Y(R2)', price: yp.r2 },
      { label: 'Y(R1)', price: yp.r1 },
      { label: 'Y(P)', price: yp.pp },
      { label: 'Y(S1)', price: yp.s1 },
      { label: 'Y(S2)', price: yp.s2 },
    ];
    const minRaw = fromDisplayVal(minP);
    const maxRaw = fromDisplayVal(maxP);
    return all.filter((p) => p.price >= minRaw && p.price <= maxRaw);
  }, [yp, minP, maxP, fromDisplayVal]);

  const selectedDrawing = useMemo(
    () => drawings.find((d) => d.id === selectedDrawingId) ?? null,
    [drawings, selectedDrawingId]
  );

  const updateSelectedDrawing = (patch: Partial<ChartDrawing>) => {
    if (!selectedDrawingId) return;
    persistDrawings(
      drawings.map((d) => (d.id === selectedDrawingId ? ({ ...d, ...patch } as ChartDrawing) : d))
    );
  };

  const actionColor =
    signal.action === 'BUY'
      ? 'text-[#089981]'
      : signal.action === 'SELL'
        ? 'text-[#F23645]'
        : 'text-[#F59E0B]';
  const greenDot = signal.royston.latestGreenDot;
  const redDot = signal.royston.latestRedDot;
  const rb = signal.rankBreakdown;
  const vp = activeSeries.vp;
  const stopDistPct =
    (Math.abs(signal.entryPrice - signal.stopLoss) / Math.max(1, signal.entryPrice)) * 100;
  const target1Pct =
    (Math.abs(signal.target1 - signal.entryPrice) / Math.max(1, signal.entryPrice)) * 100;
  const estEquityShares = Math.max(
    1,
    Math.floor(15_000 / Math.max(0.5, Math.abs(signal.entryPrice - signal.stopLoss)))
  );

  const maxRightOffset = Math.max(0, totalBars - clampedViewport.visibleCount);
  const currentLtp = liveQuote?.price ?? latestRawBar?.close ?? signal.ltp;
  const currentChgPct = liveQuote?.changePct ?? signal.changePct;
  const latestBarUp = latestRawBar ? latestRawBar.close >= latestRawBar.open : currentChgPct >= 0;

  return (
    <section
      aria-label={`TradingView Chart & Order Flow for ${signal.symbol}`}
      className={
        isFullscreen
          ? 'fixed inset-0 z-40 bg-[#0B111A] p-3 sm:p-5 overflow-y-auto flex flex-col'
          : 'grid grid-cols-1 xl:grid-cols-12 gap-5 items-stretch'
      }
    >
      {/* Chart Column */}
      <div
        className={`${
          isFullscreen ? 'flex-1 flex flex-col' : 'xl:col-span-8 flex flex-col justify-between'
        } bg-[#111827] border border-[#1E293B] rounded-lg p-4 sm:p-5`}
      >
        {/* Top TradingView Bar: Symbol + Timings + Chart Type + Indicators + Zoom/Scale/Fullscreen */}
        <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-[#1E293B]">
          <div>
            <div className="flex flex-wrap items-baseline gap-2.5">
              <h2 className="text-lg font-semibold text-white tracking-tight">
                {signal.symbol}
              </h2>
              <span className="text-xs text-[#94A3B8]">{signal.name}</span>
              <span className="text-xs font-mono text-[#38BDF8]">
                {timeframe} · NSE
              </span>
              {liveQuote && liveQuote.source !== 'SNAPSHOT' && (
                <span className="text-[11px] font-mono text-[#22C55E]">
                  1s Live · {formatIstTimeMs(liveQuote.timestampMs)}
                </span>
              )}
              {loadingTimeframe && (
                <span className="text-xs font-mono text-[#F59E0B]">Syncing {timeframe}...</span>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2 text-xs text-[#94A3B8] mt-1 font-mono tabular-nums">
              <span className="text-white font-semibold text-sm">
                ₹{currentLtp.toLocaleString('en-IN', { minimumFractionDigits: 2 })}
              </span>
              <span className={currentChgPct >= 0 ? 'text-[#22C55E]' : 'text-[#EF4444]'}>
                {currentChgPct >= 0 ? '+' : ''}
                {currentChgPct.toFixed(2)}%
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

          <div className="flex flex-wrap items-center gap-1.5">
            {/* Timings Bar (1m..1W) */}
            <div
              role="group"
              aria-label="Chart timeframe"
              className="flex items-center gap-0.5 p-1 bg-[#0B111A] border border-[#1E293B] rounded-md"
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

            {/* Chart Style Selector */}
            <div className="relative">
              <label className="sr-only" htmlFor="tv-chart-style-select">
                Chart candle style
              </label>
              <select
                id="tv-chart-style-select"
                value={clampedViewport.chartType}
                onChange={(e) =>
                  setViewport((prev) => ({
                    ...prev,
                    chartType: e.target.value as ChartDisplayStyle,
                  }))
                }
                className="h-8 pl-2.5 pr-6 text-xs font-medium bg-[#0B111A] border border-[#1E293B] hover:border-[#334155] rounded-md text-[#E2E8F0] focus:outline-none focus:border-[#38BDF8] appearance-none cursor-pointer"
              >
                {CHART_STYLES.map((st) => (
                  <option key={st.id} value={st.id}>
                    {st.label}
                  </option>
                ))}
              </select>
              <ChevronDown className="w-3.5 h-3.5 text-[#64748B] absolute right-2 top-1/2 -translate-y-1/2 pointer-events-none" />
            </div>

            {/* Indicators fx Button */}
            <button
              type="button"
              onClick={() => setIndicatorsModalOpen(true)}
              className="h-8 px-2.5 text-xs font-medium bg-[#0B111A] border border-[#1E293B] hover:border-[#38BDF8] text-[#E2E8F0] rounded-md inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <SlidersHorizontal className="w-3.5 h-3.5 text-[#38BDF8]" />
              <span>Indicators (fx)</span>
            </button>

            {/* Zoom & Viewport Controls */}
            <div className="flex items-center gap-0.5 p-1 bg-[#0B111A] border border-[#1E293B] rounded-md">
              <button
                type="button"
                aria-label="Zoom in"
                title="Zoom In"
                onClick={() =>
                  setViewport((prev) => zoomViewportAtRatio(prev, totalBars, 0.78, 0.85))
                }
                className="w-7 h-6 flex items-center justify-center text-[#94A3B8] hover:text-white rounded"
              >
                <ZoomIn className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                aria-label="Zoom out"
                title="Zoom Out"
                onClick={() =>
                  setViewport((prev) => zoomViewportAtRatio(prev, totalBars, 1.28, 0.85))
                }
                className="w-7 h-6 flex items-center justify-center text-[#94A3B8] hover:text-white rounded"
              >
                <ZoomOut className="w-3.5 h-3.5" />
              </button>
              {clampedViewport.rightOffsetBars > 0 && (
                <button
                  type="button"
                  onClick={() => setViewport((prev) => ({ ...prev, rightOffsetBars: 0 }))}
                  className="px-2 h-6 text-[11px] font-mono text-[#38BDF8] hover:bg-[#1E293B] rounded whitespace-nowrap"
                >
                  Go to Live
                </button>
              )}
              <button
                type="button"
                aria-label={isFullscreen ? 'Exit fullscreen chart' : 'Fullscreen chart'}
                title={isFullscreen ? 'Exit Fullscreen (Esc)' : 'Maximize Chart'}
                onClick={() => setIsFullscreen((f) => !f)}
                className="w-7 h-6 flex items-center justify-center text-[#94A3B8] hover:text-white rounded"
              >
                {isFullscreen ? (
                  <Minimize2 className="w-3.5 h-3.5" />
                ) : (
                  <Maximize2 className="w-3.5 h-3.5" />
                )}
              </button>
            </div>
          </div>
        </div>

        {/* Active Studies Legend + Drawing Color Bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 py-2 border-b border-[#1E293B] text-[11px]">
          <div className="flex flex-wrap items-center gap-1.5 font-mono tabular-nums">
            <span className="text-[#94A3B8]">
              {activeBar?.time} · O {activeBar?.open.toFixed(2)} H {activeBar?.high.toFixed(2)} L{' '}
              {activeBar?.low.toFixed(2)} C {activeBar?.close.toFixed(2)} · Vol{' '}
              {activeBar ? (activeBar.volume / 100_000).toFixed(2) : '0.00'}L
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 font-mono tabular-nums">
            {indicatorConfig.ema20.enabled && (
              <button
                type="button"
                onClick={() => setIndicatorsModalOpen(true)}
                className="px-1.5 py-0.5 rounded bg-[#0B111A] border border-[#1E293B] text-[#38BDF8] hover:border-[#38BDF8]/60"
              >
                EMA{indicatorConfig.ema20.period} {latestEma20.toFixed(1)}
              </button>
            )}
            {indicatorConfig.vwap.enabled && latestVwap != null && (
              <button
                type="button"
                onClick={() => setIndicatorsModalOpen(true)}
                className="px-1.5 py-0.5 rounded bg-[#0B111A] border border-[#1E293B] text-[#FBBF24]"
              >
                VWAP {latestVwap.toFixed(1)}
              </button>
            )}
            {indicatorConfig.bollinger.enabled && (
              <button
                type="button"
                onClick={() => setIndicatorsModalOpen(true)}
                className="px-1.5 py-0.5 rounded bg-[#0B111A] border border-[#1E293B] text-[#60A5FA]"
              >
                BB({indicatorConfig.bollinger.period},{indicatorConfig.bollinger.stdDev})
              </button>
            )}
            {indicatorConfig.supertrend.enabled && (
              <button
                type="button"
                onClick={() => setIndicatorsModalOpen(true)}
                className="px-1.5 py-0.5 rounded bg-[#0B111A] border border-[#1E293B] text-[#22C55E]"
              >
                ST({indicatorConfig.supertrend.period},{indicatorConfig.supertrend.multiplier})
              </button>
            )}
            {indicatorConfig.rsi.enabled && (
              <button
                type="button"
                onClick={() => setIndicatorsModalOpen(true)}
                className="px-1.5 py-0.5 rounded bg-[#0B111A] border border-[#1E293B] text-[#CBD5E1]"
              >
                RSI({indicatorConfig.rsi.period}) {activeRsi?.toFixed(1)}
              </button>
            )}
            {indicatorConfig.macd.enabled && latestMacd != null && (
              <button
                type="button"
                onClick={() => setIndicatorsModalOpen(true)}
                className="px-1.5 py-0.5 rounded bg-[#0B111A] border border-[#1E293B] text-[#38BDF8]"
              >
                MACD {latestMacd.toFixed(2)}
              </button>
            )}
            <button
              type="button"
              onClick={() =>
                updateIndicators({
                  ...indicatorConfig,
                  roystonFlow: { enabled: !indicatorConfig.roystonFlow.enabled },
                })
              }
              className={`px-1.5 py-0.5 rounded border ${
                indicatorConfig.roystonFlow.enabled
                  ? 'bg-[#089981]/20 border-[#089981]/60 text-[#34D399]'
                  : 'bg-[#0B111A] border-[#1E293B] text-[#64748B]'
              }`}
            >
              Royston
            </button>
          </div>
        </div>

        {/* Selected Drawing Editor Strip (when a drawing is clicked) */}
        {selectedDrawing && (
          <div
            data-testid="selected-drawing-editor"
            className="flex flex-wrap items-center justify-between gap-2 py-2 px-3 my-1.5 bg-[#0B111A] border border-[#38BDF8]/50 rounded-md text-xs"
          >
            <div className="flex flex-wrap items-center gap-2 font-mono">
              <span className="text-[#38BDF8] font-semibold">Edit {selectedDrawing.type}</span>
              {selectedDrawing.type === 'HLINE' && (
                <label className="flex items-center gap-1 text-[#CBD5E1]">
                  Price
                  <input
                    type="number"
                    step="0.05"
                    value={selectedDrawing.yPrice}
                    disabled={Boolean(selectedDrawing.locked)}
                    onChange={(e) => {
                      const val = Number(e.target.value);
                      if (Number.isFinite(val) && val > 0) updateSelectedDrawing({ yPrice: val });
                    }}
                    className="w-24 h-7 px-2 bg-[#111827] border border-[#1E293B] rounded text-white"
                  />
                </label>
              )}
              {(selectedDrawing.type === 'TRENDLINE' ||
                selectedDrawing.type === 'RECTANGLE' ||
                selectedDrawing.type === 'FIB') && (
                <>
                  <label className="flex items-center gap-1 text-[#CBD5E1]">
                    P1
                    <input
                      type="number"
                      step="0.05"
                      value={selectedDrawing.y1Price}
                      disabled={Boolean(selectedDrawing.locked)}
                      onChange={(e) => {
                        const val = Number(e.target.value);
                        if (Number.isFinite(val) && val > 0) updateSelectedDrawing({ y1Price: val });
                      }}
                      className="w-24 h-7 px-2 bg-[#111827] border border-[#1E293B] rounded text-white"
                    />
                  </label>
                  <label className="flex items-center gap-1 text-[#CBD5E1]">
                    P2
                    <input
                      type="number"
                      step="0.05"
                      value={selectedDrawing.y2Price}
                      disabled={Boolean(selectedDrawing.locked)}
                      onChange={(e) => {
                        const val = Number(e.target.value);
                        if (Number.isFinite(val) && val > 0) updateSelectedDrawing({ y2Price: val });
                      }}
                      className="w-24 h-7 px-2 bg-[#111827] border border-[#1E293B] rounded text-white"
                    />
                  </label>
                </>
              )}
              {(selectedDrawing.type === 'LONG_POSITION' ||
                selectedDrawing.type === 'SHORT_POSITION') && (
                <>
                  <label className="flex items-center gap-1 text-[#CBD5E1]">
                    Entry
                    <input
                      type="number"
                      step="0.05"
                      value={selectedDrawing.entryPrice}
                      disabled={Boolean(selectedDrawing.locked)}
                      onChange={(e) => {
                        const val = Number(e.target.value);
                        if (Number.isFinite(val) && val > 0) {
                          updateSelectedDrawing({ entryPrice: val });
                        }
                      }}
                      className="w-24 h-7 px-2 bg-[#111827] border border-[#1E293B] rounded text-white"
                    />
                  </label>
                  <label className="flex items-center gap-1 text-[#22C55E]">
                    TP
                    <input
                      type="number"
                      step="0.05"
                      value={selectedDrawing.targetPrice}
                      disabled={Boolean(selectedDrawing.locked)}
                      onChange={(e) => {
                        const val = Number(e.target.value);
                        if (Number.isFinite(val) && val > 0) {
                          updateSelectedDrawing({ targetPrice: val });
                        }
                      }}
                      className="w-24 h-7 px-2 bg-[#111827] border border-[#1E293B] rounded text-white"
                    />
                  </label>
                  <label className="flex items-center gap-1 text-[#EF4444]">
                    SL
                    <input
                      type="number"
                      step="0.05"
                      value={selectedDrawing.stopPrice}
                      disabled={Boolean(selectedDrawing.locked)}
                      onChange={(e) => {
                        const val = Number(e.target.value);
                        if (Number.isFinite(val) && val > 0) {
                          updateSelectedDrawing({ stopPrice: val });
                        }
                      }}
                      className="w-24 h-7 px-2 bg-[#111827] border border-[#1E293B] rounded text-white"
                    />
                  </label>
                </>
              )}
              {selectedDrawing.type === 'TEXT' && (
                <label className="flex items-center gap-1 text-[#CBD5E1]">
                  Text
                  <input
                    type="text"
                    value={selectedDrawing.text}
                    disabled={Boolean(selectedDrawing.locked)}
                    onChange={(e) => updateSelectedDrawing({ text: e.target.value.slice(0, 80) })}
                    className="w-44 h-7 px-2 bg-[#111827] border border-[#1E293B] rounded text-white font-sans"
                  />
                </label>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {DRAW_COLORS.map((col) => (
                <button
                  key={col}
                  type="button"
                  aria-label={`Set drawing color ${col}`}
                  onClick={() => updateSelectedDrawing({ color: col })}
                  className={`w-4 h-4 rounded-full border ${
                    selectedDrawing.color === col ? 'border-white scale-110' : 'border-[#334155]'
                  }`}
                  style={{ backgroundColor: col }}
                />
              ))}
              <button
                type="button"
                onClick={() =>
                  updateSelectedDrawing({
                    lineStyle: selectedDrawing.lineStyle === 'dashed' ? 'solid' : 'dashed',
                  })
                }
                className="h-7 px-2 text-[11px] bg-[#111827] border border-[#1E293B] rounded text-[#CBD5E1] hover:text-white"
              >
                {selectedDrawing.lineStyle === 'dashed' ? 'Dashed' : 'Solid'}
              </button>
              <button
                type="button"
                onClick={() =>
                  updateSelectedDrawing({
                    lineWidth:
                      (selectedDrawing.lineWidth ?? 1.8) >= 3
                        ? 1.2
                        : (selectedDrawing.lineWidth ?? 1.8) >= 2
                          ? 3
                          : 2.2,
                  })
                }
                className="h-7 px-2 text-[11px] bg-[#111827] border border-[#1E293B] rounded text-[#CBD5E1] hover:text-white font-mono"
              >
                W:{(selectedDrawing.lineWidth ?? 1.8).toFixed(0)}px
              </button>
              <button
                type="button"
                aria-label={selectedDrawing.locked ? 'Unlock drawing' : 'Lock drawing'}
                onClick={() => updateSelectedDrawing({ locked: !selectedDrawing.locked })}
                className="h-7 px-2 text-[11px] bg-[#111827] border border-[#1E293B] rounded text-[#CBD5E1] hover:text-white inline-flex items-center gap-1"
              >
                {selectedDrawing.locked ? (
                  <>
                    <Lock className="w-3 h-3 text-[#F59E0B]" />
                    <span>Locked</span>
                  </>
                ) : (
                  <>
                    <Unlock className="w-3 h-3" />
                    <span>Lock</span>
                  </>
                )}
              </button>
              <button
                type="button"
                onClick={() => {
                  persistDrawings(drawings.filter((d) => d.id !== selectedDrawing.id));
                  setSelectedDrawingId(null);
                }}
                className="h-7 px-2 text-[11px] bg-[#7F1D1D]/40 border border-[#DC2626]/50 text-[#FCA5A5] hover:text-white rounded inline-flex items-center gap-1"
              >
                <Trash2 className="w-3 h-3" />
                <span>Delete</span>
              </button>
            </div>
          </div>
        )}

        {/* Inline Text Note Composer */}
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
              placeholder="Breakout level, Demand OB, Entry note..."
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

        {/* Active tool prompt + Color picker when drawing */}
        {drawTool !== 'CURSOR' && (
          <div className="flex flex-wrap items-center justify-between gap-2 py-1.5 px-2.5 my-1 bg-[#0B111A] border border-[#1E293B] rounded text-[11px]">
            <span className="text-[#38BDF8]">
              {drawTool === 'TRENDLINE' || drawTool === 'RECTANGLE' || drawTool === 'FIB'
                ? draftStart
                  ? `Click 2nd point on chart to place ${drawTool}`
                  : `Click start point on chart (${drawTool})`
                : drawTool === 'HLINE'
                  ? 'Click chart price level to place Horizontal Line'
                  : drawTool === 'VLINE'
                    ? 'Click chart bar to place Vertical Line'
                    : drawTool === 'LONG_POSITION' || drawTool === 'SHORT_POSITION'
                      ? `Click entry candle to place draggable ${
                          drawTool === 'LONG_POSITION' ? 'Long' : 'Short'
                        } R:R box`
                      : drawTool === 'FREEHAND'
                        ? 'Click and drag to sketch on chart'
                        : 'Click chart to pin text annotation'}
            </span>
            <div className="flex items-center gap-1.5">
              {DRAW_COLORS.map((col) => (
                <button
                  key={col}
                  type="button"
                  aria-label={`Select tool color ${col}`}
                  onClick={() => setDrawColor(col)}
                  className={`w-3.5 h-3.5 rounded-full border ${
                    drawColor === col ? 'border-white scale-110' : 'border-[#334155]'
                  }`}
                  style={{ backgroundColor: col }}
                />
              ))}
              <button
                type="button"
                onClick={() => {
                  setDrawTool('CURSOR');
                  setDraftStart(null);
                  setDraftCursor(null);
                }}
                className="ml-1 px-2 py-0.5 text-[#CBD5E1] hover:text-white border border-[#1E293B] rounded"
              >
                Done
              </button>
            </div>
          </div>
        )}

        {/* Main Drawing Toolbar + SVG Canvas */}
        <div className="flex flex-col lg:flex-row gap-2.5 mt-2 flex-1 min-h-0">
          <ChartDrawingSidebar
            activeTool={drawTool}
            magnetEnabled={magnetEnabled}
            drawingsCount={drawings.length}
            onSelectTool={(t) => {
              setDrawTool(t);
              setDraftStart(null);
              setDraftCursor(null);
              setPendingTextAnchor(null);
            }}
            onToggleMagnet={() => setMagnetEnabled((m) => !m)}
            onUndo={() => persistDrawings(drawings.slice(0, -1))}
            onClearAll={() => {
              persistDrawings([]);
              setSelectedDrawingId(null);
            }}
          />

          <div
            ref={svgContainerRef}
            className="flex-1 min-w-0 bg-[#0B111A]/80 border border-[#1E293B] rounded-md overflow-hidden flex items-center justify-center"
          >
            <svg
              data-testid="technical-chart-svg"
              viewBox={`0 0 ${width} ${totalHeight}`}
              className={`w-full select-none block ${
                isFullscreen ? 'max-h-[calc(100vh-230px)] h-full' : 'h-auto'
              } ${
                drawTool === 'CURSOR' ? 'cursor-crosshair' : 'cursor-cell'
              }`}
              onDoubleClick={(e) => {
                const rect = e.currentTarget.getBoundingClientRect();
                const relX = ((e.clientX - rect.left) / rect.width) * width;
                if (relX >= width - padRight) {
                  setViewport((prev) => ({ ...prev, yScaleFactor: 1, yPanOffsetPct: 0 }));
                }
              }}
              onMouseLeave={() => {
                setHoverIdx(null);
                setHoverSvgY(null);
                setDraftCursor(null);
                panDragRef.current = null;
                yAxisDragRef.current = null;
                handleDragRef.current = null;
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

                // Y-axis vertical drag resize
                if (relX >= width - padRight && relY <= priceHeight) {
                  yAxisDragRef.current = {
                    active: true,
                    startClientY: e.clientY,
                    startYScaleFactor: clampedViewport.yScaleFactor,
                  };
                  return;
                }

                if (relY > priceHeight) return;
                const idx = Math.max(
                  0,
                  Math.min(candles.length - 1, Math.floor((relX - padLeft) / stepX))
                );
                const bar = candles[idx];
                if (!bar) return;
                const price = resolveSnappedPrice(bar, priceFromY(relY));

                if (drawTool === 'CURSOR') {
                  setSelectedDrawingId(null);
                  panDragRef.current = {
                    active: true,
                    startClientX: e.clientX,
                    startRightOffset: clampedViewport.rightOffsetBars,
                  };
                  return;
                }

                if (drawTool === 'HLINE') {
                  persistDrawings([
                    ...drawings,
                    { id: `DRW-${Date.now()}`, type: 'HLINE', yPrice: price, color: drawColor },
                  ]);
                  setDrawTool('CURSOR');
                } else if (drawTool === 'VLINE') {
                  persistDrawings([
                    ...drawings,
                    { id: `DRW-${Date.now()}`, type: 'VLINE', xTime: bar.time, color: drawColor },
                  ]);
                  setDrawTool('CURSOR');
                } else if (
                  drawTool === 'TRENDLINE' ||
                  drawTool === 'RECTANGLE' ||
                  drawTool === 'FIB'
                ) {
                  if (!draftStart) {
                    setDraftStart({ time: bar.time, price });
                    setDraftCursor({ time: bar.time, price });
                  } else {
                    const id = `DRW-${Date.now()}`;
                    const nextDrawing: ChartDrawing = {
                      id,
                      type: drawTool,
                      x1Time: draftStart.time,
                      y1Price: draftStart.price,
                      x2Time: bar.time,
                      y2Price: price,
                      color: drawColor,
                    };
                    persistDrawings([...drawings, nextDrawing]);
                    setSelectedDrawingId(id);
                    setDraftStart(null);
                    setDraftCursor(null);
                    setDrawTool('CURSOR');
                  }
                } else if (drawTool === 'LONG_POSITION' || drawTool === 'SHORT_POSITION') {
                  const id = `DRW-${Date.now()}`;
                  const atrMove = Math.max(price * 0.015, signal.atr14 * 1.4);
                  const stopPrice =
                    drawTool === 'LONG_POSITION'
                      ? Number((price - atrMove).toFixed(2))
                      : Number((price + atrMove).toFixed(2));
                  const targetPrice =
                    drawTool === 'LONG_POSITION'
                      ? Number((price + atrMove * 2).toFixed(2))
                      : Number((price - atrMove * 2).toFixed(2));
                  const endBar = candles[Math.min(candles.length - 1, idx + 8)] ?? bar;
                  persistDrawings([
                    ...drawings,
                    {
                      id,
                      type: drawTool,
                      x1Time: bar.time,
                      x2Time: endBar.time,
                      entryPrice: price,
                      stopPrice,
                      targetPrice,
                      color: drawTool === 'LONG_POSITION' ? '#089981' : '#F23645',
                    },
                  ]);
                  setSelectedDrawingId(id);
                  setDrawTool('CURSOR');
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
                setHoverSvgY(relY <= priceHeight ? relY : null);

                // Y-axis drag scaling
                if (yAxisDragRef.current?.active) {
                  const dy = e.clientY - yAxisDragRef.current.startClientY;
                  const factor = Math.max(
                    0.35,
                    Math.min(3.5, yAxisDragRef.current.startYScaleFactor * (1 + dy * 0.004))
                  );
                  setViewport((prev) => clampViewport({ ...prev, yScaleFactor: factor }, totalBars));
                  return;
                }

                const rawIdx = Math.floor((relX - padLeft) / stepX);
                const clampedIdx = Math.max(0, Math.min(candles.length - 1, rawIdx));
                if (rawIdx >= 0 && rawIdx < candles.length) {
                  setHoverIdx(rawIdx);
                }

                // Active drawing anchor handle drag
                if (handleDragRef.current && candles[clampedIdx]) {
                  const bar = candles[clampedIdx];
                  const snapped = resolveSnappedPrice(bar, priceFromY(relY));
                  const { drawingId, handle } = handleDragRef.current;
                  setDrawings((prev) =>
                    prev.map((d) =>
                      d.id === drawingId ? moveDrawingHandle(d, handle, bar.time, snapped) : d
                    )
                  );
                  return;
                }

                // Horizontal viewport pan drag
                if (panDragRef.current?.active) {
                  const pxPerBar = (rect.width * (candleAreaWidth / width)) / Math.max(1, candles.length);
                  const dxPx = e.clientX - panDragRef.current.startClientX;
                  const deltaBars = Math.round(dxPx / Math.max(2, pxPerBar));
                  const targetRight = panDragRef.current.startRightOffset + deltaBars;
                  setViewport((prev) =>
                    clampViewport({ ...prev, rightOffsetBars: targetRight }, totalBars)
                  );
                  return;
                }

                if (candles[clampedIdx] && relY <= priceHeight) {
                  const bar = candles[clampedIdx];
                  const pt = { time: bar.time, price: resolveSnappedPrice(bar, priceFromY(relY)) };
                  if (
                    (drawTool === 'TRENDLINE' ||
                      drawTool === 'RECTANGLE' ||
                      drawTool === 'FIB') &&
                    draftStart
                  ) {
                    setDraftCursor(pt);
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
              }}
              onMouseUp={() => {
                panDragRef.current = null;
                yAxisDragRef.current = null;
                if (handleDragRef.current) {
                  handleDragRef.current = null;
                  persistDrawings(drawings);
                }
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
              {/* Horizontal Price Grid Lines & Right Y-Axis Ticks */}
              {priceTicks.map((tick, i) => {
                const y = yPrice(tick);
                const disp = toDisplayVal(tick);
                return (
                  <g key={i}>
                    <line
                      x1={padLeft}
                      y1={y}
                      x2={width - padRight}
                      y2={y}
                      stroke="#1E293B"
                      strokeOpacity={0.75}
                      strokeWidth="1"
                    />
                    <text
                      x={width - padRight + 8}
                      y={y + 3.5}
                      fill="#94A3B8"
                      fontSize="10"
                      fontFamily="IBM Plex Mono, monospace"
                    >
                      {clampedViewport.scaleMode === 'PCT'
                        ? `${disp >= 0 ? '+' : ''}${disp.toFixed(1)}%`
                        : tick.toFixed(tick >= 1000 ? 0 : 1)}
                    </text>
                  </g>
                );
              })}

              {/* Y-Axis Separator & Drag Hint Region */}
              <line
                x1={width - padRight}
                y1={0}
                x2={width - padRight}
                y2={totalHeight - 16}
                stroke="#1E293B"
                strokeWidth="1"
              />

              {/* Volume Bars Histogram (Bottom 16% of Price Pane) */}
              {indicatorConfig.volume.enabled &&
                candles.map((c, idx) => {
                  const cx = xAt(idx);
                  const hRatio = Math.min(1, c.volume / maxVisibleVol);
                  const barH = Math.max(1.5, hRatio * (priceHeight * 0.16));
                  const isUp = c.close >= c.open;
                  return (
                    <rect
                      key={`vol-${c.time}-${idx}`}
                      x={cx - candleW / 2}
                      y={priceHeight - barH - 2}
                      width={candleW}
                      height={barH}
                      fill={isUp ? '#089981' : '#F23645'}
                      fillOpacity={0.28}
                    />
                  );
                })}

              {/* Traditional Yearly Pivots */}
              {indicatorConfig.yearlyPivots.enabled &&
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
                        strokeOpacity={0.72}
                        strokeWidth="1.1"
                      />
                      <text
                        x={padLeft + 4}
                        y={y - 3}
                        fill="#FF9800"
                        fontSize="9"
                        fontWeight="600"
                        fontFamily="IBM Plex Mono, monospace"
                      >
                        {lvl.label} {lvl.price.toFixed(lvl.price >= 1000 ? 0 : 1)}
                      </text>
                    </g>
                  );
                })}

              {/* Royston1.0 Active Order Blocks */}
              {indicatorConfig.roystonFlow.enabled &&
                activeSeries.royston.activeOrderBlocks.map((ob) => {
                  const localStart = Math.max(0, ob.startIndex - startIdx);
                  if (ob.startIndex >= endIdx) return null;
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
                        width={Math.max(12, xEnd - x1)}
                        height={rectH}
                        fill={css}
                        fillOpacity={0.13}
                        stroke={css}
                        strokeOpacity={0.42}
                        strokeWidth="1"
                      />
                      {ob.rowWeights.map((w, rIdx) => (
                        <rect
                          key={`${ob.id}-r-${rIdx}`}
                          x={xEnd + 2}
                          y={rectY + rIdx * rowH}
                          width={Math.min(46, w * 2.2)}
                          height={Math.max(1.5, rowH - 0.6)}
                          fill={rIdx === ob.pocRowIndex ? '#FF9800' : css}
                          fillOpacity={rIdx === ob.pocRowIndex ? 0.85 : 0.5}
                        />
                      ))}
                    </g>
                  );
                })}

              {/* Royston BOS / CHoCH */}
              {indicatorConfig.roystonFlow.enabled &&
                activeSeries.royston.structureBreaks.map((sb, idx) => {
                  const sLocal = sb.startIndex - startIdx;
                  const eLocal = sb.endIndex - startIdx;
                  if (eLocal < 0 || sLocal >= candles.length) return null;
                  const x1 = xAt(Math.max(0, sLocal));
                  const x2 = xAt(Math.min(candles.length - 1, eLocal));
                  const y = yPrice(sb.level);
                  const css = sb.isBullish ? '#089981' : '#F23645';
                  return (
                    <g key={`sb-${idx}`}>
                      <line x1={x1} y1={y} x2={x2} y2={y} stroke={css} strokeOpacity={0.5} strokeWidth="1.8" />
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

              {/* Stop-Loss / Target 1 Risk-Reward Box */}
              {indicatorConfig.tradeBox.enabled && (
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
                          strokeWidth="1"
                        />
                        <rect
                          x={boxStartX}
                          y={Math.min(yEntry, yStop)}
                          width={boxW}
                          height={Math.max(3, Math.abs(yStop - yEntry))}
                          fill="rgba(242, 54, 69, 0.14)"
                          stroke="#F23645"
                          strokeWidth="1"
                        />
                      </>
                    );
                  })()}
                </g>
              )}

              {/* Visible Range Volume Profile */}
              {indicatorConfig.volumeProfile.enabled && (
                <g>
                  <line
                    x1={padLeft}
                    y1={yPrice(vp.poc)}
                    x2={width - padRight}
                    y2={yPrice(vp.poc)}
                    stroke="#38BDF8"
                    strokeOpacity={0.45}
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
                            ? 'rgba(56, 189, 248, 0.6)'
                            : bin.inValueArea
                              ? 'rgba(59, 130, 246, 0.24)'
                              : 'rgba(100, 116, 139, 0.15)'
                        }
                      />
                    );
                  })}
                </g>
              )}

              {/* Bollinger Bands */}
              {indicatorConfig.bollinger.enabled && (
                <g>
                  <polyline
                    fill="none"
                    stroke={indicatorConfig.bollinger.color}
                    strokeOpacity={0.85}
                    strokeWidth="1.2"
                    points={buildPolyline(viewData.bbUpper, yPrice)}
                  />
                  <polyline
                    fill="none"
                    stroke={indicatorConfig.bollinger.color}
                    strokeOpacity={0.55}
                    strokeDasharray="3 3"
                    strokeWidth="1"
                    points={buildPolyline(viewData.bbMiddle, yPrice)}
                  />
                  <polyline
                    fill="none"
                    stroke={indicatorConfig.bollinger.color}
                    strokeOpacity={0.85}
                    strokeWidth="1.2"
                    points={buildPolyline(viewData.bbLower, yPrice)}
                  />
                </g>
              )}

              {/* Overlay Moving Averages & VWAP */}
              {indicatorConfig.ema9.enabled && (
                <polyline
                  fill="none"
                  stroke={indicatorConfig.ema9.color}
                  strokeWidth="1.2"
                  points={buildPolyline(viewData.ema9, yPrice)}
                />
              )}
              {indicatorConfig.ema20.enabled && (
                <polyline
                  fill="none"
                  stroke={indicatorConfig.ema20.color}
                  strokeWidth="1.3"
                  points={buildPolyline(viewData.ema20, yPrice)}
                />
              )}
              {indicatorConfig.ema50.enabled && (
                <polyline
                  fill="none"
                  stroke={indicatorConfig.ema50.color}
                  strokeWidth="1.3"
                  points={buildPolyline(viewData.ema50, yPrice)}
                />
              )}
              {indicatorConfig.ema200.enabled && (
                <polyline
                  fill="none"
                  stroke={indicatorConfig.ema200.color}
                  strokeWidth="1.5"
                  points={buildPolyline(viewData.ema200, yPrice)}
                />
              )}
              {indicatorConfig.sma.enabled && (
                <polyline
                  fill="none"
                  stroke={indicatorConfig.sma.color}
                  strokeWidth="1.3"
                  points={buildPolyline(viewData.sma, yPrice)}
                />
              )}
              {indicatorConfig.vwap.enabled && (
                <polyline
                  fill="none"
                  stroke={indicatorConfig.vwap.color}
                  strokeWidth="1.4"
                  strokeDasharray="4 2"
                  points={buildPolyline(viewData.vwap, yPrice)}
                />
              )}

              {/* Supertrend Step Segments */}
              {indicatorConfig.supertrend.enabled &&
                viewData.supertrendLine.map((val, idx) => {
                  if (idx === 0 || val === null) return null;
                  const prevVal = viewData.supertrendLine[idx - 1];
                  const dir = viewData.supertrendDir[idx];
                  const prevDir = viewData.supertrendDir[idx - 1];
                  if (prevVal === null || dir === 0 || dir !== prevDir) return null;
                  const stroke = dir === 1 ? '#22C55E' : '#EF4444';
                  return (
                    <line
                      key={`st-${idx}`}
                      x1={xAt(idx - 1)}
                      y1={yPrice(prevVal)}
                      x2={xAt(idx)}
                      y2={yPrice(val)}
                      stroke={stroke}
                      strokeWidth="1.8"
                    />
                  );
                })}

              {/* Main Price Series (Candles / Hollow / Heikin Ashi / Line / Area) */}
              {clampedViewport.chartType === 'LINE' || clampedViewport.chartType === 'AREA' ? (
                <g>
                  {clampedViewport.chartType === 'AREA' && candles.length >= 2 && (
                    <polygon
                      fill="#38BDF8"
                      fillOpacity={0.14}
                      points={`${xAt(0)},${priceHeight - 10} ${candles
                        .map((c, idx) => `${xAt(idx).toFixed(1)},${yPrice(c.close).toFixed(1)}`)
                        .join(' ')} ${xAt(candles.length - 1)},${priceHeight - 10}`}
                    />
                  )}
                  <polyline
                    fill="none"
                    stroke="#38BDF8"
                    strokeWidth="2"
                    points={candles
                      .map((c, idx) => `${xAt(idx).toFixed(1)},${yPrice(c.close).toFixed(1)}`)
                      .join(' ')}
                  />
                </g>
              ) : (
                candles.map((c, idx) => {
                  const cx = xAt(idx);
                  const isUp = c.close >= c.open;
                  const color = isUp ? '#089981' : '#F23645';
                  const yH = yPrice(c.high);
                  const yL = yPrice(c.low);
                  const yO = yPrice(c.open);
                  const yC = yPrice(c.close);
                  const bodyTop = Math.min(yO, yC);
                  const bodyH = Math.max(1.5, Math.abs(yC - yO));
                  const isHollow = clampedViewport.chartType === 'HOLLOW' && isUp;

                  return (
                    <g key={`${c.time}-${idx}`}>
                      <line x1={cx} y1={yH} x2={cx} y2={yL} stroke={color} strokeWidth="1" />
                      <rect
                        x={cx - candleW / 2}
                        y={bodyTop}
                        width={candleW}
                        height={bodyH}
                        fill={isHollow ? '#0B111A' : color}
                        stroke={color}
                        strokeWidth={isHollow ? 1.2 : 0}
                      />
                    </g>
                  );
                })
              )}

              {/* Royston1.0 Dots */}
              {indicatorConfig.roystonFlow.enabled &&
                activeSeries.royston.allDots
                  .filter((dot) => dot.barIndex >= startIdx && dot.barIndex < endIdx)
                  .map((dot, idx) => {
                    const cx = xAt(dot.barIndex - startIdx);
                    const cy = yPrice(dot.price);
                    const isGreen = dot.type === 'GREEN_DOT';
                    const fill = isGreen ? '#089981' : '#F23645';
                    const radius = Math.max(6, Math.min(16, 5 + dot.volScale * 10));
                    return (
                      <circle
                        key={`dot-${idx}`}
                        cx={cx}
                        cy={cy}
                        r={radius}
                        fill={fill}
                        fillOpacity={0.58}
                        stroke={fill}
                        strokeWidth="1.3"
                      />
                    );
                  })}

              {/* Live Price Horizontal Dotted Line & Y-Axis Badge */}
              {Number.isFinite(currentLtp) && (
                <g>
                  <line
                    x1={padLeft}
                    y1={yPrice(currentLtp)}
                    x2={width - padRight}
                    y2={yPrice(currentLtp)}
                    stroke={latestBarUp ? '#089981' : '#F23645'}
                    strokeDasharray="3 3"
                    strokeWidth="1"
                  />
                  <rect
                    x={width - padRight + 2}
                    y={yPrice(currentLtp) - 9}
                    width={72}
                    height={17}
                    rx={2}
                    fill={latestBarUp ? '#089981' : '#F23645'}
                  />
                  <text
                    x={width - padRight + 7}
                    y={yPrice(currentLtp) + 3}
                    fill="#FFFFFF"
                    fontSize="9.5"
                    fontWeight="700"
                    fontFamily="IBM Plex Mono, monospace"
                  >
                    {currentLtp.toFixed(currentLtp >= 1000 ? 1 : 2)}
                  </text>
                </g>
              )}

              {/* User Interactive Editable Drawings Layer */}
              <g data-testid="chart-drawings-layer">
                {drawings.map((d) => {
                  const isSelected = selectedDrawingId === d.id;
                  const dash = d.lineStyle === 'dashed' ? '5 4' : undefined;
                  const sw = d.lineWidth ?? (isSelected ? 2.4 : 1.7);
                  const onSelect = (ev: React.MouseEvent) => {
                    if (drawTool === 'CURSOR') {
                      ev.stopPropagation();
                      setSelectedDrawingId(d.id);
                    }
                  };
                  const renderHandle = (hx: number, hy: number, handle: DrawingHandleKey) => {
                    if (!isSelected || d.locked) return null;
                    return (
                      <circle
                        cx={hx}
                        cy={hy}
                        r={5}
                        fill="#0B111A"
                        stroke="#FFFFFF"
                        strokeWidth="2"
                        className="cursor-grab active:cursor-grabbing"
                        onMouseDown={(ev) => {
                          ev.stopPropagation();
                          handleDragRef.current = { drawingId: d.id, handle };
                        }}
                      />
                    );
                  };

                  if (d.type === 'HLINE') {
                    const y = yPrice(d.yPrice);
                    return (
                      <g key={d.id} onMouseDown={onSelect} className="cursor-pointer">
                        <line
                          x1={padLeft}
                          y1={y}
                          x2={width - padRight}
                          y2={y}
                          stroke={d.color}
                          strokeWidth={sw}
                          strokeDasharray={dash ?? '6 3'}
                        />
                        <rect x={width - padRight + 2} y={y - 8} width={62} height={15} rx={2} fill={d.color} />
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
                        {renderHandle(padLeft + candleAreaWidth * 0.5, y, 'price')}
                      </g>
                    );
                  }

                  if (d.type === 'VLINE') {
                    const vx = xForTime(d.xTime);
                    if (vx === null) return null;
                    return (
                      <g key={d.id} onMouseDown={onSelect} className="cursor-pointer">
                        <line
                          x1={vx}
                          y1={6}
                          x2={vx}
                          y2={priceHeight}
                          stroke={d.color}
                          strokeWidth={sw}
                          strokeDasharray={dash ?? '4 3'}
                        />
                        {renderHandle(vx, priceHeight / 2, 'anchor')}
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
                      <g key={d.id} onMouseDown={onSelect} className="cursor-pointer">
                        <line x1={x1} y1={y1} x2={x2} y2={y2} stroke={d.color} strokeWidth={sw} strokeDasharray={dash} />
                        {renderHandle(x1, y1, 'p1')}
                        {renderHandle(x2, y2, 'p2')}
                      </g>
                    );
                  }

                  if (d.type === 'RECTANGLE') {
                    const x1 = xForTime(d.x1Time);
                    const x2 = xForTime(d.x2Time);
                    if (x1 === null || x2 === null) return null;
                    const y1 = yPrice(d.y1Price);
                    const y2 = yPrice(d.y2Price);
                    return (
                      <g key={d.id} onMouseDown={onSelect} className="cursor-pointer">
                        <rect
                          x={Math.min(x1, x2)}
                          y={Math.min(y1, y2)}
                          width={Math.max(4, Math.abs(x2 - x1))}
                          height={Math.max(4, Math.abs(y2 - y1))}
                          fill={d.color}
                          fillOpacity={0.14}
                          stroke={d.color}
                          strokeWidth={sw}
                          strokeDasharray={dash}
                        />
                        {renderHandle(x1, y1, 'p1')}
                        {renderHandle(x2, y2, 'p2')}
                      </g>
                    );
                  }

                  if (d.type === 'FIB') {
                    const x1 = xForTime(d.x1Time);
                    const x2 = xForTime(d.x2Time);
                    if (x1 === null || x2 === null) return null;
                    const leftX = Math.min(x1, x2);
                    const rightX = Math.max(x1, x2, leftX + 60);
                    const levels = computeFibLevels(d.y1Price, d.y2Price);
                    return (
                      <g key={d.id} onMouseDown={onSelect} className="cursor-pointer">
                        {levels.map((lvl) => {
                          const ly = yPrice(lvl.price);
                          return (
                            <g key={lvl.label}>
                              <line
                                x1={leftX}
                                y1={ly}
                                x2={rightX}
                                y2={ly}
                                stroke={lvl.color}
                                strokeWidth={isSelected ? 1.6 : 1.1}
                                strokeDasharray="3 2"
                              />
                              <text
                                x={leftX + 3}
                                y={ly - 2.5}
                                fill={lvl.color}
                                fontSize="8.5"
                                fontFamily="IBM Plex Mono, monospace"
                              >
                                {lvl.label} ({lvl.price.toFixed(1)})
                              </text>
                            </g>
                          );
                        })}
                        {renderHandle(x1, yPrice(d.y1Price), 'p1')}
                        {renderHandle(x2, yPrice(d.y2Price), 'p2')}
                      </g>
                    );
                  }

                  if (d.type === 'LONG_POSITION' || d.type === 'SHORT_POSITION') {
                    const x1 = xForTime(d.x1Time);
                    const x2 = xForTime(d.x2Time);
                    if (x1 === null || x2 === null) return null;
                    const leftX = Math.min(x1, x2);
                    const boxW = Math.max(48, Math.abs(x2 - x1));
                    const yE = yPrice(d.entryPrice);
                    const yT = yPrice(d.targetPrice);
                    const yS = yPrice(d.stopPrice);
                    const stats = computePositionStats(d);
                    return (
                      <g key={d.id} onMouseDown={onSelect} className="cursor-pointer">
                        <rect
                          x={leftX}
                          y={Math.min(yE, yT)}
                          width={boxW}
                          height={Math.max(4, Math.abs(yT - yE))}
                          fill="#089981"
                          fillOpacity={0.22}
                          stroke="#089981"
                          strokeWidth="1"
                        />
                        <rect
                          x={leftX}
                          y={Math.min(yE, yS)}
                          width={boxW}
                          height={Math.max(4, Math.abs(yS - yE))}
                          fill="#F23645"
                          fillOpacity={0.22}
                          stroke="#F23645"
                          strokeWidth="1"
                        />
                        <text
                          x={leftX + 4}
                          y={yE - 4}
                          fill="#FFFFFF"
                          fontSize="8.5"
                          fontWeight="600"
                          fontFamily="IBM Plex Mono, monospace"
                        >
                          R:R {stats.rrRatio} · TP {d.targetPrice.toFixed(1)}
                        </text>
                        {renderHandle(leftX, yE, 'entry')}
                        {renderHandle(leftX + boxW, yT, 'target')}
                        {renderHandle(leftX + boxW, yS, 'stop')}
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
                        onMouseDown={onSelect}
                        fill="none"
                        stroke={d.color}
                        strokeWidth={sw}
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
                      <g key={d.id} onMouseDown={onSelect} className="cursor-pointer">
                        <rect
                          x={tx + 6}
                          y={ty - 14}
                          width={boxW}
                          height={18}
                          rx={3}
                          fill="#0F172A"
                          fillOpacity={0.94}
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
                        {renderHandle(tx, ty, 'anchor')}
                      </g>
                    );
                  }
                  return null;
                })}

                {/* Rubber-band preview for 2-point tools */}
                {draftStart && draftCursor && (() => {
                  const x1 = xForTime(draftStart.time);
                  const x2 = xForTime(draftCursor.time);
                  if (x1 === null || x2 === null) return null;
                  const y1 = yPrice(draftStart.price);
                  const y2 = yPrice(draftCursor.price);
                  if (drawTool === 'RECTANGLE') {
                    return (
                      <rect
                        x={Math.min(x1, x2)}
                        y={Math.min(y1, y2)}
                        width={Math.max(4, Math.abs(x2 - x1))}
                        height={Math.max(4, Math.abs(y2 - y1))}
                        fill={drawColor}
                        fillOpacity={0.14}
                        stroke={drawColor}
                        strokeDasharray="4 3"
                      />
                    );
                  }
                  return (
                    <line
                      x1={x1}
                      y1={y1}
                      x2={x2}
                      y2={y2}
                      stroke={drawColor}
                      strokeWidth="1.6"
                      strokeDasharray="4 3"
                    />
                  );
                })()}

                {/* Freehand stroke live preview */}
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

              {/* RSI Sub-Pane */}
              {showRsiPane && (
                <g>
                  <line x1={padLeft} y1={rsiTop - 8} x2={width - padRight} y2={rsiTop - 8} stroke="#1E293B" />
                  <text x={padLeft + 2} y={rsiTop + 8} fill="#94A3B8" fontSize="9.5" fontFamily="IBM Plex Mono, monospace">
                    RSI({indicatorConfig.rsi.period}) {activeRsi?.toFixed(1)}
                  </text>
                  {[indicatorConfig.rsi.overbought, 50, indicatorConfig.rsi.oversold].map((lvl) => {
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
                        />
                        <text x={width - padRight + 8} y={y + 3} fill="#64748B" fontSize="9" fontFamily="IBM Plex Mono, monospace">
                          {lvl}
                        </text>
                      </g>
                    );
                  })}
                  <polyline fill="none" stroke="#E2E8F0" strokeWidth="1.4" points={buildPolyline(viewData.rsi, yRsi)} />
                  {activeSeries.divergences.map((div, dIdx) => {
                    const sLocal = div.startIndex - startIdx;
                    const eLocal = div.endIndex - startIdx;
                    if (sLocal < 0 || eLocal < 0 || eLocal >= candles.length) return null;
                    const isBull = div.type === 'REGULAR_BULLISH' || div.type === 'HIDDEN_BULLISH';
                    const stroke = isBull ? '#089981' : '#F23645';
                    return (
                      <line
                        key={`div-${dIdx}`}
                        x1={xAt(sLocal)}
                        y1={yRsi(div.startRsi)}
                        x2={xAt(eLocal)}
                        y2={yRsi(div.endRsi)}
                        stroke={stroke}
                        strokeWidth="1.8"
                      />
                    );
                  })}
                </g>
              )}

              {/* MACD Sub-Pane */}
              {showMacdPane && (
                <g>
                  <line x1={padLeft} y1={macdTop - 8} x2={width - padRight} y2={macdTop - 8} stroke="#1E293B" />
                  <text x={padLeft + 2} y={macdTop + 8} fill="#94A3B8" fontSize="9.5" fontFamily="IBM Plex Mono, monospace">
                    MACD({indicatorConfig.macd.fast},{indicatorConfig.macd.slow},{indicatorConfig.macd.signal})
                  </text>
                  <line x1={padLeft} y1={yMacd(0)} x2={width - padRight} y2={yMacd(0)} stroke="#1E293B" strokeDasharray="3 3" />
                  {viewData.macdHist.map((h, idx) => {
                    if (h === null) return null;
                    const yZero = yMacd(0);
                    const yH = yMacd(h);
                    return (
                      <rect
                        key={`mh-${idx}`}
                        x={xAt(idx) - candleW / 2}
                        y={Math.min(yZero, yH)}
                        width={candleW}
                        height={Math.max(1, Math.abs(yH - yZero))}
                        fill={h >= 0 ? '#089981' : '#F23645'}
                        fillOpacity={0.65}
                      />
                    );
                  })}
                  <polyline fill="none" stroke="#38BDF8" strokeWidth="1.3" points={buildPolyline(viewData.macdLine, yMacd)} />
                  <polyline fill="none" stroke="#F59E0B" strokeWidth="1.2" points={buildPolyline(viewData.macdSignal, yMacd)} />
                </g>
              )}

              {/* Interactive Crosshair X & Y + Price Pill */}
              {hoverIdx !== null && hoverIdx < candles.length && (
                <g pointerEvents="none">
                  <line
                    x1={xAt(hoverIdx)}
                    y1={6}
                    x2={xAt(hoverIdx)}
                    y2={totalHeight - 18}
                    stroke="#64748B"
                    strokeDasharray="3 3"
                    strokeWidth="1"
                  />
                  {hoverSvgY !== null && hoverSvgY <= priceHeight && (
                    <>
                      <line
                        x1={padLeft}
                        y1={hoverSvgY}
                        x2={width - padRight}
                        y2={hoverSvgY}
                        stroke="#64748B"
                        strokeDasharray="3 3"
                        strokeWidth="1"
                      />
                      <rect
                        x={width - padRight + 2}
                        y={hoverSvgY - 8}
                        width={72}
                        height={16}
                        rx={2}
                        fill="#334155"
                      />
                      <text
                        x={width - padRight + 6}
                        y={hoverSvgY + 3.5}
                        fill="#FFFFFF"
                        fontSize="9.5"
                        fontFamily="IBM Plex Mono, monospace"
                      >
                        {priceFromY(hoverSvgY).toFixed(1)}
                      </text>
                    </>
                  )}
                </g>
              )}

              {/* Bottom X-Axis Dates */}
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

        {/* Bottom TradingView Timeline Scrubber + Range Presets + Scale Modes */}
        <div className="mt-2.5 pt-2.5 border-t border-[#1E293B] flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex flex-wrap items-center gap-1">
            {[
              { label: '1D', bars: 24 },
              { label: '5D', bars: 45 },
              { label: '1M', bars: 66 },
              { label: '3M', bars: 90 },
              { label: '6M', bars: 130 },
              { label: 'ALL', bars: totalBars },
            ].map((rng) => (
              <button
                key={rng.label}
                type="button"
                onClick={() => applyRangePreset(rng.bars)}
                className={`px-2 py-1 text-[11px] font-mono rounded transition-colors ${
                  clampedViewport.visibleCount === Math.min(totalBars, rng.bars) &&
                  clampedViewport.rightOffsetBars === 0
                    ? 'bg-[#1E293B] text-[#38BDF8]'
                    : 'text-[#94A3B8] hover:text-white'
                }`}
              >
                {rng.label}
              </button>
            ))}
          </div>

          {maxRightOffset > 0 && (
            <div className="flex items-center gap-2 flex-1 min-w-[160px] max-w-xs">
              <label htmlFor="chart-history-scrubber" className="text-[10px] font-mono text-[#64748B] whitespace-nowrap">
                Scroll
              </label>
              <input
                id="chart-history-scrubber"
                type="range"
                min={0}
                max={maxRightOffset}
                value={maxRightOffset - clampedViewport.rightOffsetBars}
                onChange={(e) => {
                  const posFromOldest = Number(e.target.value);
                  setViewport((prev) =>
                    clampViewport(
                      { ...prev, rightOffsetBars: Math.max(0, maxRightOffset - posFromOldest) },
                      totalBars
                    )
                  );
                }}
                className="w-full accent-[#38BDF8] cursor-pointer"
              />
            </div>
          )}

          <div className="flex items-center gap-1 font-mono">
            {(['AUTO', 'PCT', 'LOG'] as ChartScaleMode[]).map((mode) => (
              <button
                key={mode}
                type="button"
                onClick={() => setViewport((prev) => ({ ...prev, scaleMode: mode }))}
                className={`px-2 py-1 text-[11px] rounded border transition-colors ${
                  clampedViewport.scaleMode === mode
                    ? 'bg-[#1E293B] border-[#38BDF8]/60 text-[#38BDF8]'
                    : 'bg-[#0B111A] border-[#1E293B] text-[#94A3B8] hover:text-white'
                }`}
              >
                {mode === 'PCT' ? '%' : mode === 'LOG' ? 'Log' : 'Auto'}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Right 4 cols: Verdict + 5-Pillar + SL/Targets + News + Option Strike (hidden in fullscreen) */}
      {!isFullscreen && (
        <div className="xl:col-span-4 bg-[#111827] border border-[#1E293B] rounded-lg p-5 flex flex-col justify-between gap-4">
          <div className="space-y-3.5">
            <div className="flex items-start justify-between gap-3 pb-3 border-b border-[#1E293B]">
              <div className="min-w-0">
                <p className="text-xs text-[#94A3B8]">
                  Swing Verdict · Rank{' '}
                  <span className="text-white font-mono font-semibold">#{signal.rank}</span> (
                  <span className="text-[#38BDF8] font-mono">{signal.rankScore}/100</span>)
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

            {/* 5-Pillar Breakdown */}
            <div className="pb-3 border-b border-[#1E293B] space-y-2 text-xs">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-[#CBD5E1]">1D Royston Dot</span>
                {greenDot && greenDot.barsAgo <= 5 && (!redDot || greenDot.barsAgo <= redDot.barsAgo) ? (
                  <span className="font-mono font-semibold text-[#089981]">
                    GREEN {greenDot.barsAgo === 0 ? 'TODAY' : `${greenDot.barsAgo}D`} ·{' '}
                    {greenDot.accuracyGrade}
                  </span>
                ) : redDot && redDot.barsAgo <= 5 ? (
                  <span className="font-mono font-semibold text-[#F23645]">
                    RED {redDot.barsAgo === 0 ? 'TODAY' : `${redDot.barsAgo}D`} ·{' '}
                    {redDot.accuracyGrade}
                  </span>
                ) : (
                  <span className="font-mono text-[#64748B]">No 5D 1D dot</span>
                )}
              </div>

              <div className="flex items-center justify-between">
                <span className="font-semibold text-[#CBD5E1]">1D RSI Divergence</span>
                {signal.dailyDivBias === 'POSITIVE' ? (
                  <span className="font-mono font-semibold text-[#089981]">POSITIVE → LONG BIAS</span>
                ) : signal.dailyDivBias === 'NEGATIVE' ? (
                  <span className="font-mono font-semibold text-[#F23645]">NEGATIVE → SHORT BIAS</span>
                ) : (
                  <span className="font-mono text-[#94A3B8]">
                    None (1D RSI {signal.rsi14.toFixed(1)})
                  </span>
                )}
              </div>

              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-[#CBD5E1] whitespace-nowrap shrink-0">
                  1D EMA Touch
                </span>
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

            {/* Entry / SL / Targets */}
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

            {/* Live News Sentiment */}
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
                <p className="text-[11px] text-[#94A3B8]">
                  Fetching fresh Nifty &amp; {signal.symbol} news...
                </p>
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
                          {[
                            ...newsData.stock.headlines.slice(0, 3),
                            ...newsData.nifty.headlines.slice(0, 2),
                          ].map((item, idx) => (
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
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })()
              ) : (
                <p className="text-[11px] text-[#64748B]">News feed temporarily unavailable.</p>
              )}
            </div>

            {/* Execution Instrument Card */}
            {tradeMode === 'OPTION' ? (
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-semibold text-[#CBD5E1]">Auto-Picked Option Strike</h3>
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
      )}

      {/* Searchable TradingView-style Indicators Dialog */}
      <ChartIndicatorsModal
        open={indicatorsModalOpen}
        config={indicatorConfig}
        onChange={updateIndicators}
        onClose={() => setIndicatorsModalOpen(false)}
      />
    </section>
  );
};
