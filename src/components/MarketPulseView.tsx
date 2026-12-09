import React, { useMemo, useState } from 'react';
import {
  Activity,
  ArrowDownRight,
  ArrowUpRight,
  BarChart3,
  ChevronRight,
  Layers,
  ShieldAlert,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';
import {
  FoOrderFlowRow,
  IndexExpectedRange,
  MarketPulseSnapshot,
  SectorMoneyFlowRow,
} from '../engine/marketPulse';
import { SectorName } from '../engine/types';

type PulseSubView = 'OVERVIEW' | 'SECTOR_FLOW' | 'ORDER_FLOW';
type FlowFilter = 'ALL' | 'ACCUMULATION' | 'DISTRIBUTION' | 'GREEN_DOT' | 'OB_ACTIVE';

interface MarketPulseViewProps {
  pulse: MarketPulseSnapshot;
  onInspectSymbol: (symbol: string) => void;
  onOpenSectorRotation: () => void;
  onOpenAlphaScanner: () => void;
  onOpenAllNseDirectory?: () => void;
}

function formatCr(val: number, signed = false): string {
  const abs = Math.abs(val);
  const str = abs >= 1000 ? `${(abs / 1000).toFixed(2)}k` : abs.toFixed(1);
  if (!signed) return `₹${str} Cr`;
  return `${val >= 0 ? '+' : '-'}₹${str} Cr`;
}

function IndexRangeCard({
  range,
  onInspect,
}: {
  range: IndexExpectedRange;
  onInspect: (sym: string) => void;
}) {
  const isUp = range.changePct >= 0;
  const span = Math.max(1, range.callWallStrike - range.putWallStrike);
  const expLowPct = Math.max(2, Math.min(98, ((range.expectedLow - range.putWallStrike) / span) * 100));
  const expHighPct = Math.max(
    expLowPct + 4,
    Math.min(98, ((range.expectedHigh - range.putWallStrike) / span) * 100)
  );

  return (
    <div className="bg-[#111827] border border-[#1E293B] rounded-lg p-4 flex flex-col justify-between gap-3">
      <div className="flex items-start justify-between gap-2">
        <div>
          <div className="flex items-center gap-2">
            <span className="text-xs font-semibold uppercase tracking-wider text-[#94A3B8]">
              {range.label}
            </span>
            <span className="text-[11px] font-mono text-[#64748B]">Option Implied Band</span>
          </div>
          <div className="mt-1 flex items-baseline gap-2.5 font-mono tabular-nums">
            <span className="text-xl font-semibold text-white">
              {range.spot.toLocaleString('en-IN', { minimumFractionDigits: 2 })}
            </span>
            <span
              className={`text-xs font-semibold inline-flex items-center gap-0.5 ${
                isUp ? 'text-[#22C55E]' : 'text-[#EF4444]'
              }`}
            >
              {isUp ? <ArrowUpRight className="w-3.5 h-3.5" /> : <ArrowDownRight className="w-3.5 h-3.5" />}
              {isUp ? '+' : ''}
              {range.changePct.toFixed(2)}%
            </span>
          </div>
        </div>
        <button
          type="button"
          onClick={() => onInspect(range.symbol)}
          className="text-[11px] font-medium text-[#38BDF8] hover:text-white inline-flex items-center gap-0.5 whitespace-nowrap shrink-0"
        >
          Open Chart
          <ChevronRight className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Put Support Wall -> Expected Move -> Call Resistance Wall bar */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between text-[11px] font-mono tabular-nums">
          <span className="text-[#22C55E]">Put Wall {range.putWallStrike.toLocaleString('en-IN')}</span>
          <span className="text-[#94A3B8]">
            ±{range.expectedMovePts} pts ({range.expectedMovePct}%)
          </span>
          <span className="text-[#EF4444]">Call Wall {range.callWallStrike.toLocaleString('en-IN')}</span>
        </div>

        <div className="relative h-3 bg-[#0B111A] border border-[#1E293B] rounded overflow-hidden">
          {/* Expected straddle band highlight */}
          <div
            className="absolute top-0 bottom-0 bg-[#2563EB]/30 border-x border-[#38BDF8]/60"
            style={{
              left: `${expLowPct}%`,
              width: `${Math.max(4, expHighPct - expLowPct)}%`,
            }}
          />
          {/* Spot marker */}
          <div
            className="absolute top-0 bottom-0 w-1 bg-white shadow-[0_0_8px_rgba(255,255,255,0.85)]"
            style={{ left: `calc(${range.spotPositionPct}% - 2px)` }}
          />
        </div>

        <div className="flex items-center justify-between text-[11px] text-[#94A3B8]">
          <span className="font-mono tabular-nums">
            Exp Range: {range.expectedLow.toLocaleString('en-IN', { maximumFractionDigits: 0 })} –{' '}
            {range.expectedHigh.toLocaleString('en-IN', { maximumFractionDigits: 0 })}
          </span>
          <span className="text-[#CBD5E1] font-medium">{range.biasLabel}</span>
        </div>
      </div>
    </div>
  );
}

function VixSparkline({ points, regime }: { points: number[]; regime: string }) {
  if (points.length < 2) return null;
  const w = 180;
  const h = 42;
  const min = Math.min(...points) - 0.5;
  const max = Math.max(...points) + 0.5;
  const span = Math.max(0.5, max - min);
  const path = points
    .map((val, idx) => {
      const x = (idx / (points.length - 1)) * w;
      const y = h - ((val - min) / span) * (h - 6) - 3;
      return `${idx === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');

  const stroke =
    regime === 'CALM'
      ? '#22C55E'
      : regime === 'NORMAL'
        ? '#38BDF8'
        : regime === 'ELEVATED'
          ? '#F59E0B'
          : '#EF4444';

  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="w-full h-11 overflow-visible" aria-hidden="true">
      <path d={path} fill="none" stroke={stroke} strokeWidth={1.75} />
    </svg>
  );
}

export const MarketPulseView: React.FC<MarketPulseViewProps> = ({
  pulse,
  onInspectSymbol,
  onOpenSectorRotation,
  onOpenAlphaScanner,
  onOpenAllNseDirectory,
}) => {
  const [subView, setSubView] = useState<PulseSubView>('OVERVIEW');
  const [selectedSector, setSelectedSector] = useState<SectorName | 'ALL'>('ALL');
  const [flowFilter, setFlowFilter] = useState<FlowFilter>('ALL');

  const maxAbsSectorFlow = useMemo(
    () => Math.max(10, ...pulse.sectorFlows.map((s) => Math.abs(s.netFlowCr))),
    [pulse.sectorFlows]
  );

  const filteredOrderFlow = useMemo(() => {
    return pulse.orderFlowRows.filter((row) => {
      if (selectedSector !== 'ALL' && row.sector !== selectedSector) return false;
      if (flowFilter === 'ACCUMULATION') return row.flowTag === 'ACCUMULATION';
      if (flowFilter === 'DISTRIBUTION') return row.flowTag === 'DISTRIBUTION';
      if (flowFilter === 'GREEN_DOT') return row.roystonDot === 'GREEN_DOT';
      if (flowFilter === 'OB_ACTIVE') return row.obState !== 'NONE';
      return true;
    });
  }, [pulse.orderFlowRows, selectedSector, flowFilter]);

  const moodAccent =
    pulse.moodTone === 'BULLISH'
      ? 'text-[#22C55E]'
      : pulse.moodTone === 'BEARISH'
        ? 'text-[#EF4444]'
        : 'text-[#F59E0B]';

  const moodBarColor =
    pulse.moodTone === 'BULLISH'
      ? 'bg-[#22C55E]'
      : pulse.moodTone === 'BEARISH'
        ? 'bg-[#EF4444]'
        : 'bg-[#F59E0B]';

  const vixTone =
    pulse.vixProfile.regime === 'CALM'
      ? 'text-[#22C55E]'
      : pulse.vixProfile.regime === 'NORMAL'
        ? 'text-[#38BDF8]'
        : pulse.vixProfile.regime === 'ELEVATED'
          ? 'text-[#F59E0B]'
          : 'text-[#EF4444]';

  const handleDrillSector = (sector: SectorName) => {
    setSelectedSector(sector);
    setSubView('ORDER_FLOW');
  };

  return (
    <div className="space-y-5">
      {/* Pulse View Navigation Header */}
      <section className="bg-[#111827] border border-[#1E293B] rounded-lg px-4 py-3 flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <Activity className="w-4 h-4 text-[#38BDF8]" />
            <h2 className="text-sm font-semibold text-white">NSE Market Pulse Intelligence</h2>
          </div>
          <p className="text-xs text-[#94A3B8] mt-0.5">
            Top-down session mood, option-implied index bands, India VIX regime, sector money flow &amp; F&amp;O order flow
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div
            role="tablist"
            aria-label="Market Pulse views"
            className="flex items-center gap-1 p-1 bg-[#0B111A] border border-[#1E293B] rounded-md"
          >
            {(
              [
                { id: 'OVERVIEW', label: 'Overview' },
                { id: 'SECTOR_FLOW', label: 'Sector Money Flow' },
                { id: 'ORDER_FLOW', label: `F&O Order Flow (${pulse.orderFlowRows.length})` },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={subView === tab.id}
                onClick={() => setSubView(tab.id)}
                className={`px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                  subView === tab.id
                    ? 'bg-[#2563EB] text-white'
                    : 'text-[#94A3B8] hover:text-white'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={onOpenAlphaScanner}
            className="h-8 px-3 text-xs font-medium text-[#CBD5E1] bg-[#0B111A] border border-[#1E293B] hover:border-[#38BDF8] hover:text-white rounded-md transition-colors whitespace-nowrap shrink-0"
          >
            18-Step Scanner
          </button>
        </div>
      </section>

      {/* ==================== TOP BRIEFING STRIP: MOOD SCORE + PLAIN-ENGLISH NARRATIVE ==================== */}
      <section className="grid grid-cols-1 xl:grid-cols-12 gap-4">
        <div className="xl:col-span-7 bg-[#111827] border border-[#1E293B] rounded-lg p-5 flex flex-col justify-between gap-4">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="space-y-1.5 min-w-0 flex-1">
              <div className="flex items-center gap-2 text-[11px] font-mono uppercase tracking-wider text-[#94A3B8]">
                <span>Session Mood Brief</span>
                <span className="text-[#334155]">·</span>
                <span className={moodAccent}>{pulse.moodLabel}</span>
              </div>
              <h3 className="text-base sm:text-lg font-semibold text-white leading-snug">
                {pulse.headlineNarrative}
              </h3>
              <p className="text-xs text-[#94A3B8] leading-relaxed">{pulse.subNarrative}</p>
            </div>

            <div className="text-right shrink-0 pl-3 border-l border-[#1E293B]">
              <div className="text-[11px] uppercase tracking-wider text-[#94A3B8]">Mood Score</div>
              <div className={`text-3xl font-mono font-bold tabular-nums leading-none mt-1 ${moodAccent}`}>
                {pulse.moodScore}
                <span className="text-sm text-[#64748B] font-normal">/100</span>
              </div>
            </div>
          </div>

          {/* Segmented Mood & Breadth Meter */}
          <div className="space-y-2">
            <div className="h-2 w-full bg-[#0B111A] border border-[#1E293B] rounded overflow-hidden">
              <div
                className={`h-full transition-all ${moodBarColor}`}
                style={{ width: `${pulse.moodScore}%` }}
              />
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-1 text-xs font-mono tabular-nums">
              <div>
                <span className="block font-sans text-[11px] text-[#64748B]">F&amp;O Breadth</span>
                <span className="text-[#22C55E] font-semibold">{pulse.breadth.advances}↑</span>
                <span className="text-[#475569] mx-1">/</span>
                <span className="text-[#EF4444] font-semibold">{pulse.breadth.declines}↓</span>
                <span className="text-[#94A3B8] ml-1.5">({pulse.breadth.advancePct}%)</span>
              </div>
              <div>
                <span className="block font-sans text-[11px] text-[#64748B]">Net Money Flow</span>
                <span
                  className={`font-semibold ${
                    pulse.moneyFlow.netFlowCr >= 0 ? 'text-[#22C55E]' : 'text-[#EF4444]'
                  }`}
                >
                  {formatCr(pulse.moneyFlow.netFlowCr, true)}
                </span>
              </div>
              <div>
                <span className="block font-sans text-[11px] text-[#64748B]">Buy Dominance</span>
                <span className="text-white font-semibold">{pulse.moneyFlow.buyDominancePct}%</span>
              </div>
              <div>
                <span className="block font-sans text-[11px] text-[#64748B]">Active Order Flow</span>
                <span className="text-[#089981] font-semibold">{pulse.greenDotCount} Dots</span>
                <span className="text-[#475569] mx-1">·</span>
                <span className="text-[#38BDF8]">{pulse.bullishObCount} OB</span>
              </div>
            </div>
          </div>
        </div>

        {/* India VIX Nervousness Panel */}
        <div className="xl:col-span-5 bg-[#111827] border border-[#1E293B] rounded-lg p-5 flex flex-col justify-between gap-3">
          <div className="flex items-start justify-between gap-3">
            <div>
              <div className="flex items-center gap-1.5 text-[11px] font-mono uppercase tracking-wider text-[#94A3B8]">
                <ShieldAlert className="w-3.5 h-3.5 text-[#38BDF8]" />
                <span>India VIX Nervousness</span>
              </div>
              <div className="mt-1 flex items-baseline gap-2.5 font-mono tabular-nums">
                <span className="text-2xl font-bold text-white">
                  {pulse.vixProfile.vix.toFixed(2)}
                </span>
                <span className={`text-xs font-semibold ${vixTone}`}>
                  {pulse.vixProfile.regimeLabel}
                </span>
              </div>
            </div>
            <div className="text-right font-mono tabular-nums text-[11px]">
              <div className="text-[#94A3B8]">1Y Percentile</div>
              <div className="text-white font-semibold text-sm">{pulse.vixProfile.percentile1Y}%ile</div>
            </div>
          </div>

          <VixSparkline points={pulse.vixProfile.sparkline30D} regime={pulse.vixProfile.regime} />

          <div className="grid grid-cols-3 gap-2 pt-2 border-t border-[#1E293B] text-xs font-mono tabular-nums">
            <div>
              <span className="block font-sans text-[11px] text-[#64748B]">Implied 1D Move</span>
              <span className="text-white font-semibold">±{pulse.vixProfile.impliedDailyMovePct}%</span>
            </div>
            <div>
              <span className="block font-sans text-[11px] text-[#64748B]">Realized 20D Vol</span>
              <span className="text-[#CBD5E1]">{pulse.vixProfile.realizedVol20DPct}%</span>
            </div>
            <div className="text-right">
              <span className="block font-sans text-[11px] text-[#64748B]">Option Pricing</span>
              <span
                className={`font-semibold ${
                  pulse.vixProfile.ivVsRvLabel === 'OPTIONS RICH'
                    ? 'text-[#F59E0B]'
                    : pulse.vixProfile.ivVsRvLabel === 'OPTIONS CHEAP'
                      ? 'text-[#22C55E]'
                      : 'text-[#38BDF8]'
                }`}
              >
                {pulse.vixProfile.ivVsRvLabel}
              </span>
            </div>
          </div>
        </div>
      </section>

      {/* ==================== VIEW 1: OVERVIEW ==================== */}
      {subView === 'OVERVIEW' && (
        <div className="space-y-5">
          {/* NIFTY 50 & BANK NIFTY Option-Implied Expected Range */}
          <section className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <IndexRangeCard range={pulse.niftyRange} onInspect={onInspectSymbol} />
            <IndexRangeCard range={pulse.bankNiftyRange} onInspect={onInspectSymbol} />
          </section>

          {/* Sector Money Flow Summary + Top Inflow / Outflow Leaders */}
          <section className="grid grid-cols-1 xl:grid-cols-12 gap-4">
            {/* Sector Net Money Flow Bars */}
            <div className="xl:col-span-7 bg-[#111827] border border-[#1E293B] rounded-lg p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-semibold text-white">Sector Money Flow Map</h3>
                  <p className="text-xs text-[#94A3B8]">
                    Estimated net institutional flow (₹ Cr) across NSE F&amp;O sectors — click any sector to drill down
                  </p>
                </div>
                <button
                  type="button"
                  onClick={onOpenSectorRotation}
                  className="text-xs font-medium text-[#38BDF8] hover:text-white inline-flex items-center gap-1 whitespace-nowrap shrink-0"
                >
                  RRG Quadrant
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>

              <div className="divide-y divide-[#1E293B]">
                {pulse.sectorFlows.map((sec: SectorMoneyFlowRow) => {
                  const pctWidth = Math.max(4, Math.min(100, (Math.abs(sec.netFlowCr) / maxAbsSectorFlow) * 100));
                  const positive = sec.netFlowCr >= 0;
                  return (
                    <button
                      key={sec.sector}
                      type="button"
                      onClick={() => handleDrillSector(sec.sector)}
                      className="w-full py-2.5 px-2 -mx-2 rounded hover:bg-[#1E293B]/45 transition-colors grid grid-cols-12 items-center gap-2 text-left"
                    >
                      <div className="col-span-4 sm:col-span-3 min-w-0">
                        <div className="text-xs font-semibold text-white truncate">{sec.sector}</div>
                        <div className="text-[11px] font-mono text-[#64748B]">
                          {sec.advances}↑/{sec.declines}↓ · {sec.quadrant}
                        </div>
                      </div>

                      <div className="col-span-4 sm:col-span-5">
                        <div className="h-2.5 bg-[#0B111A] border border-[#1E293B] rounded overflow-hidden">
                          <div
                            className={`h-full ${positive ? 'bg-[#089981]' : 'bg-[#F23645]'}`}
                            style={{ width: `${pctWidth}%` }}
                          />
                        </div>
                      </div>

                      <div className="col-span-2 text-right font-mono tabular-nums text-xs">
                        <span className={positive ? 'text-[#22C55E] font-semibold' : 'text-[#EF4444] font-semibold'}>
                          {formatCr(sec.netFlowCr, true)}
                        </span>
                      </div>

                      <div className="col-span-2 text-right font-mono tabular-nums text-xs">
                        <span className={sec.avgChangePct >= 0 ? 'text-[#22C55E]' : 'text-[#EF4444]'}>
                          {sec.avgChangePct >= 0 ? '+' : ''}
                          {sec.avgChangePct.toFixed(2)}%
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Strongest F&O Inflows & Outflows */}
            <div className="xl:col-span-5 space-y-4">
              <div className="bg-[#111827] border border-[#1E293B] rounded-lg p-4">
                <div className="flex items-center justify-between mb-2.5">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-white">
                    <TrendingUp className="w-4 h-4 text-[#22C55E]" />
                    <span>Top F&amp;O Money Inflows</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedSector('ALL');
                      setFlowFilter('ACCUMULATION');
                      setSubView('ORDER_FLOW');
                    }}
                    className="text-[11px] text-[#38BDF8] hover:text-white"
                  >
                    View all
                  </button>
                </div>
                <div className="divide-y divide-[#1E293B] text-xs font-mono tabular-nums">
                  {pulse.topInflows.map((row) => (
                    <button
                      key={row.symbol}
                      type="button"
                      onClick={() => onInspectSymbol(row.symbol)}
                      className="w-full py-2 flex items-center justify-between gap-2 hover:bg-[#1E293B]/40 px-1.5 -mx-1.5 rounded text-left"
                    >
                      <div className="min-w-0">
                        <span className="font-sans font-semibold text-white">{row.symbol}</span>
                        <span className="font-sans text-[11px] text-[#64748B] ml-2">{row.sector}</span>
                      </div>
                      <div className="flex items-center gap-3 shrink-0">
                        <span className="text-[#22C55E]">{formatCr(row.netFlowCr, true)}</span>
                        <span className={row.changePct >= 0 ? 'text-[#22C55E]' : 'text-[#EF4444]'}>
                          {row.changePct >= 0 ? '+' : ''}
                          {row.changePct.toFixed(2)}%
                        </span>
                      </div>
                    </button>
                  ))}
                </div>
              </div>

              <div className="bg-[#111827] border border-[#1E293B] rounded-lg p-4">
                <div className="flex items-center justify-between mb-2.5">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-white">
                    <TrendingDown className="w-4 h-4 text-[#EF4444]" />
                    <span>Top F&amp;O Money Outflows</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedSector('ALL');
                      setFlowFilter('DISTRIBUTION');
                      setSubView('ORDER_FLOW');
                    }}
                    className="text-[11px] text-[#38BDF8] hover:text-white"
                  >
                    View all
                  </button>
                </div>
                <div className="divide-y divide-[#1E293B] text-xs font-mono tabular-nums">
                  {pulse.topOutflows.map((row) => (
                    <button
                      key={row.symbol}
                      type="button"
                      onClick={() => onInspectSymbol(row.symbol)}
                      className="w-full py-2 flex items-center justify-between gap-2 hover:bg-[#1E293B]/40 px-1.5 -mx-1.5 rounded text-left"
                    >
                      <div className="min-w-0">
                        <span className="font-sans font-semibold text-white">{row.symbol}</span>
                        <span className="font-sans text-[11px] text-[#64748B] ml-2">{row.sector}</span>
                      </div>
                      <div className="flex items-center gap-3 shrink-0">
                        <span className="text-[#EF4444]">{formatCr(row.netFlowCr, true)}</span>
                        <span className={row.changePct >= 0 ? 'text-[#22C55E]' : 'text-[#EF4444]'}>
                          {row.changePct >= 0 ? '+' : ''}
                          {row.changePct.toFixed(2)}%
                        </span>
                      </div>
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </section>

          {/* Full NSE 3,487 Listed Market Breadth & Official Movers */}
          {pulse.fullNseBreadth && (
            <section
              aria-label="Full NSE Listed Market Breadth and Movers"
              className="bg-[#111827] border border-[#1E293B] rounded-lg p-4 space-y-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-[#1E293B]">
                <div>
                  <h3 className="text-sm font-semibold text-white">
                    Full NSE Market Breadth &amp; Movers (
                    {pulse.fullNseBreadth.totalCount.toLocaleString('en-IN')} Listed Securities)
                  </h3>
                  <p className="text-xs text-[#94A3B8] mt-0.5 font-mono tabular-nums">
                    Advances:{' '}
                    <span className="text-[#22C55E] font-semibold">
                      {pulse.fullNseBreadth.advances.toLocaleString('en-IN')}↑
                    </span>{' '}
                    · Declines:{' '}
                    <span className="text-[#EF4444] font-semibold">
                      {pulse.fullNseBreadth.declines.toLocaleString('en-IN')}↓
                    </span>{' '}
                    ({pulse.fullNseBreadth.advancePct}% Adv) · High Delivery ≥55%:{' '}
                    <span className="text-[#38BDF8]">
                      {pulse.fullNseBreadth.highDeliveryCount.toLocaleString('en-IN')}
                    </span>
                    {pulse.fullNseBreadth.bhavcopyDate
                      ? ` · Session ${pulse.fullNseBreadth.bhavcopyDate}`
                      : ''}
                  </p>
                </div>

                {onOpenAllNseDirectory && (
                  <button
                    type="button"
                    onClick={onOpenAllNseDirectory}
                    className="text-xs font-medium text-[#38BDF8] hover:text-white inline-flex items-center gap-1 whitespace-nowrap shrink-0"
                  >
                    Browse All {pulse.fullNseBreadth.totalCount.toLocaleString('en-IN')} NSE
                    <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3">
                {(
                  [
                    {
                      title: 'All-NSE Top Gainers',
                      rows: pulse.fullNseBreadth.topGainers,
                      accent: 'text-[#22C55E]',
                      metric: (s: (typeof pulse.fullNseBreadth.topGainers)[number]) =>
                        `${(s.changePct ?? 0) >= 0 ? '+' : ''}${(s.changePct ?? 0).toFixed(2)}%`,
                    },
                    {
                      title: 'All-NSE Top Losers',
                      rows: pulse.fullNseBreadth.topLosers,
                      accent: 'text-[#EF4444]',
                      metric: (s: (typeof pulse.fullNseBreadth.topLosers)[number]) =>
                        `${(s.changePct ?? 0).toFixed(2)}%`,
                    },
                    {
                      title: 'Top NSE Turnover (₹Cr)',
                      rows: pulse.fullNseBreadth.topTurnover,
                      accent: 'text-[#38BDF8]',
                      metric: (s: (typeof pulse.fullNseBreadth.topTurnover)[number]) =>
                        `₹${((s.turnoverLakhs ?? 0) / 100).toLocaleString('en-IN', { maximumFractionDigits: 0 })}Cr`,
                    },
                    {
                      title: 'High Delivery ≥55% Leaders',
                      rows: pulse.fullNseBreadth.highDeliveryLeaders,
                      accent: 'text-[#A855F7]',
                      metric: (s: (typeof pulse.fullNseBreadth.highDeliveryLeaders)[number]) =>
                        `${(s.deliveryPct ?? 0).toFixed(0)}% Del`,
                    },
                  ] as const
                ).map((bucket) => (
                  <div
                    key={bucket.title}
                    className="bg-[#0B111A] border border-[#1E293B] rounded-md p-3 space-y-2"
                  >
                    <div className="text-xs font-semibold text-[#CBD5E1]">{bucket.title}</div>
                    <div className="divide-y divide-[#1E293B]/60 text-xs font-mono tabular-nums">
                      {bucket.rows.slice(0, 6).map((sec) => (
                        <button
                          key={sec.symbol}
                          type="button"
                          onClick={() => onInspectSymbol(sec.symbol)}
                          className="w-full py-1.5 flex items-center justify-between gap-2 hover:bg-[#111827] px-1 -mx-1 rounded text-left"
                        >
                          <div className="min-w-0">
                            <span className="font-semibold text-white">{sec.symbol}</span>
                            <span className="block font-sans text-[10px] text-[#64748B] truncate">
                              {sec.sector}
                            </span>
                          </div>
                          <div className="text-right shrink-0">
                            <div className={`font-semibold ${bucket.accent}`}>{bucket.metric(sec)}</div>
                            <div className="text-[10px] text-[#94A3B8]">
                              {sec.ltp !== null ? `₹${sec.ltp.toLocaleString('en-IN', { maximumFractionDigits: 1 })}` : '—'}
                            </div>
                          </div>
                        </button>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}
        </div>
      )}

      {/* ==================== VIEW 2: SECTOR MONEY FLOW ==================== */}
      {subView === 'SECTOR_FLOW' && (
        <section className="bg-[#111827] border border-[#1E293B] rounded-lg overflow-hidden">
          <div className="px-4 py-3 border-b border-[#1E293B] flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-white flex items-center gap-2">
                <BarChart3 className="w-4 h-4 text-[#38BDF8]" />
                Sectoral Inflow vs Outflow Ledger
              </h3>
              <p className="text-xs text-[#94A3B8]">
                Total F&amp;O cash-equivalent volume {formatCr(pulse.moneyFlow.totalTradedCr)} · Inflow{' '}
                <span className="text-[#22C55E] font-mono">{formatCr(pulse.moneyFlow.inflowCr)}</span> vs Outflow{' '}
                <span className="text-[#EF4444] font-mono">{formatCr(pulse.moneyFlow.outflowCr)}</span>
              </p>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-[#1E293B] bg-[#0B111A] text-[11px] text-[#94A3B8] uppercase">
                  <th className="py-2.5 px-3">Sector</th>
                  <th className="py-2.5 px-3">RRG Quadrant</th>
                  <th className="py-2.5 px-3 text-right">Avg 1D %</th>
                  <th className="py-2.5 px-3 text-right">Breadth</th>
                  <th className="py-2.5 px-3 text-right">Inflow</th>
                  <th className="py-2.5 px-3 text-right">Outflow</th>
                  <th className="py-2.5 px-3 text-right">Net Flow</th>
                  <th className="py-2.5 px-3">Leader / Laggard</th>
                  <th className="py-2.5 px-3 text-right">Drill-Down</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1E293B] font-mono tabular-nums">
                {pulse.sectorFlows.map((sec) => (
                  <tr key={sec.sector} className="hover:bg-[#1E293B]/40">
                    <td className="py-2.5 px-3 font-sans font-semibold text-white">
                      {sec.sector}
                      <span className="block text-[11px] font-mono font-normal text-[#64748B]">
                        {sec.flowSharePct}% share · RS {sec.rsRatio.toFixed(1)}
                      </span>
                    </td>
                    <td className="py-2.5 px-3 font-sans">
                      <span
                        className={
                          sec.quadrant === 'LEADING'
                            ? 'text-[#22C55E] font-medium'
                            : sec.quadrant === 'IMPROVING'
                              ? 'text-[#38BDF8] font-medium'
                              : sec.quadrant === 'WEAKENING'
                                ? 'text-[#F59E0B] font-medium'
                                : 'text-[#EF4444] font-medium'
                        }
                      >
                        {sec.quadrant}
                      </span>
                    </td>
                    <td
                      className={`py-2.5 px-3 text-right font-semibold ${
                        sec.avgChangePct >= 0 ? 'text-[#22C55E]' : 'text-[#EF4444]'
                      }`}
                    >
                      {sec.avgChangePct >= 0 ? '+' : ''}
                      {sec.avgChangePct.toFixed(2)}%
                    </td>
                    <td className="py-2.5 px-3 text-right">
                      <span className="text-[#22C55E]">{sec.advances}↑</span>
                      <span className="text-[#475569] mx-0.5">/</span>
                      <span className="text-[#EF4444]">{sec.declines}↓</span>
                    </td>
                    <td className="py-2.5 px-3 text-right text-[#22C55E]">
                      {formatCr(sec.inflowCr)}
                    </td>
                    <td className="py-2.5 px-3 text-right text-[#EF4444]">
                      {formatCr(sec.outflowCr)}
                    </td>
                    <td
                      className={`py-2.5 px-3 text-right font-semibold ${
                        sec.netFlowCr >= 0 ? 'text-[#22C55E]' : 'text-[#EF4444]'
                      }`}
                    >
                      {formatCr(sec.netFlowCr, true)}
                    </td>
                    <td className="py-2.5 px-3 font-sans text-[11px]">
                      <span className="text-[#22C55E] font-medium">
                        {sec.topLeader} ({sec.topLeaderPct >= 0 ? '+' : ''}
                        {sec.topLeaderPct.toFixed(1)}%)
                      </span>
                      <span className="text-[#475569] mx-1.5">·</span>
                      <span className="text-[#EF4444]">
                        {sec.topLaggard} ({sec.topLaggardPct >= 0 ? '+' : ''}
                        {sec.topLaggardPct.toFixed(1)}%)
                      </span>
                    </td>
                    <td className="py-2.5 px-3 text-right">
                      <button
                        type="button"
                        onClick={() => handleDrillSector(sec.sector)}
                        className="font-sans text-xs font-medium text-[#38BDF8] hover:text-white inline-flex items-center gap-0.5 whitespace-nowrap"
                      >
                        Stocks
                        <ChevronRight className="w-3.5 h-3.5" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* ==================== VIEW 3: F&O ORDER FLOW DRILL-DOWN ==================== */}
      {subView === 'ORDER_FLOW' && (
        <section className="bg-[#111827] border border-[#1E293B] rounded-lg overflow-hidden">
          <div className="px-4 py-3 border-b border-[#1E293B] flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Layers className="w-4 h-4 text-[#38BDF8]" />
              <div>
                <h3 className="text-sm font-semibold text-white">
                  F&amp;O Stock Order Flow Drill-Down ({filteredOrderFlow.length})
                </h3>
                <p className="text-xs text-[#94A3B8]">
                  Buy/Sell tape pressure, relative strength vs NIFTY, Royston Dots &amp; active Order Blocks
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label="Filter order flow by sector"
                value={selectedSector}
                onChange={(e) => setSelectedSector(e.target.value as SectorName | 'ALL')}
                className="h-8 px-2.5 text-xs bg-[#0B111A] border border-[#1E293B] text-white rounded-md focus:outline-none focus:border-[#38BDF8]"
              >
                <option value="ALL">All Sectors</option>
                {pulse.sectorFlows.map((s) => (
                  <option key={s.sector} value={s.sector}>
                    {s.sector} ({s.advances}↑/{s.declines}↓)
                  </option>
                ))}
              </select>

              <div className="flex items-center gap-1 p-1 bg-[#0B111A] border border-[#1E293B] rounded-md">
                {(
                  [
                    { id: 'ALL', label: 'All' },
                    { id: 'ACCUMULATION', label: 'Accumulation' },
                    { id: 'DISTRIBUTION', label: 'Distribution' },
                    { id: 'GREEN_DOT', label: 'Green Dots' },
                    { id: 'OB_ACTIVE', label: 'At OB' },
                  ] as const
                ).map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setFlowFilter(f.id)}
                    className={`px-2.5 py-1 text-[11px] font-medium rounded transition-colors whitespace-nowrap ${
                      flowFilter === f.id
                        ? 'bg-[#2563EB] text-white'
                        : 'text-[#94A3B8] hover:text-white'
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-[#1E293B] bg-[#0B111A] text-[11px] text-[#94A3B8] uppercase">
                  <th className="py-2.5 px-3">Stock</th>
                  <th className="py-2.5 px-3 text-right">LTP</th>
                  <th className="py-2.5 px-3 text-right">1D %</th>
                  <th className="py-2.5 px-3 text-right">RS vs NIFTY</th>
                  <th className="py-2.5 px-3">Buy / Sell Tape</th>
                  <th className="py-2.5 px-3 text-right">Net Flow</th>
                  <th className="py-2.5 px-3">Order Flow State</th>
                  <th className="py-2.5 px-3">Indicators</th>
                  <th className="py-2.5 px-3 text-right">Chart</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1E293B] font-mono tabular-nums">
                {filteredOrderFlow.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="py-8 text-center font-sans text-[#64748B]">
                      No stocks match the selected sector and order-flow filter.
                    </td>
                  </tr>
                ) : (
                  filteredOrderFlow.map((row: FoOrderFlowRow) => (
                    <tr key={row.symbol} className="hover:bg-[#1E293B]/40">
                      <td className="py-2 px-3 font-sans">
                        <div className="font-semibold text-white">{row.symbol}</div>
                        <div className="text-[11px] text-[#64748B]">{row.sector}</div>
                      </td>
                      <td className="py-2 px-3 text-right text-white">
                        ₹{row.ltp.toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                      </td>
                      <td
                        className={`py-2 px-3 text-right font-semibold ${
                          row.changePct >= 0 ? 'text-[#22C55E]' : 'text-[#EF4444]'
                        }`}
                      >
                        {row.changePct >= 0 ? '+' : ''}
                        {row.changePct.toFixed(2)}%
                      </td>
                      <td
                        className={`py-2 px-3 text-right ${
                          row.rsVsNiftyPct >= 0 ? 'text-[#38BDF8]' : 'text-[#94A3B8]'
                        }`}
                      >
                        {row.rsVsNiftyPct >= 0 ? '+' : ''}
                        {row.rsVsNiftyPct.toFixed(2)}%
                      </td>
                      <td className="py-2 px-3 min-w-[130px]">
                        <div className="flex items-center justify-between text-[10px] mb-1">
                          <span className="text-[#22C55E]">{row.buyPressurePct.toFixed(0)}% B</span>
                          <span className="text-[#EF4444]">
                            {(100 - row.buyPressurePct).toFixed(0)}% S
                          </span>
                        </div>
                        <div className="h-1.5 bg-[#EF4444]/40 rounded overflow-hidden">
                          <div
                            className="h-full bg-[#22C55E]"
                            style={{ width: `${row.buyPressurePct}%` }}
                          />
                        </div>
                      </td>
                      <td
                        className={`py-2 px-3 text-right font-semibold ${
                          row.netFlowCr >= 0 ? 'text-[#22C55E]' : 'text-[#EF4444]'
                        }`}
                      >
                        {formatCr(row.netFlowCr, true)}
                      </td>
                      <td className="py-2 px-3 font-sans text-[11px]">
                        <span
                          className={
                            row.flowTag === 'ACCUMULATION'
                              ? 'text-[#22C55E] font-medium'
                              : row.flowTag === 'DISTRIBUTION'
                                ? 'text-[#EF4444] font-medium'
                                : row.flowTag === 'SHORT_COVERING'
                                  ? 'text-[#38BDF8]'
                                  : 'text-[#F59E0B]'
                          }
                        >
                          {row.flowTag.replace('_', ' ')}
                        </span>
                        <span className="block text-[10px] font-mono text-[#64748B]">
                          Vol {row.volumeRatio.toFixed(2)}x · RSI {row.rsi14.toFixed(0)}
                        </span>
                      </td>
                      <td className="py-2 px-3 text-[11px] font-sans">
                        <div className="flex items-center gap-2">
                          <span
                            className={
                              row.action === 'BUY'
                                ? 'text-[#089981] font-semibold'
                                : row.action === 'SELL'
                                  ? 'text-[#F23645] font-semibold'
                                  : 'text-[#94A3B8]'
                            }
                          >
                            {row.action}
                          </span>
                          {row.roystonDot === 'GREEN_DOT' && (
                            <span className="text-[#22C55E] font-mono text-[10px]">● GD</span>
                          )}
                          {row.roystonDot === 'RED_DOT' && (
                            <span className="text-[#EF4444] font-mono text-[10px]">● RD</span>
                          )}
                          {row.obState === 'BULL_OB' && (
                            <span className="text-[#38BDF8] font-mono text-[10px]">Bull OB</span>
                          )}
                          {row.obState === 'BEAR_OB' && (
                            <span className="text-[#F59E0B] font-mono text-[10px]">Bear OB</span>
                          )}
                        </div>
                      </td>
                      <td className="py-2 px-3 text-right">
                        <button
                          type="button"
                          onClick={() => onInspectSymbol(row.symbol)}
                          className="font-sans text-xs font-medium text-[#38BDF8] hover:text-white whitespace-nowrap"
                        >
                          Inspect
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
};
