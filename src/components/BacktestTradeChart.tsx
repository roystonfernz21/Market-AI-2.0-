import React, { useMemo, useState } from 'react';
import {
  calculateEMA,
  calculateRSI,
  calculateVolumeProfile,
  detectRsiDivergences,
} from '../engine/indicators';
import { runRoystonOrderFlow } from '../engine/roystonOrderFlow';
import {
  BacktestTrade,
  OhlcBar,
  OptionExecutionMode,
  RotationQuadrant,
  TimeframeKey,
  TradeMode,
} from '../engine/types';

interface BacktestTradeChartProps {
  symbol: string;
  candles: OhlcBar[];
  trades: BacktestTrade[];
  selectedTradeId: string | null;
  onSelectTrade: (id: string | null) => void;
  timeframe: TimeframeKey;
  onTimeframeChange: (tf: TimeframeKey) => void;
  loadingTimeframe: boolean;
  tradeMode: TradeMode;
  optionExecutionMode?: OptionExecutionMode;
  sectorQuadrant: RotationQuadrant;
}

const TIMEFRAMES: Array<{ key: TimeframeKey; label: string }> = [
  { key: '1W', label: '1W' },
  { key: '1D', label: '1D' },
  { key: '1H', label: '1H' },
  { key: '30M', label: '30m' },
  { key: '15M', label: '15m' },
];

export const BacktestTradeChart: React.FC<BacktestTradeChartProps> = ({
  symbol,
  candles,
  trades,
  selectedTradeId,
  onSelectTrade,
  timeframe,
  onTimeframeChange,
  loadingTimeframe,
  tradeMode,
  optionExecutionMode = 'BUY',
  sectorQuadrant,
}) => {
  const [showIndicators, setShowIndicators] = useState(true);
  const [showPivots, setShowPivots] = useState(true);
  const [showSlTargetBoxes, setShowSlTargetBoxes] = useState(true);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const selectedTrade = useMemo(
    () => trades.find((t) => t.id === selectedTradeId) ?? trades[trades.length - 1] ?? null,
    [trades, selectedTradeId]
  );

  // Full indicator computation on the active timeframe's candles
  const computed = useMemo(() => {
    const closes = candles.map((c) => c.close);
    const ema20 = calculateEMA(closes, 20);
    const ema50 = calculateEMA(closes, 50);
    const rsi = calculateRSI(candles, 14);
    const vp = calculateVolumeProfile(candles, 22);
    const divs = detectRsiDivergences(candles, rsi, 3);
    const royston = runRoystonOrderFlow(candles, rsi, ema50, sectorQuadrant, 3, 3, 200);
    return { ema20, ema50, rsi, vp, divs, royston };
  }, [candles, sectorQuadrant]);

  // Visible window: center around selected trade if it's older, otherwise latest 115 bars
  const visibleCount = Math.min(115, candles.length);
  const offset = useMemo(() => {
    if (candles.length <= visibleCount) return 0;
    if (selectedTrade && selectedTrade.entryIndex < candles.length - visibleCount + 6) {
      const targetStart = Math.max(0, selectedTrade.entryIndex - 28);
      return Math.min(candles.length - visibleCount, targetStart);
    }
    return Math.max(0, candles.length - visibleCount);
  }, [candles.length, visibleCount, selectedTrade]);

  const view = useMemo(() => {
    const slice = candles.slice(offset, offset + visibleCount);
    const ema20 = computed.ema20.slice(offset, offset + visibleCount);
    const ema50 = computed.ema50.slice(offset, offset + visibleCount);
    const rsi = computed.rsi.slice(offset, offset + visibleCount);

    const visibleTrades = trades.filter(
      (t) => t.exitIndex >= offset && t.entryIndex < offset + slice.length
    );

    let minP = Infinity;
    let maxP = -Infinity;
    for (const c of slice) {
      if (c.low < minP) minP = c.low;
      if (c.high > maxP) maxP = c.high;
    }

    if (showSlTargetBoxes) {
      for (const t of visibleTrades) {
        if (t.stopLoss < minP) minP = t.stopLoss;
        if (t.stopLoss > maxP) maxP = t.stopLoss;
        if (t.target < minP) minP = t.target;
        if (t.target > maxP) maxP = t.target;
      }
    }

    const pad = Math.max(1, (maxP - minP) * 0.08);
    minP -= pad;
    maxP += pad;

    return { slice, ema20, ema50, rsi, visibleTrades, minP, maxP };
  }, [candles, computed, offset, visibleCount, trades, showSlTargetBoxes]);

  const width = 960;
  const priceH = 340;
  const rsiTop = 362;
  const rsiH = 92;
  const totalH = 476;
  const padL = 14;
  const padR = 78;
  const plotW = width - padL - padR;

  const { slice, ema20, ema50, rsi, visibleTrades, minP, maxP } = view;
  const stepX = slice.length > 1 ? plotW / slice.length : plotW;
  const candleW = Math.max(2.2, Math.min(6.8, stepX * 0.64));

  const xAt = (localIdx: number) => padL + localIdx * stepX + stepX / 2;
  const yPrice = (price: number) => {
    const ratio = (price - minP) / Math.max(0.0001, maxP - minP);
    return priceH - ratio * (priceH - 24) - 12;
  };
  const yRsi = (val: number) => {
    const clamped = Math.max(0, Math.min(100, val));
    return rsiTop + rsiH - (clamped / 100) * rsiH;
  };

  const buildPolyline = (series: (number | null)[], yFn: (v: number) => number) => {
    const pts: string[] = [];
    series.forEach((v, i) => {
      if (v !== null && Number.isFinite(v)) {
        pts.push(`${xAt(i).toFixed(1)},${yFn(v).toFixed(1)}`);
      }
    });
    return pts.join(' ');
  };

  const priceTicks = useMemo(() => {
    const ticks: number[] = [];
    for (let i = 0; i <= 5; i++) {
      ticks.push(minP + ((maxP - minP) * i) / 5);
    }
    return ticks;
  }, [minP, maxP]);

  const yp = computed.royston.yearlyPivots;
  const visiblePivotLines = [
    { label: 'Y(R2)', price: yp.r2 },
    { label: 'Y(R1)', price: yp.r1 },
    { label: 'Y(P)', price: yp.pp },
    { label: 'Y(S1)', price: yp.s1 },
    { label: 'Y(S2)', price: yp.s2 },
  ].filter((p) => p.price >= minP && p.price <= maxP);

  const activeBarIdx = hoverIdx !== null ? hoverIdx : slice.length - 1;
  const activeBar = slice[activeBarIdx] ?? slice[slice.length - 1];
  const activeRsi = rsi[activeBarIdx];

  return (
    <section
      aria-label={`Backtest Trade Execution Chart for ${symbol}`}
      className="bg-[#111827] border border-[#1E293B] rounded-lg p-5 space-y-3"
    >
      {/* Chart Header + Timeframe Switcher + Overlay Toggles */}
      <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-[#1E293B]">
        <div>
          <div className="flex items-baseline gap-2.5">
            <h3 className="text-base font-semibold text-white">
              {symbol} Backtest Trade Chart ({timeframe})
            </h3>
            <span className="text-xs font-mono text-[#38BDF8]">
              {tradeMode === 'OPTION'
                ? optionExecutionMode === 'SELL'
                  ? 'Option Selling · SPAN Margin'
                  : optionExecutionMode === 'BOTH'
                    ? 'Option Buy + Sell · Adaptive'
                    : 'Option Buying · Auto-Strike'
                : 'Stock / Equity Mode'}
            </span>
            {loadingTimeframe && (
              <span className="text-xs font-mono text-[#F59E0B]">Loading {timeframe} bars...</span>
            )}
          </div>
          <p className="text-xs text-[#94A3B8] mt-0.5">
            Exact trade entries (▲/▼), exits (✓ Target / ✕ Stop / ◆ Time), Target & Stop-Loss zones, Royston Dots, BOS/CHoCH, Yearly Pivots & RSI
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Timeframe Switcher: 1W / 1D / 1H / 30m / 15m */}
          <div
            role="group"
            aria-label="Backtest chart timeframe"
            className="flex items-center gap-1 p-1 bg-[#0B111A] border border-[#1E293B] rounded-md"
          >
            {TIMEFRAMES.map((tf) => (
              <button
                key={tf.key}
                type="button"
                onClick={() => onTimeframeChange(tf.key)}
                className={`px-2.5 py-1 text-xs font-mono font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                  timeframe === tf.key
                    ? 'bg-[#2563EB] text-white'
                    : 'text-[#94A3B8] hover:text-white'
                }`}
              >
                {tf.label}
              </button>
            ))}
          </div>

          {/* Overlay toggles */}
          <div className="flex items-center gap-1 p-1 bg-[#0B111A] border border-[#1E293B] rounded-md">
            <button
              type="button"
              aria-pressed={showIndicators}
              onClick={() => setShowIndicators((v) => !v)}
              className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                showIndicators ? 'bg-[#089981] text-white' : 'text-[#94A3B8] hover:text-white'
              }`}
            >
              Royston & EMAs
            </button>
            <button
              type="button"
              aria-pressed={showPivots}
              onClick={() => setShowPivots((v) => !v)}
              className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                showPivots ? 'bg-[#1E293B] text-[#F59E0B]' : 'text-[#94A3B8] hover:text-white'
              }`}
            >
              Pivots & POC
            </button>
            <button
              type="button"
              aria-pressed={showSlTargetBoxes}
              onClick={() => setShowSlTargetBoxes((v) => !v)}
              className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                showSlTargetBoxes ? 'bg-[#1E293B] text-white' : 'text-[#94A3B8] hover:text-white'
              }`}
            >
              SL / Target Zones
            </button>
          </div>
        </div>
      </div>

      {/* Selected Trade Inspection Strip */}
      {selectedTrade && (
        <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2 bg-[#0B111A] border border-[#1E293B] rounded-md text-xs font-mono tabular-nums">
          <div className="flex flex-wrap items-center gap-3">
            <span className="font-semibold text-white">
              Inspecting {selectedTrade.id} ({selectedTrade.direction})
            </span>
            {selectedTrade.tradeMode === 'OPTION' && selectedTrade.optionContract && (
              <span
                className={`font-semibold ${
                  selectedTrade.optionAction === 'SELL' ? 'text-[#F59E0B]' : 'text-[#38BDF8]'
                }`}
              >
                {selectedTrade.optionContract} · {selectedTrade.lots}L ({selectedTrade.quantity} qty) ·{' '}
                {selectedTrade.optionAction === 'SELL' ? 'Sold' : 'Bought'} ₹
                {selectedTrade.optionEntryPremium} → ₹{selectedTrade.optionExitPremium}
              </span>
            )}
            <span className="text-[#CBD5E1]">
              Entry ₹{selectedTrade.entryPrice} ({selectedTrade.entryDate})
            </span>
            <span
              className={
                selectedTrade.exitReason === 'SIGNAL_FLIP'
                  ? 'text-[#F59E0B] font-semibold'
                  : 'text-[#CBD5E1]'
              }
            >
              Exit ₹{selectedTrade.exitPrice} ({selectedTrade.exitDetail ?? selectedTrade.exitReason})
            </span>
            <span className="text-[#F23645]">
              SL ₹{selectedTrade.stopLoss}
              {selectedTrade.stopLossSource ? ` [${selectedTrade.stopLossSource.split(' (')[0]}]` : ''}
            </span>
            <span className="text-[#089981]">
              Target ₹{selectedTrade.target}
              {selectedTrade.targetSource ? ` [${selectedTrade.targetSource.split(' (')[0]}]` : ''}
            </span>
          </div>
          <div className="flex items-center gap-3">
            <span
              className={`font-semibold ${
                selectedTrade.netPnl >= 0 ? 'text-[#22C55E]' : 'text-[#EF4444]'
              }`}
            >
              Net {selectedTrade.netPnl >= 0 ? '+' : ''}₹
              {Math.round(selectedTrade.netPnl).toLocaleString('en-IN')} ({selectedTrade.rMultiple >= 0 ? '+' : ''}
              {selectedTrade.rMultiple}R)
            </span>
            {selectedTradeId && (
              <button
                type="button"
                onClick={() => onSelectTrade(null)}
                className="font-sans text-[#94A3B8] hover:text-white underline"
              >
                Reset Focus
              </button>
            )}
          </div>
        </div>
      )}

      {/* OHLCV Hover Readout */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-mono tabular-nums text-[#94A3B8]">
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-[#CBD5E1]">{activeBar?.time}</span>
          <span>O {activeBar?.open.toFixed(2)}</span>
          <span>H {activeBar?.high.toFixed(2)}</span>
          <span>L {activeBar?.low.toFixed(2)}</span>
          <span>C {activeBar?.close.toFixed(2)}</span>
          <span>Vol {activeBar ? (activeBar.volume / 100000).toFixed(2) : '0.00'}L</span>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-[#089981]">▲ Long Entry</span>
          <span className="text-[#F23645]">▼ Short Entry</span>
          <span className="text-[#38BDF8]">POC {computed.vp.poc.toFixed(1)}</span>
          <span className="text-[#CBD5E1]">
            RSI {activeRsi !== null && activeRsi !== undefined ? activeRsi.toFixed(1) : '-'}
          </span>
        </div>
      </div>

      {/* Main SVG Backtest Execution Chart */}
      <div className="w-full overflow-x-auto">
        <svg
          data-testid="backtest-trade-chart-svg"
          viewBox={`0 0 ${width} ${totalH}`}
          className="w-full h-auto min-w-[680px] select-none"
          onMouseLeave={() => setHoverIdx(null)}
          onMouseMove={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            const relX = ((e.clientX - rect.left) / rect.width) * width;
            const idx = Math.floor((relX - padL) / stepX);
            if (idx >= 0 && idx < slice.length) setHoverIdx(idx);
          }}
        >
          {/* Price Gridlines */}
          {priceTicks.map((tick, i) => {
            const y = yPrice(tick);
            return (
              <g key={i}>
                <line x1={padL} y1={y} x2={width - padR} y2={y} stroke="#1E293B" strokeWidth="1" />
                <text
                  x={width - padR + 8}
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

          {/* Yearly Pivots & Volume Profile POC */}
          {showPivots && (
            <g>
              {visiblePivotLines.map((lvl) => {
                const y = yPrice(lvl.price);
                return (
                  <g key={lvl.label}>
                    <line
                      x1={padL}
                      y1={y}
                      x2={width - padR}
                      y2={y}
                      stroke="#FF9800"
                      strokeOpacity={0.6}
                      strokeWidth="1"
                    />
                    <text
                      x={padL + 4}
                      y={y - 3}
                      fill="#FF9800"
                      fontSize="9"
                      fontFamily="IBM Plex Mono, monospace"
                    >
                      {lvl.label}
                    </text>
                  </g>
                );
              })}
              {computed.vp.poc >= minP && computed.vp.poc <= maxP && (
                <line
                  x1={padL}
                  y1={yPrice(computed.vp.poc)}
                  x2={width - padR}
                  y2={yPrice(computed.vp.poc)}
                  stroke="#38BDF8"
                  strokeOpacity={0.55}
                  strokeDasharray="4 4"
                  strokeWidth="1.1"
                />
              )}
            </g>
          )}

          {/* Royston Order Blocks & BOS/CHoCH */}
          {showIndicators && (
            <g>
              {computed.royston.activeOrderBlocks.map((ob) => {
                const localStart = Math.max(0, ob.startIndex - offset);
                const x1 = xAt(localStart);
                const yTop = yPrice(ob.high);
                const yBot = yPrice(ob.low);
                const css = ob.isBullish ? '#089981' : '#F23645';
                return (
                  <rect
                    key={ob.id}
                    x={x1}
                    y={Math.min(yTop, yBot)}
                    width={Math.max(12, width - padR - x1)}
                    height={Math.max(5, Math.abs(yBot - yTop))}
                    fill={css}
                    fillOpacity={0.11}
                    stroke={css}
                    strokeOpacity={0.35}
                    strokeWidth="1"
                  />
                );
              })}

              {computed.royston.structureBreaks.map((sb, i) => {
                const sLoc = sb.startIndex - offset;
                const eLoc = sb.endIndex - offset;
                if (eLoc < 0 || sLoc >= slice.length) return null;
                const x1 = xAt(Math.max(0, sLoc));
                const x2 = xAt(Math.min(slice.length - 1, eLoc));
                const y = yPrice(sb.level);
                const css = sb.isBullish ? '#089981' : '#F23645';
                return (
                  <g key={`bsb-${i}`}>
                    <line x1={x1} y1={y} x2={x2} y2={y} stroke={css} strokeOpacity={0.55} strokeWidth="1.4" />
                    <text
                      x={(x1 + x2) / 2}
                      y={sb.isBullish ? y - 3 : y + 9}
                      textAnchor="middle"
                      fill={css}
                      fontSize="8"
                      fontFamily="IBM Plex Mono, monospace"
                    >
                      {sb.type}
                    </text>
                  </g>
                );
              })}

              <polyline
                fill="none"
                stroke="#38BDF8"
                strokeOpacity={0.65}
                strokeWidth="1.2"
                points={buildPolyline(ema20, yPrice)}
              />
              <polyline
                fill="none"
                stroke="#A78BFA"
                strokeOpacity={0.55}
                strokeWidth="1.2"
                points={buildPolyline(ema50, yPrice)}
              />
            </g>
          )}

          {/* Backtest Trade Stop-Loss & Target Boxes */}
          {showSlTargetBoxes &&
            visibleTrades.map((t) => {
              const sLoc = Math.max(0, t.entryIndex - offset);
              const eLoc = Math.min(slice.length - 1, t.exitIndex - offset);
              const x1 = xAt(sLoc);
              const x2 = Math.max(x1 + 10, xAt(eLoc));
              const yEntry = yPrice(t.entryPrice);
              const ySl = yPrice(t.stopLoss);
              const yTgt = yPrice(t.target);
              const isFocused = selectedTrade?.id === t.id;
              const boxAlpha = isFocused ? 0.2 : 0.08;
              const strokeAlpha = isFocused ? 0.85 : 0.35;

              return (
                <g
                  key={`box-${t.id}`}
                  onClick={() => onSelectTrade(t.id)}
                  className="cursor-pointer"
                >
                  {/* Target Reward Zone */}
                  <rect
                    x={x1}
                    y={Math.min(yEntry, yTgt)}
                    width={x2 - x1}
                    height={Math.max(2, Math.abs(yTgt - yEntry))}
                    fill={`rgba(34, 197, 94, ${boxAlpha})`}
                    stroke="#22C55E"
                    strokeOpacity={strokeAlpha}
                    strokeWidth={isFocused ? 1.3 : 0.8}
                  />
                  {/* Stop-Loss Risk Zone */}
                  <rect
                    x={x1}
                    y={Math.min(yEntry, ySl)}
                    width={x2 - x1}
                    height={Math.max(2, Math.abs(ySl - yEntry))}
                    fill={`rgba(239, 68, 68, ${boxAlpha})`}
                    stroke="#EF4444"
                    strokeOpacity={strokeAlpha}
                    strokeWidth={isFocused ? 1.3 : 0.8}
                  />
                  {isFocused && (
                    <>
                      <text
                        x={x2 + 4}
                        y={yTgt + 3}
                        fill="#22C55E"
                        fontSize="9"
                        fontWeight="600"
                        fontFamily="IBM Plex Mono, monospace"
                      >
                        TGT {t.target.toFixed(1)}
                      </text>
                      <text
                        x={x2 + 4}
                        y={ySl + 3}
                        fill="#EF4444"
                        fontSize="9"
                        fontWeight="600"
                        fontFamily="IBM Plex Mono, monospace"
                      >
                        SL {t.stopLoss.toFixed(1)}
                      </text>
                    </>
                  )}
                </g>
              );
            })}

          {/* Candlesticks */}
          {slice.map((c, idx) => {
            const cx = xAt(idx);
            const isUp = c.close >= c.open;
            const color = isUp ? '#089981' : '#F23645';
            const yH = yPrice(c.high);
            const yL = yPrice(c.low);
            const yO = yPrice(c.open);
            const yC = yPrice(c.close);
            return (
              <g key={`${c.time}-${idx}`}>
                <line x1={cx} y1={yH} x2={cx} y2={yL} stroke={color} strokeWidth="1" />
                <rect
                  x={cx - candleW / 2}
                  y={Math.min(yO, yC)}
                  width={candleW}
                  height={Math.max(1.5, Math.abs(yC - yO))}
                  fill={color}
                />
              </g>
            );
          })}

          {/* Royston Green & Red Dots */}
          {showIndicators &&
            computed.royston.allDots.map((dot, idx) => {
              const loc = dot.barIndex - offset;
              if (loc < 0 || loc >= slice.length) return null;
              const isGreen = dot.type === 'GREEN_DOT';
              const css = isGreen ? '#089981' : '#F23645';
              const r = Math.max(5.5, Math.min(13, 5 + dot.volScale * 8));
              return (
                <circle
                  key={`bdot-${idx}`}
                  cx={xAt(loc)}
                  cy={yPrice(dot.price)}
                  r={r}
                  fill={css}
                  fillOpacity={0.52}
                  stroke={css}
                  strokeWidth="1.2"
                />
              );
            })}

          {/* Backtest Trade Entry Arrows, Exit Markers & Entry->Exit Connector Lines */}
          {visibleTrades.map((t) => {
            const sLoc = t.entryIndex - offset;
            const eLoc = t.exitIndex - offset;
            const hasEntry = sLoc >= 0 && sLoc < slice.length;
            const hasExit = eLoc >= 0 && eLoc < slice.length;
            const x1 = xAt(Math.max(0, sLoc));
            const x2 = xAt(Math.min(slice.length - 1, eLoc));
            const y1 = yPrice(t.entryPrice);
            const y2 = yPrice(t.exitPrice);
            const isWin = t.netPnl >= 0;
            const isFocused = selectedTrade?.id === t.id;
            const lineCol = isWin ? '#22C55E' : '#EF4444';

            return (
              <g
                key={`mk-${t.id}`}
                onClick={() => onSelectTrade(t.id)}
                className="cursor-pointer"
              >
                {/* Connector from entry to exit */}
                <line
                  x1={x1}
                  y1={y1}
                  x2={x2}
                  y2={y2}
                  stroke={lineCol}
                  strokeWidth={isFocused ? 2.2 : 1.3}
                  strokeDasharray="3 2"
                />

                {/* Entry Marker Triangle */}
                {hasEntry && (
                  <g>
                    {t.direction === 'LONG' ? (
                      <polygon
                        points={`${x1},${y1 - 6} ${x1 - 5.5},${y1 + 5} ${x1 + 5.5},${y1 + 5}`}
                        fill="#22C55E"
                        stroke="#0B111A"
                        strokeWidth="1"
                      />
                    ) : (
                      <polygon
                        points={`${x1},${y1 + 6} ${x1 - 5.5},${y1 - 5} ${x1 + 5.5},${y1 - 5}`}
                        fill="#EF4444"
                        stroke="#0B111A"
                        strokeWidth="1"
                      />
                    )}
                    {isFocused && (
                      <text
                        x={Math.max(padL + 60, x1 - 7)}
                        y={y1 + 3}
                        textAnchor="end"
                        fill="#FFFFFF"
                        fontSize="9"
                        fontWeight="600"
                        fontFamily="IBM Plex Mono, monospace"
                      >
                        {t.id} IN {t.entryPrice.toFixed(0)}
                      </text>
                    )}
                  </g>
                )}

                {/* Exit Marker Circle */}
                {hasExit && (
                  <g>
                    <circle
                      cx={x2}
                      cy={y2}
                      r={isFocused ? 5.5 : 4}
                      fill={
                        t.exitReason === 'TARGET'
                          ? '#22C55E'
                          : t.exitReason === 'STOP_LOSS'
                            ? '#EF4444'
                            : '#F59E0B'
                      }
                      stroke="#0B111A"
                      strokeWidth="1.2"
                    />
                    {isFocused && (
                      <text
                        x={x2}
                        y={y2 - 9}
                        textAnchor="middle"
                        fill={lineCol}
                        fontSize="9"
                        fontWeight="600"
                        fontFamily="IBM Plex Mono, monospace"
                      >
                        {t.exitReason === 'TARGET'
                          ? 'TGT'
                          : t.exitReason === 'STOP_LOSS'
                            ? 'SL'
                            : t.exitReason === 'SIGNAL_FLIP'
                              ? 'FLIP'
                              : 'TIME'}{' '}
                        {t.exitPrice.toFixed(0)}
                      </text>
                    )}
                  </g>
                )}
              </g>
            );
          })}

          {/* RSI(14) Sub-Chart */}
          <line x1={padL} y1={rsiTop - 10} x2={width - padR} y2={rsiTop - 10} stroke="#1E293B" />
          <text
            x={padL + 2}
            y={rsiTop + 8}
            fill="#94A3B8"
            fontSize="10"
            fontFamily="IBM Plex Mono, monospace"
          >
            RSI(14) & Divergences
          </text>
          {[70, 50, 30].map((lvl) => (
            <g key={`brsi-${lvl}`}>
              <line
                x1={padL}
                y1={yRsi(lvl)}
                x2={width - padR}
                y2={yRsi(lvl)}
                stroke="#1E293B"
                strokeDasharray="3 3"
              />
              <text
                x={width - padR + 8}
                y={yRsi(lvl) + 3}
                fill="#64748B"
                fontSize="9.5"
                fontFamily="IBM Plex Mono, monospace"
              >
                {lvl}
              </text>
            </g>
          ))}
          <polyline
            fill="none"
            stroke="#E2E8F0"
            strokeWidth="1.4"
            points={buildPolyline(rsi, yRsi)}
          />
          {computed.divs.map((div, dIdx) => {
            const sLoc = div.startIndex - offset;
            const eLoc = div.endIndex - offset;
            if (sLoc < 0 || eLoc < 0 || eLoc >= slice.length) return null;
            const isBull = div.type === 'REGULAR_BULLISH' || div.type === 'HIDDEN_BULLISH';
            const stroke = isBull ? '#089981' : '#F23645';
            return (
              <line
                key={`bdiv-${dIdx}`}
                x1={xAt(sLoc)}
                y1={yRsi(div.startRsi)}
                x2={xAt(eLoc)}
                y2={yRsi(div.endRsi)}
                stroke={stroke}
                strokeWidth="2"
              />
            );
          })}

          {/* Crosshair */}
          {hoverIdx !== null && (
            <line
              x1={xAt(hoverIdx)}
              y1={12}
              x2={xAt(hoverIdx)}
              y2={rsiTop + rsiH}
              stroke="#475569"
              strokeDasharray="3 3"
              strokeWidth="1"
            />
          )}

          {/* X-Axis Timestamps */}
          {slice.length > 0 &&
            [0, Math.floor(slice.length / 3), Math.floor((slice.length * 2) / 3), slice.length - 1].map(
              (idx, tPos, arr) => {
                const b = slice[idx];
                if (!b) return null;
                const label = b.time.length > 10 ? b.time.slice(5) : b.time;
                const anchor = tPos === 0 ? 'start' : tPos === arr.length - 1 ? 'end' : 'middle';
                return (
                  <text
                    key={`bdt-${idx}`}
                    x={tPos === 0 ? padL : tPos === arr.length - 1 ? width - padR : xAt(idx)}
                    y={totalH - 4}
                    textAnchor={anchor}
                    fill="#64748B"
                    fontSize="9.5"
                    fontFamily="IBM Plex Mono, monospace"
                  >
                    {label}
                  </text>
                );
              }
            )}
        </svg>
      </div>
    </section>
  );
};
