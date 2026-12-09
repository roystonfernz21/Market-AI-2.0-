import React, { useMemo, useState } from 'react';
import {
  BarChart3,
  ChevronDown,
  ChevronRight,
  Eye,
  PlusCircle,
  Search,
  SlidersHorizontal,
  TrendingUp,
} from 'lucide-react';
import {
  AlphaScanOutput,
  AlphaScannerConfig,
  AlphaStockScanResult,
  TrajectoryDirection,
} from '../engine/alphaScanner';
import { LiveQuoteTick } from '../engine/liveStream';
import { NseFullUniversePayload, NseUniverseSecurity } from '../engine/nseFullUniverse';
import { NseSymbolPicker } from './NseSymbolPicker';

interface AlphaScannerViewProps {
  scanOutput: AlphaScanOutput;
  config: AlphaScannerConfig;
  isActiveSignalsStrategy: boolean;
  lastUpdateDisplay: string | null;
  openPositionsCount?: number;
  fullUniverse?: NseFullUniversePayload | null;
  loadedSymbols?: Set<string>;
  liveQuotes?: Record<string, LiveQuoteTick>;
  loadingSymbol?: string | null;
  onAddNseStockToScanner?: (sec: NseUniverseSecurity) => void;
  onActivateAsSignalsStrategy: () => void;
  onRunInBacktestLab: () => void;
  onOpenStrategyConfig: () => void;
  onOpenPortfolioPositions: () => void;
  onInspectSymbolOnChart: (symbol: string) => void;
  onTrackPaperRecommendation: (stock: AlphaStockScanResult) => void;
}

const fmtPrice = (v: number) =>
  `₹${v.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const fmtInr = (v: number) =>
  `${v < 0 ? '-' : ''}₹${Math.abs(Math.round(v)).toLocaleString('en-IN')}`;

function trajectoryText(t: TrajectoryDirection): string {
  switch (t) {
    case 'STRENGTHENING':
      return '↗ Strengthening';
    case 'TURNING_UP':
      return '↑ Turning Up';
    case 'ROLLING_OVER':
      return '↘ Rolling Over';
    case 'WEAKENING':
      return '↓ Weakening';
    default:
      return '→ Flat';
  }
}

function quadrantColor(q: string): string {
  if (q === 'IMPROVING') return 'text-[#38BDF8]';
  if (q === 'LEADING') return 'text-[#22C55E]';
  if (q === 'WEAKENING') return 'text-[#F59E0B]';
  return 'text-[#EF4444]';
}

export const AlphaScannerView: React.FC<AlphaScannerViewProps> = ({
  scanOutput,
  config,
  isActiveSignalsStrategy,
  lastUpdateDisplay,
  openPositionsCount = 0,
  fullUniverse = null,
  loadedSymbols,
  liveQuotes,
  loadingSymbol = null,
  onAddNseStockToScanner,
  onActivateAsSignalsStrategy,
  onRunInBacktestLab,
  onOpenStrategyConfig,
  onOpenPortfolioPositions,
  onInspectSymbolOnChart,
  onTrackPaperRecommendation,
}) => {
  const [scannerSearch, setScannerSearch] = useState('');
  const [scannerFilter, setScannerFilter] = useState<'ALL' | 'TOP_WEIGHTED' | 'QUALIFIED'>('TOP_WEIGHTED');
  const [expandedSymbol, setExpandedSymbol] = useState<string | null>(null);
  const [rejectedSearch, setRejectedSearch] = useState('');
  const [trackedNotice, setTrackedNotice] = useState<string | null>(null);

  const filteredScannerRows = useMemo(() => {
    const q = scannerSearch.trim().toLowerCase();
    return scanOutput.scannedStocks.filter((s) => {
      if (scannerFilter === 'TOP_WEIGHTED' && !s.stockRotation.isTopWeightedConstituent) {
        return false;
      }
      if (
        scannerFilter === 'QUALIFIED' &&
        s.verdict !== 'BUY CE' &&
        s.verdict !== 'BUY PE' &&
        s.verdict !== 'WATCHLIST'
      ) {
        return false;
      }
      if (!q) return true;
      return (
        s.symbol.toLowerCase().includes(q) ||
        s.sector.toLowerCase().includes(q) ||
        s.verdict.toLowerCase().includes(q)
      );
    });
  }, [scanOutput.scannedStocks, scannerSearch, scannerFilter]);

  const filteredRejectedRows = useMemo(() => {
    const q = rejectedSearch.trim().toLowerCase();
    if (!q) return scanOutput.rejectedStocks;
    return scanOutput.rejectedStocks.filter(
      (s) =>
        s.symbol.toLowerCase().includes(q) ||
        s.sector.toLowerCase().includes(q) ||
        s.rejectionReasons.some((r) => r.toLowerCase().includes(q))
    );
  }, [scanOutput.rejectedStocks, rejectedSearch]);

  const md = scanOutput.marketDirection;

  return (
    <div className="space-y-6">
      {/* Top Workspace Control Header */}
      <section className="bg-[#111827] border border-[#1E293B] rounded-lg p-4 flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1 min-w-0">
          <div className="flex flex-wrap items-center gap-2 text-xs text-[#94A3B8]">
            <h2 className="text-base font-bold text-white tracking-tight">
              NSE F&amp;O Alpha Scanner Engine
            </h2>
            <span>·</span>
            <span className="font-mono text-[#38BDF8]">{config.name}</span>
          </div>
          <p className="text-xs text-[#94A3B8] font-mono tabular-nums">
            Feed:{' '}
            <span className="text-[#CBD5E1]">
              {scanOutput.dataFeedMode === 'LIVE_REALTIME'
                ? 'Live NSE Stream'
                : scanOutput.dataFeedMode === 'DELAYED_POLL'
                  ? 'Delayed Public Poll'
                  : 'Cached Fallback'}
            </span>
            {lastUpdateDisplay ? ` · Updated ${lastUpdateDisplay}` : ''}
            {' · '}
            <span className="text-[#F59E0B]">Recommendations Only (Auto-Execution Disabled)</span>
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onOpenStrategyConfig}
            className="h-9 px-3 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 flex items-center gap-1.5 bg-[#0B111A] border border-[#334155] hover:border-[#38BDF8] text-[#E2E8F0]"
          >
            <SlidersHorizontal className="w-3.5 h-3.5 text-[#38BDF8]" />
            <span>Configure P1–P9 Rules</span>
          </button>
          <button
            type="button"
            onClick={onRunInBacktestLab}
            className="h-9 px-3 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 flex items-center gap-1.5 bg-[#0B111A] border border-[#334155] hover:border-[#38BDF8] text-[#E2E8F0]"
          >
            <BarChart3 className="w-3.5 h-3.5 text-[#38BDF8]" />
            <span>Backtest Strategy</span>
          </button>
          <button
            type="button"
            onClick={onActivateAsSignalsStrategy}
            className={`h-9 px-3.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 flex items-center gap-1.5 ${
              isActiveSignalsStrategy
                ? 'bg-[#089981]/20 border border-[#089981] text-[#34D399]'
                : 'bg-[#2563EB] hover:bg-[#1D4ED8] text-white'
            }`}
          >
            <TrendingUp className="w-3.5 h-3.5" />
            <span>
              {isActiveSignalsStrategy
                ? 'Active on Chart & Signals'
                : 'Apply to Chart & Signals'}
            </span>
          </button>
        </div>
      </section>

      {trackedNotice && (
        <div
          role="status"
          className="px-4 py-2.5 bg-[#089981]/15 border border-[#089981]/40 rounded-lg text-xs text-[#34D399] flex items-center justify-between"
        >
          <span>{trackedNotice}</span>
          <button
            type="button"
            onClick={onOpenPortfolioPositions}
            className="underline font-medium whitespace-nowrap"
          >
            Open Portfolio &amp; Execution ({openPositionsCount})
          </button>
        </div>
      )}

      {/* ==================== CENTRAL SCANNER DASHBOARD (SECTIONS A-F) ==================== */}
      <div className="space-y-6">
          {/* SECTION A: MARKET OVERVIEW (MODULE 1) */}
          <section
            aria-label="Section A: NIFTY Market Overview"
            className="bg-[#111827] border border-[#1E293B] rounded-lg p-4 space-y-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-[#CBD5E1]">
                A · NIFTY 50 Market Direction Overview (Module 1)
              </h3>
              <span className="text-xs font-mono text-[#94A3B8]">
                Execution Order: {scanOutput.executionOrder.slice(0, 4).map((c) => c.split('_')[0]).join(' -> ')} ...
              </span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3">
              <div className="p-3 bg-[#0B111A] border border-[#1E293B] rounded-md">
                <div className="text-[11px] text-[#94A3B8]">Overall Regime &amp; Option Eligibility</div>
                <div
                  className={`text-base font-bold font-mono mt-1 ${
                    md.overallDirection === 'BULLISH'
                      ? 'text-[#22C55E]'
                      : md.overallDirection === 'BEARISH'
                        ? 'text-[#EF4444]'
                        : 'text-[#F59E0B]'
                  }`}
                >
                  {md.overallDirection} · {md.eligibleOptionSide.replace(/_/g, ' ')}
                </div>
                <div className="text-[11px] text-[#94A3B8] mt-1">{md.explanation}</div>
              </div>

              <div className="p-3 bg-[#0B111A] border border-[#1E293B] rounded-md">
                <div className="text-[11px] text-[#94A3B8]">
                  Weekly NIFTY EMA ({config.marketDirection.emaLength1}/{config.marketDirection.emaLength2})
                </div>
                <div
                  className={`text-sm font-bold font-mono tabular-nums mt-1 ${
                    md.weekly.trend === 'BULLISH'
                      ? 'text-[#22C55E]'
                      : md.weekly.trend === 'BEARISH'
                        ? 'text-[#EF4444]'
                        : 'text-[#F59E0B]'
                  }`}
                >
                  {md.weekly.dataAvailable ? md.weekly.trend : 'DATA UNAVAILABLE'}
                </div>
                <div className="text-[11px] font-mono tabular-nums text-[#CBD5E1] mt-1">
                  EMA1 {md.weekly.ema1.toLocaleString('en-IN')} ({md.weekly.ema1Slope}) · EMA2{' '}
                  {md.weekly.ema2.toLocaleString('en-IN')}
                </div>
              </div>

              <div className="p-3 bg-[#0B111A] border border-[#1E293B] rounded-md">
                <div className="text-[11px] text-[#94A3B8]">
                  Daily NIFTY EMA ({config.marketDirection.emaLength1}/{config.marketDirection.emaLength2})
                </div>
                <div
                  className={`text-sm font-bold font-mono tabular-nums mt-1 ${
                    md.daily.trend === 'BULLISH'
                      ? 'text-[#22C55E]'
                      : md.daily.trend === 'BEARISH'
                        ? 'text-[#EF4444]'
                        : 'text-[#F59E0B]'
                  }`}
                >
                  {md.daily.dataAvailable ? md.daily.trend : 'DATA UNAVAILABLE'}
                </div>
                <div className="text-[11px] font-mono tabular-nums text-[#CBD5E1] mt-1">
                  EMA1 {md.daily.ema1.toLocaleString('en-IN')} ({md.daily.ema1Slope}) · EMA2{' '}
                  {md.daily.ema2.toLocaleString('en-IN')}
                </div>
              </div>

              <div className="p-3 bg-[#0B111A] border border-[#1E293B] rounded-md">
                <div className="text-[11px] text-[#94A3B8]">Pipeline Funnel Summary</div>
                <div className="text-sm font-bold font-mono tabular-nums text-white mt-1">
                  {scanOutput.qualifyingSectors.length}/{scanOutput.sectorRankings.length} Sectors ·{' '}
                  <span className="text-[#22C55E]">{scanOutput.recommendations.length} Buy</span> ·{' '}
                  <span className="text-[#F59E0B]">{scanOutput.watchlistStocks.length} Watch</span>
                </div>
                <div className="text-[11px] text-[#94A3B8] mt-1">
                  Conflict Policy:{' '}
                  {config.marketDirection.conflictHandling === 'NO_TRADE'
                    ? 'Strict NO TRADE'
                    : 'Reduced Confidence (0.75x)'}
                </div>
              </div>
            </div>
          </section>

          {/* SECTION D: ACTIONABLE TRADE RECOMMENDATIONS (PLACED HIGH FOR TRADER FOCUS) */}
          <section
            aria-label="Section D: Trade Recommendations"
            className="bg-[#111827] border border-[#1E293B] rounded-lg overflow-hidden"
          >
            <div className="px-4 py-3 border-b border-[#1E293B] flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-xs font-semibold uppercase tracking-wider text-[#CBD5E1]">
                  D · Actionable Trade Recommendations ({scanOutput.recommendations.length})
                </h3>
                <p className="text-xs text-[#94A3B8]">
                  Score &gt;= 70/100 + All Mandatory Gates Approved (NIFTY Trend, Structural R:R &gt;=
                  {config.targetSl.minRiskReward}:1, Liquid {config.options.strikeOffsetPct}%
                  Expected-Move Strike, Clear RSI Safety Net).
                </p>
              </div>
              <span className="text-xs font-mono text-[#F59E0B]">
                Manual Approval Required · No Auto-Orders
              </span>
            </div>

            {scanOutput.recommendations.length === 0 ? (
              <div className="p-6 text-center space-y-2">
                <p className="text-sm font-medium text-white">
                  No BUY CE / BUY PE setups currently pass all mandatory gates.
                </p>
                <p className="text-xs text-[#94A3B8] max-w-2xl mx-auto">
                  {md.conflictDetected
                    ? `NIFTY 50 Daily (${md.daily.trend}) vs Weekly (${md.weekly.trend}) trend conflict locked recommendations to NO TRADE. You can inspect Watchlist & Rejected Stocks below or switch conflict handling in Strategy Config.`
                    : `All ${scanOutput.scannedStocks.length} F&O stocks were evaluated against your ${config.conditions.filter((c) => c.enabled).length} enabled conditions. Inspect Section C (Stock Scanner) or Section F (Rejected Stocks) for exact gate reasons.`}
                </p>
                <button
                  type="button"
                  onClick={onOpenStrategyConfig}
                  className="mt-1 h-8 px-3 text-xs font-medium bg-[#0B111A] border border-[#334155] hover:border-[#38BDF8] text-[#38BDF8] rounded-md inline-flex items-center gap-1.5"
                >
                  <SlidersHorizontal className="w-3.5 h-3.5" />
                  <span>Adjust Strategy Thresholds</span>
                </button>
              </div>
            ) : (
              <div className="divide-y divide-[#1E293B]">
                {scanOutput.recommendations.map((stock) => {
                  const opt = stock.optionRecommendation;
                  const isCe = stock.verdict === 'BUY CE';
                  return (
                    <div
                      key={stock.symbol}
                      className="p-4 hover:bg-[#1E293B]/25 space-y-3"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="flex flex-wrap items-center gap-2.5">
                          <span
                            className={`font-mono text-xs font-bold px-2 py-0.5 rounded ${
                              isCe
                                ? 'bg-[#089981]/20 text-[#22C55E] border border-[#089981]/40'
                                : 'bg-[#7F1D1D]/30 text-[#EF4444] border border-[#EF4444]/40'
                            }`}
                          >
                            {stock.verdict}
                          </span>
                          <span className="text-sm font-bold text-white">{stock.symbol}</span>
                          <span className="text-xs text-[#94A3B8]">
                            {stock.sector} · #{stock.stockRotation.rankInSectorByWeight} Index Wt (
                            {stock.stockRotation.sectorIndexWeightPct.toFixed(1)}%)
                          </span>
                          <span className="text-xs font-mono tabular-nums text-[#38BDF8] font-semibold">
                            Score {stock.finalScore}/100 ({stock.tier})
                          </span>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            type="button"
                            onClick={() => onInspectSymbolOnChart(stock.symbol)}
                            className="h-8 px-3 text-xs font-medium bg-[#0B111A] border border-[#1E293B] hover:border-[#334155] text-[#E2E8F0] rounded-md flex items-center gap-1.5 whitespace-nowrap"
                          >
                            <Eye className="w-3.5 h-3.5" />
                            <span>Chart</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              onTrackPaperRecommendation(stock);
                              setTrackedNotice(
                                `Added ${opt?.contractLabel ?? stock.symbol} to Live Trade Monitor with Inverse RSI(6) Safety Net active.`
                              );
                            }}
                            className="h-8 px-3 text-xs font-medium bg-[#2563EB] hover:bg-[#1D4ED8] text-white rounded-md flex items-center gap-1.5 whitespace-nowrap"
                          >
                            <PlusCircle className="w-3.5 h-3.5" />
                            <span>Track Paper Trade</span>
                          </button>
                        </div>
                      </div>

                      {/* Underlying vs Option Levels Grid (Strictly Separate) */}
                      <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs font-mono tabular-nums">
                        <div className="p-2.5 bg-[#0B111A] border border-[#1E293B] rounded">
                          <div className="font-sans text-[11px] text-[#94A3B8] mb-1">
                            Underlying Structural Plan
                          </div>
                          <div className="text-white">
                            Entry {fmtPrice(stock.tradePlan.entryPrice)} · SL{' '}
                            <span className="text-[#EF4444]">
                              {fmtPrice(stock.tradePlan.stopLoss)}
                            </span>
                          </div>
                          <div className="text-[#22C55E]">
                            T1 {fmtPrice(stock.tradePlan.target1)} ({stock.tradePlan.riskReward1}:1) ·
                            T2 {fmtPrice(stock.tradePlan.target2)}
                          </div>
                          <div className="font-sans text-[11px] text-[#64748B] mt-0.5">
                            SL: {stock.tradePlan.stopLossSource} · T1: {stock.tradePlan.target1Source}
                          </div>
                        </div>

                        {opt && (
                          <div className="p-2.5 bg-[#0B111A] border border-[#1E293B] rounded">
                            <div className="font-sans text-[11px] text-[#94A3B8] mb-1">
                              Selected Option Contract ({opt.validation.strikeOffsetPct}% Move Offset)
                            </div>
                            <div className="text-[#38BDF8] font-semibold">
                              {opt.contractLabel} · Exp {opt.expiryDate}
                            </div>
                            <div className="text-white">
                              Prem {fmtPrice(opt.estimatedPremium)} · Lot {opt.lotSize} · Lot Val{' '}
                              {fmtInr(opt.totalLotValue)}
                            </div>
                            <div className="text-[#94A3B8]">
                              Opt Tgt {fmtPrice(opt.optionTargetPremium)} · Opt SL{' '}
                              {fmtPrice(opt.optionStopLossPremium)}
                            </div>
                          </div>
                        )}

                        {opt && (
                          <div className="p-2.5 bg-[#0B111A] border border-[#1E293B] rounded">
                            <div className="font-sans text-[11px] text-[#94A3B8] mb-1">
                              10-Point Liquidity &amp; Greeks Validation
                            </div>
                            <div className="text-[#CBD5E1]">
                              Vol {opt.validation.tradingVolume.toLocaleString('en-IN')} · OI{' '}
                              {opt.validation.openInterest.toLocaleString('en-IN')} (
                              {opt.validation.oiChangePct >= 0 ? '+' : ''}
                              {opt.validation.oiChangePct}%)
                            </div>
                            <div className="text-[#CBD5E1]">
                              Spread {opt.validation.bidAskSpreadPct}% · IV{' '}
                              {opt.validation.impliedVolatilityPct}% · Δ {opt.validation.delta} · Θ ₹
                              {opt.validation.theta}/d
                            </div>
                            {opt.validation.usedFallback && opt.validation.fallbackReason && (
                              <div className="font-sans text-[11px] text-[#F59E0B] mt-0.5">
                                Fallback from ₹{opt.calculatedStrike}: {opt.validation.fallbackReason}
                              </div>
                            )}
                          </div>
                        )}
                      </div>

                      <div className="text-xs text-[#94A3B8]">
                        <span className="text-[#CBD5E1] font-medium">Selection Reasons: </span>
                        {stock.selectionReasons.slice(0, 4).join(' · ')}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* SECTION B: SECTOR ROTATION (RRG + TRAJECTORY) */}
          <section
            aria-label="Section B: Sector Rotation"
            className="bg-[#111827] border border-[#1E293B] rounded-lg overflow-hidden"
          >
            <div className="px-4 py-3 border-b border-[#1E293B] flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-xs font-semibold uppercase tracking-wider text-[#CBD5E1]">
                  B · NSE Sector Rotation (RRG + Entry Date &amp; Trajectory)
                </h3>
                <p className="text-xs text-[#94A3B8]">
                  Ranked against NIFTY 50 (Lookback {config.sectorRotation.rrgLookback}D, Period{' '}
                  {config.sectorRotation.rrgPeriod}D). Priority #1: Freshly entered IMPROVING (&lt;=
                  {config.sectorRotation.freshEntryLookback}d).
                </p>
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-[#1E293B] bg-[#0B111A] text-[11px] text-[#94A3B8] uppercase">
                    <th className="py-2.5 px-3">Rank</th>
                    <th className="py-2.5 px-3">Sector</th>
                    <th className="py-2.5 px-3">RRG Quadrant</th>
                    <th className="py-2.5 px-3">Trajectory</th>
                    <th className="py-2.5 px-3 text-right">RS-Ratio</th>
                    <th className="py-2.5 px-3 text-right">RS-Momentum</th>
                    <th className="py-2.5 px-3">Quadrant Entry Date</th>
                    <th className="py-2.5 px-3 text-right">1W / 1M</th>
                    <th className="py-2.5 px-3">Qualification</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#1E293B] font-mono tabular-nums">
                  {scanOutput.sectorRankings.map((sec) => (
                    <tr key={sec.sector} className="hover:bg-[#1E293B]/35">
                      <td className="py-2.5 px-3 text-[#94A3B8]">#{sec.rank}</td>
                      <td className="py-2.5 px-3 font-sans font-semibold text-white">
                        {sec.sector}
                        {sec.justEnteredImproving && (
                          <span className="ml-2 font-mono text-[10px] text-[#38BDF8]">
                            FRESH ENTRY
                          </span>
                        )}
                      </td>
                      <td className={`py-2.5 px-3 font-semibold ${quadrantColor(sec.quadrant)}`}>
                        {sec.dataAvailable ? sec.quadrant : 'DATA UNAVAILABLE'}
                      </td>
                      <td className="py-2.5 px-3 font-sans text-[#CBD5E1]">
                        {trajectoryText(sec.trajectory)}
                      </td>
                      <td className="py-2.5 px-3 text-right text-white">
                        {sec.rsRatio.toFixed(2)}
                      </td>
                      <td className="py-2.5 px-3 text-right text-white">
                        {sec.rsMomentum.toFixed(2)}
                      </td>
                      <td className="py-2.5 px-3 text-[#CBD5E1]">
                        {sec.quadrantEntryDate}{' '}
                        {sec.dataAvailable && (
                          <span className="text-[#64748B]">({sec.barsInQuadrant}d)</span>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-right">
                        <span className={sec.change1W >= 0 ? 'text-[#22C55E]' : 'text-[#EF4444]'}>
                          {sec.change1W >= 0 ? '+' : ''}
                          {sec.change1W.toFixed(1)}%
                        </span>
                        <span className="text-[#475569] mx-1">/</span>
                        <span className={sec.change1M >= 0 ? 'text-[#22C55E]' : 'text-[#EF4444]'}>
                          {sec.change1M >= 0 ? '+' : ''}
                          {sec.change1M.toFixed(1)}%
                        </span>
                      </td>
                      <td className="py-2.5 px-3 font-sans">
                        {sec.qualifies ? (
                          <span className="text-[#22C55E] font-medium">Qualified</span>
                        ) : (
                          <span className="text-[#64748B]">Excluded</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          {/* SECTION C: STOCK SCANNER WITH EXPANDABLE EXPLAINABILITY */}
          <section
            aria-label="Section C: Stock Scanner"
            className="bg-[#111827] border border-[#1E293B] rounded-lg overflow-hidden"
          >
            <div className="px-4 py-3 border-b border-[#1E293B] flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-xs font-semibold uppercase tracking-wider text-[#CBD5E1]">
                  C · Stock Scanner &amp; Condition Explainability ({filteredScannerRows.length})
                </h3>
                <p className="text-xs text-[#94A3B8]">
                  Click any stock row to inspect the full step-by-step priority execution trace,
                  normalized weights, Weekly/Daily/Hourly OB status, and exact pass/fail reasons.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {onAddNseStockToScanner && fullUniverse && loadedSymbols && (
                  <NseSymbolPicker
                    universe={fullUniverse}
                    loadedSymbols={loadedSymbols}
                    liveQuotes={liveQuotes}
                    loadingSymbol={loadingSymbol}
                    mode="add"
                    ariaLabel="Add any NSE stock to Alpha Scanner"
                    placeholder={`+ Scan any of ${fullUniverse.totalCount.toLocaleString('en-IN')} NSE stocks...`}
                    className="w-64"
                    onSelectSecurity={(sec) => {
                      onAddNseStockToScanner(sec);
                      setScannerFilter('ALL');
                      setScannerSearch(sec.symbol);
                    }}
                  />
                )}
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-[#64748B] absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={scannerSearch}
                    onChange={(e) => setScannerSearch(e.target.value)}
                    placeholder="Filter stock or sector..."
                    className="h-8 pl-8 pr-3 text-xs bg-[#0B111A] border border-[#1E293B] rounded text-white focus:border-[#38BDF8] focus:outline-none w-44"
                  />
                </div>
                <select
                  aria-label="Filter scanned stocks"
                  value={scannerFilter}
                  onChange={(e) =>
                    setScannerFilter(e.target.value as 'ALL' | 'TOP_WEIGHTED' | 'QUALIFIED')
                  }
                  className="h-8 px-2.5 text-xs bg-[#0B111A] border border-[#1E293B] rounded text-white"
                >
                  <option value="TOP_WEIGHTED">
                    Top-{config.stockRotation.topStocksPerSector} Sector Weighted
                  </option>
                  <option value="QUALIFIED">Actionable &amp; Watchlist Only</option>
                  <option value="ALL">All {scanOutput.scannedStocks.length} F&amp;O Stocks</option>
                </select>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-[#1E293B] bg-[#0B111A] text-[11px] text-[#94A3B8] uppercase">
                    <th className="py-2.5 px-3">Stock</th>
                    <th className="py-2.5 px-3">Sector · Idx Wt</th>
                    <th className="py-2.5 px-3">Stock RRG</th>
                    <th className="py-2.5 px-3">Weekly OB</th>
                    <th className="py-2.5 px-3">Daily OB</th>
                    <th className="py-2.5 px-3">Volume Dot</th>
                    <th className="py-2.5 px-3">RSI(6) Div</th>
                    <th className="py-2.5 px-3 text-right">R:R</th>
                    <th className="py-2.5 px-3 text-right">Score</th>
                    <th className="py-2.5 px-3">Verdict</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#1E293B]">
                  {filteredScannerRows.map((s) => {
                    const isOpen = expandedSymbol === s.symbol;
                    return (
                      <React.Fragment key={s.symbol}>
                        <tr
                          onClick={() => setExpandedSymbol(isOpen ? null : s.symbol)}
                          className="hover:bg-[#1E293B]/40 cursor-pointer"
                        >
                          <td className="py-2.5 px-3 font-semibold text-white whitespace-nowrap">
                            <span className="inline-flex items-center gap-1.5">
                              {isOpen ? (
                                <ChevronDown className="w-3.5 h-3.5 text-[#38BDF8]" />
                              ) : (
                                <ChevronRight className="w-3.5 h-3.5 text-[#64748B]" />
                              )}
                              <span>{s.symbol}</span>
                            </span>
                            <div className="pl-5 text-[11px] font-mono tabular-nums text-[#94A3B8]">
                              {fmtPrice(s.ltp)}{' '}
                              <span
                                className={s.changePct >= 0 ? 'text-[#22C55E]' : 'text-[#EF4444]'}
                              >
                                {s.changePct >= 0 ? '+' : ''}
                                {s.changePct.toFixed(1)}%
                              </span>
                            </div>
                          </td>
                          <td className="py-2.5 px-3 whitespace-nowrap">
                            <div className="text-[#E2E8F0]">{s.sector}</div>
                            <div className="text-[11px] font-mono tabular-nums text-[#94A3B8]">
                              #{s.stockRotation.rankInSectorByWeight} ·{' '}
                              {s.stockRotation.sectorIndexWeightPct.toFixed(2)}%
                            </div>
                          </td>
                          <td className="py-2.5 px-3 whitespace-nowrap">
                            <div
                              className={`font-mono font-semibold ${quadrantColor(s.stockRotation.quadrant)}`}
                            >
                              {s.stockRotation.quadrant}
                            </div>
                            <div className="text-[11px] text-[#94A3B8]">
                              {trajectoryText(s.stockRotation.trajectory)}
                            </div>
                          </td>
                          <td className="py-2.5 px-3 font-mono text-[11px] whitespace-nowrap">
                            {!s.orderBlocks.weekly.dataAvailable ? (
                              <span className="text-[#64748B]">DATA UNAVAIL</span>
                            ) : s.orderBlocks.weekly.hasAlignedOb ? (
                              <span className="text-[#22C55E]">
                                {s.orderBlocks.weekly.obType}
                                {s.orderBlocks.weekly.hasRoystonVolumeDot ? ' + DOT' : ''}
                              </span>
                            ) : (
                              <span className="text-[#64748B]">None</span>
                            )}
                          </td>
                          <td className="py-2.5 px-3 font-mono text-[11px] whitespace-nowrap">
                            {!s.orderBlocks.daily.dataAvailable ? (
                              <span className="text-[#64748B]">DATA UNAVAIL</span>
                            ) : s.orderBlocks.daily.hasAlignedOb ? (
                              <span className="text-[#38BDF8]">
                                {s.orderBlocks.daily.obType}
                                {s.orderBlocks.daily.hasRoystonVolumeDot ? ' + DOT' : ''}
                              </span>
                            ) : (
                              <span className="text-[#64748B]">None</span>
                            )}
                          </td>
                          <td className="py-2.5 px-3 font-mono text-[11px] whitespace-nowrap">
                            {s.volumeConfirmation.confirmed ? (
                              <span
                                className={
                                  s.volumeConfirmation.signalType === 'GREEN_DOT'
                                    ? 'text-[#22C55E]'
                                    : 'text-[#EF4444]'
                                }
                              >
                                {s.volumeConfirmation.timeframe}{' '}
                                {s.volumeConfirmation.signalType === 'GREEN_DOT'
                                  ? 'Green Dot'
                                  : 'Red Dot'}{' '}
                                ({s.volumeConfirmation.volRatio20.toFixed(1)}x)
                              </span>
                            ) : (
                              <span className="text-[#64748B]">None</span>
                            )}
                          </td>
                          <td className="py-2.5 px-3 font-mono text-[11px] whitespace-nowrap">
                            {s.rsiDivergence.hasOppositeWarning ? (
                              <span className="text-[#EF4444]">Opposite Div</span>
                            ) : s.rsiDivergence.hasConfluence ? (
                              <span className="text-[#22C55E]">1W+1D Conf</span>
                            ) : s.rsiDivergence.weekly.hasConfirmedAligned ? (
                              <span className="text-[#22C55E]">
                                1W ({s.rsiDivergence.weekly.freshness.replace('_', ' ')})
                              </span>
                            ) : s.rsiDivergence.daily.hasConfirmedAligned ? (
                              <span className="text-[#38BDF8]">
                                1D ({s.rsiDivergence.daily.freshness.replace('_', ' ')})
                              </span>
                            ) : (
                              <span className="text-[#64748B]">None</span>
                            )}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                            {s.tradePlan.riskReward1 > 0 ? (
                              <span
                                className={
                                  s.tradePlan.valid ? 'text-[#22C55E]' : 'text-[#F59E0B]'
                                }
                              >
                                {s.tradePlan.riskReward1}:1
                              </span>
                            ) : (
                              <span className="text-[#64748B]">—</span>
                            )}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums font-bold text-white whitespace-nowrap">
                            {s.finalScore}
                          </td>
                          <td className="py-2.5 px-3 font-mono font-semibold whitespace-nowrap">
                            <span
                              className={
                                s.verdict === 'BUY CE'
                                  ? 'text-[#22C55E]'
                                  : s.verdict === 'BUY PE'
                                    ? 'text-[#EF4444]'
                                    : s.verdict === 'WATCHLIST'
                                      ? 'text-[#F59E0B]'
                                      : 'text-[#64748B]'
                              }
                            >
                              {s.verdict}
                            </span>
                          </td>
                        </tr>

                        {/* Expandable Full Explainability Trace */}
                        {isOpen && (
                          <tr className="bg-[#0B111A]">
                            <td colSpan={10} className="p-4 space-y-3">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="text-xs font-semibold text-white">
                                  {s.symbol} · Full Priority-Ordered Condition Explainability Trace
                                  <span className="ml-2 font-mono text-[#38BDF8]">
                                    ({s.orderBlocks.hierarchyLabel})
                                  </span>
                                </div>
                                <div className="flex items-center gap-2">
                                  <span className="text-[11px] font-mono text-[#94A3B8]">
                                    Hourly OB:{' '}
                                    {s.orderBlocks.hourly.dataAvailable
                                      ? s.orderBlocks.hourly.summary
                                      : 'DATA UNAVAILABLE (0 pts awarded)'}
                                  </span>
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      onInspectSymbolOnChart(s.symbol);
                                    }}
                                    className="h-7 px-2.5 text-[11px] font-medium bg-[#1E293B] hover:bg-[#334155] text-white rounded"
                                  >
                                    Open on Chart
                                  </button>
                                </div>
                              </div>

                              <div className="grid grid-cols-1 md:grid-cols-3 gap-2 text-xs">
                                {s.executionTrace.map((tr) => (
                                  <div
                                    key={tr.conditionId}
                                    className="p-2.5 bg-[#111827] border border-[#1E293B] rounded space-y-1"
                                  >
                                    <div className="flex items-center justify-between gap-2">
                                      <span className="font-medium text-white">
                                        <span className="font-mono text-[#64748B] mr-1">
                                          P{tr.priority}
                                        </span>
                                        {tr.label}
                                      </span>
                                      <span
                                        className={`font-mono tabular-nums text-[11px] font-semibold ${
                                          !tr.enabled
                                            ? 'text-[#64748B]'
                                            : tr.passed
                                              ? 'text-[#22C55E]'
                                              : tr.mandatory
                                                ? 'text-[#EF4444]'
                                                : 'text-[#F59E0B]'
                                        }`}
                                      >
                                        {!tr.enabled
                                          ? 'OFF'
                                          : tr.normalizedWeight > 0
                                            ? `${tr.earnedPoints.toFixed(1)}/${tr.normalizedWeight.toFixed(1)}`
                                            : tr.passed
                                              ? 'PASS'
                                              : 'FAIL'}
                                      </span>
                                    </div>
                                    <div className="text-[11px] text-[#94A3B8] leading-snug">
                                      {tr.detail}
                                    </div>
                                  </div>
                                ))}
                              </div>
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>

          {/* SECTION F: REJECTED STOCKS WITH EXPLICIT FAILED CONDITIONS */}
          <section
            aria-label="Section F: Rejected Stocks"
            className="bg-[#111827] border border-[#1E293B] rounded-lg overflow-hidden"
          >
            <div className="px-4 py-3 border-b border-[#1E293B] flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-xs font-semibold uppercase tracking-wider text-[#CBD5E1]">
                  F · Rejected Stocks ({filteredRejectedRows.length})
                </h3>
                <p className="text-xs text-[#94A3B8]">
                  Transparent audit of every stock excluded by mandatory gates, sector weight cut,
                  R:R validation, or missing confirmations.
                </p>
              </div>
              <input
                type="text"
                value={rejectedSearch}
                onChange={(e) => setRejectedSearch(e.target.value)}
                placeholder="Search rejected stock or reason..."
                className="h-8 px-3 text-xs bg-[#0B111A] border border-[#1E293B] rounded text-white focus:border-[#38BDF8] focus:outline-none w-56"
              />
            </div>
            <div className="overflow-x-auto max-h-80 overflow-y-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead className="sticky top-0 bg-[#0B111A] border-b border-[#1E293B] text-[11px] text-[#94A3B8] uppercase">
                  <tr>
                    <th className="py-2 px-3">Stock</th>
                    <th className="py-2 px-3">Sector</th>
                    <th className="py-2 px-3 text-right">Score</th>
                    <th className="py-2 px-3">Failed Condition(s)</th>
                    <th className="py-2 px-3">Missing Confirmation</th>
                    <th className="py-2 px-3">Primary Rejection Reason</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#1E293B]">
                  {filteredRejectedRows.slice(0, 35).map((s) => (
                    <tr key={s.symbol} className="hover:bg-[#1E293B]/30">
                      <td className="py-2 px-3 font-semibold text-white whitespace-nowrap">
                        {s.symbol}
                      </td>
                      <td className="py-2 px-3 text-[#CBD5E1] whitespace-nowrap">{s.sector}</td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums text-[#94A3B8]">
                        {s.finalScore}
                      </td>
                      <td className="py-2 px-3 text-[#FCA5A5]">
                        {s.failedConditions.length > 0 ? s.failedConditions.join(', ') : 'Score < 55'}
                      </td>
                      <td className="py-2 px-3 text-[#F59E0B] max-w-xs truncate">
                        {s.missingConfirmations[0] ?? '—'}
                      </td>
                      <td className="py-2 px-3 text-[#94A3B8] max-w-md truncate">
                        {s.rejectionReasons[0] ?? 'Below Watchlist threshold'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
      </div>
    </div>
  );
};
