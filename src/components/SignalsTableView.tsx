import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Loader2, Plus, Search } from 'lucide-react';
import { LiveQuoteTick, formatIstTimeMs } from '../engine/liveStream';
import {
  NseFullUniversePayload,
  NseUniverseSecurity,
  filterAndSortNseUniverse,
} from '../engine/nseFullUniverse';
import { SectorName, SignalAction, TradeMode, TradeSignal } from '../engine/types';

interface SignalsTableViewProps {
  signals: TradeSignal[];
  liveQuotes?: Record<string, LiveQuoteTick>;
  fullUniverse?: NseFullUniversePayload | null;
  loadingSymbol?: string | null;
  selectedSymbol: string;
  tradeMode: TradeMode;
  onSelectSymbol: (symbol: string) => void;
  onLoadNseSecurity?: (sec: NseUniverseSecurity) => void;
}

type FilterMode =
  | 'TOP_RANKED'
  | 'GREEN_DOT_5D'
  | 'RED_DOT_5D'
  | 'ALL'
  | SignalAction;

export const SignalsTableView: React.FC<SignalsTableViewProps> = ({
  signals,
  liveQuotes,
  fullUniverse,
  loadingSymbol = null,
  selectedSymbol,
  tradeMode,
  onSelectSymbol,
  onLoadNseSecurity,
}) => {
  const [search, setSearch] = useState('');
  const [filterMode, setFilterMode] = useState<FilterMode>('TOP_RANKED');
  const [sectorFilter, setSectorFilter] = useState<'ALL' | SectorName>('ALL');
  const [highRankOnly, setHighRankOnly] = useState(false);
  const prevLtpRef = useRef<Record<string, number>>({});
  const [rowFlash, setRowFlash] = useState<Record<string, 'up' | 'down'>>({});

  useEffect(() => {
    if (!liveQuotes) return;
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

  const sectors = useMemo(() => {
    const uniq = Array.from(new Set(signals.map((s) => s.sector)));
    return uniq.sort();
  }, [signals]);

  const counts = useMemo(
    () => ({
      TOP_RANKED: signals.filter((s) => s.action !== 'WATCH' || s.rankScore >= 40).length,
      GREEN_DOT_5D: signals.filter((s) => s.royston.hasRecentGreenDot5D).length,
      RED_DOT_5D: signals.filter(
        (s) => s.royston.latestRedDot !== null && s.royston.latestRedDot.barsAgo <= 5
      ).length,
      ALL: signals.length,
      BUY: signals.filter((s) => s.action === 'BUY').length,
      SELL: signals.filter((s) => s.action === 'SELL').length,
      WATCH: signals.filter((s) => s.action === 'WATCH').length,
    }),
    [signals]
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return signals.filter((s) => {
      if (filterMode === 'TOP_RANKED' && s.action === 'WATCH' && s.rankScore < 40) return false;
      if (filterMode === 'GREEN_DOT_5D' && !s.royston.hasRecentGreenDot5D) return false;
      if (
        filterMode === 'RED_DOT_5D' &&
        !(s.royston.latestRedDot && s.royston.latestRedDot.barsAgo <= 5)
      ) {
        return false;
      }
      if (
        (filterMode === 'BUY' || filterMode === 'SELL' || filterMode === 'WATCH') &&
        s.action !== filterMode
      ) {
        return false;
      }
      if (sectorFilter !== 'ALL' && s.sector !== sectorFilter) return false;
      if (highRankOnly && s.rankScore < 55) return false;
      if (
        q &&
        !s.symbol.toLowerCase().includes(q) &&
        !s.name.toLowerCase().includes(q) &&
        !s.sector.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [signals, search, filterMode, sectorFilter, highRankOnly]);

  const directoryExtraMatches = useMemo(() => {
    const q = search.trim();
    if (!q || !fullUniverse?.securities.length) return [];
    const activeSet = new Set(signals.map((s) => s.symbol));
    return filterAndSortNseUniverse(fullUniverse.securities, {
      search: q,
      quickFilter: 'ALL',
      industry: 'ALL',
      sortBy: 'turnover',
      sortDir: 'desc',
    })
      .filter((sec) => !activeSet.has(sec.symbol))
      .slice(0, 6);
  }, [search, fullUniverse, signals]);

  return (
    <section
      aria-label="Ranked NSE Swing Signal Scanner"
      className="bg-[#111827] border border-[#1E293B] rounded-lg"
    >
      {/* Toolbar */}
      <div className="p-4 border-b border-[#1E293B] flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-white">
            Ranked NSE Swing Scanner ({signals.length} Active
            {fullUniverse
              ? ` · ${fullUniverse.totalCount.toLocaleString('en-IN')} NSE Linked`
              : ' F&O Stocks'}
            )
          </h2>
          <p className="text-xs text-[#94A3B8] mt-0.5">
            Ranks every loaded NSE stock using Daily Royston Dot + Daily RSI Divergence + Daily EMA Reversal &amp; Breakout + Daily Order Block. Search any of the{' '}
            {fullUniverse ? fullUniverse.totalCount.toLocaleString('en-IN') : '3,400+'} NSE stocks below to load live analysis.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {/* Segmented Signal Filter */}
          <div
            role="group"
            aria-label="Filter NSE scanner"
            className="flex flex-wrap items-center gap-1 p-1 bg-[#0B111A] border border-[#1E293B] rounded-md"
          >
            {(
              [
                { id: 'TOP_RANKED', label: `Top Ranked (${counts.TOP_RANKED})` },
                { id: 'GREEN_DOT_5D', label: `1D Green Dot (${counts.GREEN_DOT_5D})` },
                { id: 'RED_DOT_5D', label: `1D Red Dot (${counts.RED_DOT_5D})` },
                { id: 'BUY', label: `Buy (${counts.BUY})` },
                { id: 'SELL', label: `Sell (${counts.SELL})` },
                { id: 'ALL', label: `All (${counts.ALL})` },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setFilterMode(tab.id)}
                className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                  filterMode === tab.id
                    ? tab.id === 'GREEN_DOT_5D'
                      ? 'bg-[#089981] text-white'
                      : tab.id === 'RED_DOT_5D'
                        ? 'bg-[#F23645] text-white'
                        : 'bg-[#2563EB] text-white'
                    : 'text-[#94A3B8] hover:text-white'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            aria-pressed={highRankOnly}
            onClick={() => setHighRankOnly((v) => !v)}
            className={`h-8 px-3 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 ${
              highRankOnly
                ? 'bg-[#1E293B] border-[#38BDF8] text-[#38BDF8]'
                : 'bg-[#0B111A] border-[#1E293B] text-[#94A3B8] hover:text-white'
            }`}
          >
            Rank Score ≥ 55
          </button>

          {/* Sector Select */}
          <label className="sr-only" htmlFor="signal-sector-filter">
            Filter by NSE sector
          </label>
          <select
            id="signal-sector-filter"
            value={sectorFilter}
            onChange={(e) => setSectorFilter(e.target.value as 'ALL' | SectorName)}
            className="h-8 px-2.5 text-xs bg-[#0B111A] border border-[#1E293B] rounded-md text-[#E2E8F0] focus:outline-none focus:border-[#3B82F6]"
          >
            <option value="ALL">All Sectors</option>
            {sectors.map((sec) => (
              <option key={sec} value={sec}>
                {sec}
              </option>
            ))}
          </select>

          {/* Search Box */}
          <div className="relative">
            <Search
              aria-hidden="true"
              className="w-3.5 h-3.5 text-[#64748B] absolute left-2.5 top-1/2 -translate-y-1/2"
            />
            <label className="sr-only" htmlFor="signal-search-input">
              Search NSE F&amp;O stock
            </label>
            <input
              id="signal-search-input"
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search symbol..."
              className="h-8 pl-8 pr-3 w-40 text-xs bg-[#0B111A] border border-[#1E293B] rounded-md text-white placeholder:text-[#64748B] focus:outline-none focus:border-[#3B82F6]"
            />
          </div>
        </div>
      </div>

      {/* High-Density Ranked Data Grid */}
      {filtered.length === 0 ? (
        <div className="p-10 text-center">
          <p className="text-sm text-[#94A3B8]">
            No NSE F&amp;O stocks match the active ranking filter right now.
          </p>
          <button
            type="button"
            onClick={() => {
              setSearch('');
              setFilterMode('ALL');
              setSectorFilter('ALL');
              setHighRankOnly(false);
            }}
            className="mt-3 px-4 py-2 text-xs font-medium bg-[#1E293B] hover:bg-[#334155] text-white rounded-md transition-colors"
          >
            Show All {signals.length} Ranked NSE Stocks
          </button>
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-[#1E293B] text-[11px] font-medium text-[#94A3B8] bg-[#0F172A]/60">
                <th className="py-2.5 px-4">Rank</th>
                <th className="py-2.5 px-3">Symbol / Sector</th>
                <th className="py-2.5 px-3">Verdict</th>
                <th className="py-2.5 px-3">1D Royston Dot</th>
                <th className="py-2.5 px-3">1D RSI / Div</th>
                <th className="py-2.5 px-3">1D EMA &amp; OB</th>
                <th className="py-2.5 px-3 text-right">LTP (₹)</th>
                <th className="py-2.5 px-3 text-right">Stop / Target 1</th>
                <th className="py-2.5 px-4">
                  {tradeMode === 'OPTION' ? 'Auto Option Strike' : 'Equity Setup'}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#1E293B]/70 text-xs">
              {filtered.map((s) => {
                const isSelected = s.symbol === selectedSymbol;
                const gDot = s.royston.latestGreenDot;
                const rDot = s.royston.latestRedDot;
                const hasGreen = gDot !== null && gDot.barsAgo <= 5;
                const hasRed = rDot !== null && rDot.barsAgo <= 5;

                const sigColor =
                  s.action === 'BUY'
                    ? 'text-[#089981] font-semibold'
                    : s.action === 'SELL'
                      ? 'text-[#F23645] font-semibold'
                      : 'text-[#F59E0B] font-medium';

                return (
                  <tr
                    key={s.symbol}
                    className={`transition-colors ${
                      isSelected ? 'bg-[#1D4ED8]/15' : 'hover:bg-[#1E293B]/45'
                    }`}
                  >
                    <td className="py-2.5 px-4 whitespace-nowrap font-mono tabular-nums">
                      <div className="font-bold text-white">#{s.rank}</div>
                      <div className="text-[11px] text-[#38BDF8]">{s.rankScore}/100</div>
                    </td>
                    <td className="py-2.5 px-3">
                      <button
                        type="button"
                        onClick={() => onSelectSymbol(s.symbol)}
                        className="text-left focus-visible:outline-2 focus-visible:outline-[#3B82F6] rounded"
                      >
                        <div className="font-semibold text-white">{s.symbol}</div>
                        <div className="text-[11px] text-[#94A3B8]">
                          {s.sector} · Lot {s.lotSize}
                        </div>
                      </button>
                    </td>
                    <td className={`py-2.5 px-3 whitespace-nowrap ${sigColor}`}>
                      <div>{s.action}</div>
                      <div className="text-[11px] font-mono text-[#94A3B8] font-normal">
                        Conf {s.confidence}
                      </div>
                    </td>
                    <td className="py-2.5 px-3 whitespace-nowrap font-mono tabular-nums">
                      {hasGreen && (!hasRed || gDot.barsAgo <= rDot.barsAgo) ? (
                        <div>
                          <span className="text-[#089981] font-semibold">
                            {gDot.barsAgo === 0 ? 'GREEN TODAY' : `GREEN ${gDot.barsAgo}D`}
                          </span>
                          <div className="text-[11px] text-[#94A3B8]">
                            Grade {gDot.accuracyGrade} · {gDot.formattedVolume}
                          </div>
                        </div>
                      ) : hasRed ? (
                        <div>
                          <span className="text-[#F23645] font-semibold">
                            {rDot.barsAgo === 0 ? 'RED TODAY' : `RED ${rDot.barsAgo}D`}
                          </span>
                          <div className="text-[11px] text-[#94A3B8]">
                            Grade {rDot.accuracyGrade} · {rDot.formattedVolume}
                          </div>
                        </div>
                      ) : (
                        <span className="text-[#64748B]">No 5D 1D dot</span>
                      )}
                    </td>
                    <td className="py-2.5 px-3 whitespace-nowrap font-mono tabular-nums">
                      {s.dailyDivBias === 'POSITIVE' ? (
                        <div>
                          <span className="text-[#089981] font-semibold">+POS DIV</span>
                          <div className="text-[11px] text-[#94A3B8]">RSI {s.rsi14.toFixed(1)}</div>
                        </div>
                      ) : s.dailyDivBias === 'NEGATIVE' ? (
                        <div>
                          <span className="text-[#F23645] font-semibold">-NEG DIV</span>
                          <div className="text-[11px] text-[#94A3B8]">RSI {s.rsi14.toFixed(1)}</div>
                        </div>
                      ) : (
                        <span className="text-[#CBD5E1]">RSI {s.rsi14.toFixed(1)}</span>
                      )}
                    </td>
                    <td className="py-2.5 px-3 whitespace-nowrap">
                      <div
                        className={
                          s.emaSignal.type.startsWith('BULLISH')
                            ? 'text-[#089981] font-medium'
                            : s.emaSignal.type.startsWith('BEARISH')
                              ? 'text-[#F23645] font-medium'
                              : 'text-[#94A3B8]'
                        }
                      >
                        {s.emaSignal.type === 'NONE'
                          ? s.ltp >= s.ema20
                            ? 'Above EMA20'
                            : 'Below EMA20'
                          : s.emaSignal.type === 'BULLISH_REVERSAL'
                            ? `Bull ${s.emaSignal.emaName} Rev`
                            : s.emaSignal.type === 'BEARISH_REVERSAL'
                              ? `Bear ${s.emaSignal.emaName} Rev`
                              : s.emaSignal.type === 'BULLISH_BREAKOUT'
                                ? `Bull ${s.emaSignal.emaName} Brk`
                                : `Bear ${s.emaSignal.emaName} Brk`}
                      </div>
                      <div className="text-[11px] font-mono text-[#64748B]">
                        OB {s.rankBreakdown.dayOrderBlockScore} · Dot {s.rankBreakdown.dayDotScore} · EMA{' '}
                        {s.rankBreakdown.dayEmaReversalScore + s.rankBreakdown.dayEmaBreakoutScore}
                      </div>
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                      {(() => {
                        const live = liveQuotes?.[s.symbol];
                        const displayLtp = live?.price ?? s.ltp;
                        const displayPct = live?.changePct ?? s.changePct;
                        const flash = rowFlash[s.symbol];
                        return (
                          <>
                            <div
                              className={
                                flash === 'up'
                                  ? 'text-[#22C55E] font-semibold'
                                  : flash === 'down'
                                    ? 'text-[#EF4444] font-semibold'
                                    : 'text-white'
                              }
                            >
                              {displayLtp.toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                            </div>
                            <div
                              className={`text-[11px] ${
                                displayPct >= 0 ? 'text-[#22C55E]' : 'text-[#EF4444]'
                              }`}
                            >
                              {displayPct >= 0 ? '+' : ''}
                              {displayPct.toFixed(2)}%
                              {live?.timestampMs ? ` · ${formatIstTimeMs(live.timestampMs)}` : ''}
                            </div>
                          </>
                        );
                      })()}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                      <div>
                        <span className="text-[#F23645]">{s.stopLoss.toFixed(1)}</span>
                        <span className="text-[#64748B] mx-1">/</span>
                        <span className="text-[#089981]">{s.target1.toFixed(1)}</span>
                      </div>
                      <div className="text-[11px] text-[#64748B]">R:R {s.riskReward}:1</div>
                    </td>
                    <td className="py-2.5 px-4 font-mono text-[#CBD5E1] whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => onSelectSymbol(s.symbol)}
                        className="hover:text-white underline-offset-2 hover:underline text-left"
                      >
                        {tradeMode === 'OPTION' ? (
                          <span>
                            <span className="text-[#38BDF8] font-semibold">
                              {s.optionIdea.instrument} {s.optionIdea.strike}{' '}
                              {s.optionIdea.optionType}
                            </span>{' '}
                            <span className="text-[#94A3B8]">
                              · ₹{s.optionIdea.estimatedPremium}
                            </span>
                          </span>
                        ) : (
                          <span>
                            <span className="text-white font-semibold">EQ</span>{' '}
                            <span className="text-[#089981]">{s.riskReward}:1</span>{' '}
                            <span className="text-[#94A3B8]">
                              · +
                              {(
                                (Math.abs(s.target1 - s.entryPrice) / Math.max(1, s.entryPrice)) *
                                100
                              ).toFixed(1)}
                              %
                            </span>
                          </span>
                        )}
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {directoryExtraMatches.length > 0 && onLoadNseSecurity && (
        <div className="p-3.5 border-t border-[#1E293B] bg-[#0B111A]/80 space-y-2">
          <div className="text-[11px] font-mono text-[#38BDF8]">
            Load live 2Y candles &amp; full indicators from All-NSE Directory ({fullUniverse?.totalCount.toLocaleString('en-IN')} securities):
          </div>
          <div className="flex flex-wrap gap-2">
            {directoryExtraMatches.map((sec) => {
              const busy = loadingSymbol === sec.symbol;
              return (
                <button
                  key={sec.symbol}
                  type="button"
                  disabled={busy}
                  onClick={() => onLoadNseSecurity(sec)}
                  className="px-2.5 py-1.5 text-xs bg-[#111827] hover:bg-[#1E293B] border border-[#1E293B] hover:border-[#38BDF8]/60 rounded-md inline-flex items-center gap-2 text-left transition-colors"
                >
                  {busy ? (
                    <Loader2 className="w-3.5 h-3.5 text-[#38BDF8] animate-spin" />
                  ) : (
                    <Plus className="w-3.5 h-3.5 text-[#38BDF8]" />
                  )}
                  <span className="font-mono font-semibold text-white">{sec.symbol}</span>
                  <span className="text-[11px] text-[#94A3B8] max-w-[140px] truncate">{sec.name}</span>
                  {sec.ltp !== null && (
                    <span className="font-mono tabular-nums text-[11px] text-[#CBD5E1]">
                      ₹{sec.ltp.toLocaleString('en-IN', { maximumFractionDigits: 1 })}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
};
