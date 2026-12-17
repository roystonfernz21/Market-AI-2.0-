import React, { useMemo, useState } from 'react';
import { RotateCcw, Search, SlidersHorizontal, X } from 'lucide-react';
import { ChartIndicatorConfig, DEFAULT_INDICATOR_CONFIG } from '../../engine/chartController';

interface ChartIndicatorsModalProps {
  open: boolean;
  config: ChartIndicatorConfig;
  onChange: (next: ChartIndicatorConfig) => void;
  onClose: () => void;
}

interface IndicatorCatalogEntry {
  id: keyof ChartIndicatorConfig;
  name: string;
  category: 'Moving Averages' | 'Volatility & Trend' | 'Volume & Structure' | 'Oscillators';
  description: string;
}

const CATALOG: IndicatorCatalogEntry[] = [
  {
    id: 'ema9',
    name: 'EMA Fast (Exponential Moving Average)',
    category: 'Moving Averages',
    description: 'Fast momentum EMA (default length 9) for scalping 1m/5m and pullback entries.',
  },
  {
    id: 'ema20',
    name: 'EMA 20 (Short Trend)',
    category: 'Moving Averages',
    description: 'Primary swing EMA used for Royston Touch Reversals and dynamic support.',
  },
  {
    id: 'ema50',
    name: 'EMA 50 (Medium Trend)',
    category: 'Moving Averages',
    description: 'Medium-term institutional trend filter (Golden/Death cross baseline).',
  },
  {
    id: 'ema200',
    name: 'EMA 200 (Long-Term Bias)',
    category: 'Moving Averages',
    description: 'Major institutional regime line separating secular bull vs bear trends.',
  },
  {
    id: 'sma',
    name: 'SMA (Simple Moving Average)',
    category: 'Moving Averages',
    description: 'Classic equal-weighted moving average with customizable length.',
  },
  {
    id: 'bollinger',
    name: 'Bollinger Bands (BB)',
    category: 'Volatility & Trend',
    description: '20-period basis with configurable upper & lower standard deviation envelopes.',
  },
  {
    id: 'supertrend',
    name: 'Supertrend',
    category: 'Volatility & Trend',
    description: 'ATR-trailing trend flip indicator (green uptrend support, red downtrend resistance).',
  },
  {
    id: 'vwap',
    name: 'VWAP (Session Volume Weighted Avg Price)',
    category: 'Volume & Structure',
    description: 'Intraday institutional benchmark resetting each NSE session.',
  },
  {
    id: 'volume',
    name: 'Volume Histogram',
    category: 'Volume & Structure',
    description: 'Color-coded bullish/bearish volume bars along the bottom of the price pane.',
  },
  {
    id: 'volumeProfile',
    name: 'Volume Profile Visible Range (VPVR & POC)',
    category: 'Volume & Structure',
    description: 'Horizontal price-by-volume histogram with Value Area & Point of Control.',
  },
  {
    id: 'roystonFlow',
    name: 'Royston1.0 Dots, Order Blocks & BOS/CHoCH',
    category: 'Volume & Structure',
    description: 'Liquidity raid bubbles, 8-row volumetric Order Blocks, and structural breaks.',
  },
  {
    id: 'yearlyPivots',
    name: 'Traditional Yearly Pivots (PP / R1–R2 / S1–S2)',
    category: 'Volume & Structure',
    description: 'Higher-timeframe pivot levels used for structural targets & support.',
  },
  {
    id: 'tradeBox',
    name: 'Trade Plan SL & Target Risk-Reward Box',
    category: 'Volume & Structure',
    description: 'Visual entry, stop-loss, and target projection overlay.',
  },
  {
    id: 'rsi',
    name: 'Relative Strength Index (RSI & Divergences)',
    category: 'Oscillators',
    description: 'Wilder RSI sub-pane with overbought/oversold bands and divergence lines.',
  },
  {
    id: 'macd',
    name: 'MACD (12, 26, 9)',
    category: 'Oscillators',
    description: 'Moving Average Convergence Divergence line, signal line, and momentum histogram.',
  },
];

export const ChartIndicatorsModal: React.FC<ChartIndicatorsModalProps> = ({
  open,
  config,
  onChange,
  onClose,
}) => {
  const [query, setQuery] = useState('');
  const [editingId, setEditingId] = useState<keyof ChartIndicatorConfig | null>(null);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return CATALOG;
    return CATALOG.filter(
      (item) =>
        item.name.toLowerCase().includes(q) ||
        item.category.toLowerCase().includes(q) ||
        item.description.toLowerCase().includes(q)
    );
  }, [query]);

  if (!open) return null;

  const toggleItem = (id: keyof ChartIndicatorConfig) => {
    const cur = config[id];
    onChange({
      ...config,
      [id]: { ...cur, enabled: !cur.enabled },
    });
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Chart Indicators and Studies"
      className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl bg-[#111827] border border-[#1E293B] rounded-lg shadow-2xl overflow-hidden flex flex-col max-h-[85vh]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-3 px-5 py-3.5 border-b border-[#1E293B]">
          <div>
            <h3 className="text-base font-semibold text-white">Indicators, Metrics &amp; Overlays</h3>
            <p className="text-xs text-[#94A3B8]">
              Toggle technical studies and adjust calculation lengths or colors.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => onChange(DEFAULT_INDICATOR_CONFIG)}
              className="h-8 px-2.5 text-xs font-medium text-[#CBD5E1] bg-[#0B111A] border border-[#1E293B] hover:text-white rounded-md inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Reset
            </button>
            <button
              type="button"
              aria-label="Close indicators dialog"
              onClick={onClose}
              className="h-8 w-8 flex items-center justify-center text-[#94A3B8] hover:text-white bg-[#0B111A] border border-[#1E293B] rounded-md"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Presets & Search */}
        <div className="p-4 border-b border-[#1E293B] space-y-3 bg-[#0B111A]/60">
          <div className="relative">
            <Search className="w-4 h-4 text-[#64748B] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              autoFocus
              aria-label="Search indicators"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search indicators (EMA, Bollinger, VWAP, Supertrend, MACD, RSI)..."
              className="w-full h-9 pl-9 pr-3 text-xs bg-[#0B111A] border border-[#1E293B] focus:border-[#38BDF8] rounded-md text-white placeholder-[#64748B] focus:outline-none"
            />
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] text-[#94A3B8] mr-1">Quick Presets:</span>
            <button
              type="button"
              onClick={() => onChange(DEFAULT_INDICATOR_CONFIG)}
              className="px-2.5 py-1 text-[11px] font-medium bg-[#111827] hover:bg-[#1E293B] border border-[#1E293B] text-[#E2E8F0] rounded whitespace-nowrap"
            >
              Royston Pro Flow
            </button>
            <button
              type="button"
              onClick={() =>
                onChange({
                  ...DEFAULT_INDICATOR_CONFIG,
                  ema9: { ...config.ema9, enabled: true },
                  ema20: { ...config.ema20, enabled: true },
                  vwap: { ...config.vwap, enabled: true },
                  supertrend: { ...config.supertrend, enabled: true },
                  yearlyPivots: { enabled: false },
                  volumeProfile: { enabled: false },
                })
              }
              className="px-2.5 py-1 text-[11px] font-medium bg-[#111827] hover:bg-[#1E293B] border border-[#1E293B] text-[#E2E8F0] rounded whitespace-nowrap"
            >
              1m/5m Intraday Scalp
            </button>
            <button
              type="button"
              onClick={() =>
                onChange({
                  ...DEFAULT_INDICATOR_CONFIG,
                  ema20: { ...config.ema20, enabled: true },
                  ema50: { ...config.ema50, enabled: true },
                  ema200: { ...config.ema200, enabled: true },
                  bollinger: { ...config.bollinger, enabled: true },
                  macd: { ...config.macd, enabled: true },
                  rsi: { ...config.rsi, enabled: true },
                })
              }
              className="px-2.5 py-1 text-[11px] font-medium bg-[#111827] hover:bg-[#1E293B] border border-[#1E293B] text-[#E2E8F0] rounded whitespace-nowrap"
            >
              Multi-EMA + BB + MACD
            </button>
          </div>
        </div>

        {/* Indicator List */}
        <div className="overflow-y-auto divide-y divide-[#1E293B]/70 flex-1">
          {filtered.map((entry) => {
            const state = config[entry.id];
            const isEditing = editingId === entry.id;
            const hasParams =
              entry.id === 'ema9' ||
              entry.id === 'ema20' ||
              entry.id === 'ema50' ||
              entry.id === 'ema200' ||
              entry.id === 'sma' ||
              entry.id === 'bollinger' ||
              entry.id === 'supertrend' ||
              entry.id === 'rsi' ||
              entry.id === 'macd' ||
              entry.id === 'vwap';

            return (
              <div key={entry.id} className="px-5 py-3 hover:bg-[#1E293B]/30 transition-colors">
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-semibold text-white">{entry.name}</span>
                      <span className="text-[11px] text-[#64748B]">{entry.category}</span>
                    </div>
                    <p className="text-[11px] text-[#94A3B8] mt-0.5">{entry.description}</p>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    {hasParams && (
                      <button
                        type="button"
                        aria-label={`Configure ${entry.name}`}
                        onClick={() => setEditingId(isEditing ? null : entry.id)}
                        className={`h-7 px-2 text-[11px] rounded border inline-flex items-center gap-1 ${
                          isEditing
                            ? 'bg-[#1E293B] border-[#38BDF8] text-[#38BDF8]'
                            : 'bg-[#0B111A] border-[#1E293B] text-[#94A3B8] hover:text-white'
                        }`}
                      >
                        <SlidersHorizontal className="w-3 h-3" />
                        Params
                      </button>
                    )}

                    <button
                      type="button"
                      role="switch"
                      aria-checked={state.enabled}
                      aria-label={`Toggle ${entry.name}`}
                      onClick={() => toggleItem(entry.id)}
                      className={`h-7 px-3 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                        state.enabled
                          ? 'bg-[#089981] text-white'
                          : 'bg-[#0B111A] border border-[#1E293B] text-[#94A3B8] hover:text-white'
                      }`}
                    >
                      {state.enabled ? 'Active' : 'Add'}
                    </button>
                  </div>
                </div>

                {/* Inline Parameter Settings Drawer */}
                {isEditing && (
                  <div className="mt-2.5 p-2.5 bg-[#0B111A] border border-[#1E293B] rounded-md flex flex-wrap items-center gap-3 text-xs font-mono">
                    {(entry.id === 'ema9' ||
                      entry.id === 'ema20' ||
                      entry.id === 'ema50' ||
                      entry.id === 'ema200' ||
                      entry.id === 'sma') && (
                      <>
                        <label className="flex items-center gap-1.5 text-[#CBD5E1]">
                          Length
                          <input
                            type="number"
                            min={2}
                            max={400}
                            value={(state as { period: number }).period}
                            onChange={(e) =>
                              onChange({
                                ...config,
                                [entry.id]: {
                                  ...state,
                                  period: Math.max(2, Math.min(400, Number(e.target.value) || 20)),
                                },
                              })
                            }
                            className="w-16 h-7 px-2 bg-[#111827] border border-[#1E293B] rounded text-white"
                          />
                        </label>
                        <label className="flex items-center gap-1.5 text-[#CBD5E1]">
                          Color
                          <input
                            type="color"
                            value={(state as { color: string }).color}
                            onChange={(e) =>
                              onChange({
                                ...config,
                                [entry.id]: { ...state, color: e.target.value },
                              })
                            }
                            className="w-7 h-7 bg-transparent border-0 cursor-pointer"
                          />
                        </label>
                      </>
                    )}

                    {entry.id === 'vwap' && (
                      <label className="flex items-center gap-1.5 text-[#CBD5E1]">
                        Color
                        <input
                          type="color"
                          value={config.vwap.color}
                          onChange={(e) =>
                            onChange({
                              ...config,
                              vwap: { ...config.vwap, color: e.target.value },
                            })
                          }
                          className="w-7 h-7 bg-transparent border-0 cursor-pointer"
                        />
                      </label>
                    )}

                    {entry.id === 'bollinger' && (
                      <>
                        <label className="flex items-center gap-1.5 text-[#CBD5E1]">
                          Period
                          <input
                            type="number"
                            min={5}
                            max={200}
                            value={config.bollinger.period}
                            onChange={(e) =>
                              onChange({
                                ...config,
                                bollinger: {
                                  ...config.bollinger,
                                  period: Math.max(5, Math.min(200, Number(e.target.value) || 20)),
                                },
                              })
                            }
                            className="w-16 h-7 px-2 bg-[#111827] border border-[#1E293B] rounded text-white"
                          />
                        </label>
                        <label className="flex items-center gap-1.5 text-[#CBD5E1]">
                          StdDev
                          <input
                            type="number"
                            min={0.5}
                            max={5}
                            step={0.5}
                            value={config.bollinger.stdDev}
                            onChange={(e) =>
                              onChange({
                                ...config,
                                bollinger: {
                                  ...config.bollinger,
                                  stdDev: Math.max(0.5, Math.min(5, Number(e.target.value) || 2)),
                                },
                              })
                            }
                            className="w-16 h-7 px-2 bg-[#111827] border border-[#1E293B] rounded text-white"
                          />
                        </label>
                      </>
                    )}

                    {entry.id === 'supertrend' && (
                      <>
                        <label className="flex items-center gap-1.5 text-[#CBD5E1]">
                          ATR Len
                          <input
                            type="number"
                            min={3}
                            max={50}
                            value={config.supertrend.period}
                            onChange={(e) =>
                              onChange({
                                ...config,
                                supertrend: {
                                  ...config.supertrend,
                                  period: Math.max(3, Math.min(50, Number(e.target.value) || 10)),
                                },
                              })
                            }
                            className="w-16 h-7 px-2 bg-[#111827] border border-[#1E293B] rounded text-white"
                          />
                        </label>
                        <label className="flex items-center gap-1.5 text-[#CBD5E1]">
                          Multiplier
                          <input
                            type="number"
                            min={1}
                            max={10}
                            step={0.5}
                            value={config.supertrend.multiplier}
                            onChange={(e) =>
                              onChange({
                                ...config,
                                supertrend: {
                                  ...config.supertrend,
                                  multiplier: Math.max(1, Math.min(10, Number(e.target.value) || 3)),
                                },
                              })
                            }
                            className="w-16 h-7 px-2 bg-[#111827] border border-[#1E293B] rounded text-white"
                          />
                        </label>
                      </>
                    )}

                    {entry.id === 'rsi' && (
                      <>
                        <label className="flex items-center gap-1.5 text-[#CBD5E1]">
                          Period
                          <input
                            type="number"
                            min={2}
                            max={50}
                            value={config.rsi.period}
                            onChange={(e) =>
                              onChange({
                                ...config,
                                rsi: {
                                  ...config.rsi,
                                  period: Math.max(2, Math.min(50, Number(e.target.value) || 14)),
                                },
                              })
                            }
                            className="w-16 h-7 px-2 bg-[#111827] border border-[#1E293B] rounded text-white"
                          />
                        </label>
                        <label className="flex items-center gap-1.5 text-[#CBD5E1]">
                          OB
                          <input
                            type="number"
                            min={55}
                            max={95}
                            value={config.rsi.overbought}
                            onChange={(e) =>
                              onChange({
                                ...config,
                                rsi: {
                                  ...config.rsi,
                                  overbought: Math.max(55, Math.min(95, Number(e.target.value) || 70)),
                                },
                              })
                            }
                            className="w-14 h-7 px-2 bg-[#111827] border border-[#1E293B] rounded text-white"
                          />
                        </label>
                        <label className="flex items-center gap-1.5 text-[#CBD5E1]">
                          OS
                          <input
                            type="number"
                            min={5}
                            max={45}
                            value={config.rsi.oversold}
                            onChange={(e) =>
                              onChange({
                                ...config,
                                rsi: {
                                  ...config.rsi,
                                  oversold: Math.max(5, Math.min(45, Number(e.target.value) || 30)),
                                },
                              })
                            }
                            className="w-14 h-7 px-2 bg-[#111827] border border-[#1E293B] rounded text-white"
                          />
                        </label>
                      </>
                    )}

                    {entry.id === 'macd' && (
                      <>
                        <label className="flex items-center gap-1.5 text-[#CBD5E1]">
                          Fast
                          <input
                            type="number"
                            min={2}
                            max={50}
                            value={config.macd.fast}
                            onChange={(e) =>
                              onChange({
                                ...config,
                                macd: {
                                  ...config.macd,
                                  fast: Math.max(2, Math.min(50, Number(e.target.value) || 12)),
                                },
                              })
                            }
                            className="w-14 h-7 px-2 bg-[#111827] border border-[#1E293B] rounded text-white"
                          />
                        </label>
                        <label className="flex items-center gap-1.5 text-[#CBD5E1]">
                          Slow
                          <input
                            type="number"
                            min={5}
                            max={100}
                            value={config.macd.slow}
                            onChange={(e) =>
                              onChange({
                                ...config,
                                macd: {
                                  ...config.macd,
                                  slow: Math.max(5, Math.min(100, Number(e.target.value) || 26)),
                                },
                              })
                            }
                            className="w-14 h-7 px-2 bg-[#111827] border border-[#1E293B] rounded text-white"
                          />
                        </label>
                        <label className="flex items-center gap-1.5 text-[#CBD5E1]">
                          Signal
                          <input
                            type="number"
                            min={2}
                            max={50}
                            value={config.macd.signal}
                            onChange={(e) =>
                              onChange({
                                ...config,
                                macd: {
                                  ...config.macd,
                                  signal: Math.max(2, Math.min(50, Number(e.target.value) || 9)),
                                },
                              })
                            }
                            className="w-14 h-7 px-2 bg-[#111827] border border-[#1E293B] rounded text-white"
                          />
                        </label>
                      </>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};
