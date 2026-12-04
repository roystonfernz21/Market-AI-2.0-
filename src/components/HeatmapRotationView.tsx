import React, { useMemo, useState } from 'react';
import { SectorRotationRrgResult, TrajectoryDirection } from '../engine/alphaScanner';
import { NSE_FO_UNIVERSE } from '../engine/nseUniverse';
import { SectorName, SectorRotationMetric, TradeSignal } from '../engine/types';

interface HeatmapRotationViewProps {
  signals: TradeSignal[];
  sectors: SectorRotationMetric[];
  alphaSectorRankings?: SectorRotationRrgResult[];
  onInspectSymbol: (symbol: string) => void;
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
  onInspectSymbol,
}) => {
  const [selectedSector, setSelectedSector] = useState<'ALL' | SectorName>('ALL');

  const alphaSectorMap = useMemo(
    () => new Map(alphaSectorRankings.map((r) => [r.sector, r])),
    [alphaSectorRankings]
  );

  const weightMap = useMemo(() => {
    const map = new Map<string, number>();
    for (const meta of NSE_FO_UNIVERSE) {
      map.set(meta.symbol, meta.weightInPortfolio);
    }
    return map;
  }, []);

  const groupedAssets = useMemo(() => {
    const groups = new Map<SectorName, TradeSignal[]>();
    for (const s of signals) {
      if (selectedSector !== 'ALL' && s.sector !== selectedSector) continue;
      const list = groups.get(s.sector) ?? [];
      list.push(s);
      groups.set(s.sector, list);
    }
    return Array.from(groups.entries());
  }, [signals, selectedSector]);

  // RRG SVG Plot bounds
  const rrgW = 540;
  const rrgH = 340;
  const pad = 38;
  const minVal = 92;
  const maxVal = 108;

  const toX = (rsRatio: number) => {
    const clamped = Math.max(minVal, Math.min(maxVal, rsRatio));
    return pad + ((clamped - minVal) / (maxVal - minVal)) * (rrgW - pad * 2);
  };
  const toY = (rsMom: number) => {
    const clamped = Math.max(minVal, Math.min(maxVal, rsMom));
    return rrgH - pad - ((clamped - minVal) / (maxVal - minVal)) * (rrgH - pad * 2);
  };

  const midX = toX(100);
  const midY = toY(100);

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
      {/* Portfolio & All-Assets F&O Heatmap */}
      <section
        aria-label="NSE F&O Portfolio Heatmap"
        className="bg-[#111827] border border-[#1E293B] rounded-lg p-5"
      >
        <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-[#1E293B]">
          <div>
            <h2 className="text-base font-semibold text-white">
              NSE F&O Portfolio & Asset Heatmap
            </h2>
            <p className="text-xs text-[#94A3B8] mt-0.5">
              Tile area scales with portfolio weight · Click any asset to inspect Order Blocks and Volume Profile
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-1 p-1 bg-[#0B111A] border border-[#1E293B] rounded-md">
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
        </div>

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
                        <span className="text-xs font-bold text-white truncate">
                          {item.symbol}
                        </span>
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
      </section>

      {/* Sector Rotation RRG Quadrant + Table */}
      <section
        aria-label="NSE Sector Rotation Matrix"
        className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-stretch"
      >
        <div className="xl:col-span-6 bg-[#111827] border border-[#1E293B] rounded-lg p-5">
          <h2 className="text-base font-semibold text-white">
            Sector Rotation Quadrant (vs Nifty 50)
          </h2>
          <p className="text-xs text-[#94A3B8] mt-0.5 mb-4">
            Relative Strength Ratio (X) vs Relative Momentum (Y) · Capital rotates clockwise from Improving to Leading
          </p>

          <svg viewBox={`0 0 ${rrgW} ${rrgH}`} className="w-full h-auto select-none">
            {/* 4 Quadrant Backgrounds */}
            <rect
              x={midX}
              y={pad}
              width={rrgW - pad - midX}
              height={midY - pad}
              fill="rgba(22, 163, 74, 0.09)"
            />
            <rect
              x={midX}
              y={midY}
              width={rrgW - pad - midX}
              height={rrgH - pad - midY}
              fill="rgba(217, 119, 6, 0.08)"
            />
            <rect
              x={pad}
              y={midY}
              width={midX - pad}
              height={rrgH - pad - midY}
              fill="rgba(220, 38, 38, 0.09)"
            />
            <rect
              x={pad}
              y={pad}
              width={midX - pad}
              height={midY - pad}
              fill="rgba(59, 130, 246, 0.09)"
            />

            {/* Axes */}
            <line x1={pad} y1={midY} x2={rrgW - pad} y2={midY} stroke="#475569" strokeDasharray="4 3" />
            <line x1={midX} y1={pad} x2={midX} y2={rrgH - pad} stroke="#475569" strokeDasharray="4 3" />
            <rect
              x={pad}
              y={pad}
              width={rrgW - pad * 2}
              height={rrgH - pad * 2}
              fill="none"
              stroke="#1E293B"
            />

            {/* Quadrant Labels */}
            <text x={rrgW - pad - 8} y={pad + 16} textAnchor="end" fill="#22C55E" fontSize="11" fontWeight="600">
              LEADING
            </text>
            <text x={rrgW - pad - 8} y={rrgH - pad - 8} textAnchor="end" fill="#F59E0B" fontSize="11" fontWeight="600">
              WEAKENING
            </text>
            <text x={pad + 8} y={rrgH - pad - 8} textAnchor="start" fill="#EF4444" fontSize="11" fontWeight="600">
              LAGGING
            </text>
            <text x={pad + 8} y={pad + 16} textAnchor="start" fill="#60A5FA" fontSize="11" fontWeight="600">
              IMPROVING
            </text>

            {/* Axis captions */}
            <text x={rrgW / 2} y={rrgH - 10} textAnchor="middle" fill="#94A3B8" fontSize="10" fontFamily="IBM Plex Mono, monospace">
              Relative Strength Ratio (100 = Nifty Benchmark)
            </text>

            {/* Sector Points */}
            {sectors.map((sec) => {
              const cx = toX(sec.rsRatio);
              const cy = toY(sec.rsMomentum);
              const fill =
                sec.quadrant === 'LEADING'
                  ? '#22C55E'
                  : sec.quadrant === 'IMPROVING'
                    ? '#60A5FA'
                    : sec.quadrant === 'WEAKENING'
                      ? '#F59E0B'
                      : '#EF4444';
              return (
                <g key={sec.sector}>
                  <circle cx={cx} cy={cy} r="5.5" fill={fill} stroke="#0B111A" strokeWidth="1.5" />
                  <text
                    x={cx + 8}
                    y={cy + 3.5}
                    fill="#E2E8F0"
                    fontSize="10.5"
                    fontWeight="500"
                  >
                    {sec.sector}
                  </text>
                </g>
              );
            })}
          </svg>
        </div>

        <div className="xl:col-span-6 bg-[#111827] border border-[#1E293B] rounded-lg p-5 flex flex-col">
          <h2 className="text-base font-semibold text-white">
            Sector RRG Ranking &amp; Quadrant Trajectory
          </h2>
          <p className="text-xs text-[#94A3B8] mt-0.5 mb-4">
            Unified NSE sectoral rotation with exact Quadrant Entry Date, Days in Quadrant, and Relative Strength vs Nifty 50
          </p>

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
                  <th className="py-2 pl-2">Leader</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1E293B]/70 font-mono tabular-nums">
                {sectors.map((sec) => {
                  const alphaSec = alphaSectorMap.get(sec.sector);
                  const qColor =
                    sec.quadrant === 'LEADING'
                      ? 'text-[#22C55E]'
                      : sec.quadrant === 'IMPROVING'
                        ? 'text-[#60A5FA]'
                        : sec.quadrant === 'WEAKENING'
                          ? 'text-[#F59E0B]'
                          : 'text-[#EF4444]';
                  return (
                    <tr key={sec.sector} className="hover:bg-[#1E293B]/40">
                      <td className="py-2.5 pr-3 font-sans font-medium text-white whitespace-nowrap">
                        {sec.sector}
                        {alphaSec?.justEnteredImproving && (
                          <span className="ml-1.5 text-[10px] font-mono text-[#38BDF8]">
                            FRESH
                          </span>
                        )}
                      </td>
                      <td className={`py-2.5 px-2 font-sans font-semibold whitespace-nowrap ${qColor}`}>
                        {sec.quadrant}
                      </td>
                      <td className="py-2.5 px-2 text-[#CBD5E1] whitespace-nowrap text-[11px]">
                        {alphaSec ? `${alphaSec.quadrantEntryDate} (${alphaSec.barsInQuadrant}d)` : '—'}
                      </td>
                      <td className="py-2.5 px-2 font-sans text-[#CBD5E1] whitespace-nowrap text-[11px]">
                        {alphaSec ? formatTrajectory(alphaSec.trajectory) : '—'}
                      </td>
                      <td
                        className={`py-2.5 px-2 text-right ${
                          sec.change1D >= 0 ? 'text-[#22C55E]' : 'text-[#EF4444]'
                        }`}
                      >
                        {sec.change1D >= 0 ? '+' : ''}
                        {sec.change1D.toFixed(2)}%
                      </td>
                      <td
                        className={`py-2.5 px-2 text-right ${
                          sec.change1M >= 0 ? 'text-[#22C55E]' : 'text-[#EF4444]'
                        }`}
                      >
                        {sec.change1M >= 0 ? '+' : ''}
                        {sec.change1M.toFixed(2)}%
                      </td>
                      <td className="py-2.5 px-2 text-right text-[#CBD5E1]">
                        {sec.rsRatio.toFixed(1)}
                      </td>
                      <td className="py-2.5 pl-2">
                        <button
                          type="button"
                          onClick={() => onInspectSymbol(sec.topLeader)}
                          className="text-[#38BDF8] hover:underline"
                        >
                          {sec.topLeader}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      </section>
    </div>
  );
};
