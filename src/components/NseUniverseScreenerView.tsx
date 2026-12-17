import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDownUp,
  ChevronLeft,
  ChevronRight,
  Download,
  FlaskConical,
  LineChart,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  Search,
  ShieldCheck,
} from 'lucide-react';
import {
  NseFullUniversePayload,
  NseUniverseQuickFilter,
  NseUniverseSecurity,
  NseUniverseSortKey,
  filterAndSortNseUniverse,
} from '../engine/nseFullUniverse';
import { LiveQuoteTick, formatIstTimeMs } from '../engine/liveStream';
import { TradeSignal } from '../engine/types';
import { UserBrokerConfigPayload } from './BrokerConnectControl';

export type NseSecurityDestination = 'chart' | 'backtest' | 'alpha' | 'risk' | 'strategy';

interface NseUniverseScreenerViewProps {
  universe: NseFullUniversePayload | null;
  loading: boolean;
  loadingSymbol: string | null;
  batchLoading?: boolean;
  loadedSymbols: Set<string>;
  liveQuotes: Record<string, LiveQuoteTick>;
  brokerStatus?: UserBrokerConfigPayload | null;
  syncingQuotes?: boolean;
  streamPaused?: boolean;
  lastTickMs?: number | null;
  onToggleStreamPaused?: () => void;
  signals?: TradeSignal[];
  onRefreshUniverse: () => void;
  onBatchLoadSecurities?: (secs: NseUniverseSecurity[]) => void;
  onVisibleSymbolsChange?: (symbols: string[]) => void;
  onOpenSecurity: (sec: NseUniverseSecurity, destination: NseSecurityDestination) => void;
}

const PAGE_SIZE = 50;

const QUICK_FILTERS: Array<{ id: NseUniverseQuickFilter; label: string }> = [
  { id: 'ALL', label: 'All NSE' },
  { id: 'EQ', label: 'Equities' },
  { id: 'ETF', label: 'ETFs' },
  { id: 'FO_CORE', label: 'F&O Core' },
  { id: 'GAINERS', label: 'Gainers' },
  { id: 'LOSERS', label: 'Losers' },
  { id: 'HIGH_DELIVERY', label: 'High Delivery ≥55%' },
];

export const NseUniverseScreenerView: React.FC<NseUniverseScreenerViewProps> = ({
  universe,
  loading,
  loadingSymbol,
  batchLoading = false,
  loadedSymbols,
  liveQuotes,
  brokerStatus = null,
  syncingQuotes = false,
  streamPaused = false,
  lastTickMs = null,
  onToggleStreamPaused,
  signals = [],
  onRefreshUniverse,
  onBatchLoadSecurities,
  onVisibleSymbolsChange,
  onOpenSecurity,
}) => {
  const [search, setSearch] = useState('');
  const [quickFilter, setQuickFilter] = useState<NseUniverseQuickFilter>('ALL');
  const [industry, setIndustry] = useState('ALL');
  const [sortBy, setSortBy] = useState<NseUniverseSortKey>('turnover');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  const [page, setPage] = useState(1);

  // Per-row 1s LTP change flash (green/red for 650ms on tick delta)
  const prevLtpRef = useRef<Record<string, number>>({});
  const [rowFlash, setRowFlash] = useState<Record<string, 'up' | 'down'>>({});

  useEffect(() => {
    const updates: Record<string, 'up' | 'down'> = {};
    for (const [sym, tick] of Object.entries(liveQuotes)) {
      if (!tick || tick.price <= 0) continue;
      const prev = prevLtpRef.current[sym];
      if (prev !== undefined && prev !== tick.price) {
        updates[sym] = tick.price > prev ? 'up' : 'down';
      }
      prevLtpRef.current[sym] = tick.price;
    }
    if (Object.keys(updates).length === 0) return;
    setRowFlash((prev) => ({ ...prev, ...updates }));
    const timer = window.setTimeout(() => {
      setRowFlash((prev) => {
        const next = { ...prev };
        for (const sym of Object.keys(updates)) {
          delete next[sym];
        }
        return next;
      });
    }, 650);
    return () => window.clearTimeout(timer);
  }, [liveQuotes]);

  const signalBySymbol = useMemo(
    () => new Map(signals.map((s) => [s.symbol, s])),
    [signals]
  );

  const filteredSecurities = useMemo(() => {
    if (!universe) return [];
    return filterAndSortNseUniverse(universe.securities, {
      search,
      quickFilter,
      industry,
      sortBy,
      sortDir,
    });
  }, [universe, search, quickFilter, industry, sortBy, sortDir]);

  const totalPages = Math.max(1, Math.ceil(filteredSecurities.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pageStart = (safePage - 1) * PAGE_SIZE;
  const pageRows = useMemo(
    () => filteredSecurities.slice(pageStart, pageStart + PAGE_SIZE),
    [filteredSecurities, pageStart]
  );

  const lastEmittedSymbolsKeyRef = useRef<string>('');
  useEffect(() => {
    if (!onVisibleSymbolsChange) return;
    const syms = pageRows
      .filter((s) => s.securityType !== 'INDEX')
      .map((s) => s.symbol)
      .slice(0, 50);
    const key = syms.join(',');
    if (key && key !== lastEmittedSymbolsKeyRef.current) {
      lastEmittedSymbolsKeyRef.current = key;
      onVisibleSymbolsChange(syms);
    }
  }, [pageRows, onVisibleSymbolsChange]);

  const feedSummary = useMemo(() => {
    if (!universe) {
      return { label: 'Syncing...', toneClass: 'text-[#38BDF8]', subLabel: 'Fetching NSE master' };
    }
    const brokerErr = brokerStatus?.connected && brokerStatus.lastBrokerError;
    if (brokerErr) {
      return {
        label:
          brokerStatus.feedMode === 'FYERS_1S'
            ? 'Fyers Attention'
            : brokerStatus.feedMode === 'UPSTOX_LIVE'
              ? 'Upstox Attention'
              : brokerStatus.feedMode === 'ANGEL_ONE_LIVE'
                ? 'Angel Attention'
                : 'Dhan Attention',
        toneClass: 'text-[#F59E0B]',
        subLabel: 'Refresh daily token',
      };
    }

    const liveRowsOnPage = pageRows.filter((r) => {
      const q = liveQuotes[r.symbol];
      return q && q.price > 0 && q.source !== 'SNAPSHOT';
    }).length;
    const totalLiveCount = Math.max(universe.liveQuoteCount ?? 0, liveRowsOnPage);

    if (brokerStatus?.connected) {
      const brokerLabel =
        brokerStatus.feedMode === 'FYERS_1S'
          ? 'Fyers 1s Live'
          : brokerStatus.feedMode === 'UPSTOX_LIVE'
            ? 'Upstox API Live'
            : brokerStatus.feedMode === 'ANGEL_ONE_LIVE'
              ? 'Angel One Live'
              : brokerStatus.feedMode === 'DHAN_LIVE'
                ? 'DhanHQ v2 Live'
                : 'Broker Live';
      return {
        label: brokerLabel,
        toneClass: 'text-[#22C55E]',
        subLabel: syncingQuotes
          ? 'Streaming page...'
          : totalLiveCount > 0
            ? `${totalLiveCount} live quotes`
            : 'Broker active',
      };
    }

    const src = universe.liveFeedSource;
    if (src === 'NSE_FYERS_LIVE') {
      return { label: 'Fyers API v3 Live', toneClass: 'text-[#22C55E]', subLabel: `${totalLiveCount} live quotes` };
    }
    if (src === 'NSE_UPSTOX_LIVE') {
      return { label: 'Upstox API Live', toneClass: 'text-[#22C55E]', subLabel: `${totalLiveCount} live quotes` };
    }
    if (src === 'NSE_ANGEL_LIVE') {
      return { label: 'Angel One Live', toneClass: 'text-[#22C55E]', subLabel: `${totalLiveCount} live quotes` };
    }
    if (src === 'NSE_DHAN_LIVE') {
      return { label: 'DhanHQ v2 Live', toneClass: 'text-[#22C55E]', subLabel: `${totalLiveCount} live quotes` };
    }
    if (universe.source === 'NSE_ARCHIVES_LIVE') {
      return {
        label: 'NSE Official Live',
        toneClass: 'text-[#22C55E]',
        subLabel: totalLiveCount > 0 ? `${totalLiveCount} streaming` : 'Bhavcopy synced',
      };
    }
    return {
      label: 'Core F&O Snapshot',
      toneClass: 'text-[#F59E0B]',
      subLabel: 'Connect broker for 1s',
    };
  }, [universe, brokerStatus, pageRows, liveQuotes, syncingQuotes]);

  const handleSort = (key: NseUniverseSortKey) => {
    if (sortBy === key) {
      setSortDir((d) => (d === 'desc' ? 'asc' : 'desc'));
    } else {
      setSortBy(key);
      setSortDir(key === 'symbol' ? 'asc' : 'desc');
    }
    setPage(1);
  };

  return (
    <section
      aria-label="Full NSE Securities Directory"
      className="bg-[#111827] border border-[#1E293B] rounded-lg p-5 space-y-4"
    >
      {/* Header + Freshness Metrics */}
      <div className="flex flex-wrap items-start justify-between gap-4 pb-4 border-b border-[#1E293B]">
        <div className="flex-1 min-w-[260px]">
          <h2 className="text-base font-semibold text-white">
            All NSE Listed Securities Directory &amp; Screener
          </h2>
          <p className="text-xs text-[#94A3B8] mt-0.5">
            Synced directly from official NSE Archives &amp; streamed live via your connected broker API (or market fallback). Click any stock to load live multi-timeframe candles, indicators, news, and Backtest Lab.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto min-w-0">
          {onToggleStreamPaused && (
            <button
              type="button"
              aria-pressed={!streamPaused}
              onClick={onToggleStreamPaused}
              className={`h-8 px-3 text-xs font-medium rounded-md border transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 ${
                streamPaused
                  ? 'bg-[#0B111A] border-[#1E293B] text-[#94A3B8] hover:text-white'
                  : 'bg-[#089981]/15 border-[#089981]/50 text-[#34D399]'
              }`}
            >
              {streamPaused ? <Play className="w-3.5 h-3.5" /> : <Pause className="w-3.5 h-3.5" />}
              <span>
                1s Stream: {streamPaused ? 'Paused' : 'LIVE'}
                {!streamPaused && lastTickMs ? ` · ${formatIstTimeMs(lastTickMs)}` : ''}
              </span>
            </button>
          )}
          {onBatchLoadSecurities && filteredSecurities.length > 0 && (
            <button
              type="button"
              disabled={batchLoading}
              onClick={() => {
                const unloaded = filteredSecurities
                  .filter((s) => s.securityType !== 'INDEX' && !loadedSymbols.has(s.symbol))
                  .slice(0, 10);
                if (unloaded.length > 0) {
                  onBatchLoadSecurities(unloaded);
                }
              }}
              className="h-8 px-3 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-60 rounded-md transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
              title="Fetch live 2Y candles for top 10 filtered NSE securities and link them into Swing Scanner, Alpha 18-Step, Market Pulse, Strategy Builder & Backtest Lab"
            >
              {batchLoading ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Download className="w-3.5 h-3.5" />
              )}
              {batchLoading ? 'Loading into Tools...' : 'Load Top 10 into All Tools'}
            </button>
          )}
          <button
            type="button"
            onClick={onRefreshUniverse}
            disabled={loading}
            className="h-8 px-3 text-xs font-medium text-[#E2E8F0] bg-[#0B111A] border border-[#1E293B] hover:border-[#38BDF8]/60 rounded-md transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            {loading ? 'Syncing NSE Archives...' : 'Refresh NSE Directory'}
          </button>
        </div>
      </div>

      {/* Freshness & Breadth KPI Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
        <div className="bg-[#0B111A] border border-[#1E293B] rounded-md px-3.5 py-2.5">
          <div className="text-[11px] text-[#94A3B8]">Total NSE Securities</div>
          <div className="text-base font-mono tabular-nums font-semibold text-white mt-0.5">
            {universe ? universe.totalCount.toLocaleString('en-IN') : '—'}
          </div>
        </div>
        <div className="bg-[#0B111A] border border-[#1E293B] rounded-md px-3.5 py-2.5">
          <div className="text-[11px] text-[#94A3B8]">Equities / ETFs</div>
          <div className="text-base font-mono tabular-nums font-semibold text-white mt-0.5">
            {universe
              ? `${universe.equityCount.toLocaleString('en-IN')} / ${universe.etfCount.toLocaleString('en-IN')}`
              : '—'}
          </div>
        </div>
        <div className="bg-[#0B111A] border border-[#1E293B] rounded-md px-3.5 py-2.5">
          <div className="text-[11px] text-[#94A3B8]">NSE Session Date</div>
          <div className="text-sm font-mono tabular-nums font-semibold text-[#38BDF8] mt-1">
            {universe?.bhavcopyDate ?? 'Syncing...'}
          </div>
        </div>
        <div className="bg-[#0B111A] border border-[#1E293B] rounded-md px-3.5 py-2.5">
          <div className="text-[11px] text-[#94A3B8]">Priced Today</div>
          <div className="text-base font-mono tabular-nums font-semibold text-white mt-0.5">
            {universe ? universe.pricedCount.toLocaleString('en-IN') : '—'}
          </div>
        </div>
        <div className="bg-[#0B111A] border border-[#1E293B] rounded-md px-3.5 py-2.5">
          <div className="text-[11px] text-[#94A3B8]">Full-NSE Breadth</div>
          <div className="text-sm font-mono tabular-nums font-semibold mt-1">
            <span className="text-[#22C55E]">
              {universe ? universe.advances.toLocaleString('en-IN') : '0'}↑
            </span>
            <span className="text-[#475569] mx-1.5">/</span>
            <span className="text-[#EF4444]">
              {universe ? universe.declines.toLocaleString('en-IN') : '0'}↓
            </span>
          </div>
        </div>
        <div className="bg-[#0B111A] border border-[#1E293B] rounded-md px-3.5 py-2.5">
          <div className="text-[11px] text-[#94A3B8]">Feed Source</div>
          <div className={`text-xs font-mono font-semibold mt-1 truncate ${feedSummary.toneClass}`}>
            {feedSummary.label}
          </div>
          <div className="text-[10px] font-mono text-[#64748B] truncate mt-0.5">
            {feedSummary.subLabel}
          </div>
        </div>
      </div>

      {/* Search, Quick Filters & Industry Selector */}
      <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-3">
        <div className="relative flex-1 max-w-md">
          <Search className="w-3.5 h-3.5 text-[#64748B] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="search"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            placeholder="Search symbol, company name, ETF, ISIN, or industry..."
            aria-label="Search all NSE securities"
            className="w-full h-9 pl-9 pr-3 text-xs bg-[#0B111A] border border-[#1E293B] focus:border-[#38BDF8] rounded-md text-white placeholder-[#64748B] focus:outline-none"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex flex-wrap items-center gap-1 p-1 bg-[#0B111A] border border-[#1E293B] rounded-md">
            {QUICK_FILTERS.map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => {
                  setQuickFilter(f.id);
                  setPage(1);
                }}
                className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                  quickFilter === f.id
                    ? 'bg-[#2563EB] text-white'
                    : 'text-[#94A3B8] hover:text-white'
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>

          <select
            aria-label="Filter by NSE industry"
            value={industry}
            onChange={(e) => {
              setIndustry(e.target.value);
              setPage(1);
            }}
            className="h-9 px-2.5 text-xs bg-[#0B111A] border border-[#1E293B] rounded-md text-white focus:outline-none focus:border-[#38BDF8] max-w-[200px]"
          >
            <option value="ALL">All Industries</option>
            {(universe?.industries ?? []).map((ind) => (
              <option key={ind} value={ind}>
                {ind}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Results Count + Pagination Bar (Top) */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#94A3B8]">
        <span className="font-mono tabular-nums">
          Showing{' '}
          <strong className="text-white">
            {filteredSecurities.length === 0 ? 0 : pageStart + 1}–
            {Math.min(pageStart + PAGE_SIZE, filteredSecurities.length)}
          </strong>{' '}
          of <strong className="text-white">{filteredSecurities.length.toLocaleString('en-IN')}</strong>{' '}
          matching NSE securities
        </span>

        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={safePage <= 1}
            onClick={() => setPage((p) => Math.max(1, p - 1))}
            className="h-7 px-2 text-xs bg-[#0B111A] border border-[#1E293B] hover:border-[#334155] disabled:opacity-40 rounded text-[#CBD5E1] inline-flex items-center gap-1 whitespace-nowrap shrink-0"
          >
            <ChevronLeft className="w-3.5 h-3.5" />
            Prev
          </button>
          <span className="font-mono tabular-nums text-[11px] text-[#CBD5E1]">
            Page {safePage} / {totalPages}
          </span>
          <button
            type="button"
            disabled={safePage >= totalPages}
            onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
            className="h-7 px-2 text-xs bg-[#0B111A] border border-[#1E293B] hover:border-[#334155] disabled:opacity-40 rounded text-[#CBD5E1] inline-flex items-center gap-1 whitespace-nowrap shrink-0"
          >
            Next
            <ChevronRight className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Data Table */}
      <div className="overflow-x-auto border border-[#1E293B] rounded-md">
        <table className="w-full text-left border-collapse text-xs">
          <thead className="bg-[#0B111A] border-b border-[#1E293B] text-[11px] text-[#94A3B8]">
            <tr>
              <th className="py-2.5 px-3">
                <button
                  type="button"
                  onClick={() => handleSort('symbol')}
                  className="inline-flex items-center gap-1 hover:text-white"
                >
                  Symbol &amp; Company
                  <ArrowDownUp className="w-3 h-3 opacity-60" />
                </button>
              </th>
              <th className="py-2.5 px-2">Series</th>
              <th className="py-2.5 px-2">Industry</th>
              <th className="py-2.5 px-2 text-right">
                <button
                  type="button"
                  onClick={() => handleSort('ltp')}
                  className="inline-flex items-center gap-1 hover:text-white"
                >
                  LTP (₹)
                  <ArrowDownUp className="w-3 h-3 opacity-60" />
                </button>
              </th>
              <th className="py-2.5 px-2 text-right">
                <button
                  type="button"
                  onClick={() => handleSort('changePct')}
                  className="inline-flex items-center gap-1 hover:text-white"
                >
                  1D %
                  <ArrowDownUp className="w-3 h-3 opacity-60" />
                </button>
              </th>
              <th className="py-2.5 px-2 text-right">
                <button
                  type="button"
                  onClick={() => handleSort('volume')}
                  className="inline-flex items-center gap-1 hover:text-white"
                >
                  Volume
                  <ArrowDownUp className="w-3 h-3 opacity-60" />
                </button>
              </th>
              <th className="py-2.5 px-2 text-right">
                <button
                  type="button"
                  onClick={() => handleSort('turnover')}
                  className="inline-flex items-center gap-1 hover:text-white"
                >
                  Turnover (₹Cr)
                  <ArrowDownUp className="w-3 h-3 opacity-60" />
                </button>
              </th>
              <th className="py-2.5 px-2 text-right">
                <button
                  type="button"
                  onClick={() => handleSort('deliveryPct')}
                  className="inline-flex items-center gap-1 hover:text-white"
                >
                  Deliv %
                  <ArrowDownUp className="w-3 h-3 opacity-60" />
                </button>
              </th>
              <th className="py-2.5 px-3 text-right">Analyze Live</th>
            </tr>
          </thead>

          <tbody className="divide-y divide-[#1E293B]/70 font-mono tabular-nums">
            {loading && !universe ? (
              <tr>
                <td colSpan={9} className="py-12 text-center text-[#94A3B8] font-sans">
                  <Loader2 className="w-5 h-5 animate-spin inline-block mr-2 text-[#38BDF8]" />
                  Loading official NSE 3,487 equity &amp; ETF directory...
                </td>
              </tr>
            ) : !universe || universe.securities.length === 0 ? (
              <tr>
                <td colSpan={9} className="py-10 text-center text-[#94A3B8] font-sans space-y-2.5">
                  <div>NSE directory snapshot is not loaded yet.</div>
                  <button
                    type="button"
                    onClick={onRefreshUniverse}
                    className="h-8 px-3.5 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#1D4ED8] rounded-md transition-colors inline-flex items-center gap-1.5"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    Load NSE Directory
                  </button>
                </td>
              </tr>
            ) : pageRows.length === 0 ? (
              <tr>
                <td colSpan={9} className="py-10 text-center text-[#94A3B8] font-sans">
                  No NSE securities match your current search or filter.
                </td>
              </tr>
            ) : (
              pageRows.map((sec) => {
                const live = liveQuotes[sec.symbol];
                const hasLiveStreamTick = Boolean(live && live.price > 0 && live.source !== 'SNAPSHOT');
                const ltp = live && live.price > 0 ? live.price : sec.ltp;
                const chgPct = live && live.price > 0 ? live.changePct : sec.changePct;
                const displayVol =
                  live && live.dayVolume && live.dayVolume > 0 ? live.dayVolume : sec.volume;
                const isBusy = loadingSymbol === sec.symbol;
                const isLoaded = loadedSymbols.has(sec.symbol);
                const sig = signalBySymbol.get(sec.symbol);
                const flash = rowFlash[sec.symbol];

                return (
                  <tr
                    key={sec.symbol}
                    className={`transition-colors ${
                      flash === 'up'
                        ? 'bg-[#22C55E]/15'
                        : flash === 'down'
                          ? 'bg-[#EF4444]/15'
                          : 'hover:bg-[#1E293B]/45'
                    }`}
                  >
                    <td className="py-2.5 px-3 font-sans max-w-[260px]">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <button
                          type="button"
                          onClick={() => onOpenSecurity(sec, 'chart')}
                          className="font-mono font-semibold text-white hover:text-[#38BDF8] text-left"
                        >
                          {sec.symbol}
                        </button>
                        {hasLiveStreamTick && (
                          <span
                            className="inline-block w-1.5 h-1.5 rounded-full bg-[#22C55E]"
                            title={`Live via ${live?.source}`}
                            aria-label="Live streaming price"
                          />
                        )}
                        {sec.isFoCore && (
                          <span className="text-[10px] font-mono text-[#38BDF8]">F&amp;O</span>
                        )}
                        {isLoaded && !sec.isFoCore && (
                          <span className="text-[10px] font-mono text-[#22C55E]">LINKED</span>
                        )}
                        {sig && (
                          <span
                            className={`text-[10px] font-mono font-semibold ${
                              sig.action === 'BUY'
                                ? 'text-[#22C55E]'
                                : sig.action === 'SELL'
                                  ? 'text-[#EF4444]'
                                  : 'text-[#94A3B8]'
                            }`}
                          >
                            {sig.action} {sig.confidence}%
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-[#94A3B8] truncate" title={sec.name}>
                        {sec.name}
                      </div>
                    </td>
                    <td className="py-2.5 px-2 text-[#94A3B8] text-[11px] whitespace-nowrap">
                      {sec.series}
                    </td>
                    <td
                      className="py-2.5 px-2 font-sans text-[#CBD5E1] text-[11px] max-w-[165px] truncate"
                      title={sec.industry}
                    >
                      {sec.industry}
                    </td>
                    <td className="py-2.5 px-2 text-right whitespace-nowrap">
                      <div
                        className={`font-semibold ${
                          flash === 'up'
                            ? 'text-[#22C55E]'
                            : flash === 'down'
                              ? 'text-[#EF4444]'
                              : 'text-white'
                        }`}
                      >
                        {ltp !== null
                          ? `₹${ltp.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
                          : '—'}
                      </div>
                      {live?.timestampMs && (
                        <div className="text-[10px] text-[#64748B]">
                          {formatIstTimeMs(live.timestampMs)}
                        </div>
                      )}
                    </td>
                    <td
                      className={`py-2.5 px-2 text-right whitespace-nowrap font-medium ${
                        chgPct === null
                          ? 'text-[#64748B]'
                          : chgPct >= 0
                            ? 'text-[#22C55E]'
                            : 'text-[#EF4444]'
                      }`}
                    >
                      {chgPct !== null ? `${chgPct >= 0 ? '+' : ''}${chgPct.toFixed(2)}%` : '—'}
                    </td>
                    <td className="py-2.5 px-2 text-right text-[#CBD5E1] whitespace-nowrap">
                      {displayVol !== null
                        ? displayVol >= 1_000_000
                          ? `${(displayVol / 1_000_000).toFixed(2)}M`
                          : displayVol >= 1_000
                            ? `${(displayVol / 1_000).toFixed(1)}K`
                            : displayVol.toLocaleString('en-IN')
                        : '—'}
                    </td>
                    <td className="py-2.5 px-2 text-right text-[#CBD5E1] whitespace-nowrap">
                      {sec.turnoverLakhs !== null
                        ? `₹${(sec.turnoverLakhs / 100).toLocaleString('en-IN', {
                            maximumFractionDigits: 1,
                          })}`
                        : '—'}
                    </td>
                    <td
                      className={`py-2.5 px-2 text-right whitespace-nowrap ${
                        sec.deliveryPct !== null && sec.deliveryPct >= 55
                          ? 'text-[#38BDF8] font-semibold'
                          : 'text-[#94A3B8]'
                      }`}
                    >
                      {sec.deliveryPct !== null ? `${sec.deliveryPct.toFixed(1)}%` : '—'}
                    </td>
                    <td className="py-2.5 px-3 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => onOpenSecurity(sec, 'chart')}
                          className="px-2.5 py-1 text-[11px] font-sans font-medium bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-60 text-white rounded inline-flex items-center gap-1 whitespace-nowrap shrink-0"
                        >
                          {isBusy ? (
                            <Loader2 className="w-3 h-3 animate-spin" />
                          ) : (
                            <LineChart className="w-3 h-3" />
                          )}
                          Chart
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => onOpenSecurity(sec, 'backtest')}
                          className="px-2 py-1 text-[11px] font-sans font-medium bg-[#0B111A] hover:bg-[#1E293B] border border-[#1E293B] text-[#CBD5E1] hover:text-white rounded inline-flex items-center gap-1 whitespace-nowrap shrink-0"
                          title="Load live history and run Backtest Lab on this NSE security"
                        >
                          <FlaskConical className="w-3 h-3" />
                          Test
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => onOpenSecurity(sec, 'risk')}
                          className="px-2 py-1 text-[11px] font-sans font-medium bg-[#0B111A] hover:bg-[#1E293B] border border-[#1E293B] text-[#CBD5E1] hover:text-white rounded inline-flex items-center gap-1 whitespace-nowrap shrink-0"
                          title="Load live candles and open Risk Sizer for this NSE security"
                        >
                          <ShieldCheck className="w-3 h-3" />
                          Risk
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
};
