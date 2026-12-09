import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Loader2,
  Maximize2,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { apiFetch, apiUrl } from '../engine/api';
import {
  RRG_ALL_24_SECTORS,
  RRG_INDEX_DEFINITIONS,
  RRG_INDEX_MAP,
  RrgBenchmarkId,
  RrgConstituentsApiPayload,
  RrgEntitySlice,
  RrgScope,
  RrgSectorId,
  RrgSectorsApiPayload,
  RrgTimeframe,
  buildCatmullRomSegments,
  buildStockMojoRrgDataset,
  computeRrgViewportBounds,
  formatShortRrgDate,
  sliceRrgAtCursor,
} from '../engine/stockMojoRrg';
import { OhlcBar, RotationQuadrant } from '../engine/types';

interface StockMojoRrgPanelProps {
  rrgPayload: RrgSectorsApiPayload | null;
  loadingRrg: boolean;
  onRefreshRrg: () => void;
  instruments: Record<string, OhlcBar[]>;
  timeframe: RrgTimeframe;
  onTimeframeChange: (tf: RrgTimeframe) => void;
  benchmark: RrgBenchmarkId;
  onBenchmarkChange: (bm: RrgBenchmarkId) => void;
  scope: RrgScope;
  onScopeChange: (scope: RrgScope) => void;
  onInspectSymbol: (symbol: string) => void;
}

const SVG_W = 860;
const SVG_H = 500;
const PAD_L = 54;
const PAD_R = 28;
const PAD_T = 26;
const PAD_B = 46;

const QUADRANT_META: Record<
  RotationQuadrant,
  {
    title: string;
    subtitle: string;
    color: string;
    topBorder: string;
    bgTint: string;
  }
> = {
  IMPROVING: {
    title: 'Improving',
    subtitle: 'Weak trend, rising momentum',
    color: '#60A5FA',
    topBorder: 'border-t-[#3B82F6]',
    bgTint: 'rgba(59, 130, 246, 0.08)',
  },
  LEADING: {
    title: 'Leading',
    subtitle: 'Strong trend & momentum',
    color: '#22C55E',
    topBorder: 'border-t-[#22C55E]',
    bgTint: 'rgba(34, 197, 94, 0.09)',
  },
  WEAKENING: {
    title: 'Weakening',
    subtitle: 'Strong trend, fading momentum',
    color: '#F59E0B',
    topBorder: 'border-t-[#F59E0B]',
    bgTint: 'rgba(245, 158, 11, 0.08)',
  },
  LAGGING: {
    title: 'Lagging',
    subtitle: 'Weak trend & momentum',
    color: '#EF4444',
    topBorder: 'border-t-[#EF4444]',
    bgTint: 'rgba(239, 68, 68, 0.09)',
  },
};

export const StockMojoRrgPanel: React.FC<StockMojoRrgPanelProps> = ({
  rrgPayload,
  loadingRrg,
  onRefreshRrg,
  instruments,
  timeframe,
  onTimeframeChange,
  benchmark,
  onBenchmarkChange,
  scope,
  onScopeChange,
  onInspectSymbol,
}) => {
  const [tailLength, setTailLength] = useState<number>(10);
  const [zoomLevel, setZoomLevel] = useState<number>(1);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [cursorIndex, setCursorIndex] = useState<number | null>(null);
  const [hiddenIds, setHiddenIds] = useState<Set<string>>(() => new Set());
  const [hoveredId, setHoveredId] = useState<string | null>(null);

  const [constituentCache, setConstituentCache] = useState<
    Partial<Record<RrgSectorId, RrgConstituentsApiPayload>>
  >({});
  const [loadingConstituents, setLoadingConstituents] = useState<boolean>(false);
  const activeFetchScopeRef = useRef<RrgScope>(scope);
  activeFetchScopeRef.current = scope;

  // Fetch live constituent bars on-demand whenever user drills into any of the 25 indices/sectors
  useEffect(() => {
    if (scope === 'ALL_SECTORS') {
      setLoadingConstituents(false);
      return;
    }
    if (constituentCache[scope]) {
      setLoadingConstituents(false);
      return;
    }

    let cancelled = false;
    setLoadingConstituents(true);

    apiFetch(apiUrl(`/api/market/rrg-constituents?indexId=${encodeURIComponent(scope)}`))
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error('Failed constituent fetch'))))
      .then((payload: RrgConstituentsApiPayload) => {
        if (!cancelled && payload?.constituents) {
          setConstituentCache((prev) => ({ ...prev, [scope]: payload }));
        }
      })
      .catch(() => {
        // Fallback below will use any constituents already present in `instruments`
      })
      .finally(() => {
        if (!cancelled && activeFetchScopeRef.current === scope) {
          setLoadingConstituents(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [scope, constituentCache]);

  // Build effective constituent series for drill-down (preferring dedicated 2y API feed, falling back to loaded instruments)
  const activeConstituentSeries = useMemo(() => {
    if (scope === 'ALL_SECTORS') return [];
    const cached = constituentCache[scope];
    if (cached && cached.constituents.length > 0) {
      return cached.constituents;
    }
    const def = RRG_INDEX_MAP[scope];
    if (!def) return [];
    const localList: Array<{ symbol: string; name: string; bars: OhlcBar[] }> = [];
    for (const sym of def.fallbackConstituents) {
      const bars = instruments[sym];
      if (bars && bars.length >= 25) {
        localList.push({ symbol: sym, name: sym, bars });
      }
    }
    return localList;
  }, [scope, constituentCache, instruments]);

  const effectiveRrgSeries = useMemo(() => {
    if (rrgPayload?.series && Object.keys(rrgPayload.series).length > 0) {
      return rrgPayload.series;
    }
    // Lightweight bridge before /api/market/rrg-sectors finishes first load
    const bridge: Record<string, OhlcBar[]> = {};
    if (instruments.NIFTY) bridge.NIFTY = instruments.NIFTY;
    if (instruments.BANKNIFTY) bridge.BANKNIFTY = instruments.BANKNIFTY;
    return bridge;
  }, [rrgPayload, instruments]);

  const dataset = useMemo(
    () =>
      buildStockMojoRrgDataset({
        rrgSeries: effectiveRrgSeries,
        constituentSeries: activeConstituentSeries,
        timeframe,
        benchmark,
        scope,
      }),
    [effectiveRrgSeries, activeConstituentSeries, timeframe, benchmark, scope]
  );

  const maxCursor = Math.max(0, dataset.dates.length - 1);
  const activeCursor =
    cursorIndex === null ? maxCursor : Math.max(0, Math.min(maxCursor, cursorIndex));

  // Reset cursor & visibility whenever scope/timeframe/benchmark changes
  useEffect(() => {
    setCursorIndex(null);
    setIsPlaying(false);
    setHiddenIds(new Set());
    setHoveredId(null);
    setZoomLevel(1);
  }, [scope, timeframe, benchmark]);

  // Playback animation loop
  useEffect(() => {
    if (!isPlaying || maxCursor <= 0) return;
    const timer = window.setInterval(() => {
      setCursorIndex((prev) => {
        const cur = prev === null ? 0 : prev;
        if (cur >= maxCursor) {
          setIsPlaying(false);
          return maxCursor;
        }
        return cur + 1;
      });
    }, 260);
    return () => window.clearInterval(timer);
  }, [isPlaying, maxCursor]);

  const snapshot = useMemo(
    () => sliceRrgAtCursor(dataset, activeCursor, tailLength),
    [dataset, activeCursor, tailLength]
  );

  const visibleSlices = useMemo(
    () => snapshot.slices.filter((s) => !hiddenIds.has(s.id)),
    [snapshot.slices, hiddenIds]
  );

  const visibleQuadrantBuckets = useMemo(() => {
    const buckets: Record<RotationQuadrant, RrgEntitySlice[]> = {
      IMPROVING: [],
      LEADING: [],
      WEAKENING: [],
      LAGGING: [],
    };
    for (const s of visibleSlices) {
      buckets[s.head.quadrant].push(s);
    }
    (Object.keys(buckets) as RotationQuadrant[]).forEach((q) => {
      buckets[q].sort((a, b) => b.head.rsRatio - a.head.rsRatio);
    });
    return buckets;
  }, [visibleSlices]);

  const bounds = useMemo(
    () =>
      computeRrgViewportBounds(
        visibleSlices.length > 0 ? visibleSlices : snapshot.slices,
        zoomLevel
      ),
    [visibleSlices, snapshot.slices, zoomLevel]
  );

  const plotW = SVG_W - PAD_L - PAD_R;
  const plotH = SVG_H - PAD_T - PAD_B;

  const toX = (rsRatio: number) =>
    PAD_L + ((rsRatio - bounds.minX) / Math.max(0.001, bounds.maxX - bounds.minX)) * plotW;

  const toY = (rsMomentum: number) =>
    SVG_H -
    PAD_B -
    ((rsMomentum - bounds.minY) / Math.max(0.001, bounds.maxY - bounds.minY)) * plotH;

  const midX = toX(100);
  const midY = toY(100);

  const xTicks = useMemo(() => {
    const step = (bounds.maxX - bounds.minX) / 6;
    return [0, 1, 2, 3, 4, 5, 6].map((i) => Number((bounds.minX + step * i).toFixed(1)));
  }, [bounds.minX, bounds.maxX]);

  const yTicks = useMemo(() => {
    const step = (bounds.maxY - bounds.minY) / 5;
    return [0, 1, 2, 3, 4, 5].map((i) => Number((bounds.minY + step * i).toFixed(1)));
  }, [bounds.minY, bounds.maxY]);

  // Lightweight deterministic label de-collision so dense 24-sector clusters remain legible
  const labelOffsets = useMemo(() => {
    const map = new Map<string, { dx: number; dy: number; anchor: 'start' | 'end' }>();
    const placed: Array<{ x: number; y: number; w: number; h: number }> = [];

    const sorted = [...visibleSlices].sort((a, b) => a.head.rsRatio - b.head.rsRatio);
    for (const s of sorted) {
      const hx =
        PAD_L + ((s.head.rsRatio - bounds.minX) / Math.max(0.001, bounds.maxX - bounds.minX)) * plotW;
      const hy =
        SVG_H -
        PAD_B -
        ((s.head.rsMomentum - bounds.minY) / Math.max(0.001, bounds.maxY - bounds.minY)) * plotH;

      const estW = Math.max(46, s.shortLabel.length * 6.8);
      const estH = 14;
      const preferLeft = hx > SVG_W - PAD_R - estW - 14;
      const candidates: Array<{ dx: number; dy: number; anchor: 'start' | 'end' }> = preferLeft
        ? [
            { dx: -9, dy: 4, anchor: 'end' },
            { dx: -9, dy: -10, anchor: 'end' },
            { dx: -9, dy: 16, anchor: 'end' },
            { dx: 9, dy: 4, anchor: 'start' },
            { dx: -9, dy: -22, anchor: 'end' },
            { dx: -9, dy: 28, anchor: 'end' },
          ]
        : [
            { dx: 9, dy: 4, anchor: 'start' },
            { dx: 9, dy: -10, anchor: 'start' },
            { dx: 9, dy: 16, anchor: 'start' },
            { dx: -9, dy: 4, anchor: 'end' },
            { dx: -9, dy: -10, anchor: 'end' },
            { dx: 9, dy: -22, anchor: 'start' },
            { dx: 9, dy: 28, anchor: 'start' },
          ];

      let chosen = candidates[0];
      let placedBox: { x: number; y: number; w: number; h: number } | null = null;
      for (const cand of candidates) {
        const bx = cand.anchor === 'start' ? hx + cand.dx : hx + cand.dx - estW;
        const by = hy + cand.dy - estH + 2;
        if (bx < PAD_L + 4 || bx + estW > SVG_W - PAD_R - 4 || by < PAD_T + 4 || by + estH > SVG_H - PAD_B - 4) {
          continue;
        }
        const overlaps = placed.some(
          (p) =>
            bx < p.x + p.w + 4 &&
            bx + estW + 4 > p.x &&
            by < p.y + p.h + 3 &&
            by + estH + 3 > p.y
        );
        if (!overlaps) {
          chosen = cand;
          placedBox = { x: bx, y: by, w: estW, h: estH };
          break;
        }
      }
      if (!placedBox) {
        const bx = chosen.anchor === 'start' ? hx + chosen.dx : hx + chosen.dx - estW;
        const by = hy + chosen.dy - estH + 2;
        placedBox = { x: bx, y: by, w: estW, h: estH };
      }
      placed.push(placedBox);
      map.set(s.id, chosen);
    }
    return map;
  }, [visibleSlices, bounds.minX, bounds.maxX, bounds.minY, bounds.maxY, plotW, plotH]);

  const hoveredSlice = useMemo(
    () => (hoveredId ? visibleSlices.find((s) => s.id === hoveredId) ?? null : null),
    [hoveredId, visibleSlices]
  );

  const handleSelectScope = (nextScope: RrgScope) => {
    onScopeChange(nextScope);
    if (nextScope === 'ALL_SECTORS' && benchmark === 'SCOPE_INDEX') {
      onBenchmarkChange('NIFTY');
    }
  };

  const handleTogglePlay = () => {
    if (isPlaying) {
      setIsPlaying(false);
      return;
    }
    if (activeCursor >= maxCursor) {
      setCursorIndex(Math.min(maxCursor, Math.max(0, maxCursor - Math.max(20, tailLength * 2))));
    }
    setIsPlaying(true);
  };

  const handleToggleEntity = (id: string) => {
    setHiddenIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleEntityClick = (slice: RrgEntitySlice) => {
    if (slice.isSector) {
      handleSelectScope(slice.id as RrgSectorId);
    } else {
      onInspectSymbol(slice.id);
    }
  };

  return (
    <section
      aria-label="Interactive Relative Rotation Graph"
      className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start"
    >
      {/* ==================== LEFT RAIL: RRG SETTINGS & ALL 25 INDICES/SECTORS ==================== */}
      <aside className="lg:col-span-3 bg-[#111827] border border-[#1E293B] rounded-lg p-4 space-y-4">
        <div className="pb-3 border-b border-[#1E293B]">
          <h2 className="text-sm font-semibold text-white">RRG Settings</h2>
          <p className="text-[11px] text-[#94A3B8] mt-0.5">
            JdK SMA(10)/SMA(30) · Improving → Leading → Weakening → Lagging
          </p>
        </div>

        {/* Benchmark Selector */}
        <div className="space-y-1.5">
          <label
            htmlFor="rrg-benchmark-select"
            className="block text-[11px] font-medium uppercase tracking-wider text-[#94A3B8]"
          >
            Benchmark
          </label>
          <select
            id="rrg-benchmark-select"
            value={benchmark}
            onChange={(e) => onBenchmarkChange(e.target.value as RrgBenchmarkId)}
            className="w-full bg-[#0B111A] border border-[#1E293B] hover:border-[#334155] rounded-md px-3 py-2 text-xs text-white focus:outline-none focus:border-[#38BDF8]"
          >
            <option value="NIFTY">Nifty 50</option>
            <option value="BANKNIFTY">Nifty Bank</option>
            <option value="SENSEX">Sensex</option>
            {scope !== 'ALL_SECTORS' && (
              <option value="SCOPE_INDEX">
                {RRG_INDEX_MAP[scope]?.fullName ?? scope} (Index)
              </option>
            )}
          </select>
        </div>

        {/* Timeframe Segmented Control */}
        <div className="space-y-1.5">
          <span className="block text-[11px] font-medium uppercase tracking-wider text-[#94A3B8]">
            Timeframe
          </span>
          <div className="grid grid-cols-2 gap-1 p-1 bg-[#0B111A] border border-[#1E293B] rounded-md">
            <button
              type="button"
              onClick={() => onTimeframeChange('DAILY')}
              aria-pressed={timeframe === 'DAILY'}
              className={`py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                timeframe === 'DAILY'
                  ? 'bg-[#2563EB] text-white'
                  : 'text-[#94A3B8] hover:text-white'
              }`}
            >
              Daily
            </button>
            <button
              type="button"
              onClick={() => onTimeframeChange('WEEKLY')}
              aria-pressed={timeframe === 'WEEKLY'}
              className={`py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                timeframe === 'WEEKLY'
                  ? 'bg-[#2563EB] text-white'
                  : 'text-[#94A3B8] hover:text-white'
              }`}
            >
              Weekly
            </button>
          </div>
        </div>

        {/* Tail Length Slider */}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <label
              htmlFor="rrg-tail-slider"
              className="text-[11px] font-medium uppercase tracking-wider text-[#94A3B8]"
            >
              Tail
            </label>
            <span className="text-xs font-mono tabular-nums font-semibold text-white">
              {tailLength} {timeframe === 'WEEKLY' ? 'wks' : 'days'}
            </span>
          </div>
          <input
            id="rrg-tail-slider"
            type="range"
            min={0}
            max={20}
            step={1}
            value={tailLength}
            onChange={(e) => setTailLength(Number(e.target.value))}
            className="w-full accent-[#2563EB] cursor-pointer"
          />
          <div className="flex items-center justify-between text-[10px] font-mono text-[#64748B]">
            <span>0</span>
            <span>5</span>
            <span>10</span>
            <span>15</span>
            <span>20</span>
          </div>
        </div>

        {/* Complete StockMojo Index / Sector List (All Sectors + NIFTY + 24 Sectors) */}
        <div className="space-y-2 pt-2 border-t border-[#1E293B]">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-medium uppercase tracking-wider text-[#94A3B8]">
              Index
            </span>
            {scope !== 'ALL_SECTORS' && (
              <button
                type="button"
                onClick={() => handleSelectScope('ALL_SECTORS')}
                className="text-[11px] text-[#38BDF8] hover:underline whitespace-nowrap shrink-0"
              >
                All Sectors
              </button>
            )}
          </div>

          <div
            aria-label="NSE RRG Index list"
            className="space-y-1 max-h-[470px] overflow-y-auto pr-1"
          >
            <button
              type="button"
              onClick={() => handleSelectScope('ALL_SECTORS')}
              className={`w-full flex items-center justify-between px-2.5 py-2 rounded-md text-xs font-medium transition-colors text-left ${
                scope === 'ALL_SECTORS'
                  ? 'bg-[#2563EB] text-white'
                  : 'bg-[#0B111A]/60 text-[#CBD5E1] hover:bg-[#1E293B] hover:text-white'
              }`}
            >
              <span className="truncate">All Sectors</span>
              <span
                className={`text-[11px] font-mono tabular-nums ${
                  scope === 'ALL_SECTORS' ? 'text-white/85' : 'text-[#64748B]'
                }`}
              >
                {RRG_ALL_24_SECTORS.length}
              </span>
            </button>

            {RRG_INDEX_DEFINITIONS.map((def) => {
              const isSelected = scope === def.id;
              return (
                <button
                  key={def.id}
                  type="button"
                  onClick={() => handleSelectScope(def.id)}
                  className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-md text-xs transition-colors text-left ${
                    isSelected
                      ? 'bg-[#2563EB] text-white font-medium'
                      : 'text-[#CBD5E1] hover:bg-[#1E293B]/80 hover:text-white'
                  }`}
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <span
                      className="w-2 h-2 rounded-full shrink-0"
                      style={{ backgroundColor: isSelected ? '#FFFFFF' : def.color }}
                    />
                    <span className="truncate">{def.label}</span>
                  </span>
                  <span
                    className={`text-[10px] font-mono tabular-nums shrink-0 ${
                      isSelected ? 'text-white/80' : 'text-[#64748B]'
                    }`}
                  >
                    {def.fallbackConstituents.length}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </aside>

      {/* ==================== RIGHT STAGE: MAIN RRG CANVAS + 4 QUADRANT CARDS ==================== */}
      <div className="lg:col-span-9 space-y-4">
        <div className="bg-[#111827] border border-[#1E293B] rounded-lg p-5">
          {/* Header */}
          <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-[#1E293B]">
            <div className="flex items-center gap-3 min-w-0 flex-1">
              {scope !== 'ALL_SECTORS' && (
                <button
                  type="button"
                  onClick={() => handleSelectScope('ALL_SECTORS')}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-[#CBD5E1] hover:text-white bg-[#0B111A] border border-[#1E293B] hover:border-[#334155] rounded-md transition-colors whitespace-nowrap shrink-0"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  All Sectors
                </button>
              )}
              <div className="min-w-0">
                <h2 className="text-base font-semibold text-white truncate">
                  Relative Rotation Graph
                </h2>
                <p className="text-xs text-[#94A3B8] mt-0.5 truncate">
                  {dataset.scopeLabel} vs {dataset.benchmarkLabel} ·{' '}
                  {timeframe === 'WEEKLY' ? 'Weekly' : 'Daily'} ·{' '}
                  {scope === 'ALL_SECTORS'
                    ? 'Click any sector dot to drill into constituents'
                    : 'Click any stock dot to open its technical chart'}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-3 ml-auto shrink-0">
              <div className="text-right font-mono tabular-nums text-[11px] text-[#94A3B8]">
                <div>Last updated: {formatShortRrgDate(dataset.lastUpdatedDate)}</div>
                <div className="text-[#CBD5E1] mt-0.5">
                  Trail: {formatShortRrgDate(snapshot.windowStartDate)} →{' '}
                  <span className="text-white font-semibold">
                    {formatShortRrgDate(snapshot.currentDate)}
                  </span>
                </div>
              </div>
              <button
                type="button"
                onClick={onRefreshRrg}
                disabled={loadingRrg}
                aria-label="Refresh 24-sector RRG feed"
                title="Refresh live NSE 24-sector RRG data"
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-[#CBD5E1] hover:text-white bg-[#0B111A] border border-[#1E293B] hover:border-[#334155] rounded-md transition-colors disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loadingRrg ? 'animate-spin' : ''}`} />
                Sync
              </button>
            </div>
          </div>

          {/* Playback & Historical Timeline Scrubber */}
          <div className="mt-4 flex flex-wrap items-center gap-3 bg-[#0B111A] border border-[#1E293B] rounded-md px-3 py-2.5">
            <button
              type="button"
              onClick={handleTogglePlay}
              disabled={maxCursor <= 0}
              aria-label={isPlaying ? 'Pause RRG playback' : 'Play RRG rotation history'}
              className="inline-flex items-center justify-center w-8 h-8 rounded-md bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-40 text-white transition-colors shrink-0"
            >
              {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4 ml-0.5" />}
            </button>

            <span className="text-[11px] font-mono tabular-nums text-[#94A3B8] whitespace-nowrap shrink-0">
              {formatShortRrgDate(snapshot.startDate)}
            </span>

            <input
              type="range"
              aria-label="Scrub RRG date timeline"
              min={0}
              max={maxCursor}
              step={1}
              value={activeCursor}
              onChange={(e) => {
                setIsPlaying(false);
                setCursorIndex(Number(e.target.value));
              }}
              className="flex-1 min-w-[140px] accent-[#2563EB] cursor-pointer"
            />

            <span className="text-[11px] font-mono tabular-nums text-[#94A3B8] whitespace-nowrap shrink-0">
              {formatShortRrgDate(snapshot.endDate)}
            </span>

            {activeCursor < maxCursor && (
              <button
                type="button"
                onClick={() => {
                  setIsPlaying(false);
                  setCursorIndex(maxCursor);
                }}
                className="inline-flex items-center gap-1 text-[11px] text-[#38BDF8] hover:underline whitespace-nowrap shrink-0"
              >
                <RotateCcw className="w-3 h-3" />
                Latest
              </button>
            )}
          </div>

          {/* Legend Header + Show All / Hide All + Clean Toolbar Zoom Controls */}
          <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-3">
              <span className="text-xs font-medium text-[#CBD5E1]">
                {scope === 'ALL_SECTORS' ? 'Sectors' : 'Constituents'}
              </span>
              <div className="flex items-center gap-2 text-xs">
                <button
                  type="button"
                  onClick={() => setHiddenIds(new Set())}
                  className="text-[#38BDF8] hover:underline whitespace-nowrap shrink-0"
                >
                  Show all
                </button>
                <span className="text-[#334155]">·</span>
                <button
                  type="button"
                  onClick={() => setHiddenIds(new Set(dataset.entities.map((e) => e.id)))}
                  className="text-[#94A3B8] hover:text-white hover:underline whitespace-nowrap shrink-0"
                >
                  Hide all
                </button>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <span className="text-[11px] font-mono tabular-nums text-[#64748B]">
                {visibleSlices.length}/{snapshot.slices.length} visible
              </span>
              <div className="flex items-center gap-0.5 bg-[#0B111A] border border-[#1E293B] rounded-md p-0.5">
                <button
                  type="button"
                  onClick={() => setZoomLevel((z) => Math.min(2.4, Number((z + 0.25).toFixed(2))))}
                  aria-label="Zoom in RRG"
                  title="Zoom in"
                  className="p-1 text-[#94A3B8] hover:text-white hover:bg-[#1E293B] rounded transition-colors"
                >
                  <ZoomIn className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setZoomLevel((z) => Math.max(0.6, Number((z - 0.25).toFixed(2))))}
                  aria-label="Zoom out RRG"
                  title="Zoom out"
                  className="p-1 text-[#94A3B8] hover:text-white hover:bg-[#1E293B] rounded transition-colors"
                >
                  <ZoomOut className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setZoomLevel(1)}
                  aria-label="Reset RRG zoom"
                  title="Reset zoom"
                  className="p-1 text-[#94A3B8] hover:text-white hover:bg-[#1E293B] rounded transition-colors"
                >
                  <Maximize2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          </div>

          {/* Clickable 24-Sector / Constituent Legend */}
          <div className="mt-2.5 flex flex-wrap gap-x-3.5 gap-y-1.5 pb-3 border-b border-[#1E293B]/80">
            {snapshot.slices.map((slice) => {
              const isHidden = hiddenIds.has(slice.id);
              const isHovered = hoveredId === slice.id;
              return (
                <button
                  key={slice.id}
                  type="button"
                  onClick={() => handleToggleEntity(slice.id)}
                  onMouseEnter={() => !isHidden && setHoveredId(slice.id)}
                  onMouseLeave={() => setHoveredId(null)}
                  className={`inline-flex items-center gap-1.5 text-[11px] transition-opacity whitespace-nowrap shrink-0 ${
                    isHidden
                      ? 'opacity-35 line-through text-[#64748B]'
                      : isHovered
                        ? 'text-white font-semibold'
                        : 'text-[#CBD5E1] hover:text-white'
                  }`}
                >
                  <span
                    className="w-2 h-2 rounded-full shrink-0"
                    style={{ backgroundColor: slice.color }}
                  />
                  <span>{slice.label}</span>
                </button>
              );
            })}
          </div>

          {/* Interactive SVG Quadrant Canvas */}
          <div className="relative mt-4 bg-[#0B111A] border border-[#1E293B] rounded-md overflow-hidden">
            {(loadingRrg && snapshot.slices.length < 5) || loadingConstituents ? (
              <div className="flex items-center justify-center gap-2 py-28 text-xs text-[#94A3B8]">
                <Loader2 className="w-4 h-4 animate-spin text-[#38BDF8]" />
                <span>
                  {loadingConstituents
                    ? `Loading live constituents for ${scope !== 'ALL_SECTORS' ? RRG_INDEX_MAP[scope]?.fullName : ''}...`
                    : 'Syncing all 24 live NSE sectoral indices...'}
                </span>
              </div>
            ) : (
              <>
                {/* Hover Inspection Readout Card */}
                {hoveredSlice && (
                  <div className="pointer-events-none absolute top-2.5 left-3 z-10 bg-[#111827]/95 border border-[#334155] rounded-md px-3 py-2 text-xs shadow-lg max-w-[260px]">
                    <div className="flex items-center justify-between gap-3">
                      <span className="flex items-center gap-1.5 font-semibold text-white">
                        <span
                          className="w-2.5 h-2.5 rounded-full"
                          style={{ backgroundColor: hoveredSlice.color }}
                        />
                        {hoveredSlice.label}
                      </span>
                      <span
                        className="font-semibold text-[11px]"
                        style={{ color: QUADRANT_META[hoveredSlice.head.quadrant].color }}
                      >
                        {QUADRANT_META[hoveredSlice.head.quadrant].title}
                      </span>
                    </div>
                    <div className="mt-1.5 grid grid-cols-2 gap-x-4 gap-y-1 font-mono tabular-nums text-[11px]">
                      <span className="text-[#94A3B8]">Trend (RS-Ratio)</span>
                      <span className="text-right text-white">
                        {hoveredSlice.head.rsRatio.toFixed(2)}{' '}
                        <span
                          className={
                            hoveredSlice.deltaRatio >= 0 ? 'text-[#22C55E]' : 'text-[#EF4444]'
                          }
                        >
                          ({hoveredSlice.deltaRatio >= 0 ? '+' : ''}
                          {hoveredSlice.deltaRatio.toFixed(2)})
                        </span>
                      </span>
                      <span className="text-[#94A3B8]">Momentum</span>
                      <span className="text-right text-white">
                        {hoveredSlice.head.rsMomentum.toFixed(2)}{' '}
                        <span
                          className={
                            hoveredSlice.deltaMomentum >= 0 ? 'text-[#22C55E]' : 'text-[#EF4444]'
                          }
                        >
                          ({hoveredSlice.deltaMomentum >= 0 ? '+' : ''}
                          {hoveredSlice.deltaMomentum.toFixed(2)})
                        </span>
                      </span>
                      <span className="text-[#94A3B8]">1D / 1M</span>
                      <span className="text-right text-[#CBD5E1]">
                        <span
                          className={
                            hoveredSlice.change1D >= 0 ? 'text-[#22C55E]' : 'text-[#EF4444]'
                          }
                        >
                          {hoveredSlice.change1D >= 0 ? '+' : ''}
                          {hoveredSlice.change1D.toFixed(1)}%
                        </span>
                        {' / '}
                        <span
                          className={
                            hoveredSlice.change1M >= 0 ? 'text-[#22C55E]' : 'text-[#EF4444]'
                          }
                        >
                          {hoveredSlice.change1M >= 0 ? '+' : ''}
                          {hoveredSlice.change1M.toFixed(1)}%
                        </span>
                      </span>
                    </div>
                    <div className="mt-1.5 pt-1 border-t border-[#1E293B] text-[10px] text-[#94A3B8]">
                      {hoveredSlice.isSector
                        ? 'Click dot to drill into index constituents'
                        : 'Click dot to open stock technical chart'}
                    </div>
                  </div>
                )}

                <svg
                  viewBox={`0 0 ${SVG_W} ${SVG_H}`}
                  className="w-full h-auto block select-none"
                  role="img"
                  aria-label={`Relative Rotation Graph of ${dataset.scopeLabel} versus ${dataset.benchmarkLabel}`}
                >
                  <defs>
                    <clipPath id="rrg-plot-clip">
                      <rect x={PAD_L} y={PAD_T} width={plotW} height={plotH} />
                    </clipPath>
                  </defs>

                  {/* 4 Shaded Quadrants */}
                  <g clipPath="url(#rrg-plot-clip)">
                    <rect
                      x={PAD_L}
                      y={PAD_T}
                      width={Math.max(0, midX - PAD_L)}
                      height={Math.max(0, midY - PAD_T)}
                      fill={QUADRANT_META.IMPROVING.bgTint}
                    />
                    <rect
                      x={midX}
                      y={PAD_T}
                      width={Math.max(0, SVG_W - PAD_R - midX)}
                      height={Math.max(0, midY - PAD_T)}
                      fill={QUADRANT_META.LEADING.bgTint}
                    />
                    <rect
                      x={midX}
                      y={midY}
                      width={Math.max(0, SVG_W - PAD_R - midX)}
                      height={Math.max(0, SVG_H - PAD_B - midY)}
                      fill={QUADRANT_META.WEAKENING.bgTint}
                    />
                    <rect
                      x={PAD_L}
                      y={midY}
                      width={Math.max(0, midX - PAD_L)}
                      height={Math.max(0, SVG_H - PAD_B - midY)}
                      fill={QUADRANT_META.LAGGING.bgTint}
                    />

                    {/* Subtle Gridlines */}
                    {xTicks.map((tick) => {
                      const gx = toX(tick);
                      return (
                        <line
                          key={`gx-${tick}`}
                          x1={gx}
                          y1={PAD_T}
                          x2={gx}
                          y2={SVG_H - PAD_B}
                          stroke="#1E293B"
                          strokeWidth="1"
                          strokeDasharray="2 4"
                        />
                      );
                    })}
                    {yTicks.map((tick) => {
                      const gy = toY(tick);
                      return (
                        <line
                          key={`gy-${tick}`}
                          x1={PAD_L}
                          y1={gy}
                          x2={SVG_W - PAD_R}
                          y2={gy}
                          stroke="#1E293B"
                          strokeWidth="1"
                          strokeDasharray="2 4"
                        />
                      );
                    })}

                    {/* 100/100 Benchmark Crosshair Axes */}
                    <line
                      x1={PAD_L}
                      y1={midY}
                      x2={SVG_W - PAD_R}
                      y2={midY}
                      stroke="#475569"
                      strokeWidth="1.25"
                      strokeDasharray="5 4"
                    />
                    <line
                      x1={midX}
                      y1={PAD_T}
                      x2={midX}
                      y2={SVG_H - PAD_B}
                      stroke="#475569"
                      strokeWidth="1.25"
                      strokeDasharray="5 4"
                    />
                  </g>

                  {/* Plot Frame */}
                  <rect
                    x={PAD_L}
                    y={PAD_T}
                    width={plotW}
                    height={plotH}
                    fill="none"
                    stroke="#1E293B"
                    strokeWidth="1"
                  />

                  {/* Quadrant Corner Labels */}
                  <text
                    x={PAD_L + 12}
                    y={PAD_T + 20}
                    fill="#60A5FA"
                    fontSize="12"
                    fontWeight="600"
                    opacity="0.9"
                  >
                    Improving
                  </text>
                  <text
                    x={SVG_W - PAD_R - 12}
                    y={PAD_T + 20}
                    textAnchor="end"
                    fill="#22C55E"
                    fontSize="12"
                    fontWeight="600"
                    opacity="0.9"
                  >
                    Leading
                  </text>
                  <text
                    x={SVG_W - PAD_R - 12}
                    y={SVG_H - PAD_B - 10}
                    textAnchor="end"
                    fill="#F59E0B"
                    fontSize="12"
                    fontWeight="600"
                    opacity="0.9"
                  >
                    Weakening
                  </text>
                  <text
                    x={PAD_L + 12}
                    y={SVG_H - PAD_B - 10}
                    fill="#EF4444"
                    fontSize="12"
                    fontWeight="600"
                    opacity="0.9"
                  >
                    Lagging
                  </text>

                  {/* Axis Ticks & Labels */}
                  {xTicks.map((tick) => (
                    <text
                      key={`tx-${tick}`}
                      x={toX(tick)}
                      y={SVG_H - PAD_B + 16}
                      textAnchor="middle"
                      fill="#64748B"
                      fontSize="10"
                      fontFamily="IBM Plex Mono, monospace"
                    >
                      {tick.toFixed(1)}
                    </text>
                  ))}
                  {yTicks.map((tick) => (
                    <text
                      key={`ty-${tick}`}
                      x={PAD_L - 8}
                      y={toY(tick) + 3.5}
                      textAnchor="end"
                      fill="#64748B"
                      fontSize="10"
                      fontFamily="IBM Plex Mono, monospace"
                    >
                      {tick.toFixed(1)}
                    </text>
                  ))}

                  <text
                    x={PAD_L + plotW / 2}
                    y={SVG_H - 10}
                    textAnchor="middle"
                    fill="#94A3B8"
                    fontSize="11"
                    fontWeight="500"
                  >
                    Trend (RS-Ratio · 100 = {dataset.benchmarkLabel})
                  </text>
                  <text
                    x={16}
                    y={PAD_T + plotH / 2}
                    textAnchor="middle"
                    fill="#94A3B8"
                    fontSize="11"
                    fontWeight="500"
                    transform={`rotate(-90 16 ${PAD_T + plotH / 2})`}
                  >
                    Momentum (RS-Momentum)
                  </text>

                  {/* Smooth Fading Curved Tails + Head Nodes + De-Collided Labels */}
                  <g clipPath="url(#rrg-plot-clip)">
                    {visibleSlices.map((slice) => {
                      const isDimmed = hoveredId !== null && hoveredId !== slice.id;
                      const isSpotlit = hoveredId === slice.id;
                      const screenPts = slice.tail.map((pt) => ({
                        x: toX(pt.rsRatio),
                        y: toY(pt.rsMomentum),
                      }));
                      const segments = buildCatmullRomSegments(screenPts);
                      const headPt = screenPts[screenPts.length - 1];
                      const lbl = labelOffsets.get(slice.id) ?? {
                        dx: 9,
                        dy: 4,
                        anchor: 'start' as const,
                      };

                      return (
                        <g
                          key={slice.id}
                          style={{
                            opacity: isDimmed ? 0.14 : 1,
                            transition: 'opacity 140ms ease',
                            cursor: 'pointer',
                          }}
                          onMouseEnter={() => setHoveredId(slice.id)}
                          onMouseLeave={() => setHoveredId(null)}
                          onClick={() => handleEntityClick(slice)}
                        >
                          {segments.map((d, segIdx) => {
                            const progress =
                              segments.length <= 1 ? 1 : (segIdx + 1) / segments.length;
                            const segOpacity = 0.18 + progress * 0.78;
                            const segWidth =
                              (isSpotlit ? 2.1 : 1.2) + progress * (isSpotlit ? 1.8 : 1.0);
                            return (
                              <path
                                key={`${slice.id}-seg-${segIdx}`}
                                d={d}
                                fill="none"
                                stroke={slice.color}
                                strokeWidth={segWidth}
                                strokeLinecap="round"
                                strokeOpacity={segOpacity}
                              />
                            );
                          })}

                          {screenPts.slice(0, -1).map((pt, ptIdx) => {
                            const progress =
                              screenPts.length <= 1 ? 1 : (ptIdx + 1) / screenPts.length;
                            return (
                              <circle
                                key={`${slice.id}-wp-${ptIdx}`}
                                cx={pt.x}
                                cy={pt.y}
                                r={isSpotlit ? 2.6 : 1.7}
                                fill={slice.color}
                                fillOpacity={0.22 + progress * 0.55}
                              />
                            );
                          })}

                          <circle
                            cx={headPt.x}
                            cy={headPt.y}
                            r={isSpotlit ? 6.8 : 4.8}
                            fill={slice.color}
                            stroke="#0B111A"
                            strokeWidth="1.8"
                          />

                          <text
                            x={headPt.x + lbl.dx}
                            y={headPt.y + lbl.dy}
                            textAnchor={lbl.anchor}
                            fill={isSpotlit ? '#FFFFFF' : '#E2E8F0'}
                            fontSize={isSpotlit ? '11.5' : '10'}
                            fontWeight={isSpotlit ? '700' : '600'}
                            style={{
                              paintOrder: 'stroke',
                              stroke: '#0B111A',
                              strokeWidth: '3px',
                              strokeLinejoin: 'round',
                            }}
                          >
                            {slice.shortLabel}
                          </text>
                        </g>
                      );
                    })}
                  </g>
                </svg>
              </>
            )}
          </div>
        </div>

        {/* ==================== 4-COLUMN QUADRANT SUMMARY CARDS ==================== */}
        <div
          aria-label="RRG Quadrant Summary"
          className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3.5"
        >
          {(['IMPROVING', 'LEADING', 'WEAKENING', 'LAGGING'] as RotationQuadrant[]).map((q) => {
            const meta = QUADRANT_META[q];
            const items = visibleQuadrantBuckets[q];
            return (
              <div
                key={q}
                className={`bg-[#111827] border border-[#1E293B] border-t-2 ${meta.topBorder} rounded-lg p-3.5 flex flex-col`}
              >
                <div className="flex items-baseline justify-between gap-2 pb-2 border-b border-[#1E293B]/80">
                  <div>
                    <h3 className="text-xs font-semibold" style={{ color: meta.color }}>
                      {meta.title} ({items.length})
                    </h3>
                    <p className="text-[10px] text-[#64748B] mt-0.5">{meta.subtitle}</p>
                  </div>
                </div>

                {items.length === 0 ? (
                  <p className="text-[11px] text-[#64748B] py-4 text-center">
                    No {scope === 'ALL_SECTORS' ? 'sectors' : 'stocks'} in {meta.title}
                  </p>
                ) : (
                  <ul className="mt-2 space-y-1">
                    {items.map((item) => (
                      <li key={item.id}>
                        <button
                          type="button"
                          onMouseEnter={() => setHoveredId(item.id)}
                          onMouseLeave={() => setHoveredId(null)}
                          onClick={() => handleEntityClick(item)}
                          className={`w-full flex items-center justify-between gap-2 px-1.5 py-1 rounded text-xs transition-colors ${
                            hoveredId === item.id
                              ? 'bg-[#1E293B] text-white'
                              : 'text-[#CBD5E1] hover:bg-[#1E293B]/60 hover:text-white'
                          }`}
                        >
                          <span className="flex items-center gap-2 min-w-0">
                            <span
                              className="w-2 h-2 rounded-full shrink-0"
                              style={{ backgroundColor: item.color }}
                            />
                            <span className="truncate">{item.label}</span>
                          </span>
                          <span className="font-mono tabular-nums text-[11px] text-[#94A3B8] shrink-0">
                            {item.head.rsRatio.toFixed(1)}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
};
