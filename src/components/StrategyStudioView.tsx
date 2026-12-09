import { apiFetch, apiUrl } from '../engine/api';
import React, { useMemo, useState } from 'react';
import {
  Check,
  Copy,
  Play,
  Plus,
  Save,
  Sparkles,
  Trash2,
} from 'lucide-react';
import {
  CustomStrategyRuleSet,
  DEFAULT_STRATEGY_TEMPLATE,
  DotGradeMin,
  EmaFilterMode,
  RsiDivRuleMode,
  RuleRequirementMode,
  SlMethod,
  TargetMethod,
  evaluateSignalWithStrategy,
} from '../engine/customStrategy';
import { LiveQuoteTick } from '../engine/liveStream';
import { NseFullUniversePayload, NseUniverseSecurity } from '../engine/nseFullUniverse';
import { DEFAULT_TRADING_AI_MODULES, TradingAiModuleConfig } from '../engine/tradingAiModules';
import { RotationQuadrant, SectorRotationMetric, TradeSignal } from '../engine/types';
import { NseSymbolPicker } from './NseSymbolPicker';

interface StrategyStudioViewProps {
  savedStrategies: CustomStrategyRuleSet[];
  activeStrategyId: string | null;
  baseSignals: TradeSignal[];
  sectorMetrics: SectorRotationMetric[];
  fullUniverse?: NseFullUniversePayload | null;
  loadedSymbols?: Set<string>;
  liveQuotes?: Record<string, LiveQuoteTick>;
  loadingSymbol?: string | null;
  onAddNseStockToPreview?: (sec: NseUniverseSecurity) => void;
  onSaveStrategy: (strategy: CustomStrategyRuleSet) => void;
  onDeleteStrategy: (id: string) => void;
  onActivateForSignals: (id: string | null) => void;
  onRunInBacktest: (id: string) => void;
}

const QUADRANTS: RotationQuadrant[] = ['LEADING', 'IMPROVING', 'WEAKENING', 'LAGGING'];

const QUICK_TEACH_EXAMPLES = [
  {
    label: 'Trading AI 1.0 (RSI6 + 50% Strike)',
    prompt:
      'Use Trading AI 1.0 rules: Regular RSI(6) Divergence (Lookback 5, MinLen 5, URef 60, LRef 40) on Daily & Weekly charts. Enable Mandatory Inverse RSI Divergence Safety Net (CE exits on Daily OR Weekly bearish div; PE exits on Daily OR Weekly bullish div; recommendations only). Pick Options strikes at 50% of Expected Move with full contract liquidity validation.',
  },
  {
    label: 'Green Dot + Leading Sector',
    prompt:
      'Only BUY stocks in LEADING or IMPROVING sectors when a Daily Royston Green Dot (Grade A or A+) appears within 2 days, RSI(14) between 40 and 68 with no negative RSI divergence, holding an unmitigated Bullish Order Block within 5%. Use 2.0x ATR structural Stop-Loss, 2.5R Target, book 50% at T1 with breakeven lock, and exit immediately if a reverse signal triggers.',
  },
  {
    label: 'RSI Divergence + OB Sniper',
    prompt:
      'Build a reversal setup: BUY on Positive Daily RSI Divergence near an unmitigated Bullish Order Block (within 4.5%) with EMA Touch Reversal. SELL on Negative Daily RSI Divergence near a Bearish Order Block. Use 1.8x ATR SL and 2.2R Target. Exit on opposite divergence.',
  },
];

export const StrategyStudioView: React.FC<StrategyStudioViewProps> = ({
  savedStrategies,
  activeStrategyId,
  baseSignals,
  sectorMetrics,
  fullUniverse = null,
  loadedSymbols,
  liveQuotes,
  loadingSymbol = null,
  onAddNseStockToPreview,
  onSaveStrategy,
  onDeleteStrategy,
  onActivateForSignals,
  onRunInBacktest,
}) => {
  const initialDraft =
    savedStrategies.find((s) => s.id === activeStrategyId) ??
    savedStrategies[0] ??
    DEFAULT_STRATEGY_TEMPLATE;

  const [draft, setDraft] = useState<CustomStrategyRuleSet>(initialDraft);
  const [teachInput, setTeachInput] = useState(initialDraft.teachingPrompt ?? '');
  const [teaching, setTeaching] = useState(false);
  const [teachError, setTeachError] = useState<string | null>(null);
  const [coachReply, setCoachReply] = useState<{
    summary: string;
    checklist: string[];
  } | null>(
    initialDraft.coachSummary
      ? { summary: initialDraft.coachSummary, checklist: [] }
      : null
  );
  const [saveFeedback, setSaveFeedback] = useState<string | null>(null);

  const sectorMap = useMemo(
    () => new Map(sectorMetrics.map((m) => [m.sector, m])),
    [sectorMetrics]
  );

  // Live preview of how many NSE F&O stocks currently trigger BUY/SELL under the draft conditions
  const livePreview = useMemo(() => {
    const evaluated = baseSignals.map((sig) =>
      evaluateSignalWithStrategy(sig, draft, sectorMap.get(sig.sector))
    );
    const buys = evaluated
      .filter((s) => s.action === 'BUY')
      .sort((a, b) => b.confidence - a.confidence);
    const sells = evaluated
      .filter((s) => s.action === 'SELL')
      .sort((a, b) => b.confidence - a.confidence);
    return { buys, sells };
  }, [baseSignals, draft, sectorMap]);

  const handleTeachGemini = async () => {
    const trimmed = teachInput.trim();
    if (trimmed.length < 6) {
      setTeachError('Describe your Buy/Sell indicator conditions first (at least 6 characters).');
      return;
    }
    setTeaching(true);
    setTeachError(null);

    try {
      const res = await apiFetch(apiUrl('/api/strategy/teach'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          instruction: trimmed,
          currentStrategy: draft,
        }),
      });
      const data = (await res.json()) as {
        strategy?: CustomStrategyRuleSet;
        coachSummary?: string;
        ruleChecklist?: string[];
        error?: string;
      };
      if (!res.ok || !data.strategy) {
        throw new Error(data.error || `Gemini Strategy Coach failed (HTTP ${res.status}).`);
      }

      setDraft({
        ...data.strategy,
        id: draft.id,
      });
      setCoachReply({
        summary: data.coachSummary ?? 'Gemini updated all strategy conditions from your rules.',
        checklist: data.ruleChecklist ?? [],
      });
    } catch (err) {
      setTeachError(
        err instanceof Error ? err.message : 'Unable to reach Gemini Strategy Coach endpoint.'
      );
    } finally {
      setTeaching(false);
    }
  };

  const handleSave = (asNew = false) => {
    const nowIso = new Date().toISOString();
    const strategyToSave: CustomStrategyRuleSet = {
      ...draft,
      id: asNew ? `strat-${Date.now()}` : draft.id,
      name: asNew ? `${draft.name} (Copy)` : draft.name.trim() || 'Custom NSE Strategy',
      teachingPrompt: teachInput.trim() || draft.teachingPrompt,
      coachSummary: coachReply?.summary ?? draft.coachSummary,
      updatedAt: nowIso,
      createdAt: asNew ? nowIso : draft.createdAt,
      createdBy: draft.createdBy === 'SYSTEM' ? 'USER' : draft.createdBy,
    };
    setDraft(strategyToSave);
    onSaveStrategy(strategyToSave);
    setSaveFeedback(asNew ? `Saved new preset "${strategyToSave.name}"` : `Saved "${strategyToSave.name}"`);
    window.setTimeout(() => setSaveFeedback(null), 2600);
  };

  const handleCreateBlank = () => {
    const nowIso = new Date().toISOString();
    const fresh: CustomStrategyRuleSet = {
      ...DEFAULT_STRATEGY_TEMPLATE,
      id: `strat-${Date.now()}`,
      name: `Custom Swing Rule ${savedStrategies.length + 1}`,
      description: 'Custom NSE indicator condition set built in Strategy Studio.',
      createdAt: nowIso,
      updatedAt: nowIso,
      createdBy: 'USER',
      teachingPrompt: '',
      coachSummary: undefined,
    };
    setDraft(fresh);
    setTeachInput('');
    setCoachReply(null);
    setTeachError(null);
  };

  const toggleQuadrant = (side: 'buy' | 'sell', q: RotationQuadrant) => {
    setDraft((prev) => {
      const key = side === 'buy' ? 'buyAllowedQuadrants' : 'sellAllowedQuadrants';
      const existing = prev.sectorRotation[key];
      const next = existing.includes(q)
        ? existing.length > 1
          ? existing.filter((x) => x !== q)
          : existing
        : [...existing, q];
      return {
        ...prev,
        sectorRotation: {
          ...prev.sectorRotation,
          [key]: next,
        },
      };
    });
  };

  const activeModules: TradingAiModuleConfig = draft.tradingAiModules ?? DEFAULT_TRADING_AI_MODULES;

  const updateModules = (updater: (curr: TradingAiModuleConfig) => TradingAiModuleConfig) => {
    setDraft((prev) => ({
      ...prev,
      tradingAiModules: updater(prev.tradingAiModules ?? DEFAULT_TRADING_AI_MODULES),
    }));
  };

  return (
    <div className="space-y-6">
      {/* Top Row: Teach Gemini Panel + Live Scanner Preview */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
        {/* Teach Gemini Natural-Language Rule Box */}
        <section
          aria-label="Teach Gemini Trading Rules"
          className="xl:col-span-8 bg-[#111827] border border-[#1E293B] rounded-lg p-5 space-y-4"
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-white flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-[#38BDF8]" />
                <span>Teach Gemini Your Indicator Strategy</span>
              </h2>
              <p className="text-xs text-[#94A3B8] mt-0.5">
                Explain in plain English how you want Buy/Sell triggers, Volume Dots, RSI Divergence, Order Blocks, Sector Rotation, and Stop-Loss/Targets to work. Gemini builds the exact rule set below so you can save and scan or backtest it.
              </p>
            </div>
            <button
              type="button"
              onClick={handleCreateBlank}
              className="h-8 px-3 text-xs font-medium text-[#E2E8F0] bg-[#0B111A] border border-[#1E293B] hover:border-[#334155] rounded-md flex items-center gap-1.5 whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>New Strategy</span>
            </button>
          </div>

          <div className="flex flex-wrap gap-2">
            {QUICK_TEACH_EXAMPLES.map((ex) => (
              <button
                key={ex.label}
                type="button"
                onClick={() => setTeachInput(ex.prompt)}
                className="px-2.5 py-1 text-[11px] font-medium text-[#CBD5E1] bg-[#0B111A] border border-[#1E293B] hover:border-[#38BDF8]/60 rounded transition-colors"
              >
                Example: {ex.label}
              </button>
            ))}
          </div>

          <div>
            <label htmlFor="gemini-teach-input" className="sr-only">
              Teach Gemini your trading conditions
            </label>
            <textarea
              id="gemini-teach-input"
              rows={3}
              value={teachInput}
              onChange={(e) => setTeachInput(e.target.value)}
              placeholder="e.g. Only BUY stocks in LEADING or IMPROVING sectors when a Daily Green Dot (Grade A or A+) appears within 2 days, RSI between 40 and 70 with no negative RSI divergence, holding a Bullish Order Block within 5%. Set SL at 2.0x ATR and Target at 2.4R with reverse exit enabled..."
              className="w-full p-3 text-xs text-white bg-[#0B111A] border border-[#1E293B] focus:border-[#38BDF8] focus:outline-none rounded-md leading-relaxed"
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="text-[11px] text-[#64748B]">
              Every rule Gemini configures stays fully editable in the 6 condition panels below.
            </div>
            <button
              type="button"
              onClick={handleTeachGemini}
              disabled={teaching}
              className="h-9 px-4 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-60 rounded-md transition-colors flex items-center gap-2 whitespace-nowrap"
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>{teaching ? 'Teaching Gemini...' : 'Teach Gemini & Build Rules'}</span>
            </button>
          </div>

          {teachError && (
            <div
              role="alert"
              className="p-3 bg-[#7F1D1D]/25 border border-[#DC2626]/50 rounded-md text-xs text-[#FCA5A5]"
            >
              {teachError}
            </div>
          )}

          {coachReply && (
            <div className="p-3.5 bg-[#0B111A] border border-[#38BDF8]/35 rounded-md space-y-2">
              <div className="text-xs font-semibold text-[#38BDF8]">
                Gemini Learned Your Strategy Rules
              </div>
              <p className="text-xs text-[#CBD5E1] leading-relaxed">{coachReply.summary}</p>
              {coachReply.checklist.length > 0 && (
                <ul className="grid grid-cols-1 md:grid-cols-2 gap-1.5 pt-1 text-[11px] text-[#94A3B8]">
                  {coachReply.checklist.map((item, idx) => (
                    <li key={idx} className="flex items-start gap-1.5">
                      <Check className="w-3.5 h-3.5 text-[#089981] shrink-0 mt-0.5" />
                      <span>{item}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </section>

        {/* Live Match Preview & Save Controls */}
        <section
          aria-label="Live Strategy Match Preview"
          className="xl:col-span-4 bg-[#111827] border border-[#1E293B] rounded-lg p-5 flex flex-col justify-between gap-4"
        >
          <div className="space-y-3">
            <div>
              <label htmlFor="strategy-name-input" className="block text-[11px] text-[#94A3B8] mb-1">
                Strategy Preset Name
              </label>
              <input
                id="strategy-name-input"
                type="text"
                value={draft.name}
                onChange={(e) => setDraft((p) => ({ ...p, name: e.target.value }))}
                className="w-full h-9 px-3 text-xs font-medium text-white bg-[#0B111A] border border-[#1E293B] focus:border-[#38BDF8] focus:outline-none rounded-md"
              />
            </div>

            <div className="p-3 bg-[#0B111A] border border-[#1E293B] rounded-md space-y-2.5">
              <div className="text-[11px] text-[#94A3B8]">
                Live Scan Preview ({baseSignals.length} Active NSE Stocks)
              </div>
              <div className="grid grid-cols-2 gap-3 font-mono tabular-nums">
                <div>
                  <div className="text-lg font-bold text-[#089981]">{livePreview.buys.length}</div>
                  <div className="text-[11px] text-[#94A3B8]">BUY Triggers</div>
                </div>
                <div>
                  <div className="text-lg font-bold text-[#F23645]">{livePreview.sells.length}</div>
                  <div className="text-[11px] text-[#94A3B8]">SELL Triggers</div>
                </div>
              </div>
              <div className="text-[11px] text-[#CBD5E1] pt-1 border-t border-[#1E293B] truncate">
                Top Matches:{' '}
                {[...livePreview.buys.slice(0, 3), ...livePreview.sells.slice(0, 2)]
                  .map((s) => `${s.symbol} (${s.action})`)
                  .join(', ') || 'None matching current strict filters'}
              </div>
              {fullUniverse && loadedSymbols && onAddNseStockToPreview && (
                <div className="pt-1 border-t border-[#1E293B]">
                  <NseSymbolPicker
                    universe={fullUniverse}
                    loadedSymbols={loadedSymbols}
                    liveQuotes={liveQuotes}
                    loadingSymbol={loadingSymbol}
                    mode="add"
                    ariaLabel="Test any NSE stock on this strategy"
                    placeholder={`+ Test any of ${fullUniverse.totalCount.toLocaleString('en-IN')} NSE stocks...`}
                    onSelectSecurity={(sec) => onAddNseStockToPreview(sec)}
                  />
                </div>
              )}
            </div>
          </div>

          <div className="space-y-2">
            {saveFeedback && (
              <div className="text-xs text-[#22C55E] font-medium">{saveFeedback}</div>
            )}
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => handleSave(false)}
                className="h-9 px-3 text-xs font-medium text-white bg-[#089981] hover:bg-[#067A67] rounded-md flex items-center justify-center gap-1.5 whitespace-nowrap"
              >
                <Save className="w-3.5 h-3.5" />
                <span>Save Strategy</span>
              </button>
              <button
                type="button"
                onClick={() => handleSave(true)}
                className="h-9 px-3 text-xs font-medium text-[#E2E8F0] bg-[#0B111A] border border-[#1E293B] hover:border-[#334155] rounded-md flex items-center justify-center gap-1.5 whitespace-nowrap"
              >
                <Copy className="w-3.5 h-3.5" />
                <span>Save as New</span>
              </button>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => {
                  handleSave(false);
                  onActivateForSignals(draft.id);
                }}
                className="h-9 px-3 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#1D4ED8] rounded-md whitespace-nowrap"
              >
                Use in Signals
              </button>
              <button
                type="button"
                onClick={() => {
                  handleSave(false);
                  onRunInBacktest(draft.id);
                }}
                className="h-9 px-3 text-xs font-medium text-[#38BDF8] bg-[#0B111A] border border-[#38BDF8]/40 hover:bg-[#1E293B] rounded-md flex items-center justify-center gap-1.5 whitespace-nowrap"
              >
                <Play className="w-3.5 h-3.5" />
                <span>Backtest Rules</span>
              </button>
            </div>
          </div>
        </section>
      </div>

      {/* Interactive 6-Pillar Condition Builder Grid */}
      <section aria-label="Indicator Condition Builder" className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
        {/* 1. Buy / Sell & EMA Conditions */}
        <div className="bg-[#111827] border border-[#1E293B] rounded-lg p-4 space-y-3">
          <h3 className="text-sm font-semibold text-white">1. Buy &amp; Sell Entry / Exit Triggers</h3>
          <div className="grid grid-cols-2 gap-2 text-xs">
            <label className="flex items-center gap-2 p-2 bg-[#0B111A] border border-[#1E293B] rounded cursor-pointer">
              <input
                type="checkbox"
                checked={draft.buySell.allowBuy}
                onChange={(e) =>
                  setDraft((p) => ({
                    ...p,
                    buySell: { ...p.buySell, allowBuy: e.target.checked },
                  }))
                }
              />
              <span className="text-[#089981] font-medium">Enable BUY</span>
            </label>
            <label className="flex items-center gap-2 p-2 bg-[#0B111A] border border-[#1E293B] rounded cursor-pointer">
              <input
                type="checkbox"
                checked={draft.buySell.allowSell}
                onChange={(e) =>
                  setDraft((p) => ({
                    ...p,
                    buySell: { ...p.buySell, allowSell: e.target.checked },
                  }))
                }
              />
              <span className="text-[#F23645] font-medium">Enable SELL</span>
            </label>
          </div>

          <div className="grid grid-cols-2 gap-2 text-xs">
            <div>
              <label className="block text-[11px] text-[#94A3B8] mb-1">
                Min Triggers Required
              </label>
              <select
                value={draft.buySell.minConditionsToTrigger}
                onChange={(e) =>
                  setDraft((p) => ({
                    ...p,
                    buySell: { ...p.buySell, minConditionsToTrigger: Number(e.target.value) },
                  }))
                }
                className="w-full h-8 px-2 bg-[#0B111A] border border-[#1E293B] rounded text-white font-mono"
              >
                {[1, 2, 3, 4].map((n) => (
                  <option key={n} value={n}>
                    {n} Condition{n > 1 ? 's' : ''}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[11px] text-[#94A3B8] mb-1">EMA Trigger Mode</label>
              <select
                value={draft.buySell.emaInteractionMode}
                onChange={(e) =>
                  setDraft((p) => ({
                    ...p,
                    buySell: {
                      ...p.buySell,
                      emaInteractionMode: e.target.value as EmaFilterMode,
                    },
                  }))
                }
                className="w-full h-8 px-2 bg-[#0B111A] border border-[#1E293B] rounded text-white"
              >
                <option value="ANY">Reversal + Breakout</option>
                <option value="REVERSAL_ONLY">EMA Touch Reversal</option>
                <option value="BREAKOUT_ONLY">EMA Breakout Only</option>
                <option value="OFF">Ignore EMA Touch</option>
              </select>
            </div>
          </div>

          <div className="space-y-1.5 text-xs text-[#CBD5E1]">
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={draft.buySell.requirePriceAboveEma20ForBuy}
                onChange={(e) =>
                  setDraft((p) => ({
                    ...p,
                    buySell: { ...p.buySell, requirePriceAboveEma20ForBuy: e.target.checked },
                  }))
                }
              />
              <span>Require Price &gt; EMA20 for BUY</span>
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={draft.buySell.requirePriceBelowEma20ForSell}
                onChange={(e) =>
                  setDraft((p) => ({
                    ...p,
                    buySell: { ...p.buySell, requirePriceBelowEma20ForSell: e.target.checked },
                  }))
                }
              />
              <span>Require Price &lt; EMA20 for SELL</span>
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={draft.buySell.requireUptrendEma100ForBuy}
                onChange={(e) =>
                  setDraft((p) => ({
                    ...p,
                    buySell: { ...p.buySell, requireUptrendEma100ForBuy: e.target.checked },
                  }))
                }
              />
              <span>Require Uptrend Structure for BUY</span>
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={draft.buySell.exitOnReverseTrigger}
                onChange={(e) =>
                  setDraft((p) => ({
                    ...p,
                    buySell: { ...p.buySell, exitOnReverseTrigger: e.target.checked },
                  }))
                }
              />
              <span>Exit trade immediately on reverse trigger</span>
            </label>
          </div>
        </div>

        {/* 2. Volume Dot Conditions */}
        <div className="bg-[#111827] border border-[#1E293B] rounded-lg p-4 space-y-3">
          <h3 className="text-sm font-semibold text-white">2. Volume Dot Conditions (1D Royston)</h3>
          <div className="space-y-2.5 text-xs">
            <div>
              <label className="block text-[11px] text-[#94A3B8] mb-1">Volume Dot Role</label>
              <select
                value={draft.volumeDot.mode}
                onChange={(e) =>
                  setDraft((p) => ({
                    ...p,
                    volumeDot: { ...p.volumeDot, mode: e.target.value as RuleRequirementMode },
                  }))
                }
                className="w-full h-8 px-2 bg-[#0B111A] border border-[#1E293B] rounded text-white"
              >
                <option value="REQUIRED">Required (Must have 1D Green/Red Dot)</option>
                <option value="PREFERRED">Preferred (Strong trigger weight)</option>
                <option value="IGNORE">Ignore Volume Dots</option>
              </select>
            </div>
            <div className="grid grid-cols-3 gap-2">
              <div>
                <label className="block text-[11px] text-[#94A3B8] mb-1">Max Days Ago</label>
                <select
                  value={draft.volumeDot.maxBarsAgo}
                  onChange={(e) =>
                    setDraft((p) => ({
                      ...p,
                      volumeDot: { ...p.volumeDot, maxBarsAgo: Number(e.target.value) },
                    }))
                  }
                  className="w-full h-8 px-2 bg-[#0B111A] border border-[#1E293B] rounded text-white font-mono"
                >
                  <option value={0}>Today (0D)</option>
                  <option value={1}>≤ 1D</option>
                  <option value={2}>≤ 2D</option>
                  <option value={3}>≤ 3D</option>
                  <option value={5}>≤ 5D</option>
                </select>
              </div>
              <div>
                <label className="block text-[11px] text-[#94A3B8] mb-1">Min Grade</label>
                <select
                  value={draft.volumeDot.minGrade}
                  onChange={(e) =>
                    setDraft((p) => ({
                      ...p,
                      volumeDot: { ...p.volumeDot, minGrade: e.target.value as DotGradeMin },
                    }))
                  }
                  className="w-full h-8 px-2 bg-[#0B111A] border border-[#1E293B] rounded text-white font-mono"
                >
                  <option value="A+">A+ Only</option>
                  <option value="A">A or A+</option>
                  <option value="B">B or better</option>
                  <option value="C">Any (C+)</option>
                </select>
              </div>
              <div>
                <label className="block text-[11px] text-[#94A3B8] mb-1">Min Vol Ratio</label>
                <input
                  type="number"
                  step="0.1"
                  min="0.8"
                  max="3.0"
                  value={draft.volumeDot.minVolumeRatio}
                  onChange={(e) =>
                    setDraft((p) => ({
                      ...p,
                      volumeDot: {
                        ...p.volumeDot,
                        minVolumeRatio: Number(e.target.value) || 1.0,
                      },
                    }))
                  }
                  className="w-full h-8 px-2 bg-[#0B111A] border border-[#1E293B] rounded text-white font-mono"
                />
              </div>
            </div>
          </div>
        </div>

        {/* 3. RSI & RSI Divergence Conditions */}
        <div className="bg-[#111827] border border-[#1E293B] rounded-lg p-4 space-y-3">
          <h3 className="text-sm font-semibold text-white">3. RSI &amp; RSI Divergence Conditions</h3>
          <div className="space-y-2.5 text-xs">
            <div>
              <label className="block text-[11px] text-[#94A3B8] mb-1">1D RSI Divergence Rule</label>
              <select
                value={draft.rsiDivergence.mode}
                onChange={(e) =>
                  setDraft((p) => ({
                    ...p,
                    rsiDivergence: {
                      ...p.rsiDivergence,
                      mode: e.target.value as RsiDivRuleMode,
                    },
                  }))
                }
                className="w-full h-8 px-2 bg-[#0B111A] border border-[#1E293B] rounded text-white"
              >
                <option value="DIRECTIONAL_VETO">Directional Veto (Neg blocks BUY, Pos blocks SELL)</option>
                <option value="REQUIRED">Required (Must have aligned 1D Divergence)</option>
                <option value="PREFERRED">Preferred (Bonus confluence trigger)</option>
                <option value="IGNORE">Ignore RSI Divergence</option>
              </select>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div className="p-2 bg-[#0B111A] border border-[#1E293B] rounded">
                <span className="block text-[11px] text-[#089981] mb-1">BUY RSI(14) Range</span>
                <div className="flex items-center gap-1.5 font-mono">
                  <input
                    type="number"
                    min="10"
                    max="75"
                    value={draft.rsiDivergence.buyRsiMin}
                    onChange={(e) =>
                      setDraft((p) => ({
                        ...p,
                        rsiDivergence: {
                          ...p.rsiDivergence,
                          buyRsiMin: Number(e.target.value) || 35,
                        },
                      }))
                    }
                    className="w-full h-7 px-1.5 bg-[#111827] border border-[#1E293B] rounded text-white"
                  />
                  <span className="text-[#64748B]">–</span>
                  <input
                    type="number"
                    min="25"
                    max="95"
                    value={draft.rsiDivergence.buyRsiMax}
                    onChange={(e) =>
                      setDraft((p) => ({
                        ...p,
                        rsiDivergence: {
                          ...p.rsiDivergence,
                          buyRsiMax: Number(e.target.value) || 72,
                        },
                      }))
                    }
                    className="w-full h-7 px-1.5 bg-[#111827] border border-[#1E293B] rounded text-white"
                  />
                </div>
              </div>
              <div className="p-2 bg-[#0B111A] border border-[#1E293B] rounded">
                <span className="block text-[11px] text-[#F23645] mb-1">SELL RSI(14) Range</span>
                <div className="flex items-center gap-1.5 font-mono">
                  <input
                    type="number"
                    min="5"
                    max="70"
                    value={draft.rsiDivergence.sellRsiMin}
                    onChange={(e) =>
                      setDraft((p) => ({
                        ...p,
                        rsiDivergence: {
                          ...p.rsiDivergence,
                          sellRsiMin: Number(e.target.value) || 28,
                        },
                      }))
                    }
                    className="w-full h-7 px-1.5 bg-[#111827] border border-[#1E293B] rounded text-white"
                  />
                  <span className="text-[#64748B]">–</span>
                  <input
                    type="number"
                    min="20"
                    max="90"
                    value={draft.rsiDivergence.sellRsiMax}
                    onChange={(e) =>
                      setDraft((p) => ({
                        ...p,
                        rsiDivergence: {
                          ...p.rsiDivergence,
                          sellRsiMax: Number(e.target.value) || 65,
                        },
                      }))
                    }
                    className="w-full h-7 px-1.5 bg-[#111827] border border-[#1E293B] rounded text-white"
                  />
                </div>
              </div>
            </div>
            <label className="flex items-center gap-2 text-[#CBD5E1] cursor-pointer">
              <input
                type="checkbox"
                checked={draft.rsiDivergence.useRsi2Pullback}
                onChange={(e) =>
                  setDraft((p) => ({
                    ...p,
                    rsiDivergence: { ...p.rsiDivergence, useRsi2Pullback: e.target.checked },
                  }))
                }
              />
              <span>Include RSI(2) Pullback Exhaustion trigger</span>
            </label>
          </div>
        </div>

        {/* 4. Order Block Conditions */}
        <div className="bg-[#111827] border border-[#1E293B] rounded-lg p-4 space-y-3">
          <h3 className="text-sm font-semibold text-white">4. Order Block Conditions</h3>
          <div className="space-y-2.5 text-xs">
            <div>
              <label className="block text-[11px] text-[#94A3B8] mb-1">Order Block Requirement</label>
              <select
                value={draft.orderBlock.mode}
                onChange={(e) =>
                  setDraft((p) => ({
                    ...p,
                    orderBlock: { ...p.orderBlock, mode: e.target.value as RuleRequirementMode },
                  }))
                }
                className="w-full h-8 px-2 bg-[#0B111A] border border-[#1E293B] rounded text-white"
              >
                <option value="REQUIRED">Required (Must hold aligned 1D Order Block)</option>
                <option value="PREFERRED">Preferred (Strong trigger weight)</option>
                <option value="IGNORE">Ignore Order Blocks</option>
              </select>
            </div>
            <div>
              <label className="block text-[11px] text-[#94A3B8] mb-1">
                Max Distance From OB Zone (%)
              </label>
              <input
                type="number"
                step="0.5"
                min="1"
                max="12"
                value={draft.orderBlock.maxDistancePct}
                onChange={(e) =>
                  setDraft((p) => ({
                    ...p,
                    orderBlock: {
                      ...p.orderBlock,
                      maxDistancePct: Number(e.target.value) || 6,
                    },
                  }))
                }
                className="w-full h-8 px-2 bg-[#0B111A] border border-[#1E293B] rounded text-white font-mono"
              />
            </div>
            <label className="flex items-center gap-2 text-[#CBD5E1] cursor-pointer">
              <input
                type="checkbox"
                checked={draft.orderBlock.requireUnmitigated}
                onChange={(e) =>
                  setDraft((p) => ({
                    ...p,
                    orderBlock: { ...p.orderBlock, requireUnmitigated: e.target.checked },
                  }))
                }
              />
              <span>Require Unmitigated Institutional Order Block</span>
            </label>
          </div>
        </div>

        {/* 5. Sector Rotation Selection Conditions */}
        <div className="bg-[#111827] border border-[#1E293B] rounded-lg p-4 space-y-3">
          <h3 className="text-sm font-semibold text-white">5. Sector Rotation Selection</h3>
          <div className="space-y-2.5 text-xs">
            <label className="flex items-center gap-2 text-[#CBD5E1] cursor-pointer">
              <input
                type="checkbox"
                checked={draft.sectorRotation.enforceStrictFilter}
                onChange={(e) =>
                  setDraft((p) => ({
                    ...p,
                    sectorRotation: {
                      ...p.sectorRotation,
                      enforceStrictFilter: e.target.checked,
                    },
                  }))
                }
              />
              <span>Strictly filter trades to selected quadrants</span>
            </label>
            <div>
              <span className="block text-[11px] text-[#089981] mb-1">BUY Allowed Quadrants</span>
              <div className="grid grid-cols-2 gap-1.5">
                {QUADRANTS.map((q) => {
                  const active = draft.sectorRotation.buyAllowedQuadrants.includes(q);
                  return (
                    <button
                      key={`buy-${q}`}
                      type="button"
                      onClick={() => toggleQuadrant('buy', q)}
                      aria-pressed={active}
                      className={`py-1 px-2 text-[11px] font-mono rounded border transition-colors ${
                        active
                          ? 'bg-[#089981]/20 border-[#089981] text-[#22C55E]'
                          : 'bg-[#0B111A] border-[#1E293B] text-[#64748B]'
                      }`}
                    >
                      {q}
                    </button>
                  );
                })}
              </div>
            </div>
            <div>
              <span className="block text-[11px] text-[#F23645] mb-1">SELL Allowed Quadrants</span>
              <div className="grid grid-cols-2 gap-1.5">
                {QUADRANTS.map((q) => {
                  const active = draft.sectorRotation.sellAllowedQuadrants.includes(q);
                  return (
                    <button
                      key={`sell-${q}`}
                      type="button"
                      onClick={() => toggleQuadrant('sell', q)}
                      aria-pressed={active}
                      className={`py-1 px-2 text-[11px] font-mono rounded border transition-colors ${
                        active
                          ? 'bg-[#F23645]/20 border-[#F23645] text-[#FCA5A5]'
                          : 'bg-[#0B111A] border-[#1E293B] text-[#64748B]'
                      }`}
                    >
                      {q}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </div>

        {/* 6. Stop-Loss & Target Conditions */}
        <div className="bg-[#111827] border border-[#1E293B] rounded-lg p-4 space-y-3">
          <h3 className="text-sm font-semibold text-white">6. Stop-Loss &amp; Target Conditions</h3>
          <div className="grid grid-cols-2 gap-2 text-xs">
            <div>
              <label className="block text-[11px] text-[#94A3B8] mb-1">SL Method</label>
              <select
                value={draft.slTarget.slMethod}
                onChange={(e) =>
                  setDraft((p) => ({
                    ...p,
                    slTarget: { ...p.slTarget, slMethod: e.target.value as SlMethod },
                  }))
                }
                className="w-full h-8 px-2 bg-[#0B111A] border border-[#1E293B] rounded text-white"
              >
                <option value="STRUCTURAL_OB_ATR">1H OB + ATR Floor</option>
                <option value="ATR_MULTIPLE">Pure ATR Multiple</option>
                <option value="SWING_LOW_HIGH">14D Swing Low/High</option>
                <option value="FIXED_PCT">Fixed % Stop-Loss</option>
              </select>
            </div>
            <div>
              <label className="block text-[11px] text-[#94A3B8] mb-1">
                {draft.slTarget.slMethod === 'FIXED_PCT' ? 'Fixed SL (%)' : 'ATR Stop Mult'}
              </label>
              <input
                type="number"
                step="0.1"
                value={
                  draft.slTarget.slMethod === 'FIXED_PCT'
                    ? draft.slTarget.fixedSlPct
                    : draft.slTarget.atrStopMult
                }
                onChange={(e) => {
                  const val = Number(e.target.value) || 2.0;
                  setDraft((p) => ({
                    ...p,
                    slTarget:
                      p.slTarget.slMethod === 'FIXED_PCT'
                        ? { ...p.slTarget, fixedSlPct: val }
                        : { ...p.slTarget, atrStopMult: val },
                  }));
                }}
                className="w-full h-8 px-2 bg-[#0B111A] border border-[#1E293B] rounded text-white font-mono"
              />
            </div>
            <div>
              <label className="block text-[11px] text-[#94A3B8] mb-1">Target Method</label>
              <select
                value={draft.slTarget.targetMethod}
                onChange={(e) =>
                  setDraft((p) => ({
                    ...p,
                    slTarget: { ...p.slTarget, targetMethod: e.target.value as TargetMethod },
                  }))
                }
                className="w-full h-8 px-2 bg-[#0B111A] border border-[#1E293B] rounded text-white"
              >
                <option value="STRUCTURAL_PIVOT_RR">Pivot / Swing + R:R</option>
                <option value="RR_MULTIPLE">Fixed R:R Multiple</option>
                <option value="FIXED_PCT">Fixed % Target</option>
              </select>
            </div>
            <div>
              <label className="block text-[11px] text-[#94A3B8] mb-1">
                {draft.slTarget.targetMethod === 'FIXED_PCT' ? 'Target (%)' : 'Reward:Risk (R)'}
              </label>
              <input
                type="number"
                step="0.1"
                value={
                  draft.slTarget.targetMethod === 'FIXED_PCT'
                    ? draft.slTarget.fixedTargetPct
                    : draft.slTarget.rewardRiskRatio
                }
                onChange={(e) => {
                  const val = Number(e.target.value) || 2.0;
                  setDraft((p) => ({
                    ...p,
                    slTarget:
                      p.slTarget.targetMethod === 'FIXED_PCT'
                        ? { ...p.slTarget, fixedTargetPct: val }
                        : { ...p.slTarget, rewardRiskRatio: val },
                  }));
                }}
                className="w-full h-8 px-2 bg-[#0B111A] border border-[#1E293B] rounded text-white font-mono"
              />
            </div>
          </div>

          <div className="flex items-center justify-between gap-2 text-xs">
            <label className="flex items-center gap-2 text-[#CBD5E1] cursor-pointer">
              <input
                type="checkbox"
                checked={draft.slTarget.partialBookAtT1}
                onChange={(e) =>
                  setDraft((p) => ({
                    ...p,
                    slTarget: { ...p.slTarget, partialBookAtT1: e.target.checked },
                  }))
                }
              />
              <span>50% T1 + BE Lock</span>
            </label>
            <div className="flex items-center gap-1.5">
              <span className="text-[11px] text-[#94A3B8]">Max Bars</span>
              <input
                type="number"
                min="3"
                max="30"
                value={draft.slTarget.maxHoldingBars}
                onChange={(e) =>
                  setDraft((p) => ({
                    ...p,
                    slTarget: { ...p.slTarget, maxHoldingBars: Number(e.target.value) || 16 },
                  }))
                }
                className="w-14 h-7 px-1.5 bg-[#0B111A] border border-[#1E293B] rounded text-white font-mono text-center"
              />
            </div>
          </div>
        </div>
      </section>

      {/* Trading AI 1.0 Additional Modules (Independent Enable/Disable Controls) */}
      <section
        aria-label="Trading AI 1.0 Additional Modules Configuration"
        className="grid grid-cols-1 xl:grid-cols-2 gap-4"
      >
        {/* Module A: RSI(6) Divergence Indicator + Inverse RSI Safety Net */}
        <div className="bg-[#111827] border border-[#1E293B] rounded-lg p-5 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3 pb-3 border-b border-[#1E293B]">
            <div>
              <h3 className="text-sm font-semibold text-white">
                7. Inverse RSI Divergence Safety Net (Daily &amp; Weekly)
              </h3>
              <p className="text-xs text-[#94A3B8] mt-0.5">
                Non-repainting Regular RSI divergence applied independently to Daily &amp; Weekly charts. Overrides entry score on confirmed opposite divergence.
              </p>
            </div>
            <label className="flex items-center gap-2 text-xs font-medium cursor-pointer shrink-0">
              <input
                type="checkbox"
                checked={activeModules.rsiSafetyNet.enabled}
                onChange={(e) =>
                  updateModules((m) => ({
                    ...m,
                    rsiSafetyNet: { ...m.rsiSafetyNet, enabled: e.target.checked },
                  }))
                }
              />
              <span className={activeModules.rsiSafetyNet.enabled ? 'text-[#22C55E]' : 'text-[#94A3B8]'}>
                {activeModules.rsiSafetyNet.enabled ? 'Enabled' : 'Disabled'}
              </span>
            </label>
          </div>

          <div className="grid grid-cols-3 sm:grid-cols-5 gap-2.5 text-xs">
            <div>
              <label className="block text-[11px] text-[#94A3B8] mb-1">RSI Period</label>
              <input
                type="number"
                min={2}
                max={28}
                value={activeModules.rsiDivergence.period}
                onChange={(e) =>
                  updateModules((m) => ({
                    ...m,
                    rsiDivergence: { ...m.rsiDivergence, period: Number(e.target.value) || 6 },
                  }))
                }
                className="w-full h-8 px-2 bg-[#0B111A] border border-[#1E293B] rounded text-white font-mono tabular-nums"
              />
            </div>
            <div>
              <label className="block text-[11px] text-[#94A3B8] mb-1">Lookback</label>
              <input
                type="number"
                min={2}
                max={12}
                value={activeModules.rsiDivergence.lookback}
                onChange={(e) =>
                  updateModules((m) => ({
                    ...m,
                    rsiDivergence: { ...m.rsiDivergence, lookback: Number(e.target.value) || 5 },
                  }))
                }
                className="w-full h-8 px-2 bg-[#0B111A] border border-[#1E293B] rounded text-white font-mono tabular-nums"
              />
            </div>
            <div>
              <label className="block text-[11px] text-[#94A3B8] mb-1">Min Length</label>
              <input
                type="number"
                min={2}
                max={20}
                value={activeModules.rsiDivergence.minLength}
                onChange={(e) =>
                  updateModules((m) => ({
                    ...m,
                    rsiDivergence: { ...m.rsiDivergence, minLength: Number(e.target.value) || 5 },
                  }))
                }
                className="w-full h-8 px-2 bg-[#0B111A] border border-[#1E293B] rounded text-white font-mono tabular-nums"
              />
            </div>
            <div>
              <label className="block text-[11px] text-[#94A3B8] mb-1">URef (Bear)</label>
              <input
                type="number"
                min={50}
                max={85}
                value={activeModules.rsiDivergence.uRef}
                onChange={(e) =>
                  updateModules((m) => ({
                    ...m,
                    rsiDivergence: { ...m.rsiDivergence, uRef: Number(e.target.value) || 60 },
                  }))
                }
                className="w-full h-8 px-2 bg-[#0B111A] border border-[#1E293B] rounded text-white font-mono tabular-nums"
              />
            </div>
            <div>
              <label className="block text-[11px] text-[#94A3B8] mb-1">LRef (Bull)</label>
              <input
                type="number"
                min={15}
                max={50}
                value={activeModules.rsiDivergence.lRef}
                onChange={(e) =>
                  updateModules((m) => ({
                    ...m,
                    rsiDivergence: { ...m.rsiDivergence, lRef: Number(e.target.value) || 40 },
                  }))
                }
                className="w-full h-8 px-2 bg-[#0B111A] border border-[#1E293B] rounded text-white font-mono tabular-nums"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs text-[#CBD5E1]">
            <label className="flex items-center gap-2 p-2 bg-[#0B111A] border border-[#1E293B] rounded cursor-pointer">
              <input
                type="checkbox"
                checked={activeModules.rsiSafetyNet.dailyExitEnabled}
                onChange={(e) =>
                  updateModules((m) => ({
                    ...m,
                    rsiSafetyNet: { ...m.rsiSafetyNet, dailyExitEnabled: e.target.checked },
                  }))
                }
              />
              <span>Daily (1D) Exit</span>
            </label>
            <label className="flex items-center gap-2 p-2 bg-[#0B111A] border border-[#1E293B] rounded cursor-pointer">
              <input
                type="checkbox"
                checked={activeModules.rsiSafetyNet.weeklyExitEnabled}
                onChange={(e) =>
                  updateModules((m) => ({
                    ...m,
                    rsiSafetyNet: { ...m.rsiSafetyNet, weeklyExitEnabled: e.target.checked },
                  }))
                }
              />
              <span>Weekly (1W) Priority Exit</span>
            </label>
            <label className="flex items-center gap-2 p-2 bg-[#0B111A] border border-[#1E293B] rounded cursor-pointer">
              <input
                type="checkbox"
                checked={activeModules.rsiDivergence.channelFill}
                onChange={(e) =>
                  updateModules((m) => ({
                    ...m,
                    rsiDivergence: { ...m.rsiDivergence, channelFill: e.target.checked },
                  }))
                }
              />
              <span>Channel Fill (40–60)</span>
            </label>
          </div>

          <div className="text-[11px] text-[#94A3B8] font-mono flex flex-wrap items-center justify-between gap-2 pt-1">
            <span>
              Exit Logic: Daily OR Weekly confirmed opposite divergence · Source: Close · Type: Regular
            </span>
            <span className="text-[#F59E0B]">Auto-Execution: Disabled (Recommendations Only)</span>
          </div>
        </div>

        {/* Module B: Options Strike Selection (50% Expected Move Offset) + Contract Validation */}
        <div className="bg-[#111827] border border-[#1E293B] rounded-lg p-5 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3 pb-3 border-b border-[#1E293B]">
            <div>
              <h3 className="text-sm font-semibold text-white">
                8. Options Strike Selection &amp; Liquidity Validation
              </h3>
              <p className="text-xs text-[#94A3B8] mt-0.5">
                Computes CE/PE strike from configurable Expected Move offset (default 50%) and validates volume, OI, spread, IV, Delta &amp; Theta before selection.
              </p>
            </div>
            <label className="flex items-center gap-2 text-xs font-medium cursor-pointer shrink-0">
              <input
                type="checkbox"
                checked={activeModules.optionsStrike.enabled}
                onChange={(e) =>
                  updateModules((m) => ({
                    ...m,
                    optionsStrike: { ...m.optionsStrike, enabled: e.target.checked },
                  }))
                }
              />
              <span className={activeModules.optionsStrike.enabled ? 'text-[#22C55E]' : 'text-[#94A3B8]'}>
                {activeModules.optionsStrike.enabled ? 'Enabled' : 'Disabled'}
              </span>
            </label>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
            <div>
              <label htmlFor="tai-strike-offset" className="block text-[11px] text-[#94A3B8] mb-1">
                Strike Offset (%)
              </label>
              <input
                id="tai-strike-offset"
                type="number"
                min={10}
                max={90}
                step={5}
                value={activeModules.optionsStrike.strikeOffsetPct}
                onChange={(e) =>
                  updateModules((m) => ({
                    ...m,
                    optionsStrike: {
                      ...m.optionsStrike,
                      strikeOffsetPct: Number(e.target.value) || 50,
                    },
                  }))
                }
                className="w-full h-8 px-2 bg-[#0B111A] border border-[#1E293B] rounded text-white font-mono tabular-nums"
              />
            </div>
            <div>
              <label className="block text-[11px] text-[#94A3B8] mb-1">Min Volume</label>
              <input
                type="number"
                min={100}
                step={250}
                value={activeModules.optionsStrike.minVolume}
                onChange={(e) =>
                  updateModules((m) => ({
                    ...m,
                    optionsStrike: {
                      ...m.optionsStrike,
                      minVolume: Number(e.target.value) || 1500,
                    },
                  }))
                }
                className="w-full h-8 px-2 bg-[#0B111A] border border-[#1E293B] rounded text-white font-mono tabular-nums"
              />
            </div>
            <div>
              <label className="block text-[11px] text-[#94A3B8] mb-1">Min Open Int</label>
              <input
                type="number"
                min={500}
                step={1000}
                value={activeModules.optionsStrike.minOpenInterest}
                onChange={(e) =>
                  updateModules((m) => ({
                    ...m,
                    optionsStrike: {
                      ...m.optionsStrike,
                      minOpenInterest: Number(e.target.value) || 8000,
                    },
                  }))
                }
                className="w-full h-8 px-2 bg-[#0B111A] border border-[#1E293B] rounded text-white font-mono tabular-nums"
              />
            </div>
            <div>
              <label className="block text-[11px] text-[#94A3B8] mb-1">Max Spread (%)</label>
              <input
                type="number"
                min={0.5}
                max={10}
                step={0.25}
                value={activeModules.optionsStrike.maxBidAskSpreadPct}
                onChange={(e) =>
                  updateModules((m) => ({
                    ...m,
                    optionsStrike: {
                      ...m.optionsStrike,
                      maxBidAskSpreadPct: Number(e.target.value) || 2.5,
                    },
                  }))
                }
                className="w-full h-8 px-2 bg-[#0B111A] border border-[#1E293B] rounded text-white font-mono tabular-nums"
              />
            </div>
          </div>

          <div className="p-3 bg-[#0B111A] border border-[#1E293B] rounded text-[11px] font-mono text-[#CBD5E1] space-y-1">
            <div>
              CE Strike = Spot + |Target − Spot| × {activeModules.optionsStrike.strikeOffsetPct}% (nearest listed strike)
            </div>
            <div>
              PE Strike = Spot − |Target − Spot| × {activeModules.optionsStrike.strikeOffsetPct}% (nearest listed strike)
            </div>
          </div>

          <label className="flex items-center gap-2 text-xs text-[#CBD5E1] cursor-pointer">
            <input
              type="checkbox"
              checked={activeModules.optionsStrike.validateLiquidity}
              onChange={(e) =>
                updateModules((m) => ({
                  ...m,
                  optionsStrike: { ...m.optionsStrike, validateLiquidity: e.target.checked },
                }))
              }
            />
            <span>Auto-shift illiquid calculated strikes to nearest liquid alternative with explanation</span>
          </label>
        </div>
      </section>

      {/* Saved Strategy Presets Library */}
      <section
        aria-label="Saved Strategy Presets"
        className="bg-[#111827] border border-[#1E293B] rounded-lg p-5 space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-white">
              Saved Strategy Presets ({savedStrategies.length})
            </h3>
            <p className="text-xs text-[#94A3B8]">
              Select any saved rule set below to load it in the editor, activate it in Signals &amp; Chart, or run it in Single-Stock &amp; Full Portfolio Backtest.
            </p>
          </div>
          {activeStrategyId && (
            <button
              type="button"
              onClick={() => onActivateForSignals(null)}
              className="h-8 px-3 text-xs font-medium text-[#CBD5E1] bg-[#0B111A] border border-[#1E293B] hover:border-[#334155] rounded-md"
            >
              Reset Signals to Default 5-Pillar
            </button>
          )}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
          {savedStrategies.map((strat) => {
            const isActive = activeStrategyId === strat.id;
            const isEditing = draft.id === strat.id;
            const mods = strat.tradingAiModules ?? DEFAULT_TRADING_AI_MODULES;
            return (
              <div
                key={strat.id}
                className={`p-4 rounded-lg border flex flex-col justify-between gap-3 ${
                  isActive
                    ? 'bg-[#1D4ED8]/15 border-[#38BDF8]'
                    : isEditing
                      ? 'bg-[#0B111A] border-[#334155]'
                      : 'bg-[#0B111A] border-[#1E293B]'
                }`}
              >
                <div className="space-y-1.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="font-semibold text-sm text-white leading-snug">{strat.name}</div>
                    <span className="text-[10px] font-mono text-[#38BDF8] shrink-0">
                      {strat.createdBy === 'GEMINI_TAUGHT'
                        ? 'GEMINI'
                        : strat.createdBy === 'SYSTEM'
                          ? 'PRESET'
                          : 'CUSTOM'}
                    </span>
                  </div>
                  <p className="text-[11px] text-[#94A3B8] leading-snug">{strat.description}</p>
                  <div className="text-[11px] font-mono text-[#CBD5E1] pt-1">
                    Dot: {strat.volumeDot.mode} · Div: {strat.rsiDivergence.mode} · OB: {strat.orderBlock.mode}
                  </div>
                  <div className="text-[11px] font-mono text-[#94A3B8]">
                    SL: {strat.slTarget.slMethod === 'FIXED_PCT' ? `${strat.slTarget.fixedSlPct}%` : `${strat.slTarget.atrStopMult}x ATR`} · Target:{' '}
                    {strat.slTarget.targetMethod === 'FIXED_PCT'
                      ? `${strat.slTarget.fixedTargetPct}%`
                      : `${strat.slTarget.rewardRiskRatio}R`}
                  </div>
                  <div className="text-[11px] font-mono text-[#38BDF8]">
                    Safety Net: {mods.rsiSafetyNet.enabled ? `ON (RSI${mods.rsiDivergence.period} 1D/1W)` : 'OFF'} · Strike:{' '}
                    {mods.optionsStrike.enabled ? `${mods.optionsStrike.strikeOffsetPct}% Offset` : 'ATM Default'}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-[#1E293B]">
                  <button
                    type="button"
                    onClick={() => {
                      setDraft(strat);
                      setTeachInput(strat.teachingPrompt ?? '');
                      setCoachReply(
                        strat.coachSummary ? { summary: strat.coachSummary, checklist: [] } : null
                      );
                    }}
                    className="px-2.5 py-1 text-[11px] font-medium text-[#E2E8F0] bg-[#111827] border border-[#1E293B] hover:border-[#334155] rounded"
                  >
                    Edit
                  </button>
                  <button
                    type="button"
                    onClick={() => onActivateForSignals(strat.id)}
                    className={`px-2.5 py-1 text-[11px] font-medium rounded ${
                      isActive
                        ? 'bg-[#089981] text-white'
                        : 'bg-[#2563EB] hover:bg-[#1D4ED8] text-white'
                    }`}
                  >
                    {isActive ? 'Active in Signals' : 'Use in Signals'}
                  </button>
                  <button
                    type="button"
                    onClick={() => onRunInBacktest(strat.id)}
                    className="px-2.5 py-1 text-[11px] font-medium text-[#38BDF8] bg-[#111827] border border-[#1E293B] hover:border-[#38BDF8]/50 rounded"
                  >
                    Backtest
                  </button>
                  {savedStrategies.length > 1 && (
                    <button
                      type="button"
                      aria-label={`Delete strategy ${strat.name}`}
                      onClick={() => onDeleteStrategy(strat.id)}
                      className="ml-auto p-1 text-[#94A3B8] hover:text-[#F23645] rounded"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
};
