import React, { useMemo, useState } from 'react';
import { ArrowDownRight, ArrowRight, ArrowUpRight, X } from 'lucide-react';
import { PortfolioTrade } from '../engine/portfolioBacktest';
import {
  PortfolioTradeChartData,
  buildPortfolioTradeChartData,
} from '../engine/tradeChartInspector';
import { OhlcBar } from '../engine/types';

interface PortfolioTradeInspectorModalProps {
  trade: PortfolioTrade;
  symbolBars: OhlcBar[];
  sectorBars?: OhlcBar[];
  niftyBars?: OhlcBar[];
  onClose: () => void;
}

type ChartLayoutMode = 'SPLIT' | 'STOCK' | 'OPTION';

export const PortfolioTradeInspectorModal: React.FC<PortfolioTradeInspectorModalProps> = ({
  trade,
  symbolBars,
  sectorBars,
  niftyBars,
  onClose,
}) => {
  const [layoutMode, setLayoutMode] = useState<ChartLayoutMode>('SPLIT');
  const [showEmas, setShowEmas] = useState(true);
  const [showRoyston, setShowRoyston] = useState(true);
  const [showOrderBlocks, setShowOrderBlocks] = useState(true);
  const [showPivots, setShowPivots] = useState(true);
  const [showVolProfile, setShowVolProfile] = useState(true);
  const [showSlTarget, setShowSlTarget] = useState(true);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const data: PortfolioTradeChartData = useMemo(
    () =>
      buildPortfolioTradeChartData({
        trade,
        symbolBars,
        sectorBars,
        niftyBars,
      }),
    [trade, symbolBars, sectorBars, niftyBars]
  );

  const {
    candles,
    windowOffset,
    entryLocalIdx,
    exitLocalIdx,
    holdingBars,
    ema20,
    ema50,
    ema100,
    rsi14,
    rsi6,
    rsi2,
    volumeProfile,
    royston,
    yearlyPivots,
    causalOrderBlocks,
    optionChart,
    sectorMovement,
    systemIndicators,
  } = data;

  const activeIdx =
    hoverIdx !== null && hoverIdx >= 0 && hoverIdx < candles.length
      ? hoverIdx
      : exitLocalIdx;
  const activeCandle = candles[activeIdx] ?? candles[candles.length - 1];
  const activeOptBar = optionChart.bars[activeIdx] ?? optionChart.bars[optionChart.bars.length - 1];
  const activeSecPt = sectorMovement.series[activeIdx] ?? sectorMovement.series[sectorMovement.series.length - 1];

  // --- Underlying Stock Chart Geometry ---
  const sW = 760;
  const sPriceH = 260;
  const sRsiTop = 278;
  const sRsiH = 76;
  const sTotalH = 374;
  const padL = 12;
  const padR = 66;
  const sPlotW = sW - padL - padR;

  const { sMinP, sMaxP } = useMemo(() => {
    let minP = Infinity;
    let maxP = -Infinity;
    for (const c of candles) {
      if (c.low < minP) minP = c.low;
      if (c.high > maxP) maxP = c.high;
    }
    if (showSlTarget) {
      minP = Math.min(minP, trade.stopLoss, trade.target, trade.entryPrice, trade.exitPrice);
      maxP = Math.max(maxP, trade.stopLoss, trade.target, trade.entryPrice, trade.exitPrice);
      if (trade.target2) {
        minP = Math.min(minP, trade.target2);
        maxP = Math.max(maxP, trade.target2);
      }
    }
    const pad = Math.max(1, (maxP - minP) * 0.08);
    return { sMinP: minP - pad, sMaxP: maxP + pad };
  }, [candles, showSlTarget, trade]);

  const sStepX = candles.length > 1 ? sPlotW / candles.length : sPlotW;
  const sCandleW = Math.max(2, Math.min(6, sStepX * 0.62));
  const sxAt = (i: number) => padL + i * sStepX + sStepX / 2;
  const syPrice = (p: number) => {
    const r = (p - sMinP) / Math.max(0.0001, sMaxP - sMinP);
    return sPriceH - r * (sPriceH - 22) - 11;
  };
  const syRsi = (v: number) => sRsiTop + sRsiH - (Math.max(0, Math.min(100, v)) / 100) * sRsiH;

  const buildPoly = (series: (number | null)[], xFn: (i: number) => number, yFn: (v: number) => number) => {
    const pts: string[] = [];
    series.forEach((v, i) => {
      if (v !== null && Number.isFinite(v)) {
        pts.push(`${xFn(i).toFixed(1)},${yFn(v).toFixed(1)}`);
      }
    });
    return pts.join(' ');
  };

  // --- Option Contract Chart Geometry ---
  const oW = 620;
  const oPriceH = 220;
  const oSecTop = 248;
  const oSecH = 104;
  const oTotalH = 374;
  const oPlotW = oW - padL - padR;

  const { oMinP, oMaxP } = useMemo(() => {
    let minP = Infinity;
    let maxP = -Infinity;
    for (const b of optionChart.bars) {
      if (b.low < minP) minP = b.low;
      if (b.high > maxP) maxP = b.high;
    }
    minP = Math.min(minP, optionChart.entryPremium, optionChart.exitPremium, optionChart.stopLossPremium);
    maxP = Math.max(maxP, optionChart.entryPremium, optionChart.exitPremium, optionChart.targetPremium);
    const pad = Math.max(1, (maxP - minP) * 0.1);
    return { oMinP: Math.max(0, minP - pad), oMaxP: maxP + pad };
  }, [optionChart]);

  const oStepX = optionChart.bars.length > 1 ? oPlotW / optionChart.bars.length : oPlotW;
  const oCandleW = Math.max(2, Math.min(5.5, oStepX * 0.6));
  const oxAt = (i: number) => padL + i * oStepX + oStepX / 2;
  const oyPrice = (p: number) => {
    const r = (p - oMinP) / Math.max(0.0001, oMaxP - oMinP);
    return oPriceH - r * (oPriceH - 22) - 11;
  };

  // --- Sector vs Nifty Mini-Chart Geometry ---
  const { secMin, secMax } = useMemo(() => {
    let mn = 0;
    let mx = 0;
    for (const pt of sectorMovement.series) {
      if (pt.sectorPct < mn) mn = pt.sectorPct;
      if (pt.sectorPct > mx) mx = pt.sectorPct;
      if (pt.niftyPct < mn) mn = pt.niftyPct;
      if (pt.niftyPct > mx) mx = pt.niftyPct;
    }
    const pad = Math.max(0.8, (mx - mn) * 0.16);
    return { secMin: mn - pad, secMax: mx + pad };
  }, [sectorMovement.series]);

  const oySec = (pct: number) => {
    const r = (pct - secMin) / Math.max(0.001, secMax - secMin);
    return oSecTop + oSecH - r * (oSecH - 16) - 8;
  };

  const secLinePts = sectorMovement.series
    .map((p, i) => `${oxAt(i).toFixed(1)},${oySec(p.sectorPct).toFixed(1)}`)
    .join(' ');
  const niftyLinePts = sectorMovement.series
    .map((p, i) => `${oxAt(i).toFixed(1)},${oySec(p.niftyPct).toFixed(1)}`)
    .join(' ');

  const visibleDots = royston.allDots.filter(
    (d) => d.barIndex >= windowOffset && d.barIndex < windowOffset + candles.length
  );
  const visibleStructures = royston.structureBreaks.filter(
    (s) => s.endIndex >= windowOffset && s.endIndex < windowOffset + candles.length
  );
  const visiblePivots = [
    { label: 'Y(R2)', price: yearlyPivots.r2 },
    { label: 'Y(R1)', price: yearlyPivots.r1 },
    { label: 'Y(P)', price: yearlyPivots.pp },
    { label: 'Y(S1)', price: yearlyPivots.s1 },
    { label: 'Y(S2)', price: yearlyPivots.s2 },
  ].filter((p) => p.price >= sMinP && p.price <= sMaxP);

  const maxVpVol = Math.max(1, ...volumeProfile.bins.map((b) => b.volume));

  const secDirColor =
    sectorMovement.direction === 'RISING'
      ? 'text-[#22C55E]'
      : sectorMovement.direction === 'FALLING'
        ? 'text-[#EF4444]'
        : 'text-[#F59E0B]';

  const SecDirIcon =
    sectorMovement.direction === 'RISING'
      ? ArrowUpRight
      : sectorMovement.direction === 'FALLING'
        ? ArrowDownRight
        : ArrowRight;

  const isWin = trade.netPnl >= 0;

  return (
    <section
      aria-label={`Trade and Option Chart View for ${trade.optionContract ?? trade.symbol}`}
      data-testid="portfolio-trade-inspector"
      className="bg-[#0F172A] border border-[#38BDF8]/40 rounded-lg p-4 space-y-4"
    >
      {/* Top Bar: Small Close Button on TOP LEFT + Contract Headline + Layout Switch */}
      <div className="flex flex-wrap items-start justify-between gap-3 pb-3 border-b border-[#1E293B]">
        <div className="flex items-start gap-3 min-w-0">
          <button
            type="button"
            onClick={onClose}
            aria-label="Close trade chart view"
            title="Close trade chart view"
            className="mt-0.5 h-7 px-2 inline-flex items-center gap-1 rounded border border-[#334155] bg-[#0B111A] hover:border-[#F23645] hover:text-white text-[#94A3B8] text-[11px] font-medium transition-colors shrink-0 whitespace-nowrap"
          >
            <X className="w-3.5 h-3.5" />
            <span>Close</span>
          </button>

          <div className="min-w-0">
            <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
              <h3 className="text-sm font-semibold text-white">
                {trade.optionContract ?? `${trade.symbol} EQ`}
              </h3>
              <span
                className={`text-xs font-mono font-semibold ${
                  trade.direction === 'LONG' ? 'text-[#089981]' : 'text-[#F23645]'
                }`}
              >
                {trade.direction}
              </span>
              <span className="text-xs font-mono text-[#94A3B8]">
                {trade.entryDate} → {trade.exitDate} ({holdingBars}d)
              </span>
              <span
                className={`text-xs font-mono font-semibold tabular-nums ${
                  isWin ? 'text-[#22C55E]' : 'text-[#EF4444]'
                }`}
              >
                {isWin ? '+' : ''}₹{Math.round(trade.netPnl).toLocaleString('en-IN')} (
                {trade.rMultiple >= 0 ? '+' : ''}
                {trade.rMultiple.toFixed(2)}R)
              </span>
            </div>

            <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-[#94A3B8]">
              <span className="inline-flex items-center gap-1 text-[#CBD5E1]">
                Sector: <strong className="text-white">{sectorMovement.sector}</strong>
                <span aria-hidden="true">·</span>
                <span className="font-mono text-[#38BDF8]">{sectorMovement.quadrant}</span>
                <span aria-hidden="true">·</span>
                <span className={`inline-flex items-center gap-0.5 font-medium ${secDirColor}`}>
                  <SecDirIcon className="w-3.5 h-3.5" />
                  {sectorMovement.directionLabel}
                </span>
              </span>
              <span className="font-mono tabular-nums text-[11px]">
                5D {sectorMovement.move5DPct >= 0 ? '+' : ''}
                {sectorMovement.move5DPct}% · 20D {sectorMovement.move20DPct >= 0 ? '+' : ''}
                {sectorMovement.move20DPct}% · Trade Window{' '}
                {sectorMovement.moveDuringTradePct >= 0 ? '+' : ''}
                {sectorMovement.moveDuringTradePct}%
              </span>
            </div>
          </div>
        </div>

        {/* Layout Mode Switcher */}
        <div
          role="group"
          aria-label="Chart layout view"
          className="flex items-center gap-1 p-1 bg-[#0B111A] border border-[#1E293B] rounded-md shrink-0"
        >
          {(
            [
              { id: 'SPLIT', label: 'Stock + Option' },
              { id: 'STOCK', label: 'Stock Focus' },
              { id: 'OPTION', label: 'Option Focus' },
            ] as const
          ).map((m) => (
            <button
              key={m.id}
              type="button"
              onClick={() => setLayoutMode(m.id)}
              className={`px-2.5 py-1 text-[11px] font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                layoutMode === m.id
                  ? 'bg-[#2563EB] text-white'
                  : 'text-[#94A3B8] hover:text-white'
              }`}
            >
              {m.label}
            </button>
          ))}
        </div>
      </div>

      {/* Indicator Overlay Controls + Execution Trigger Strip */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
        <div className="flex flex-wrap items-center gap-1.5">
          {[
            { label: 'EMAs 20/50/100', active: showEmas, toggle: () => setShowEmas((v) => !v) },
            { label: 'Royston Dots & BOS', active: showRoyston, toggle: () => setShowRoyston((v) => !v) },
            { label: 'Order Blocks', active: showOrderBlocks, toggle: () => setShowOrderBlocks((v) => !v) },
            { label: 'Yearly Pivots', active: showPivots, toggle: () => setShowPivots((v) => !v) },
            { label: 'Volume Profile', active: showVolProfile, toggle: () => setShowVolProfile((v) => !v) },
            { label: 'SL / Target', active: showSlTarget, toggle: () => setShowSlTarget((v) => !v) },
          ].map((btn) => (
            <button
              key={btn.label}
              type="button"
              aria-pressed={btn.active}
              onClick={btn.toggle}
              className={`px-2 py-1 rounded border transition-colors whitespace-nowrap shrink-0 ${
                btn.active
                  ? 'bg-[#1D4ED8]/20 border-[#38BDF8]/60 text-[#38BDF8]'
                  : 'bg-[#0B111A] border-[#1E293B] text-[#64748B] hover:text-[#CBD5E1]'
              }`}
            >
              {btn.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-3 font-mono tabular-nums text-[#CBD5E1]">
          <span>
            Entry Indicators:{' '}
            <strong className="text-[#089981] font-sans">
              {trade.indicatorsUsed.join(' + ')}
            </strong>{' '}
            (Rank {trade.rankScore})
          </span>
          <span className="text-[#475569]">|</span>
          <span>
            Exit:{' '}
            <strong className="text-[#F59E0B] font-sans">{trade.exitDetail}</strong>
          </span>
        </div>
      </div>

      {/* Synchronized Hover Readout Bar */}
      {activeCandle && activeOptBar && (
        <div className="px-3 py-1.5 bg-[#0B111A] border border-[#1E293B] rounded flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono tabular-nums">
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-white font-semibold">{activeCandle.time.slice(0, 10)}</span>
            <span className="text-[#94A3B8]">
              Spot O {activeCandle.open.toFixed(1)} H {activeCandle.high.toFixed(1)} L{' '}
              {activeCandle.low.toFixed(1)} C{' '}
              <strong className="text-white">{activeCandle.close.toFixed(1)}</strong>
            </span>
            <span className="text-[#38BDF8]">
              Opt ₹{activeOptBar.close.toFixed(1)} (Δ {activeOptBar.estDelta.toFixed(2)})
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-3 text-[#94A3B8]">
            <span>EMA20 {ema20[activeIdx]?.toFixed(1) ?? '—'}</span>
            <span>RSI14 {rsi14[activeIdx]?.toFixed(1) ?? '—'}</span>
            <span>RSI6 {rsi6[activeIdx]?.toFixed(1) ?? '—'}</span>
            <span>RSI2 {rsi2[activeIdx]?.toFixed(0) ?? '—'}</span>
            {activeSecPt && (
              <span className={activeSecPt.sectorPct >= 0 ? 'text-[#22C55E]' : 'text-[#EF4444]'}>
                {sectorMovement.sector} {activeSecPt.sectorPct >= 0 ? '+' : ''}
                {activeSecPt.sectorPct.toFixed(1)}%
              </span>
            )}
          </div>
        </div>
      )}

      {/* Dual Chart Canvas: Underlying Trade Execution Chart + Option Contract & Sector Chart */}
      <div
        className={`grid gap-4 ${
          layoutMode === 'SPLIT' ? 'grid-cols-1 xl:grid-cols-12' : 'grid-cols-1'
        }`}
      >
        {/* LEFT / PRIMARY: UNDERLYING TRADE CHART + ALL INDICATORS + RSI(14/6) */}
        {layoutMode !== 'OPTION' && (
          <div
            className={`${
              layoutMode === 'SPLIT' ? 'xl:col-span-7' : ''
            } bg-[#0B111A] border border-[#1E293B] rounded-lg p-3 space-y-2`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2">
                <span className="font-semibold text-white">{trade.symbol} Underlying Chart (1D)</span>
                <span className="font-mono text-[11px] text-[#94A3B8]">
                  Entry ₹{trade.entryPrice} → Exit ₹{trade.exitPrice} · SL ₹{trade.stopLoss} · T1 ₹{trade.target}
                </span>
              </div>
              <div className="flex items-center gap-2.5 text-[10px] font-mono text-[#94A3B8]">
                <span className="text-[#38BDF8]">— EMA20</span>
                <span className="text-[#F59E0B]">— EMA50</span>
                <span className="text-[#A855F7]">— EMA100</span>
              </div>
            </div>

            <div className="overflow-x-auto">
              <svg
                viewBox={`0 0 ${sW} ${sTotalH}`}
                className="w-full h-auto min-w-[520px] select-none"
                onMouseLeave={() => setHoverIdx(null)}
              >
                {/* Horizontal Price Grid */}
                {[0, 0.25, 0.5, 0.75, 1].map((f, idx) => {
                  const p = sMinP + (sMaxP - sMinP) * f;
                  const y = syPrice(p);
                  return (
                    <g key={idx}>
                      <line x1={padL} y1={y} x2={sW - padR} y2={y} stroke="#1E293B" strokeDasharray="2 3" />
                      <text
                        x={sW - padR + 6}
                        y={y + 3.5}
                        fill="#94A3B8"
                        fontSize="9.5"
                        fontFamily="IBM Plex Mono, monospace"
                      >
                        {p.toFixed(0)}
                      </text>
                    </g>
                  );
                })}

                {/* Volume Profile Right Histogram + POC/VAH/VAL */}
                {showVolProfile &&
                  volumeProfile.bins.map((bin, idx) => {
                    const yTop = syPrice(bin.priceHigh);
                    const yBot = syPrice(bin.priceLow);
                    if (yBot < 0 || yTop > sPriceH) return null;
                    const barW = (bin.volume / maxVpVol) * 68;
                    return (
                      <rect
                        key={idx}
                        x={sW - padR - barW}
                        y={Math.min(yTop, yBot)}
                        width={barW}
                        height={Math.max(1.5, Math.abs(yBot - yTop) - 0.5)}
                        fill={
                          bin.priceLow <= volumeProfile.poc && bin.priceHigh >= volumeProfile.poc
                            ? 'rgba(56, 189, 248, 0.35)'
                            : 'rgba(148, 163, 184, 0.14)'
                        }
                      />
                    );
                  })}
                {showVolProfile && volumeProfile.poc >= sMinP && volumeProfile.poc <= sMaxP && (
                  <line
                    x1={padL}
                    y1={syPrice(volumeProfile.poc)}
                    x2={sW - padR}
                    y2={syPrice(volumeProfile.poc)}
                    stroke="#38BDF8"
                    strokeWidth="0.9"
                    strokeDasharray="3 3"
                    opacity="0.65"
                  />
                )}

                {/* Causal Order Blocks */}
                {showOrderBlocks &&
                  causalOrderBlocks.map((ob, idx) => {
                    const x1 = sxAt(ob.startIdx);
                    const y1 = syPrice(ob.top);
                    const y2 = syPrice(ob.bottom);
                    return (
                      <rect
                        key={idx}
                        x={x1}
                        y={Math.min(y1, y2)}
                        width={Math.max(6, sW - padR - x1)}
                        height={Math.max(3, Math.abs(y2 - y1))}
                        fill={
                          ob.type === 'BULLISH'
                            ? 'rgba(8, 153, 129, 0.14)'
                            : 'rgba(242, 54, 69, 0.14)'
                        }
                        stroke={ob.type === 'BULLISH' ? '#089981' : '#F23645'}
                        strokeWidth="0.6"
                        opacity="0.8"
                      />
                    );
                  })}

                {/* Yearly Pivots */}
                {showPivots &&
                  visiblePivots.map((piv) => {
                    const y = syPrice(piv.price);
                    return (
                      <g key={piv.label}>
                        <line
                          x1={padL}
                          y1={y}
                          x2={sW - padR}
                          y2={y}
                          stroke="#D97706"
                          strokeWidth="0.8"
                          strokeDasharray="5 4"
                          opacity="0.55"
                        />
                        <text
                          x={padL + 4}
                          y={y - 3}
                          fill="#F59E0B"
                          fontSize="8.5"
                          fontFamily="IBM Plex Mono, monospace"
                        >
                          {piv.label} {piv.price.toFixed(0)}
                        </text>
                      </g>
                    );
                  })}

                {/* Trade Holding Window Shading + SL & Target Zones */}
                {showSlTarget && (
                  <g>
                    {(() => {
                      const x1 = sxAt(entryLocalIdx);
                      const x2 = Math.max(x1 + 8, sxAt(exitLocalIdx));
                      const yEntry = syPrice(trade.entryPrice);
                      const ySl = syPrice(trade.stopLoss);
                      const yTgt = syPrice(trade.target);
                      return (
                        <>
                          <rect
                            x={x1}
                            y={Math.min(yEntry, yTgt)}
                            width={x2 - x1}
                            height={Math.max(2, Math.abs(yTgt - yEntry))}
                            fill="rgba(8, 153, 129, 0.16)"
                            stroke="#089981"
                            strokeWidth="0.8"
                            strokeDasharray="3 2"
                          />
                          <rect
                            x={x1}
                            y={Math.min(yEntry, ySl)}
                            width={x2 - x1}
                            height={Math.max(2, Math.abs(ySl - yEntry))}
                            fill="rgba(242, 54, 69, 0.16)"
                            stroke="#F23645"
                            strokeWidth="0.8"
                            strokeDasharray="3 2"
                          />
                          <line x1={x1} y1={yEntry} x2={x2} y2={yEntry} stroke="#E2E8F0" strokeWidth="1" />
                        </>
                      );
                    })()}
                  </g>
                )}

                {/* EMA 20 / 50 / 100 */}
                {showEmas && (
                  <>
                    <polyline fill="none" stroke="#A855F7" strokeWidth="1.2" opacity="0.8" points={buildPoly(ema100, sxAt, syPrice)} />
                    <polyline fill="none" stroke="#F59E0B" strokeWidth="1.3" opacity="0.85" points={buildPoly(ema50, sxAt, syPrice)} />
                    <polyline fill="none" stroke="#38BDF8" strokeWidth="1.4" points={buildPoly(ema20, sxAt, syPrice)} />
                  </>
                )}

                {/* Candlesticks */}
                {candles.map((c, i) => {
                  const x = sxAt(i);
                  const up = c.close >= c.open;
                  const col = up ? '#089981' : '#F23645';
                  const yH = syPrice(c.high);
                  const yL = syPrice(c.low);
                  const yO = syPrice(c.open);
                  const yC = syPrice(c.close);
                  return (
                    <g key={c.time}>
                      <line x1={x} y1={yH} x2={x} y2={yL} stroke={col} strokeWidth="1" />
                      <rect
                        x={x - sCandleW / 2}
                        y={Math.min(yO, yC)}
                        width={sCandleW}
                        height={Math.max(1.5, Math.abs(yC - yO))}
                        fill={col}
                      />
                    </g>
                  );
                })}

                {/* Royston BOS / CHoCH & Green/Red Volume Dots */}
                {showRoyston &&
                  visibleStructures.slice(-6).map((st, idx) => {
                    const lx = sxAt(st.endIndex - windowOffset);
                    const y = syPrice(st.level);
                    if (y < 6 || y > sPriceH - 6) return null;
                    const col = st.isBullish ? '#089981' : '#F23645';
                    return (
                      <g key={idx}>
                        <line x1={Math.max(padL, lx - 28)} y1={y} x2={lx} y2={y} stroke={col} strokeWidth="1" strokeDasharray="2 2" />
                        <text x={lx} y={y - 3} textAnchor="middle" fill={col} fontSize="8" fontFamily="IBM Plex Mono, monospace">
                          {st.type}
                        </text>
                      </g>
                    );
                  })}
                {showRoyston &&
                  visibleDots.map((dot, idx) => {
                    const localI = dot.barIndex - windowOffset;
                    const x = sxAt(localI);
                    const y = syPrice(dot.price);
                    const isGreen = dot.type === 'GREEN_DOT';
                    return (
                      <circle
                        key={idx}
                        cx={x}
                        cy={isGreen ? Math.min(sPriceH - 6, y + 6) : Math.max(8, y - 6)}
                        r={3.5}
                        fill={isGreen ? '#22C55E' : '#EF4444'}
                        stroke="#0B111A"
                        strokeWidth="1"
                      />
                    );
                  })}

                {/* Exact Entry & Exit Trade Markers */}
                {(() => {
                  const exX = sxAt(entryLocalIdx);
                  const exY = syPrice(trade.entryPrice);
                  const outX = sxAt(exitLocalIdx);
                  const outY = syPrice(trade.exitPrice);
                  return (
                    <g>
                      <line x1={exX} y1={8} x2={exX} y2={sPriceH} stroke="#38BDF8" strokeWidth="1" strokeDasharray="3 3" opacity="0.55" />
                      <line x1={outX} y1={8} x2={outX} y2={sPriceH} stroke={isWin ? '#22C55E' : '#EF4444'} strokeWidth="1" strokeDasharray="3 3" opacity="0.55" />
                      <circle cx={exX} cy={exY} r={5} fill="#38BDF8" stroke="#0B111A" strokeWidth="1.5" />
                      <text x={exX} y={14} textAnchor="middle" fill="#38BDF8" fontSize="9" fontWeight="700" fontFamily="IBM Plex Mono, monospace">
                        ENTRY
                      </text>
                      <circle cx={outX} cy={outY} r={5} fill={isWin ? '#22C55E' : '#EF4444'} stroke="#0B111A" strokeWidth="1.5" />
                      <text x={outX} y={24} textAnchor="middle" fill={isWin ? '#22C55E' : '#EF4444'} fontSize="9" fontWeight="700" fontFamily="IBM Plex Mono, monospace">
                        {trade.isOpen ? 'OPEN' : 'EXIT'}
                      </text>
                    </g>
                  );
                })()}

                {/* RSI(14) + RSI(6) Sub-Panel */}
                <line x1={padL} y1={sRsiTop} x2={sW - padR} y2={sRsiTop} stroke="#334155" />
                {[70, 60, 40, 30].map((lvl) => (
                  <line
                    key={lvl}
                    x1={padL}
                    y1={syRsi(lvl)}
                    x2={sW - padR}
                    y2={syRsi(lvl)}
                    stroke={lvl === 60 || lvl === 40 ? '#1E3A5F' : '#1E293B'}
                    strokeDasharray="2 3"
                  />
                ))}
                <text x={padL + 4} y={sRsiTop + 11} fill="#94A3B8" fontSize="8.5" fontFamily="IBM Plex Mono, monospace">
                  RSI(14) Cyan · RSI(6) Safety Net Amber
                </text>
                <polyline fill="none" stroke="#38BDF8" strokeWidth="1.3" points={buildPoly(rsi14, sxAt, syRsi)} />
                <polyline fill="none" stroke="#F59E0B" strokeWidth="1.2" opacity="0.9" points={buildPoly(rsi6, sxAt, syRsi)} />

                {/* Hover Crosshair & Interactive Hit Overlay */}
                {hoverIdx !== null && hoverIdx < candles.length && (
                  <line
                    x1={sxAt(hoverIdx)}
                    y1={8}
                    x2={sxAt(hoverIdx)}
                    y2={sRsiTop + sRsiH}
                    stroke="#64748B"
                    strokeWidth="0.9"
                    strokeDasharray="2 2"
                  />
                )}
                <rect
                  x={padL}
                  y={0}
                  width={sPlotW}
                  height={sTotalH}
                  fill="transparent"
                  onMouseMove={(e) => {
                    const rect = e.currentTarget.getBoundingClientRect();
                    const relX = ((e.clientX - rect.left) / Math.max(1, rect.width)) * sPlotW;
                    const idx = Math.max(0, Math.min(candles.length - 1, Math.floor(relX / sStepX)));
                    setHoverIdx(idx);
                  }}
                />

                {/* Bottom Date Ticks */}
                {[0, entryLocalIdx, exitLocalIdx, candles.length - 1]
                  .filter((v, idx, arr) => arr.indexOf(v) === idx)
                  .map((i) => (
                    <text
                      key={i}
                      x={sxAt(i)}
                      y={sTotalH - 4}
                      textAnchor="middle"
                      fill={i === entryLocalIdx ? '#38BDF8' : i === exitLocalIdx ? '#F59E0B' : '#64748B'}
                      fontSize="9"
                      fontFamily="IBM Plex Mono, monospace"
                    >
                      {candles[i]?.time.slice(5, 10)}
                    </text>
                  ))}
              </svg>
            </div>
          </div>
        )}

        {/* RIGHT / SECONDARY: OPTION PREMIUM CHART + SECTOR VS NIFTY MOVEMENT DIRECTION */}
        {layoutMode !== 'STOCK' && (
          <div
            className={`${
              layoutMode === 'SPLIT' ? 'xl:col-span-5' : ''
            } bg-[#0B111A] border border-[#1E293B] rounded-lg p-3 space-y-2`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div>
                <span className="font-semibold text-[#38BDF8]">{optionChart.contractLabel}</span>
                <span className="ml-2 font-mono text-[11px] text-[#94A3B8]">
                  ₹{optionChart.entryPremium} → ₹{optionChart.exitPremium} (
                  <span className={optionChart.premiumChangePct >= 0 ? 'text-[#22C55E]' : 'text-[#EF4444]'}>
                    {optionChart.premiumChangePct >= 0 ? '+' : ''}
                    {optionChart.premiumChangePct}%
                  </span>
                  )
                </span>
              </div>
              <span className="font-mono text-[10px] text-[#94A3B8]">
                Δ {optionChart.estimatedDelta.toFixed(2)} · θ {optionChart.dailyThetaPct > 0 ? '+' : ''}
                {optionChart.dailyThetaPct}%/d
              </span>
            </div>

            <div className="overflow-x-auto">
              <svg
                viewBox={`0 0 ${oW} ${oTotalH}`}
                className="w-full h-auto min-w-[440px] select-none"
                onMouseLeave={() => setHoverIdx(null)}
              >
                {/* Option Premium Grid */}
                {[0, 0.25, 0.5, 0.75, 1].map((f, idx) => {
                  const p = oMinP + (oMaxP - oMinP) * f;
                  const y = oyPrice(p);
                  return (
                    <g key={idx}>
                      <line x1={padL} y1={y} x2={oW - padR} y2={y} stroke="#1E293B" strokeDasharray="2 3" />
                      <text
                        x={oW - padR + 6}
                        y={y + 3.5}
                        fill="#94A3B8"
                        fontSize="9.5"
                        fontFamily="IBM Plex Mono, monospace"
                      >
                        ₹{p.toFixed(0)}
                      </text>
                    </g>
                  );
                })}

                {/* Option SL & Target Reference Lines */}
                <line
                  x1={padL}
                  y1={oyPrice(optionChart.targetPremium)}
                  x2={oW - padR}
                  y2={oyPrice(optionChart.targetPremium)}
                  stroke="#089981"
                  strokeWidth="0.9"
                  strokeDasharray="4 3"
                  opacity="0.7"
                />
                <text x={padL + 4} y={oyPrice(optionChart.targetPremium) - 3} fill="#089981" fontSize="8.5" fontFamily="IBM Plex Mono, monospace">
                  Opt Tgt ₹{optionChart.targetPremium.toFixed(1)}
                </text>
                <line
                  x1={padL}
                  y1={oyPrice(optionChart.stopLossPremium)}
                  x2={oW - padR}
                  y2={oyPrice(optionChart.stopLossPremium)}
                  stroke="#F23645"
                  strokeWidth="0.9"
                  strokeDasharray="4 3"
                  opacity="0.7"
                />
                <text x={padL + 4} y={oyPrice(optionChart.stopLossPremium) - 3} fill="#F23645" fontSize="8.5" fontFamily="IBM Plex Mono, monospace">
                  Opt SL ₹{optionChart.stopLossPremium.toFixed(1)}
                </text>

                {/* Highlight Active Option Hold Span */}
                <rect
                  x={oxAt(entryLocalIdx)}
                  y={8}
                  width={Math.max(6, oxAt(exitLocalIdx) - oxAt(entryLocalIdx))}
                  height={oPriceH - 16}
                  fill={isWin ? 'rgba(34, 197, 94, 0.08)' : 'rgba(239, 68, 68, 0.08)'}
                />

                {/* Option Premium Candlesticks */}
                {optionChart.bars.map((b, i) => {
                  const x = oxAt(i);
                  const up = b.close >= b.open;
                  const col = up ? '#38BDF8' : '#F97316';
                  return (
                    <g key={b.time}>
                      <line x1={x} y1={oyPrice(b.high)} x2={x} y2={oyPrice(b.low)} stroke={col} strokeWidth="1" />
                      <rect
                        x={x - oCandleW / 2}
                        y={Math.min(oyPrice(b.open), oyPrice(b.close))}
                        width={oCandleW}
                        height={Math.max(1.5, Math.abs(oyPrice(b.close) - oyPrice(b.open)))}
                        fill={col}
                      />
                    </g>
                  );
                })}

                {/* Option Entry & Exit Markers */}
                <circle cx={oxAt(entryLocalIdx)} cy={oyPrice(optionChart.entryPremium)} r={4.5} fill="#38BDF8" stroke="#0B111A" strokeWidth="1.5" />
                <circle cx={oxAt(exitLocalIdx)} cy={oyPrice(optionChart.exitPremium)} r={4.5} fill={isWin ? '#22C55E' : '#EF4444'} stroke="#0B111A" strokeWidth="1.5" />

                {/* Sector vs NIFTY Movement Direction Sub-Chart */}
                <line x1={padL} y1={oSecTop - 8} x2={oW - padR} y2={oSecTop - 8} stroke="#334155" />
                <text x={padL + 2} y={oSecTop + 4} fill="#CBD5E1" fontSize="9" fontWeight="600" fontFamily="DM Sans, sans-serif">
                  {sectorMovement.sector} Sector Movement ({sectorMovement.directionLabel}) vs NIFTY 50
                </text>
                <line
                  x1={padL}
                  y1={oySec(0)}
                  x2={oW - padR}
                  y2={oySec(0)}
                  stroke="#334155"
                  strokeDasharray="2 2"
                />
                <text x={oW - padR + 6} y={oySec(0) + 3} fill="#64748B" fontSize="8.5" fontFamily="IBM Plex Mono, monospace">
                  0%
                </text>
                <polyline fill="none" stroke="#64748B" strokeWidth="1.2" strokeDasharray="3 3" points={niftyLinePts} />
                <polyline
                  fill="none"
                  stroke={
                    sectorMovement.direction === 'RISING'
                      ? '#22C55E'
                      : sectorMovement.direction === 'FALLING'
                        ? '#EF4444'
                        : '#F59E0B'
                  }
                  strokeWidth="1.9"
                  points={secLinePts}
                />
                {/* Entry/Exit vertical guides on Sector sub-chart */}
                <line x1={oxAt(entryLocalIdx)} y1={oSecTop + 8} x2={oxAt(entryLocalIdx)} y2={oSecTop + oSecH} stroke="#38BDF8" strokeWidth="0.9" strokeDasharray="2 2" />
                <line x1={oxAt(exitLocalIdx)} y1={oSecTop + 8} x2={oxAt(exitLocalIdx)} y2={oSecTop + oSecH} stroke={isWin ? '#22C55E' : '#EF4444'} strokeWidth="0.9" strokeDasharray="2 2" />

                {/* Hover Crosshair & Hit Area */}
                {hoverIdx !== null && hoverIdx < optionChart.bars.length && (
                  <line
                    x1={oxAt(hoverIdx)}
                    y1={8}
                    x2={oxAt(hoverIdx)}
                    y2={oSecTop + oSecH}
                    stroke="#64748B"
                    strokeWidth="0.9"
                    strokeDasharray="2 2"
                  />
                )}
                <rect
                  x={padL}
                  y={0}
                  width={oPlotW}
                  height={oTotalH}
                  fill="transparent"
                  onMouseMove={(e) => {
                    const rect = e.currentTarget.getBoundingClientRect();
                    const relX = ((e.clientX - rect.left) / Math.max(1, rect.width)) * oPlotW;
                    const idx = Math.max(0, Math.min(optionChart.bars.length - 1, Math.floor(relX / oStepX)));
                    setHoverIdx(idx);
                  }}
                />
              </svg>
            </div>
          </div>
        )}
      </div>

      {/* All System Indicators Matrix (Entry vs Exit readings & Exact Execution Triggers) */}
      <div className="bg-[#0B111A] border border-[#1E293B] rounded-lg overflow-hidden">
        <div className="px-3.5 py-2.5 border-b border-[#1E293B] flex flex-wrap items-center justify-between gap-2">
          <div>
            <h4 className="text-xs font-semibold text-white">
              Complete System Indicators Snapshot — Entry vs Exit Execution
            </h4>
            <p className="text-[11px] text-[#94A3B8]">
              Every indicator tracked by Market AI across Trend, Order Flow, Momentum, Structural Levels, and Sector/NIFTY Macro
            </p>
          </div>
          <div className="flex items-center gap-3 text-[11px] font-mono">
            <span className="text-[#089981]">ENTRY TRIGGER</span>
            <span className="text-[#F59E0B]">EXIT TRIGGER</span>
            <span className="text-[#64748B]">CONTEXT</span>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-[#1E293B] text-[11px] text-[#94A3B8] bg-[#111827]/70">
                <th className="py-2 px-3">Indicator</th>
                <th className="py-2 px-3">Role in Trade</th>
                <th className="py-2 px-3">Reading at Entry ({trade.entryDate})</th>
                <th className="py-2 px-3">Reading at Exit ({trade.exitDate})</th>
                <th className="py-2 px-3 text-right">Bias</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#1E293B]/60">
              {systemIndicators.map((ind) => (
                <tr
                  key={ind.name}
                  className={
                    ind.usedForEntry || ind.usedForExit
                      ? 'bg-[#1E293B]/25 hover:bg-[#1E293B]/45'
                      : 'hover:bg-[#1E293B]/25'
                  }
                >
                  <td className="py-2 px-3 font-medium text-white whitespace-nowrap">{ind.name}</td>
                  <td className="py-2 px-3 font-mono text-[11px] whitespace-nowrap">
                    {ind.usedForEntry && ind.usedForExit ? (
                      <span className="text-[#38BDF8] font-semibold">ENTRY + EXIT</span>
                    ) : ind.usedForEntry ? (
                      <span className="text-[#089981] font-semibold">ENTRY TRIGGER</span>
                    ) : ind.usedForExit ? (
                      <span className="text-[#F59E0B] font-semibold">EXIT TRIGGER</span>
                    ) : (
                      <span className="text-[#64748B]">Context</span>
                    )}
                  </td>
                  <td className="py-2 px-3 font-mono text-[11px] text-[#CBD5E1]">{ind.entryReading}</td>
                  <td className="py-2 px-3 font-mono text-[11px] text-[#94A3B8]">{ind.exitReading}</td>
                  <td
                    className={`py-2 px-3 text-right font-mono text-[11px] font-semibold whitespace-nowrap ${
                      ind.status === 'BULLISH'
                        ? 'text-[#22C55E]'
                        : ind.status === 'BEARISH'
                          ? 'text-[#EF4444]'
                          : 'text-[#94A3B8]'
                    }`}
                  >
                    {ind.status}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
};
