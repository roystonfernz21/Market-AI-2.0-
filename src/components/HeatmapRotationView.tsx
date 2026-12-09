import React, { useMemo, useState } from 'react';
import { Search } from 'lucide-react';
import { SectorRotationRrgResult, TrajectoryDirection } from '../engine/alphaScanner';
import { NseFullUniversePayload, NseUniverseSecurity } from '../engine/nseFullUniverse';
import { NSE_FO_UNIVERSE } from '../engine/nseUniverse';
import {
  RrgBenchmarkId,
  RrgScope,
  RrgSectorId,
  RrgSectorsApiPayload,
  RrgTimeframe,
  buildStockMojoRrgDataset,
  computeRrgSectorTrajectoryRows,
  mergeRrgSeriesWithBridge,
} from '../engine/stockMojoRrg';
import {
  OhlcBar,
  RotationQuadrant,
  SectorName,
  SectorRotationMetric,
  TradeSignal,
} from '../engine/types';
import { StockMojoRrgPanel } from './StockMojoRrgPanel';

interface HeatmapRotationViewProps {
  signals: TradeSignal[];
  sectors: SectorRotationMetric[];
  alphaSectorRankings?: SectorRotationRrgResult[];
  instruments: Record<string, OhlcBar[]>;
  sectorBenchmarks: Record<string, OhlcBar[]>;
  rrgPayload: RrgSectorsApiPayload | null;
  loadingRrg: boolean;
  onRefreshRrg: () => void;
  fullUniverse?: NseFullUniversePayload | null;
  onInspectSymbol: (symbol: string) => void;
  onOpenSecurity?: (sec: NseUniverseSecurity) => void;
}

function formatTrajectory(t: TrajectoryDirection): string {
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

export const HeatmapRotationView: React.FC<HeatmapRotationViewProps> = ({
  signals,
  sectors,
  alphaSectorRankings = [],
  instruments,
  sectorBenchmarks,
  rrgPayload,
  loadingRrg,
  onRefreshRrg,
  fullUniverse = null,
  onInspectSymbol,
  onOpenSecurity,
}) => {
  const [selectedSector, setSelectedSector] = useState<'ALL' | SectorName>('ALL');
  const [heatmapScope, setHeatmapScope] = useState<'ACTIVE' | 'ALL_NSE'>('ACTIVE');
  const [heatmapSearch, setHeatmapSearch] = useState('');
  const [rrgTimeframe, setRrgTimeframe] = useState<RrgTimeframe>('DAILY');
  const [rrgBenchmark, setRrgBenchmark] = useState<RrgBenchmarkId>('NIFTY');
  const [rrgScope, setRrgScope] = useState<RrgScope>('ALL_SECTORS');
  const [quadrantFilter, setQuadrantFilter] = useState<'ALL' | RotationQuadrant>('ALL');

  const alphaSectorMap = useMemo(
    () => new Map(alphaSectorRankings.map((r) => [r.sector, r])),
    [alphaSectorRankings]
  );

  const mergedRrgSeries = useMemo(
    () => mergeRrgSeriesWithBridge(rrgPayload?.series, instruments, sectorBenchmarks),
    [rrgPayload, instruments, sectorBenchmarks]
  );

  // Unified RRG trajectory rows derived from the exact same StockMojo JdK calculation
  const trajectoryRows = useMemo(() => {
    if (Object.keys(mergedRrgSeries).length > 2) {
      const tableBenchmark: RrgBenchmarkId =
        rrgBenchmark === 'SCOPE_INDEX' ? 'NIFTY' : rrgBenchmark;
      const ds = buildStockMojoRrgDataset({
        rrgSeries: mergedRrgSeries,
        timeframe: rrgTimeframe,
        benchmark: tableBenchmark,
        scope: 'ALL_SECTORS',
      });
      if (ds.entities.length > 0) {
        return computeRrgSectorTrajectoryRows(ds);
      }
    }

    // Fallback bridge while initial overview is still loading
    return sectors.map((sec) => {
      const alphaSec = alphaSectorMap.get(sec.sector);
      return {
        id: sec.sector,
        label: sec.sector,
        color: '#38BDF8',
        quadrant: sec.quadrant,
        quadrantEntryDate: alphaSec?.quadrantEntryDate ?? '—',
        barsInQuadrant: alphaSec?.barsInQuadrant ?? 0,
        justEnteredImproving: alphaSec?.justEnteredImproving ?? false,
        trajectory: alphaSec?.trajectory ?? ('FLAT' as TrajectoryDirection),
        change1D: sec.change1D,
        change1W: sec.change1W,
        change1M: sec.change1M,
        rsRatio: sec.rsRatio,
        rsMomentum: sec.rsMomentum,
        leaderSymbol: sec.topLeader,
      };
    });
  }, [mergedRrgSeries, rrgTimeframe, rrgBenchmark, sectors, alphaSectorMap]);

  const filteredTrajectoryRows = useMemo(
    () =>
      quadrantFilter === 'ALL'
        ? trajectoryRows
        : trajectoryRows.filter((r) => r.quadrant === quadrantFilter),
    [trajectoryRows, quadrantFilter]
  );

  const benchmarkLabel =
    rrgBenchmark === 'BANKNIFTY'
      ? 'Nifty Bank'
      : rrgBenchmark === 'SENSEX'
        ? 'Sensex'
        : 'Nifty 50';

  const weightMap = useMemo(() => {
    const map = new Map<string, number>();
    for (const meta of NSE_FO_UNIVERSE) {
      map.set(meta.symbol, meta.weightInPortfolio);
    }
    return map;
  }, []);

  const groupedAssets = useMemo(() => {
    const q = heatmapSearch.trim().toLowerCase();
    const groups = new Map<SectorName, TradeSignal[]>();
    for (const s of signals) {
      if (selectedSector !== 'ALL' && s.sector !== selectedSector) continue;
      if (q && !s.symbol.toLowerCase().includes(q) && !s.name.toLowerCase().includes(q)) continue;
      const list = groups.get(s.sector) ?? [];
      list.push(s);
      groups.set(s.sector, list);
    }
    return Array.from(groups.entries());
  }, [signals, selectedSector, heatmapSearch]);

  const groupedFullNseAssets = useMemo(() => {
    if (!fullUniverse?.securities.length) return [];
    const q = heatmapSearch.trim().toLowerCase();
    const groups = new Map<SectorName, NseUniverseSecurity[]>();
    const perSectorCap = selectedSector === 'ALL' ? 12 : 48;
    for (const sec of fullUniverse.securities) {
      if (sec.securityType === 'INDEX' || sec.ltp === null) continue;
      if (selectedSector !== 'ALL' && sec.sector !== selectedSector) continue;
      if (
        q &&
        !sec.symbol.toLowerCase().includes(q) &&
        !sec.name.toLowerCase().includes(q) &&
        !sec.industry.toLowerCase().includes(q)
      ) {
        continue;
      }
      const list = groups.get(sec.sector) ?? [];
      if (list.length < perSectorCap) {
        list.push(sec);
        groups.set(sec.sector, list);
      }
    }
    return Array.from(groups.entries());
  }, [fullUniverse, selectedSector, heatmapSearch]);

  const getTileStyle = (changePct: number, action: TradeSignal['action']) => {
    if (changePct >= 1.4 || (action === 'BUY' && changePct >= 0.4)) {
      return 'bg-[#14532D]/70 border-[#16A34A]/60 hover:border-[#22C55E]';
    }
    if (changePct >= 0) {
      return 'bg-[#14532D]/35 border-[#16A34A]/35 hover:border-[#22C55E]/70';
    }
    if (changePct <= -1.4 || (action === 'SELL' && changePct <= -0.4)) {
      return 'bg-[#7F1D1D]/70 border-[#DC2626]/60 hover:border-[#EF4444]';
    }
    return 'bg-[#7F1D1D]/35 border-[#DC2626]/35 hover:border-[#EF4444]/70';
  };

  return (
    <div className="space-y-6">
      {/* StockMojo-Style 24-Sector Interactive Relative Rotation Graph */}
      <StockMojoRrgPanel
        rrgPayload={rrgPayload}
        loadingRrg={loadingRrg}
        onRefreshRrg={onRefreshRrg}
        instruments={instruments}
        sectorBenchmarks={sectorBenchmarks}
        timeframe={rrgTimeframe}
        onTimeframeChange={setRrgTimeframe}
        benchmark={rrgBenchmark}
        onBenchmarkChange={setRrgBenchmark}
        scope={rrgScope}
        onScopeChange={setRrgScope}
        onInspectSymbol={onInspectSymbol}
      />

      {/* Sector RRG Ranking & Quadrant Trajectory (All 24 Sectors Synchronized 1:1 with RRG Graph) */}
      <section
        aria-label="Sector RRG Ranking & Quadrant Trajectory"
        className="bg-[#111827] border border-[#1E293B] rounded-lg p-5 flex flex-col"
      >
        <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
          <div>
            <h2 className="text-base font-semibold text-white">
              Sector RRG Ranking &amp; Quadrant Trajectory
            </h2>
            <p className="text-xs text-[#94A3B8] mt-0.5">
              All {trajectoryRows.length} NSE sectors ranked via JdK SMA(10)/SMA(30) vs{' '}
              {benchmarkLabel} ({rrgTimeframe === 'WEEKLY' ? 'Weekly' : 'Daily'}) · Click any sector
              to drill into constituents
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-1 p-1 bg-[#0B111A] border border-[#1E293B] rounded-md">
            {(
              [
                { id: 'ALL', label: `All (${trajectoryRows.length})` },
                { id: 'LEADING', label: 'Leading' },
                { id: 'IMPROVING', label: 'Improving' },
                { id: 'WEAKENING', label: 'Weakening' },
                { id: 'LAGGING', label: 'Lagging' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setQuadrantFilter(opt.id)}
                className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                  quadrantFilter === opt.id
                    ? 'bg-[#2563EB] text-white'
                    : 'text-[#94A3B8] hover:text-white'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <div className="overflow-x-auto flex-1">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-[#1E293B] text-[11px] text-[#94A3B8]">
                <th className="py-2 pr-3">Sector</th>
                <th className="py-2 px-2">Quadrant</th>
                <th className="py-2 px-2">Entry Date</th>
                <th className="py-2 px-2">Trajectory</th>
                <th className="py-2 px-2 text-right">1D %</th>
                <th className="py-2 px-2 text-right">1M %</th>
                <th className="py-2 px-2 text-right">RS Ratio</th>
                <th className="py-2 px-2 text-right">RS Mom</th>
                <th className="py-2 pl-2">Leader</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#1E293B]/70 font-mono tabular-nums">
              {filteredTrajectoryRows.map((row) => {
                const qColor =
                  row.quadrant === 'LEADING'
                    ? 'text-[#22C55E]'
                    : row.quadrant === 'IMPROVING'
                      ? 'text-[#60A5FA]'
                      : row.quadrant === 'WEAKENING'
                        ? 'text-[#F59E0B]'
                        : 'text-[#EF4444]';
                const unit = rrgTimeframe === 'WEEKLY' ? 'w' : 'd';
                return (
                  <tr key={row.id} className="hover:bg-[#1E293B]/40">
                    <td className="py-2.5 pr-3 font-sans font-medium text-white whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => {
                          if (rrgPayload?.series?.[row.id]) {
                            setRrgScope(row.id as RrgSectorId);
                          }
                        }}
                        className="inline-flex items-center gap-2 hover:text-[#38BDF8] transition-colors"
                      >
                        <span
                          className="w-2 h-2 rounded-full shrink-0"
                          style={{ backgroundColor: row.color }}
                        />
                        <span>{row.label}</span>
                      </button>
                      {row.justEnteredImproving && (
                        <span className="ml-1.5 text-[10px] font-mono text-[#38BDF8]">FRESH</span>
                      )}
                    </td>
                    <td className={`py-2.5 px-2 font-sans font-semibold whitespace-nowrap ${qColor}`}>
                      {row.quadrant}
                    </td>
                    <td className="py-2.5 px-2 text-[#CBD5E1] whitespace-nowrap text-[11px]">
                      {row.barsInQuadrant > 0
                        ? `${row.quadrantEntryDate} (${row.barsInQuadrant}${unit})`
                        : '—'}
                    </td>
                    <td className="py-2.5 px-2 font-sans text-[#CBD5E1] whitespace-nowrap text-[11px]">
                      {formatTrajectory(row.trajectory)}
                    </td>
                    <td
                      className={`py-2.5 px-2 text-right ${
                        row.change1D >= 0 ? 'text-[#22C55E]' : 'text-[#EF4444]'
                      }`}
                    >
                      {row.change1D >= 0 ? '+' : ''}
                      {row.change1D.toFixed(2)}%
                    </td>
                    <td
                      className={`py-2.5 px-2 text-right ${
                        row.change1M >= 0 ? 'text-[#22C55E]' : 'text-[#EF4444]'
                      }`}
                    >
                      {row.change1M >= 0 ? '+' : ''}
                      {row.change1M.toFixed(2)}%
                    </td>
                    <td className="py-2.5 px-2 text-right text-white font-semibold">
                      {row.rsRatio.toFixed(2)}
                    </td>
                    <td className="py-2.5 px-2 text-right text-[#CBD5E1]">
                      {row.rsMomentum.toFixed(2)}
                    </td>
                    <td className="py-2.5 pl-2">
                      <button
                        type="button"
                        onClick={() => onInspectSymbol(row.leaderSymbol)}
                        className="text-[#38BDF8] hover:underline"
                      >
                        {row.leaderSymbol}
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* Portfolio & All-Assets NSE Heatmap */}
      <section
        aria-label="NSE F&O Portfolio Heatmap"
        className="bg-[#111827] border border-[#1E293B] rounded-lg p-5"
      >
        <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-[#1E293B]">
          <div>
            <h2 className="text-base font-semibold text-white">
              NSE Portfolio &amp; Full-Market Asset Heatmap
            </h2>
            <p className="text-xs text-[#94A3B8] mt-0.5">
              Switch between Active Analyzed ({signals.length}) and All{' '}
              {fullUniverse ? fullUniverse.totalCount.toLocaleString('en-IN') : '3,400+'} NSE Listed Stocks · Click any tile to load live Chart &amp; Indicators
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {fullUniverse && (
              <div className="flex items-center gap-1 p-1 bg-[#0B111A] border border-[#1E293B] rounded-md">
                <button
                  type="button"
                  onClick={() => setHeatmapScope('ACTIVE')}
                  className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                    heatmapScope === 'ACTIVE'
                      ? 'bg-[#2563EB] text-white'
                      : 'text-[#94A3B8] hover:text-white'
                  }`}
                >
                  Active ({signals.length})
                </button>
                <button
                  type="button"
                  onClick={() => setHeatmapScope('ALL_NSE')}
                  className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                    heatmapScope === 'ALL_NSE'
                      ? 'bg-[#089981] text-white'
                      : 'text-[#94A3B8] hover:text-white'
                  }`}
                >
                  All NSE ({fullUniverse.totalCount.toLocaleString('en-IN')})
                </button>
              </div>
            )}

            <div className="relative">
              <Search className="w-3.5 h-3.5 text-[#64748B] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                value={heatmapSearch}
                onChange={(e) => setHeatmapSearch(e.target.value)}
                placeholder="Filter heatmap symbol..."
                aria-label="Filter heatmap stocks"
                className="h-8 w-44 pl-8 pr-2.5 text-xs bg-[#0B111A] border border-[#1E293B] focus:border-[#38BDF8] rounded-md text-white placeholder-[#64748B] focus:outline-none"
              />
            </div>
          </div>
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-1 p-1 bg-[#0B111A] border border-[#1E293B] rounded-md w-fit">
          <button
            type="button"
            onClick={() => setSelectedSector('ALL')}
            className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
              selectedSector === 'ALL'
                ? 'bg-[#2563EB] text-white'
                : 'text-[#94A3B8] hover:text-white'
            }`}
          >
            All Sectors
          </button>
          {sectors.map((sec) => (
            <button
              key={sec.sector}
              type="button"
              onClick={() => setSelectedSector(sec.sector)}
              className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                selectedSector === sec.sector
                  ? 'bg-[#2563EB] text-white'
                  : 'text-[#94A3B8] hover:text-white'
              }`}
            >
              {sec.sector}
            </button>
          ))}
        </div>

        {heatmapScope === 'ALL_NSE' && fullUniverse ? (
          <div className="mt-5 grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-5">
            {groupedFullNseAssets.map(([sector, items]) => (
              <div key={sector} className="space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-[#E2E8F0]">{sector}</span>
                  <span className="text-[#94A3B8] font-mono tabular-nums">
                    Top {items.length} by NSE Turnover
                  </span>
                </div>
                <div className="grid grid-cols-6 gap-2">
                  {items.map((sec) => {
                    const chg = sec.changePct ?? 0;
                    const pseudoAction: TradeSignal['action'] =
                      chg >= 1 ? 'BUY' : chg <= -1 ? 'SELL' : 'WATCH';
                    return (
                      <button
                        key={sec.symbol}
                        type="button"
                        onClick={() =>
                          onOpenSecurity ? onOpenSecurity(sec) : onInspectSymbol(sec.symbol)
                        }
                        className={`col-span-3 text-left p-2.5 rounded-md border transition-colors ${getTileStyle(
                          chg,
                          pseudoAction
                        )}`}
                      >
                        <div className="flex items-baseline justify-between gap-1">
                          <span className="text-xs font-bold text-white truncate">{sec.symbol}</span>
                          <span className="text-[10px] font-mono text-[#CBD5E1]">
                            {sec.deliveryPct !== null ? `${sec.deliveryPct.toFixed(0)}%D` : sec.series}
                          </span>
                        </div>
                        <div className="mt-1 flex items-baseline justify-between font-mono tabular-nums">
                          <span className="text-xs font-semibold text-white">
                            ₹{(sec.ltp ?? 0).toLocaleString('en-IN', { maximumFractionDigits: 1 })}
                          </span>
                          <span
                            className={`text-[11px] font-medium ${
                              chg >= 0 ? 'text-[#86EFAC]' : 'text-[#FCA5A5]'
                            }`}
                          >
                            {chg >= 0 ? '+' : ''}
                            {chg.toFixed(2)}%
                          </span>
                        </div>
                        <div className="mt-0.5 text-[10px] text-[#CBD5E1]/80 truncate">
                          {sec.name}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="mt-5 grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-5">
            {groupedAssets.map(([sector, items]) => (
              <div key={sector} className="space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-[#E2E8F0]">{sector}</span>
                  <span className="text-[#94A3B8] font-mono tabular-nums">
                    {items.length} {items.length === 1 ? 'asset' : 'assets'}
                  </span>
                </div>
                <div className="grid grid-cols-6 gap-2">
                  {items.map((item) => {
                    const weight = weightMap.get(item.symbol) ?? 7;
                    const colSpan =
                      items.length === 1
                        ? 'col-span-6'
                        : weight >= 11
                          ? 'col-span-6 sm:col-span-3'
                          : 'col-span-3';
                    return (
                      <button
                        key={item.symbol}
                        type="button"
                        onClick={() => onInspectSymbol(item.symbol)}
                        className={`${colSpan} text-left p-3 rounded-md border transition-colors ${getTileStyle(
                          item.changePct,
                          item.action
                        )}`}
                      >
                        <div className="flex items-baseline justify-between gap-1">
                          <span className="text-xs font-bold text-white truncate">{item.symbol}</span>
                          <span className="text-[11px] font-mono font-semibold text-[#E2E8F0]">
                            {item.action}
                          </span>
                        </div>
                        <div className="mt-1.5 flex items-baseline justify-between font-mono tabular-nums">
                          <span className="text-sm font-semibold text-white">
                            ₹{item.ltp.toLocaleString('en-IN', { maximumFractionDigits: 1 })}
                          </span>
                          <span
                            className={`text-xs font-medium ${
                              item.changePct >= 0 ? 'text-[#86EFAC]' : 'text-[#FCA5A5]'
                            }`}
                          >
                            {item.changePct >= 0 ? '+' : ''}
                            {item.changePct.toFixed(2)}%
                          </span>
                        </div>
                        <div className="mt-1 text-[11px] text-[#CBD5E1]/85 font-mono tabular-nums">
                          RSI {item.rsi14.toFixed(0)} · Score {item.confidence}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
};
