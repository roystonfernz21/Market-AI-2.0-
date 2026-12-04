import React, { useMemo, useRef, useState } from 'react';
import { BarChart3, Copy, Download, RotateCcw, Save, TrendingUp, Upload } from 'lucide-react';
import {
  AlphaScannerConfig,
  ConditionId,
  ConditionTimeframe,
  computeNormalizedWeights,
  parseImportedAlphaConfigJson,
  sortConditionsByPriority,
} from '../../engine/alphaScanner';
import { downloadTextFile } from '../../engine/csvExport';

interface AlphaStrategyConfigPanelProps {
  config: AlphaScannerConfig;
  presets: AlphaScannerConfig[];
  onChangeConfig: (next: AlphaScannerConfig) => void;
  onSelectPreset: (id: string) => void;
  onSavePreset: (cfg: AlphaScannerConfig) => void;
  onDuplicatePreset: (cfg: AlphaScannerConfig) => void;
  onResetDefaults: () => void;
  onTestInBacktestLab?: (cfg: AlphaScannerConfig) => void;
  onActivateOnDesk?: (cfg: AlphaScannerConfig) => void;
}

export const AlphaStrategyConfigPanel: React.FC<AlphaStrategyConfigPanelProps> = ({
  config,
  presets,
  onChangeConfig,
  onSelectPreset,
  onSavePreset,
  onDuplicatePreset,
  onResetDefaults,
  onTestInBacktestLab,
  onActivateOnDesk,
}) => {
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const orderedConditions = useMemo(
    () => sortConditionsByPriority(config.conditions),
    [config.conditions]
  );

  const normalizedWeights = useMemo(
    () => computeNormalizedWeights(config.conditions),
    [config.conditions]
  );

  const totalNormalized = useMemo(
    () =>
      Number(
        Object.values(normalizedWeights)
          .reduce((s, v) => s + v, 0)
          .toFixed(1)
      ),
    [normalizedWeights]
  );

  const flash = (type: 'ok' | 'err', text: string) => {
    setFeedback({ type, text });
    window.setTimeout(() => setFeedback(null), 3500);
  };

  const updateCondition = (
    id: ConditionId,
    patch: Partial<{
      enabled: boolean;
      priority: number;
      weight: number;
      mandatory: boolean;
      timeframe: ConditionTimeframe;
    }>
  ) => {
    let nextConditions = config.conditions.map((c) => ({ ...c }));

    // If changing priority, swap cleanly with whichever condition currently holds target priority
    if (typeof patch.priority === 'number') {
      const targetPriority = Math.max(1, Math.min(9, Math.round(patch.priority)));
      const current = nextConditions.find((c) => c.id === id);
      const occupant = nextConditions.find(
        (c) => c.id !== id && c.priority === targetPriority
      );
      if (current) {
        const oldPriority = current.priority;
        current.priority = targetPriority;
        if (occupant) occupant.priority = oldPriority;
      }
    }

    nextConditions = nextConditions.map((c) => {
      if (c.id !== id) return c;
      return {
        ...c,
        enabled: patch.enabled ?? c.enabled,
        weight:
          typeof patch.weight === 'number'
            ? Math.max(0, Math.min(100, Math.round(patch.weight)))
            : c.weight,
        mandatory: patch.mandatory ?? c.mandatory,
        timeframe: patch.timeframe ?? c.timeframe,
      };
    });

    onChangeConfig({
      ...config,
      updatedAt: new Date().toISOString(),
      conditions: nextConditions,
    });
  };

  const handleExportJson = () => {
    const slug = config.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/(^-|-$)/g, '');
    downloadTextFile(
      `${slug || 'nse-alpha-strategy'}.json`,
      JSON.stringify(config, null, 2),
      'application/json;charset=utf-8'
    );
    flash('ok', `Exported "${config.name}" configuration as JSON.`);
  };

  const handleImportFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const text = String(reader.result ?? '');
      const { config: imported, error } = parseImportedAlphaConfigJson(text);
      if (error || !imported) {
        flash('err', error ?? 'Unable to import strategy JSON.');
      } else {
        onSavePreset(imported);
        onChangeConfig(imported);
        flash('ok', `Imported strategy "${imported.name}" and activated.`);
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  return (
    <div className="space-y-6">
      {/* Strategy Preset Management Bar */}
      <section className="bg-[#111827] border border-[#1E293B] rounded-lg p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-white">
              Strategy Configuration &amp; Priority Engine
            </h2>
            <p className="text-xs text-[#94A3B8] mt-0.5">
              Priority (1–9) dynamically controls execution order; Scoring Weights independently
              control ranking and auto-normalize to 100% when any condition is disabled.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => {
                const updated = { ...config, updatedAt: new Date().toISOString() };
                onSavePreset(updated);
                flash('ok', `Saved "${updated.name}" — now ready in Market Desk & Backtest Lab.`);
              }}
              className="h-8 px-3 text-xs font-medium bg-[#2563EB] hover:bg-[#1D4ED8] text-white rounded-md flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <Save className="w-3.5 h-3.5" />
              <span>Save Strategy</span>
            </button>
            {onTestInBacktestLab && (
              <button
                type="button"
                onClick={() => {
                  const updated = { ...config, updatedAt: new Date().toISOString() };
                  onSavePreset(updated);
                  onTestInBacktestLab(updated);
                }}
                className="h-8 px-3 text-xs font-medium bg-[#089981] hover:bg-[#067A67] text-white rounded-md flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <BarChart3 className="w-3.5 h-3.5" />
                <span>Test in Backtest Lab</span>
              </button>
            )}
            {onActivateOnDesk && (
              <button
                type="button"
                onClick={() => {
                  const updated = { ...config, updatedAt: new Date().toISOString() };
                  onSavePreset(updated);
                  onActivateOnDesk(updated);
                }}
                className="h-8 px-3 text-xs font-medium bg-[#0B111A] border border-[#38BDF8]/60 hover:bg-[#1D4ED8]/20 text-[#38BDF8] rounded-md flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <TrendingUp className="w-3.5 h-3.5" />
                <span>Use on Market Desk</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                onDuplicatePreset(config);
                flash('ok', `Duplicated "${config.name}" as a new editable preset.`);
              }}
              className="h-8 px-3 text-xs font-medium bg-[#0B111A] border border-[#1E293B] hover:border-[#334155] text-[#E2E8F0] rounded-md flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <Copy className="w-3.5 h-3.5" />
              <span>Duplicate</span>
            </button>
            <button
              type="button"
              onClick={handleExportJson}
              className="h-8 px-3 text-xs font-medium bg-[#0B111A] border border-[#1E293B] hover:border-[#334155] text-[#E2E8F0] rounded-md flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Export JSON</span>
            </button>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="h-8 px-3 text-xs font-medium bg-[#0B111A] border border-[#1E293B] hover:border-[#334155] text-[#E2E8F0] rounded-md flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <Upload className="w-3.5 h-3.5" />
              <span>Import JSON</span>
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,application/json"
              className="hidden"
              onChange={handleImportFile}
            />
            <button
              type="button"
              onClick={() => {
                onResetDefaults();
                flash('ok', 'Restored NSE Alpha 18-Step default configuration.');
              }}
              className="h-8 px-3 text-xs font-medium bg-[#0B111A] border border-[#1E293B] hover:border-[#EF4444]/60 text-[#FCA5A5] rounded-md flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Reset Defaults</span>
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-2 border-t border-[#1E293B]">
          <div>
            <label
              htmlFor="alpha-preset-select"
              className="block text-[11px] font-medium text-[#94A3B8] mb-1"
            >
              Load Saved Strategy Preset
            </label>
            <select
              id="alpha-preset-select"
              value={config.id}
              onChange={(e) => onSelectPreset(e.target.value)}
              className="w-full h-9 px-3 text-xs bg-[#0B111A] border border-[#1E293B] rounded-md text-white focus:border-[#38BDF8] focus:outline-none"
            >
              {presets.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label
              htmlFor="alpha-strategy-name"
              className="block text-[11px] font-medium text-[#94A3B8] mb-1"
            >
              Active Strategy Name
            </label>
            <input
              id="alpha-strategy-name"
              type="text"
              value={config.name}
              onChange={(e) =>
                onChangeConfig({ ...config, name: e.target.value })
              }
              className="w-full h-9 px-3 text-xs bg-[#0B111A] border border-[#1E293B] rounded-md text-white focus:border-[#38BDF8] focus:outline-none"
            />
          </div>
        </div>

        {feedback && (
          <div
            role="status"
            className={`text-xs px-3 py-2 rounded-md border ${
              feedback.type === 'ok'
                ? 'bg-[#089981]/15 border-[#089981]/40 text-[#34D399]'
                : 'bg-[#7F1D1D]/30 border-[#DC2626]/50 text-[#FCA5A5]'
            }`}
          >
            {feedback.text}
          </div>
        )}
      </section>

      {/* Condition Priority & Weightage Matrix (Priorities 1-9) */}
      <section className="bg-[#111827] border border-[#1E293B] rounded-lg overflow-hidden">
        <div className="px-4 py-3 border-b border-[#1E293B] flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-white">
              Condition Priority Hierarchy &amp; Normalized Scoring Weights
            </h3>
            <p className="text-xs text-[#94A3B8]">
              Rows are shown in live execution sequence (Priority 1 executes first). Mandatory gates
              approve/reject trades without inflating the score.
            </p>
          </div>
          <div className="text-xs font-mono tabular-nums text-[#38BDF8]">
            Normalized Score Sum: {totalNormalized.toFixed(1)} / 100.0
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-[#1E293B] bg-[#0B111A] text-[11px] text-[#94A3B8] uppercase">
                <th className="py-2.5 px-3 font-medium">Priority Order</th>
                <th className="py-2.5 px-3 font-medium">Condition Module</th>
                <th className="py-2.5 px-3 font-medium">Enabled</th>
                <th className="py-2.5 px-3 font-medium">Mode</th>
                <th className="py-2.5 px-3 font-medium">Timeframe</th>
                <th className="py-2.5 px-3 font-medium text-right">Raw Weight</th>
                <th className="py-2.5 px-3 font-medium text-right">Normalized Weight</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#1E293B]">
              {orderedConditions.map((cond) => {
                const norm = normalizedWeights[cond.id] ?? 0;
                return (
                  <tr
                    key={cond.id}
                    className={`hover:bg-[#1E293B]/40 ${
                      !cond.enabled ? 'opacity-55' : ''
                    }`}
                  >
                    <td className="py-2 px-3">
                      <select
                        aria-label={`Priority for ${cond.label}`}
                        value={cond.priority}
                        onChange={(e) =>
                          updateCondition(cond.id, { priority: Number(e.target.value) })
                        }
                        className="h-7 px-2 font-mono tabular-nums text-xs bg-[#0B111A] border border-[#1E293B] rounded text-white focus:border-[#38BDF8] focus:outline-none"
                      >
                        {[1, 2, 3, 4, 5, 6, 7, 8, 9].map((p) => (
                          <option key={p} value={p}>
                            P{p}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="py-2 px-3 font-medium text-white">
                      {cond.label}
                      {cond.isMandatoryGate && (
                        <span className="ml-2 text-[11px] font-mono text-[#F59E0B]">
                          · Approval Gate
                        </span>
                      )}
                    </td>
                    <td className="py-2 px-3">
                      <label className="inline-flex items-center gap-2 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={cond.enabled}
                          onChange={(e) =>
                            updateCondition(cond.id, { enabled: e.target.checked })
                          }
                          className="rounded border-[#334155] bg-[#0B111A] text-[#2563EB]"
                        />
                        <span className="text-[11px] text-[#CBD5E1]">
                          {cond.enabled ? 'Active' : 'Disabled'}
                        </span>
                      </label>
                    </td>
                    <td className="py-2 px-3">
                      <select
                        aria-label={`Mandatory setting for ${cond.label}`}
                        value={cond.mandatory ? 'MANDATORY' : 'OPTIONAL'}
                        disabled={cond.isMandatoryGate}
                        onChange={(e) =>
                          updateCondition(cond.id, {
                            mandatory: e.target.value === 'MANDATORY',
                          })
                        }
                        className="h-7 px-2 text-xs bg-[#0B111A] border border-[#1E293B] rounded text-[#CBD5E1] disabled:opacity-60"
                      >
                        <option value="MANDATORY">Mandatory</option>
                        <option value="OPTIONAL">Optional</option>
                      </select>
                    </td>
                    <td className="py-2 px-3">
                      <select
                        aria-label={`Timeframe for ${cond.label}`}
                        value={cond.timeframe}
                        onChange={(e) =>
                          updateCondition(cond.id, {
                            timeframe: e.target.value as ConditionTimeframe,
                          })
                        }
                        className="h-7 px-2 font-mono text-xs bg-[#0B111A] border border-[#1E293B] rounded text-[#CBD5E1]"
                      >
                        <option value="1W">1W</option>
                        <option value="1D">1D</option>
                        <option value="1H">1H</option>
                        <option value="1W+1D">1W+1D</option>
                        <option value="1W+1D+1H">1W+1D+1H</option>
                        <option value="CHAIN">CHAIN</option>
                      </select>
                    </td>
                    <td className="py-2 px-3 text-right">
                      {cond.isMandatoryGate ? (
                        <span className="font-mono text-[#64748B]">Gate</span>
                      ) : (
                        <input
                          type="number"
                          min={0}
                          max={100}
                          aria-label={`Weight for ${cond.label}`}
                          value={cond.weight}
                          disabled={!cond.enabled}
                          onChange={(e) =>
                            updateCondition(cond.id, { weight: Number(e.target.value) })
                          }
                          className="w-16 h-7 px-2 text-right font-mono tabular-nums text-xs bg-[#0B111A] border border-[#1E293B] rounded text-white disabled:opacity-40"
                        />
                      )}
                    </td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums text-[#38BDF8]">
                      {cond.isMandatoryGate ? '—' : `${norm.toFixed(1)}%`}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* Modular Parameter Panels (2-column clean single-elevation layout) */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Module 1: NIFTY Market Direction */}
        <section className="bg-[#111827] border border-[#1E293B] rounded-lg p-4 space-y-3">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-[#CBD5E1]">
            Module 1 · NIFTY 50 Market Direction (EMA)
          </h3>
          <div className="grid grid-cols-2 gap-3 text-xs">
            <label className="space-y-1">
              <span className="text-[#94A3B8]">EMA Length 1</span>
              <input
                type="number"
                min={5}
                max={100}
                value={config.marketDirection.emaLength1}
                onChange={(e) =>
                  onChangeConfig({
                    ...config,
                    marketDirection: {
                      ...config.marketDirection,
                      emaLength1: Number(e.target.value) || 20,
                    },
                  })
                }
                className="w-full h-8 px-2.5 font-mono tabular-nums bg-[#0B111A] border border-[#1E293B] rounded text-white"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[#94A3B8]">EMA Length 2</span>
              <input
                type="number"
                min={10}
                max={200}
                value={config.marketDirection.emaLength2}
                onChange={(e) =>
                  onChangeConfig({
                    ...config,
                    marketDirection: {
                      ...config.marketDirection,
                      emaLength2: Number(e.target.value) || 50,
                    },
                  })
                }
                className="w-full h-8 px-2.5 font-mono tabular-nums bg-[#0B111A] border border-[#1E293B] rounded text-white"
              />
            </label>
          </div>
          <div className="flex flex-wrap gap-4 text-xs text-[#CBD5E1]">
            <label className="inline-flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={config.marketDirection.dailyEnabled}
                onChange={(e) =>
                  onChangeConfig({
                    ...config,
                    marketDirection: {
                      ...config.marketDirection,
                      dailyEnabled: e.target.checked,
                    },
                  })
                }
              />
              <span>Daily Chart</span>
            </label>
            <label className="inline-flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={config.marketDirection.weeklyEnabled}
                onChange={(e) =>
                  onChangeConfig({
                    ...config,
                    marketDirection: {
                      ...config.marketDirection,
                      weeklyEnabled: e.target.checked,
                    },
                  })
                }
              />
              <span>Weekly Chart</span>
            </label>
            <label className="inline-flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={config.marketDirection.requirePriceVsEma}
                onChange={(e) =>
                  onChangeConfig({
                    ...config,
                    marketDirection: {
                      ...config.marketDirection,
                      requirePriceVsEma: e.target.checked,
                    },
                  })
                }
              />
              <span>Price vs EMA</span>
            </label>
            <label className="inline-flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={config.marketDirection.requireEmaSlope}
                onChange={(e) =>
                  onChangeConfig({
                    ...config,
                    marketDirection: {
                      ...config.marketDirection,
                      requireEmaSlope: e.target.checked,
                    },
                  })
                }
              />
              <span>EMA Slope</span>
            </label>
          </div>
          <label className="block text-xs space-y-1">
            <span className="text-[#94A3B8]">Daily vs Weekly Trend Conflict Handling</span>
            <select
              value={config.marketDirection.conflictHandling}
              onChange={(e) =>
                onChangeConfig({
                  ...config,
                  marketDirection: {
                    ...config.marketDirection,
                    conflictHandling: e.target.value as 'NO_TRADE' | 'COUNTERTREND_REDUCED',
                  },
                })
              }
              className="w-full h-8 px-2.5 bg-[#0B111A] border border-[#1E293B] rounded text-white"
            >
              <option value="NO_TRADE">NO TRADE (Default Protection)</option>
              <option value="COUNTERTREND_REDUCED">
                Allow Weekly Bias with Reduced Confidence (0.75x)
              </option>
            </select>
          </label>
        </section>

        {/* Modules 2 & 3: Sector & Stock RRG Rotation */}
        <section className="bg-[#111827] border border-[#1E293B] rounded-lg p-4 space-y-3">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-[#CBD5E1]">
            Modules 2 &amp; 3 · Sector &amp; Stock RRG Rotation
          </h3>
          <div className="grid grid-cols-3 gap-2.5 text-xs">
            <label className="space-y-1">
              <span className="text-[#94A3B8]">RRG Lookback</span>
              <input
                type="number"
                min={8}
                max={60}
                value={config.sectorRotation.rrgLookback}
                onChange={(e) => {
                  const val = Number(e.target.value) || 20;
                  onChangeConfig({
                    ...config,
                    sectorRotation: { ...config.sectorRotation, rrgLookback: val },
                    stockRotation: { ...config.stockRotation, rrgLookback: val },
                  });
                }}
                className="w-full h-8 px-2 font-mono tabular-nums bg-[#0B111A] border border-[#1E293B] rounded text-white"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[#94A3B8]">Fresh Entry Bars</span>
              <input
                type="number"
                min={1}
                max={20}
                value={config.sectorRotation.freshEntryLookback}
                onChange={(e) => {
                  const val = Number(e.target.value) || 5;
                  onChangeConfig({
                    ...config,
                    sectorRotation: { ...config.sectorRotation, freshEntryLookback: val },
                    stockRotation: { ...config.stockRotation, freshEntryLookback: val },
                  });
                }}
                className="w-full h-8 px-2 font-mono tabular-nums bg-[#0B111A] border border-[#1E293B] rounded text-white"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[#94A3B8]">Top-N / Sector</span>
              <input
                type="number"
                min={1}
                max={10}
                value={config.stockRotation.topStocksPerSector}
                onChange={(e) =>
                  onChangeConfig({
                    ...config,
                    stockRotation: {
                      ...config.stockRotation,
                      topStocksPerSector: Math.max(1, Math.min(10, Number(e.target.value) || 5)),
                    },
                  })
                }
                className="w-full h-8 px-2 font-mono tabular-nums bg-[#0B111A] border border-[#1E293B] rounded text-white"
              />
            </label>
          </div>
          <div className="flex flex-wrap gap-3 text-xs text-[#CBD5E1]">
            <label className="inline-flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={config.sectorRotation.allowImproving}
                onChange={(e) =>
                  onChangeConfig({
                    ...config,
                    sectorRotation: {
                      ...config.sectorRotation,
                      allowImproving: e.target.checked,
                    },
                    stockRotation: {
                      ...config.stockRotation,
                      allowImproving: e.target.checked,
                    },
                  })
                }
              />
              <span>Improving</span>
            </label>
            <label className="inline-flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={config.sectorRotation.allowLeading}
                onChange={(e) =>
                  onChangeConfig({
                    ...config,
                    sectorRotation: {
                      ...config.sectorRotation,
                      allowLeading: e.target.checked,
                    },
                    stockRotation: {
                      ...config.stockRotation,
                      allowLeading: e.target.checked,
                    },
                  })
                }
              />
              <span>Leading</span>
            </label>
            <label className="inline-flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={config.sectorRotation.allowWeakening}
                onChange={(e) =>
                  onChangeConfig({
                    ...config,
                    sectorRotation: {
                      ...config.sectorRotation,
                      allowWeakening: e.target.checked,
                    },
                    stockRotation: {
                      ...config.stockRotation,
                      allowWeakening: e.target.checked,
                    },
                  })
                }
              />
              <span>Weakening</span>
            </label>
            <label className="inline-flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={config.sectorRotation.allowLagging}
                onChange={(e) =>
                  onChangeConfig({
                    ...config,
                    sectorRotation: {
                      ...config.sectorRotation,
                      allowLagging: e.target.checked,
                    },
                    stockRotation: {
                      ...config.stockRotation,
                      allowLagging: e.target.checked,
                    },
                  })
                }
              />
              <span>Lagging</span>
            </label>
          </div>
          <p className="text-[11px] text-[#64748B]">
            Constituents are ranked strictly by actual NSE sectoral index constituent weights
            (e.g. HDFCBANK 28.45% in Nifty Bank, INFY 27.84% in Nifty IT).
          </p>
        </section>

        {/* Modules 4 & 5: Order Block & Royston Volume Confirmation */}
        <section className="bg-[#111827] border border-[#1E293B] rounded-lg p-4 space-y-3">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-[#CBD5E1]">
            Modules 4 &amp; 5 · Order Blocks &amp; Royston Green-Dot Volume
          </h3>
          <div className="grid grid-cols-3 gap-2.5 text-xs">
            <label className="space-y-1">
              <span className="text-[#94A3B8]">Zone Proximity %</span>
              <input
                type="number"
                step={0.5}
                min={0.5}
                max={12}
                value={config.orderBlock.zoneProximityPct}
                onChange={(e) =>
                  onChangeConfig({
                    ...config,
                    orderBlock: {
                      ...config.orderBlock,
                      zoneProximityPct: Number(e.target.value) || 4,
                    },
                  })
                }
                className="w-full h-8 px-2 font-mono tabular-nums bg-[#0B111A] border border-[#1E293B] rounded text-white"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[#94A3B8]">1D Dot Lookback</span>
              <input
                type="number"
                min={1}
                max={30}
                value={config.volumeConfirmation.dailyLookbackBars}
                onChange={(e) =>
                  onChangeConfig({
                    ...config,
                    volumeConfirmation: {
                      ...config.volumeConfirmation,
                      dailyLookbackBars: Number(e.target.value) || 10,
                    },
                  })
                }
                className="w-full h-8 px-2 font-mono tabular-nums bg-[#0B111A] border border-[#1E293B] rounded text-white"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[#94A3B8]">Min Vol Ratio (x)</span>
              <input
                type="number"
                step={0.1}
                min={0.5}
                max={5}
                value={config.volumeConfirmation.minVolRatio20}
                onChange={(e) =>
                  onChangeConfig({
                    ...config,
                    volumeConfirmation: {
                      ...config.volumeConfirmation,
                      minVolRatio20: Number(e.target.value) || 1.1,
                    },
                  })
                }
                className="w-full h-8 px-2 font-mono tabular-nums bg-[#0B111A] border border-[#1E293B] rounded text-white"
              />
            </label>
          </div>
          <div className="flex flex-wrap gap-4 text-xs text-[#CBD5E1]">
            <label className="inline-flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={config.orderBlock.enabledWeekly}
                onChange={(e) =>
                  onChangeConfig({
                    ...config,
                    orderBlock: { ...config.orderBlock, enabledWeekly: e.target.checked },
                  })
                }
              />
              <span>Weekly OB</span>
            </label>
            <label className="inline-flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={config.orderBlock.enabledDaily}
                onChange={(e) =>
                  onChangeConfig({
                    ...config,
                    orderBlock: { ...config.orderBlock, enabledDaily: e.target.checked },
                  })
                }
              />
              <span>Daily OB</span>
            </label>
            <label className="inline-flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={config.orderBlock.enabledHourly}
                onChange={(e) =>
                  onChangeConfig({
                    ...config,
                    orderBlock: { ...config.orderBlock, enabledHourly: e.target.checked },
                  })
                }
              />
              <span>Hourly OB (when available)</span>
            </label>
          </div>
        </section>

        {/* Module 6: RSI(6) Divergence & Freshness */}
        <section className="bg-[#111827] border border-[#1E293B] rounded-lg p-4 space-y-3">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-[#CBD5E1]">
            Module 6 · Regular RSI Divergence &amp; Freshness Buckets
          </h3>
          <div className="grid grid-cols-5 gap-2 text-xs">
            <label className="space-y-1">
              <span className="text-[#94A3B8]">Period</span>
              <input
                type="number"
                min={2}
                max={21}
                value={config.rsiDivergence.period}
                onChange={(e) =>
                  onChangeConfig({
                    ...config,
                    rsiDivergence: {
                      ...config.rsiDivergence,
                      period: Number(e.target.value) || 6,
                    },
                  })
                }
                className="w-full h-8 px-2 font-mono tabular-nums bg-[#0B111A] border border-[#1E293B] rounded text-white"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[#94A3B8]">Lookback</span>
              <input
                type="number"
                min={2}
                max={12}
                value={config.rsiDivergence.lookback}
                onChange={(e) =>
                  onChangeConfig({
                    ...config,
                    rsiDivergence: {
                      ...config.rsiDivergence,
                      lookback: Number(e.target.value) || 5,
                    },
                  })
                }
                className="w-full h-8 px-2 font-mono tabular-nums bg-[#0B111A] border border-[#1E293B] rounded text-white"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[#94A3B8]">MinLen</span>
              <input
                type="number"
                min={2}
                max={20}
                value={config.rsiDivergence.minLength}
                onChange={(e) =>
                  onChangeConfig({
                    ...config,
                    rsiDivergence: {
                      ...config.rsiDivergence,
                      minLength: Number(e.target.value) || 5,
                    },
                  })
                }
                className="w-full h-8 px-2 font-mono tabular-nums bg-[#0B111A] border border-[#1E293B] rounded text-white"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[#94A3B8]">URef</span>
              <input
                type="number"
                min={50}
                max={85}
                value={config.rsiDivergence.uRef}
                onChange={(e) =>
                  onChangeConfig({
                    ...config,
                    rsiDivergence: {
                      ...config.rsiDivergence,
                      uRef: Number(e.target.value) || 60,
                    },
                  })
                }
                className="w-full h-8 px-2 font-mono tabular-nums bg-[#0B111A] border border-[#1E293B] rounded text-white"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[#94A3B8]">LRef</span>
              <input
                type="number"
                min={15}
                max={50}
                value={config.rsiDivergence.lRef}
                onChange={(e) =>
                  onChangeConfig({
                    ...config,
                    rsiDivergence: {
                      ...config.rsiDivergence,
                      lRef: Number(e.target.value) || 40,
                    },
                  })
                }
                className="w-full h-8 px-2 font-mono tabular-nums bg-[#0B111A] border border-[#1E293B] rounded text-white"
              />
            </label>
          </div>
          <div className="grid grid-cols-3 gap-2 text-xs">
            <label className="space-y-1">
              <span className="text-[#94A3B8]">Very Fresh (&lt;=)</span>
              <input
                type="number"
                min={1}
                max={15}
                value={config.rsiDivergence.veryFreshMaxBars}
                onChange={(e) =>
                  onChangeConfig({
                    ...config,
                    rsiDivergence: {
                      ...config.rsiDivergence,
                      veryFreshMaxBars: Number(e.target.value) || 5,
                    },
                  })
                }
                className="w-full h-8 px-2 font-mono tabular-nums bg-[#0B111A] border border-[#1E293B] rounded text-white"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[#94A3B8]">Recent (&lt;=)</span>
              <input
                type="number"
                min={3}
                max={25}
                value={config.rsiDivergence.recentMaxBars}
                onChange={(e) =>
                  onChangeConfig({
                    ...config,
                    rsiDivergence: {
                      ...config.rsiDivergence,
                      recentMaxBars: Number(e.target.value) || 10,
                    },
                  })
                }
                className="w-full h-8 px-2 font-mono tabular-nums bg-[#0B111A] border border-[#1E293B] rounded text-white"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[#94A3B8]">Ignore (&gt;)</span>
              <input
                type="number"
                min={5}
                max={45}
                value={config.rsiDivergence.ignoreOlderThanBars}
                onChange={(e) =>
                  onChangeConfig({
                    ...config,
                    rsiDivergence: {
                      ...config.rsiDivergence,
                      ignoreOlderThanBars: Number(e.target.value) || 20,
                    },
                  })
                }
                className="w-full h-8 px-2 font-mono tabular-nums bg-[#0B111A] border border-[#1E293B] rounded text-white"
              />
            </label>
          </div>
          <div className="flex flex-wrap gap-4 text-xs text-[#CBD5E1]">
            <label className="inline-flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={config.rsiDivergence.applyWeekly}
                onChange={(e) =>
                  onChangeConfig({
                    ...config,
                    rsiDivergence: { ...config.rsiDivergence, applyWeekly: e.target.checked },
                  })
                }
              />
              <span>Weekly Chart</span>
            </label>
            <label className="inline-flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={config.rsiDivergence.applyDaily}
                onChange={(e) =>
                  onChangeConfig({
                    ...config,
                    rsiDivergence: { ...config.rsiDivergence, applyDaily: e.target.checked },
                  })
                }
              />
              <span>Daily Chart</span>
            </label>
            <label className="inline-flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={config.rsiDivergence.channelFill}
                onChange={(e) =>
                  onChangeConfig({
                    ...config,
                    rsiDivergence: { ...config.rsiDivergence, channelFill: e.target.checked },
                  })
                }
              />
              <span>Channel Fill</span>
            </label>
          </div>
        </section>

        {/* Module 7: Structural Target & SL Approval Gate */}
        <section className="bg-[#111827] border border-[#1E293B] rounded-lg p-4 space-y-3">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-[#CBD5E1]">
            Module 7 · Structural Target &amp; Stop Loss Gate
          </h3>
          <div className="grid grid-cols-3 gap-2.5 text-xs">
            <label className="space-y-1">
              <span className="text-[#94A3B8]">Min R:R Ratio</span>
              <input
                type="number"
                step={0.1}
                min={1.0}
                max={5.0}
                value={config.targetSl.minRiskReward}
                onChange={(e) =>
                  onChangeConfig({
                    ...config,
                    targetSl: {
                      ...config.targetSl,
                      minRiskReward: Number(e.target.value) || 2.0,
                    },
                  })
                }
                className="w-full h-8 px-2 font-mono tabular-nums bg-[#0B111A] border border-[#1E293B] rounded text-white"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[#94A3B8]">SL Buffer %</span>
              <input
                type="number"
                step={0.05}
                min={0.05}
                max={3.0}
                value={config.targetSl.stopLossBufferPct}
                onChange={(e) =>
                  onChangeConfig({
                    ...config,
                    targetSl: {
                      ...config.targetSl,
                      stopLossBufferPct: Number(e.target.value) || 0.35,
                    },
                  })
                }
                className="w-full h-8 px-2 font-mono tabular-nums bg-[#0B111A] border border-[#1E293B] rounded text-white"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[#94A3B8]">Max SL Width %</span>
              <input
                type="number"
                step={0.5}
                min={2}
                max={15}
                value={config.targetSl.maxStopLossPct}
                onChange={(e) =>
                  onChangeConfig({
                    ...config,
                    targetSl: {
                      ...config.targetSl,
                      maxStopLossPct: Number(e.target.value) || 8.5,
                    },
                  })
                }
                className="w-full h-8 px-2 font-mono tabular-nums bg-[#0B111A] border border-[#1E293B] rounded text-white"
              />
            </label>
          </div>
          <label className="inline-flex items-center gap-2 text-xs text-[#CBD5E1]">
            <input
              type="checkbox"
              checked={config.targetSl.rejectIfOpposingObBlocks}
              onChange={(e) =>
                onChangeConfig({
                  ...config,
                  targetSl: {
                    ...config.targetSl,
                    rejectIfOpposingObBlocks: e.target.checked,
                  },
                })
              }
            />
            <span>Reject setup if an opposing Order Block sits ahead of minimum R:R target</span>
          </label>
        </section>

        {/* Modules 9, 10 & 11: Options Strike + Liquidity Validation + Inverse RSI Safety Net */}
        <section className="bg-[#111827] border border-[#1E293B] rounded-lg p-4 space-y-3">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-[#CBD5E1]">
            Modules 9–11 · 50% Strike Selection, Liquidity &amp; RSI Safety Net
          </h3>
          <div className="grid grid-cols-4 gap-2 text-xs">
            <label className="space-y-1">
              <span className="text-[#94A3B8]">Strike Offset %</span>
              <input
                type="number"
                min={10}
                max={90}
                value={config.options.strikeOffsetPct}
                onChange={(e) =>
                  onChangeConfig({
                    ...config,
                    options: {
                      ...config.options,
                      strikeOffsetPct: Number(e.target.value) || 50,
                    },
                  })
                }
                className="w-full h-8 px-2 font-mono tabular-nums bg-[#0B111A] border border-[#1E293B] rounded text-white"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[#94A3B8]">Min Vol</span>
              <input
                type="number"
                min={100}
                step={250}
                value={config.options.minVolume}
                onChange={(e) =>
                  onChangeConfig({
                    ...config,
                    options: {
                      ...config.options,
                      minVolume: Number(e.target.value) || 1500,
                    },
                  })
                }
                className="w-full h-8 px-2 font-mono tabular-nums bg-[#0B111A] border border-[#1E293B] rounded text-white"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[#94A3B8]">Min OI</span>
              <input
                type="number"
                min={500}
                step={1000}
                value={config.options.minOpenInterest}
                onChange={(e) =>
                  onChangeConfig({
                    ...config,
                    options: {
                      ...config.options,
                      minOpenInterest: Number(e.target.value) || 8000,
                    },
                  })
                }
                className="w-full h-8 px-2 font-mono tabular-nums bg-[#0B111A] border border-[#1E293B] rounded text-white"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[#94A3B8]">Max Spread %</span>
              <input
                type="number"
                step={0.25}
                min={0.5}
                max={10}
                value={config.options.maxBidAskSpreadPct}
                onChange={(e) =>
                  onChangeConfig({
                    ...config,
                    options: {
                      ...config.options,
                      maxBidAskSpreadPct: Number(e.target.value) || 2.5,
                    },
                  })
                }
                className="w-full h-8 px-2 font-mono tabular-nums bg-[#0B111A] border border-[#1E293B] rounded text-white"
              />
            </label>
          </div>
          <div className="pt-2 border-t border-[#1E293B] flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="flex flex-wrap gap-4 text-[#CBD5E1]">
              <label className="inline-flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={config.safetyNet.enabled}
                  onChange={(e) =>
                    onChangeConfig({
                      ...config,
                      safetyNet: { ...config.safetyNet, enabled: e.target.checked },
                    })
                  }
                />
                <span className="font-medium text-white">Inverse RSI Safety Net</span>
              </label>
              <label className="inline-flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={config.safetyNet.dailyExitEnabled}
                  disabled={!config.safetyNet.enabled}
                  onChange={(e) =>
                    onChangeConfig({
                      ...config,
                      safetyNet: { ...config.safetyNet, dailyExitEnabled: e.target.checked },
                    })
                  }
                />
                <span>Daily Exit</span>
              </label>
              <label className="inline-flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={config.safetyNet.weeklyExitEnabled}
                  disabled={!config.safetyNet.enabled}
                  onChange={(e) =>
                    onChangeConfig({
                      ...config,
                      safetyNet: { ...config.safetyNet, weeklyExitEnabled: e.target.checked },
                    })
                  }
                />
                <span>Weekly Exit</span>
              </label>
            </div>
            <span className="font-mono text-[11px] text-[#F59E0B]">
              Logic: Daily OR Weekly · Auto-Execution: Disabled
            </span>
          </div>
        </section>
      </div>
    </div>
  );
};
