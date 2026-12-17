import { apiFetch, apiUrl } from '../engine/api';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlphaScannerConfig,
  AlphaScannerUniverseInput,
  DEFAULT_ALPHA_SCANNER_CONFIG,
} from '../engine/alphaScanner';
import { runSwingBacktest } from '../engine/backtest';
import { CustomStrategyRuleSet } from '../engine/customStrategy';
import { LiveQuoteTick } from '../engine/liveStream';
import { NseFullUniversePayload, NseUniverseSecurity } from '../engine/nseFullUniverse';
import { computeStrikeStep, getInstrumentMeta } from '../engine/nseUniverse';
import {
  BacktestConfig,
  OhlcBar,
  OptionExecutionMode,
  TimeframeKey,
  TradeMode,
  TradeSignal,
} from '../engine/types';
import { AlphaBacktestPanel } from './alphaScanner/AlphaBacktestPanel';
import { BacktestTradeChart } from './BacktestTradeChart';
import { NseSymbolPicker } from './NseSymbolPicker';
import { PortfolioBacktestPanel } from './PortfolioBacktestPanel';

export type BacktestLabMode = 'SINGLE_STOCK' | 'PORTFOLIO' | 'ALPHA_VALIDATOR';

interface BacktestLabViewProps {
  signals: TradeSignal[];
  initialSymbol: string;
  initialLabMode?: BacktestLabMode;
  tradeMode: TradeMode;
  onChangeTradeMode: (mode: TradeMode) => void;
  fallbackInstruments: Record<string, OhlcBar[]>;
  fallbackSectors: Record<string, OhlcBar[]>;
  alphaUniverse?: AlphaScannerUniverseInput;
  activeAlphaConfig?: AlphaScannerConfig;
  savedStrategies?: CustomStrategyRuleSet[];
  selectedStrategyId?: string | null;
  onSelectStrategyId?: (id: string | null) => void;
  fullUniverse?: NseFullUniversePayload | null;
  loadedSymbols?: Set<string>;
  liveQuotes?: Record<string, LiveQuoteTick>;
  loadingSymbol?: string | null;
  onLoadNseSecurity?: (sec: NseUniverseSecurity) => Promise<void> | void;
  brokerSyncVersion?: number;
  onLogBacktest: (symbol: string, returnPct: number, trades: number, sharpe: number) => void;
}

const INTERVAL_MAP: Record<TimeframeKey, string> = {
  '1W': '1wk',
  '1D': '1d',
  '1H': '60m',
  '30M': '30m',
  '15M': '15m',
  '5M': '5m',
  '1M': '1m',
};

export const BacktestLabView: React.FC<BacktestLabViewProps> = ({
  signals,
  initialSymbol,
  initialLabMode = 'SINGLE_STOCK',
  tradeMode,
  onChangeTradeMode,
  fallbackInstruments,
  fallbackSectors,
  alphaUniverse,
  activeAlphaConfig = DEFAULT_ALPHA_SCANNER_CONFIG,
  savedStrategies = [],
  selectedStrategyId = null,
  onSelectStrategyId,
  fullUniverse = null,
  loadedSymbols,
  liveQuotes,
  loadingSymbol = null,
  onLoadNseSecurity,
  brokerSyncVersion = 0,
  onLogBacktest,
}) => {
  const [labMode, setLabMode] = useState<BacktestLabMode>(initialLabMode);
  const [symbol, setSymbol] = useState(initialSymbol);
  const [timeframe, setTimeframe] = useState<TimeframeKey>('1D');
  const [tfCandles, setTfCandles] = useState<OhlcBar[] | null>(null);
  const [hourlyCandles, setHourlyCandles] = useState<OhlcBar[] | null>(null);
  const [loadingTf, setLoadingTf] = useState(false);
  const [selectedTradeId, setSelectedTradeId] = useState<string | null>(null);

  const [strategyMode, setStrategyMode] = useState<
    'ROYSTON_GREEN_DOT' | 'CONFLUENCE_4_PILLAR' | 'CUSTOM_STRATEGY'
  >(selectedStrategyId ? 'CUSTOM_STRATEGY' : 'ROYSTON_GREEN_DOT');

  const activeCustomStrategy = useMemo(
    () => savedStrategies.find((s) => s.id === selectedStrategyId) ?? null,
    [savedStrategies, selectedStrategyId]
  );

  // Sync labMode when navigated from Strategy Builder / Alpha Scanner
  useEffect(() => {
    setLabMode(initialLabMode);
  }, [initialLabMode]);

  const [optionExecutionMode, setOptionExecutionMode] = useState<OptionExecutionMode>('BUY');
  const [initialCapital, setInitialCapital] = useState(1_000_000);
  const [riskPerTradePct, setRiskPerTradePct] = useState(1.5);
  const [slippageBps, setSlippageBps] = useState(8);
  const [brokeragePerOrder, setBrokeragePerOrder] = useState(20);
  const [atrStopMultiplier, setAtrStopMultiplier] = useState(
    activeCustomStrategy?.slTarget.atrStopMult ?? 2.2
  );
  const [rewardRiskTarget, setRewardRiskTarget] = useState(
    activeCustomStrategy?.slTarget.rewardRiskRatio ?? 1.7
  );
  const [minConfluenceScore, setMinConfluenceScore] = useState(
    activeCustomStrategy?.defaultMinScore ?? (activeCustomStrategy?.alphaConfig ? 60 : 50)
  );
  const [maxHoldingBars, setMaxHoldingBars] = useState(
    activeCustomStrategy?.slTarget.maxHoldingBars ?? 18
  );
  const [runCounter, setRunCounter] = useState(0);

  // Sync strategy mode and auto-populate Min Score, Max Hold, ATR Stop Mult & Target R:R when user picks a strategy
  const lastSyncedStrategyIdRef = useRef<string | null>(selectedStrategyId);
  useEffect(() => {
    if (selectedStrategyId && activeCustomStrategy) {
      setStrategyMode('CUSTOM_STRATEGY');
      if (lastSyncedStrategyIdRef.current !== selectedStrategyId) {
        lastSyncedStrategyIdRef.current = selectedStrategyId;
        setMinConfluenceScore(
          activeCustomStrategy.defaultMinScore ?? (activeCustomStrategy.alphaConfig ? 60 : 55)
        );
        setMaxHoldingBars(activeCustomStrategy.slTarget.maxHoldingBars ?? 18);
        setAtrStopMultiplier(activeCustomStrategy.slTarget.atrStopMult ?? 2.0);
        setRewardRiskTarget(activeCustomStrategy.slTarget.rewardRiskRatio ?? 2.0);
      }
    } else if (!selectedStrategyId) {
      if (lastSyncedStrategyIdRef.current !== null) {
        lastSyncedStrategyIdRef.current = null;
        setMinConfluenceScore(50);
        setMaxHoldingBars(18);
        setAtrStopMultiplier(2.2);
        setRewardRiskTarget(1.7);
      }
      setStrategyMode((prev) => (prev === 'CUSTOM_STRATEGY' ? 'ROYSTON_GREEN_DOT' : prev));
    }
  }, [selectedStrategyId, activeCustomStrategy]);

  const strategyDefaults = useMemo(() => {
    if (activeCustomStrategy) {
      return {
        minScore: activeCustomStrategy.defaultMinScore ?? (activeCustomStrategy.alphaConfig ? 60 : 55),
        maxHold: activeCustomStrategy.slTarget.maxHoldingBars ?? 18,
        atrMult: activeCustomStrategy.slTarget.atrStopMult ?? 2.0,
        rr: activeCustomStrategy.slTarget.rewardRiskRatio ?? 2.0,
      };
    }
    return { minScore: 50, maxHold: 18, atrMult: 2.2, rr: 1.7 };
  }, [activeCustomStrategy]);

  const hasParamOverrides =
    minConfluenceScore !== strategyDefaults.minScore ||
    maxHoldingBars !== strategyDefaults.maxHold ||
    Math.abs(atrStopMultiplier - strategyDefaults.atrMult) > 0.01 ||
    Math.abs(rewardRiskTarget - strategyDefaults.rr) > 0.01;

  const resetStrategyParams = () => {
    setMinConfluenceScore(strategyDefaults.minScore);
    setMaxHoldingBars(strategyDefaults.maxHold);
    setAtrStopMultiplier(strategyDefaults.atrMult);
    setRewardRiskTarget(strategyDefaults.rr);
  };

  // Resolve the AlphaScannerConfig to run in Alpha Condition Validator (prefers selected Alpha preset)
  const resolvedAlphaConfig = useMemo<AlphaScannerConfig>(() => {
    if (activeCustomStrategy?.alphaConfig) return activeCustomStrategy.alphaConfig;
    return activeAlphaConfig;
  }, [activeCustomStrategy, activeAlphaConfig]);

  const effectiveAlphaUniverse = useMemo<AlphaScannerUniverseInput>(
    () =>
      alphaUniverse ?? {
        instruments: fallbackInstruments,
        sectorBenchmarks: fallbackSectors,
        dataFeedMode: 'CACHED_FALLBACK',
      },
    [alphaUniverse, fallbackInstruments, fallbackSectors]
  );

  const activeSignal = useMemo(
    () => signals.find((s) => s.symbol === symbol) ?? signals[0],
    [signals, symbol]
  );

  // Sync symbol if initialSymbol changes when navigating from another tab
  useEffect(() => {
    if (initialSymbol) {
      setSymbol(initialSymbol);
    }
  }, [initialSymbol]);

  // Always fetch Hourly (1H) candles for the selected symbol so 1H Order Block levels anchor SL & Targets
  useEffect(() => {
    if (!activeSignal) return;
    const controller = new AbortController();
    let active = true;
    setHourlyCandles(null);

    const refreshParam = brokerSyncVersion > 0 ? '&refresh=1' : '';
    apiFetch(apiUrl(`/api/market/candles?symbol=${encodeURIComponent(activeSignal.symbol)}&interval=60m${refreshParam}`),
      { signal: controller.signal }
    )
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error('1H fetch failed'))))
      .then((data: { candles?: OhlcBar[] }) => {
        if (active && Array.isArray(data.candles) && data.candles.length >= 25) {
          setHourlyCandles(data.candles);
        }
      })
      .catch(() => {
        if (active) setHourlyCandles(null);
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [activeSignal?.symbol, brokerSyncVersion]);

  // Fetch timeframe candles when switching away from 1D
  useEffect(() => {
    setSelectedTradeId(null);
    if (!activeSignal) return;
    if (timeframe === '1D') {
      setTfCandles(null);
      setLoadingTf(false);
      return;
    }
    if (timeframe === '1H' && hourlyCandles && hourlyCandles.length >= 25) {
      setTfCandles(hourlyCandles);
      setLoadingTf(false);
      return;
    }

    const controller = new AbortController();
    let active = true;
    setLoadingTf(true);

    const refreshParam = brokerSyncVersion > 0 ? '&refresh=1' : '';
    apiFetch(apiUrl(`/api/market/candles?symbol=${encodeURIComponent(activeSignal.symbol)}&interval=${INTERVAL_MAP[timeframe]}${refreshParam}`),
      { signal: controller.signal }
    )
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error('Candle fetch failed'))))
      .then((data: { candles?: OhlcBar[] }) => {
        if (active && Array.isArray(data.candles) && data.candles.length >= 25) {
          setTfCandles(data.candles);
        }
      })
      .catch(() => {
        if (active) setTfCandles(null);
      })
      .finally(() => {
        if (active) setLoadingTf(false);
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [activeSignal?.symbol, timeframe, hourlyCandles, brokerSyncVersion]);

  const activeCandles = useMemo(() => {
    if (timeframe !== '1D' && tfCandles && tfCandles.length >= 25) {
      return tfCandles;
    }
    return activeSignal?.candles ?? [];
  }, [timeframe, tfCandles, activeSignal]);

  const instrumentMeta = useMemo(
    () => (activeSignal?.symbol ? getInstrumentMeta(activeSignal.symbol) : undefined),
    [activeSignal?.symbol]
  );

  const result = useMemo(() => {
    void runCounter;
    if (!activeSignal || activeCandles.length < 30) return null;
    const useCustom = strategyMode === 'CUSTOM_STRATEGY' && activeCustomStrategy !== null;
    const cfg: BacktestConfig = {
      symbol: activeSignal.symbol,
      strategyMode: useCustom ? 'CUSTOM_STRATEGY' : strategyMode,
      customStrategy: useCustom ? activeCustomStrategy : null,
      tradeMode,
      optionExecutionMode,
      lotSize: activeSignal.lotSize,
      strikeStep: instrumentMeta?.strikeStep ?? computeStrikeStep(activeSignal.ltp),
      initialCapital: Math.max(50_000, initialCapital),
      riskPerTradePct: Math.max(0.25, Math.min(5, riskPerTradePct)),
      slippageBps: Math.max(0, Math.min(50, slippageBps)),
      brokeragePerOrder: Math.max(0, brokeragePerOrder),
      sttAndChargesBps: 5,
      atrStopMultiplier: Math.max(0.8, Math.min(4, atrStopMultiplier)),
      rewardRiskTarget: Math.max(1.2, Math.min(5, rewardRiskTarget)),
      minConfluenceScore: Math.max(25, Math.min(95, minConfluenceScore)),
      maxHoldingBars: Math.max(3, Math.min(45, maxHoldingBars)),
    };
    return runSwingBacktest(
      activeCandles,
      cfg,
      activeSignal.sectorQuadrant,
      activeSignal.candles,
      hourlyCandles ?? undefined
    );
  }, [
    activeSignal,
    activeCandles,
    hourlyCandles,
    instrumentMeta,
    strategyMode,
    activeCustomStrategy,
    tradeMode,
    optionExecutionMode,
    timeframe,
    initialCapital,
    riskPerTradePct,
    slippageBps,
    brokeragePerOrder,
    atrStopMultiplier,
    rewardRiskTarget,
    minConfluenceScore,
    maxHoldingBars,
    runCounter,
  ]);

  const optionModeLabel =
    optionExecutionMode === 'BUY'
      ? 'Option Buying'
      : optionExecutionMode === 'SELL'
        ? 'Option Selling'
        : 'Option Buy + Sell';

  const handleRunClick = () => {
    setRunCounter((c) => c + 1);
    if (result && activeSignal) {
      onLogBacktest(
        `${activeSignal.symbol} (${timeframe} · ${tradeMode === 'OPTION' ? optionModeLabel : 'STOCK'})`,
        result.totalReturnPct,
        result.totalTrades,
        result.sharpeRatio
      );
    }
  };

  if (!result || !activeSignal) {
    return (
      <div className="bg-[#111827] border border-[#1E293B] rounded-lg p-8 text-center text-sm text-[#94A3B8]">
        Loading historical NSE candles for backtesting...
      </div>
    );
  }

  // Equity & Drawdown SVG geometry
  const chartW = 920;
  const eqH = 220;
  const ddTop = 248;
  const ddH = 82;
  const totalH = 352;
  const padL = 62;
  const padR = 20;
  const plotW = chartW - padL - padR;

  const curve = result.equityCurve;
  const allVals = curve.flatMap((p) => [p.equity, p.benchmarkEquity]);
  const minEq = Math.min(...allVals, result.config.initialCapital * 0.95);
  const maxEq = Math.max(...allVals, result.config.initialCapital * 1.05);
  const maxDd = Math.min(-2, ...curve.map((p) => p.drawdownPct));

  const xPos = (i: number) =>
    padL + (curve.length > 1 ? (i / (curve.length - 1)) * plotW : 0);
  const yEq = (v: number) =>
    eqH - 16 - ((v - minEq) / Math.max(1, maxEq - minEq)) * (eqH - 32);
  const yDd = (d: number) =>
    ddTop + (Math.abs(d) / Math.max(1, Math.abs(maxDd))) * (ddH - 10);

  const strategyLine = curve.map((p, i) => `${xPos(i).toFixed(1)},${yEq(p.equity).toFixed(1)}`).join(' ');
  const benchLine = curve
    .map((p, i) => `${xPos(i).toFixed(1)},${yEq(p.benchmarkEquity).toFixed(1)}`)
    .join(' ');
  const ddArea =
    curve.length > 0
      ? `${xPos(0).toFixed(1)},${ddTop} ` +
        curve.map((p, i) => `${xPos(i).toFixed(1)},${yDd(p.drawdownPct).toFixed(1)}`).join(' ') +
        ` ${xPos(curve.length - 1).toFixed(1)},${ddTop}`
      : '';

  return (
    <div className="space-y-5">
      {/* Unified Backtest Lab Workspace Header: Mode Switch + Shared Strategy Selector */}
      <div className="bg-[#111827] border border-[#1E293B] rounded-lg px-4 py-3 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div
            role="tablist"
            aria-label="Backtest Lab sections"
            className="flex flex-wrap items-center gap-1 p-1 bg-[#0B111A] border border-[#1E293B] rounded-md"
          >
            <button
              type="button"
              role="tab"
              aria-selected={labMode === 'SINGLE_STOCK'}
              onClick={() => setLabMode('SINGLE_STOCK')}
              className={`px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                labMode === 'SINGLE_STOCK'
                  ? 'bg-[#2563EB] text-white'
                  : 'text-[#94A3B8] hover:text-white'
              }`}
            >
              Single Stock Chart
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={labMode === 'PORTFOLIO'}
              onClick={() => setLabMode('PORTFOLIO')}
              className={`px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                labMode === 'PORTFOLIO'
                  ? 'bg-[#089981] text-white'
                  : 'text-[#94A3B8] hover:text-white'
              }`}
            >
              Multi-Year Portfolio
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={labMode === 'ALPHA_VALIDATOR'}
              onClick={() => setLabMode('ALPHA_VALIDATOR')}
              className={`px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                labMode === 'ALPHA_VALIDATOR'
                  ? 'bg-[#7C3AED] text-white'
                  : 'text-[#94A3B8] hover:text-white'
              }`}
            >
              Alpha Condition Validator
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <label htmlFor="bt-unified-strategy" className="text-[11px] font-medium text-[#94A3B8] whitespace-nowrap">
              Active Strategy
            </label>
            <select
              id="bt-unified-strategy"
              value={selectedStrategyId ?? ''}
              onChange={(e) => {
                const val = e.target.value;
                if (!val) {
                  onSelectStrategyId?.(null);
                  setStrategyMode('ROYSTON_GREEN_DOT');
                } else {
                  onSelectStrategyId?.(val);
                  setStrategyMode('CUSTOM_STRATEGY');
                }
              }}
              className={`h-8 px-2.5 text-xs rounded-md border focus:outline-none max-w-[280px] ${
                activeCustomStrategy
                  ? 'bg-[#1D4ED8]/20 border-[#38BDF8] text-[#38BDF8] font-medium'
                  : 'bg-[#0B111A] border-[#1E293B] text-[#CBD5E1]'
              }`}
            >
              <option value="">Built-In Default (Royston / 5-Pillar)</option>
              {savedStrategies.some(
                (st) => st.sourceType === 'ALPHA_SCANNER' || st.name.startsWith('Alpha Scanner:')
              ) && (
                <optgroup label="Alpha Scanner Presets">
                  {savedStrategies
                    .filter((st) => st.sourceType === 'ALPHA_SCANNER' || st.name.startsWith('Alpha Scanner:'))
                    .map((st) => (
                      <option key={st.id} value={st.id}>
                        {st.name}
                      </option>
                    ))}
                </optgroup>
              )}
              {savedStrategies.some(
                (st) => st.sourceType !== 'ALPHA_SCANNER' && !st.name.startsWith('Alpha Scanner:')
              ) && (
                <optgroup label="Strategy Studio Rules">
                  {savedStrategies
                    .filter((st) => st.sourceType !== 'ALPHA_SCANNER' && !st.name.startsWith('Alpha Scanner:'))
                    .map((st) => (
                      <option key={st.id} value={st.id}>
                        Studio: {st.name}
                      </option>
                    ))}
                </optgroup>
              )}
            </select>

            {hasParamOverrides && (
              <button
                type="button"
                onClick={resetStrategyParams}
                className="h-8 px-2.5 text-[11px] font-medium text-[#F59E0B] border border-[#F59E0B]/40 bg-[#F59E0B]/10 hover:bg-[#F59E0B]/20 rounded-md transition-colors whitespace-nowrap shrink-0"
              >
                Reset Strategy Defaults
              </button>
            )}
          </div>
        </div>

        {/* Active Strategy Quick Tuning Strip: visible across ALL 3 Backtest Lab modes */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-2.5 border-t border-[#1E293B] text-xs">
          <div className="flex flex-wrap items-center gap-2 text-[#94A3B8]">
            <span className="text-white font-medium">
              {labMode === 'ALPHA_VALIDATOR'
                ? activeCustomStrategy?.alphaConfig
                  ? activeCustomStrategy.name
                  : `Validating Active Alpha Preset: ${resolvedAlphaConfig.name}`
                : activeCustomStrategy
                  ? activeCustomStrategy.name
                  : strategyMode === 'CONFLUENCE_4_PILLAR'
                    ? '4-Pillar Confluence'
                    : 'Royston Green Dot / 5-Pillar'}
            </span>
            <span>·</span>
            <span className="font-mono tabular-nums text-[#CBD5E1]">
              Min Score {minConfluenceScore} · Max Hold {maxHoldingBars} bars · SL {atrStopMultiplier.toFixed(1)}x ATR · Target {rewardRiskTarget.toFixed(1)}R
            </span>
          </div>
          <span className="text-[11px] text-[#64748B]">
            Min Score &amp; Max Hold apply live across Single Stock, Multi-Year Portfolio &amp; Alpha Validator
          </span>
        </div>
      </div>

      {labMode === 'ALPHA_VALIDATOR' ? (
        <AlphaBacktestPanel
          universe={effectiveAlphaUniverse}
          scannerConfig={resolvedAlphaConfig}
          sharedMinScore={minConfluenceScore}
          onChangeSharedMinScore={setMinConfluenceScore}
          sharedMaxHoldingBars={maxHoldingBars}
          onChangeSharedMaxHoldingBars={setMaxHoldingBars}
          sharedCapital={initialCapital}
          onChangeSharedCapital={setInitialCapital}
          onLogBacktest={onLogBacktest}
        />
      ) : labMode === 'PORTFOLIO' ? (
        <PortfolioBacktestPanel
          tradeMode={tradeMode}
          onChangeTradeMode={onChangeTradeMode}
          optionExecutionMode={optionExecutionMode}
          onChangeOptionExecutionMode={setOptionExecutionMode}
          fallbackInstruments={fallbackInstruments}
          fallbackSectors={fallbackSectors}
          savedStrategies={savedStrategies}
          selectedStrategyId={selectedStrategyId}
          onSelectStrategyId={onSelectStrategyId}
          sharedMinScore={minConfluenceScore}
          onChangeSharedMinScore={setMinConfluenceScore}
          sharedMaxHoldingBars={maxHoldingBars}
          onChangeSharedMaxHoldingBars={setMaxHoldingBars}
          sharedAtrStopMult={atrStopMultiplier}
          onChangeSharedAtrStopMult={setAtrStopMultiplier}
          sharedRewardRisk={rewardRiskTarget}
          onChangeSharedRewardRisk={setRewardRiskTarget}
          sharedCapital={initialCapital}
          onChangeSharedCapital={setInitialCapital}
          fullUniverse={fullUniverse}
          loadedSymbols={loadedSymbols}
          liveQuotes={liveQuotes}
          loadingSymbol={loadingSymbol}
          onLoadNseSecurity={onLoadNseSecurity}
          brokerSyncVersion={brokerSyncVersion}
          onLogBacktest={onLogBacktest}
        />
      ) : (
        <>
      {/* Parameters Control Strip */}
      <section
        aria-label="Backtest Configuration"
        className="bg-[#111827] border border-[#1E293B] rounded-lg p-5"
      >
        <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-[#1E293B]">
          <div>
            <h2 className="text-base font-semibold text-white">
              Walk-Forward Swing Strategy Backtester
            </h2>
            <p className="text-xs text-[#94A3B8] mt-0.5">
              {activeCustomStrategy
                ? `Running ${activeCustomStrategy.name} · Live Min Score (${minConfluenceScore}), Max Hold (${maxHoldingBars} bars), ${atrStopMultiplier.toFixed(1)}x ATR SL & ${rewardRiskTarget.toFixed(1)}R Target`
                : 'EMA100 Uptrend Pullbacks + 1D 5-Pillar Confluence · 2-Layer Daily Close Structural SL (2.2x ATR + Hard Cap) · 50% T1 Breakeven Lock + RSI(2)>80 Momentum Target'}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {/* Global Stock vs Option (Auto-Strike) Switch */}
            <div
              role="group"
              aria-label="Backtest execution mode"
              className="flex items-center gap-1 p-1 bg-[#0B111A] border border-[#1E293B] rounded-md"
            >
              <button
                type="button"
                onClick={() => onChangeTradeMode('STOCK')}
                className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                  tradeMode === 'STOCK'
                    ? 'bg-[#2563EB] text-white'
                    : 'text-[#94A3B8] hover:text-white'
                }`}
              >
                Stock
              </button>
              <button
                type="button"
                onClick={() => onChangeTradeMode('OPTION')}
                className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                  tradeMode === 'OPTION'
                    ? 'bg-[#089981] text-white'
                    : 'text-[#94A3B8] hover:text-white'
                }`}
              >
                Option
              </button>
            </div>

            {/* Option Buying / Option Selling / Both Switch */}
            <div
              role="group"
              aria-label="Option strategy mode"
              className="flex items-center gap-1 p-1 bg-[#0B111A] border border-[#1E293B] rounded-md"
            >
              {(
                [
                  { key: 'BUY', label: 'Option Buying' },
                  { key: 'SELL', label: 'Option Selling' },
                  { key: 'BOTH', label: 'Both' },
                ] as const
              ).map((opt) => {
                const active = tradeMode === 'OPTION' && optionExecutionMode === opt.key;
                return (
                  <button
                    key={opt.key}
                    type="button"
                    aria-pressed={active}
                    onClick={() => {
                      if (tradeMode !== 'OPTION') onChangeTradeMode('OPTION');
                      setOptionExecutionMode(opt.key);
                    }}
                    className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                      active
                        ? opt.key === 'SELL'
                          ? 'bg-[#D97706] text-white'
                          : opt.key === 'BOTH'
                            ? 'bg-[#0284C7] text-white'
                            : 'bg-[#089981] text-white'
                        : 'text-[#94A3B8] hover:text-white'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>

            {/* Built-In Strategy Mode Switch (hidden when an Alpha or Custom Strategy is active) */}
            {!activeCustomStrategy && (
              <div className="flex items-center gap-1 p-1 bg-[#0B111A] border border-[#1E293B] rounded-md">
                <button
                  type="button"
                  onClick={() => {
                    onSelectStrategyId?.(null);
                    setStrategyMode('ROYSTON_GREEN_DOT');
                  }}
                  className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                    strategyMode === 'ROYSTON_GREEN_DOT'
                      ? 'bg-[#089981] text-white'
                      : 'text-[#94A3B8] hover:text-white'
                  }`}
                >
                  Royston Green Dot
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onSelectStrategyId?.(null);
                    setStrategyMode('CONFLUENCE_4_PILLAR');
                  }}
                  className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                    strategyMode === 'CONFLUENCE_4_PILLAR'
                      ? 'bg-[#2563EB] text-white'
                      : 'text-[#94A3B8] hover:text-white'
                  }`}
                >
                  4-Pillar Confluence
                </button>
              </div>
            )}

            <button
              type="button"
              onClick={handleRunClick}
              className="px-4 py-2 text-xs font-medium bg-[#2563EB] hover:bg-[#1D4ED8] text-white rounded-md transition-colors whitespace-nowrap shrink-0"
            >
              Run Backtest &amp; Log
            </button>
          </div>
        </div>

        {strategyMode === 'CUSTOM_STRATEGY' && activeCustomStrategy && (
          <div className="mt-3 px-3 py-2 bg-[#0B111A] border border-[#38BDF8]/40 rounded-md flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="text-[#38BDF8] font-medium">
              {activeCustomStrategy.alphaConfig ? 'Alpha Weighted Engine:' : 'Saved Strategy:'}{' '}
              {activeCustomStrategy.name}
            </span>
            <span className="font-mono text-[11px] text-[#94A3B8]">
              Min Score {minConfluenceScore} · Max Hold {maxHoldingBars} bars · Dot: {activeCustomStrategy.volumeDot.mode} · Div: {activeCustomStrategy.rsiDivergence.mode} · OB: {activeCustomStrategy.orderBlock.mode} · SL: {atrStopMultiplier.toFixed(1)}x ATR · Target: {rewardRiskTarget.toFixed(1)}R
            </span>
          </div>
        )}

        <div className="mt-4 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-9 gap-3 text-xs">
          <div className="col-span-2 sm:col-span-2 lg:col-span-2">
            <label htmlFor="bt-symbol" className="block text-[#94A3B8] mb-1">
              Instrument ({fullUniverse ? `${fullUniverse.totalCount.toLocaleString('en-IN')} NSE` : `${signals.length} Active`})
            </label>
            {fullUniverse && loadedSymbols && onLoadNseSecurity ? (
              <NseSymbolPicker
                universe={fullUniverse}
                loadedSymbols={loadedSymbols}
                liveQuotes={liveQuotes}
                value={activeSignal.symbol}
                loadingSymbol={loadingSymbol}
                mode="select"
                ariaLabel="Select any NSE security to backtest"
                onSelectSecurity={(sec) => {
                  setSymbol(sec.symbol);
                  if (!loadedSymbols.has(sec.symbol)) {
                    void onLoadNseSecurity(sec);
                  }
                }}
              />
            ) : (
              <select
                id="bt-symbol"
                value={activeSignal.symbol}
                onChange={(e) => setSymbol(e.target.value)}
                className="w-full h-9 px-2.5 bg-[#0B111A] border border-[#1E293B] rounded-md text-white focus:outline-none focus:border-[#3B82F6]"
              >
                {signals.map((s) => (
                  <option key={s.symbol} value={s.symbol}>
                    {s.symbol}
                  </option>
                ))}
              </select>
            )}
          </div>

          <div>
            <label htmlFor="bt-capital" className="block text-[#94A3B8] mb-1">
              Capital (₹)
            </label>
            <input
              id="bt-capital"
              type="number"
              min={100000}
              step={100000}
              value={initialCapital}
              onChange={(e) => setInitialCapital(Number(e.target.value) || 500000)}
              className="w-full h-9 px-2.5 bg-[#0B111A] border border-[#1E293B] rounded-md text-white font-mono tabular-nums focus:outline-none focus:border-[#3B82F6]"
            />
          </div>

          <div>
            <label htmlFor="bt-risk" className="block text-[#94A3B8] mb-1">
              Risk / Trade (%)
            </label>
            <input
              id="bt-risk"
              type="number"
              min={0.25}
              max={5}
              step={0.25}
              value={riskPerTradePct}
              onChange={(e) => setRiskPerTradePct(Number(e.target.value) || 1)}
              className="w-full h-9 px-2.5 bg-[#0B111A] border border-[#1E293B] rounded-md text-white font-mono tabular-nums focus:outline-none focus:border-[#3B82F6]"
            />
          </div>

          <div>
            <label htmlFor="bt-score" className="block text-[#94A3B8] mb-1">
              Min Score
            </label>
            <input
              id="bt-score"
              type="number"
              min={25}
              max={95}
              step={1}
              value={minConfluenceScore}
              onChange={(e) =>
                setMinConfluenceScore(Math.max(25, Math.min(95, Number(e.target.value) || 55)))
              }
              className="w-full h-9 px-2.5 bg-[#0B111A] border border-[#1E293B] rounded-md text-white font-mono tabular-nums focus:outline-none focus:border-[#3B82F6]"
            />
          </div>

          <div>
            <label htmlFor="bt-maxhold" className="block text-[#94A3B8] mb-1">
              Max Hold (Bars)
            </label>
            <input
              id="bt-maxhold"
              type="number"
              min={3}
              max={45}
              step={1}
              value={maxHoldingBars}
              onChange={(e) =>
                setMaxHoldingBars(Math.max(3, Math.min(45, Number(e.target.value) || 18)))
              }
              className="w-full h-9 px-2.5 bg-[#0B111A] border border-[#1E293B] rounded-md text-white font-mono tabular-nums focus:outline-none focus:border-[#3B82F6]"
            />
          </div>

          <div>
            <label htmlFor="bt-atr" className="block text-[#94A3B8] mb-1">
              ATR Stop Mult
            </label>
            <input
              id="bt-atr"
              type="number"
              min={0.8}
              max={4}
              step={0.1}
              value={atrStopMultiplier}
              onChange={(e) => setAtrStopMultiplier(Number(e.target.value) || 1.5)}
              className="w-full h-9 px-2.5 bg-[#0B111A] border border-[#1E293B] rounded-md text-white font-mono tabular-nums focus:outline-none focus:border-[#3B82F6]"
            />
          </div>

          <div>
            <label htmlFor="bt-rr" className="block text-[#94A3B8] mb-1">
              Target R:R
            </label>
            <input
              id="bt-rr"
              type="number"
              min={1.2}
              max={5}
              step={0.1}
              value={rewardRiskTarget}
              onChange={(e) => setRewardRiskTarget(Number(e.target.value) || 2)}
              className="w-full h-9 px-2.5 bg-[#0B111A] border border-[#1E293B] rounded-md text-white font-mono tabular-nums focus:outline-none focus:border-[#3B82F6]"
            />
          </div>

          <div>
            <label htmlFor="bt-slippage" className="block text-[#94A3B8] mb-1">
              Slippage (bps)
            </label>
            <input
              id="bt-slippage"
              type="number"
              min={0}
              max={50}
              step={1}
              value={slippageBps}
              onChange={(e) => setSlippageBps(Number(e.target.value) || 0)}
              className="w-full h-9 px-2.5 bg-[#0B111A] border border-[#1E293B] rounded-md text-white font-mono tabular-nums focus:outline-none focus:border-[#3B82F6]"
            />
          </div>

          <div>
            <label htmlFor="bt-brokerage" className="block text-[#94A3B8] mb-1">
              Brokerage (₹/leg)
            </label>
            <input
              id="bt-brokerage"
              type="number"
              min={0}
              max={200}
              step={5}
              value={brokeragePerOrder}
              onChange={(e) => setBrokeragePerOrder(Number(e.target.value) || 0)}
              className="w-full h-9 px-2.5 bg-[#0B111A] border border-[#1E293B] rounded-md text-white font-mono tabular-nums focus:outline-none focus:border-[#3B82F6]"
            />
          </div>
        </div>
      </section>

      {/* Performance Summary Strip */}
      <section
        aria-label="Backtest Performance Metrics"
        className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-4"
      >
        <div className="bg-[#111827] border border-[#1E293B] rounded-lg p-4">
          <p className="text-xs text-[#94A3B8]">Net Strategy Return</p>
          <p
            className={`text-xl font-bold font-mono tabular-nums mt-1 ${
              result.totalReturnPct >= 0 ? 'text-[#22C55E]' : 'text-[#EF4444]'
            }`}
          >
            {result.totalReturnPct >= 0 ? '+' : ''}
            {result.totalReturnPct.toFixed(2)}%
          </p>
          <p className="text-[11px] text-[#94A3B8] font-mono tabular-nums mt-1">
            Buy &amp; Hold {result.benchmarkReturnPct >= 0 ? '+' : ''}
            {result.benchmarkReturnPct.toFixed(2)}%
          </p>
        </div>

        <div className="bg-[#111827] border border-[#1E293B] rounded-lg p-4">
          <p className="text-xs text-[#94A3B8]">Sharpe / Sortino</p>
          <p className="text-xl font-bold font-mono tabular-nums text-white mt-1">
            {result.sharpeRatio.toFixed(2)}
          </p>
          <p className="text-[11px] text-[#94A3B8] font-mono tabular-nums mt-1">
            Sortino {result.sortinoRatio.toFixed(2)}
          </p>
        </div>

        <div className="bg-[#111827] border border-[#1E293B] rounded-lg p-4">
          <p className="text-xs text-[#94A3B8]">Max Drawdown</p>
          <p className="text-xl font-bold font-mono tabular-nums text-[#EF4444] mt-1">
            -{result.maxDrawdownPct.toFixed(2)}%
          </p>
          <p className="text-[11px] text-[#94A3B8] font-mono tabular-nums mt-1">
            CAGR {result.cagrPct >= 0 ? '+' : ''}
            {result.cagrPct.toFixed(1)}%
          </p>
        </div>

        <div className="bg-[#111827] border border-[#1E293B] rounded-lg p-4">
          <p className="text-xs text-[#94A3B8]">Win Rate</p>
          <p className="text-xl font-bold font-mono tabular-nums text-white mt-1">
            {result.winRatePct.toFixed(1)}%
          </p>
          <p className="text-[11px] text-[#94A3B8] font-mono tabular-nums mt-1">
            {result.totalTrades} closed trades
          </p>
        </div>

        <div className="bg-[#111827] border border-[#1E293B] rounded-lg p-4">
          <p className="text-xs text-[#94A3B8]">Profit Factor</p>
          <p className="text-xl font-bold font-mono tabular-nums text-white mt-1">
            {result.profitFactor.toFixed(2)}
          </p>
          <p className="text-[11px] text-[#94A3B8] font-mono tabular-nums mt-1">
            Avg R {result.avgRMultiple >= 0 ? '+' : ''}
            {result.avgRMultiple.toFixed(2)}R
          </p>
        </div>

        <div className="bg-[#111827] border border-[#1E293B] rounded-lg p-4">
          <p className="text-xs text-[#94A3B8]">Expectancy / Trade</p>
          <p
            className={`text-xl font-bold font-mono tabular-nums mt-1 ${
              result.expectancyInr >= 0 ? 'text-[#22C55E]' : 'text-[#EF4444]'
            }`}
          >
            ₹{Math.round(result.expectancyInr).toLocaleString('en-IN')}
          </p>
          <p className="text-[11px] text-[#94A3B8] font-mono tabular-nums mt-1">
            Costs ₹{result.totalCostsInr.toLocaleString('en-IN')}
          </p>
        </div>
      </section>

      {/* Interactive Backtest Trade Execution Chart (Candlesticks + All Indicators + Exact Entry/Exit/SL/Target) */}
      <BacktestTradeChart
        symbol={activeSignal.symbol}
        candles={activeCandles}
        trades={result.trades}
        selectedTradeId={selectedTradeId}
        onSelectTrade={setSelectedTradeId}
        timeframe={timeframe}
        onTimeframeChange={setTimeframe}
        loadingTimeframe={loadingTf}
        tradeMode={tradeMode}
        optionExecutionMode={optionExecutionMode}
        sectorQuadrant={activeSignal.sectorQuadrant}
      />

      {/* Equity Curve & Drawdown Underwater Chart */}
      <section
        aria-label="Equity Curve and Drawdown Performance Chart"
        className="bg-[#111827] border border-[#1E293B] rounded-lg p-5"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-[#1E293B]">
          <div>
            <h3 className="text-sm font-semibold text-white">
              {activeSignal.symbol} Equity Curve &amp; Underwater Drawdown ({timeframe} ·{' '}
              {tradeMode === 'OPTION' ? optionModeLabel : 'Cash Stock'})
            </h3>
            <p className="text-xs text-[#94A3B8] mt-0.5">
              Strategy net of NSE charges (blue) vs Buy &amp; Hold benchmark (muted gray)
            </p>
          </div>
          <div className="flex items-center gap-4 text-xs font-mono">
            <span className="text-[#38BDF8]">— Strategy Equity</span>
            <span className="text-[#64748B]">— Buy &amp; Hold</span>
            <span className="text-[#EF4444]">■ Drawdown %</span>
          </div>
        </div>

        <div className="mt-4 overflow-x-auto">
          <svg viewBox={`0 0 ${chartW} ${totalH}`} className="w-full h-auto min-w-[640px]">
            {[0, 0.25, 0.5, 0.75, 1].map((f, idx) => {
              const val = minEq + (maxEq - minEq) * f;
              const y = yEq(val);
              return (
                <g key={idx}>
                  <line x1={padL} y1={y} x2={chartW - padR} y2={y} stroke="#1E293B" />
                  <text
                    x={padL - 8}
                    y={y + 3.5}
                    textAnchor="end"
                    fill="#94A3B8"
                    fontSize="10"
                    fontFamily="IBM Plex Mono, monospace"
                  >
                    ₹{(val / 100000).toFixed(1)}L
                  </text>
                </g>
              );
            })}

            <polyline fill="none" stroke="#64748B" strokeWidth="1.4" strokeDasharray="4 3" points={benchLine} />
            <polyline fill="none" stroke="#38BDF8" strokeWidth="2.2" points={strategyLine} />

            <line x1={padL} y1={ddTop} x2={chartW - padR} y2={ddTop} stroke="#334155" />
            <text
              x={padL - 8}
              y={ddTop + 4}
              textAnchor="end"
              fill="#94A3B8"
              fontSize="9.5"
              fontFamily="IBM Plex Mono, monospace"
            >
              0%
            </text>
            <text
              x={padL - 8}
              y={ddTop + ddH - 6}
              textAnchor="end"
              fill="#EF4444"
              fontSize="9.5"
              fontFamily="IBM Plex Mono, monospace"
            >
              {maxDd.toFixed(1)}%
            </text>
            {ddArea && <polygon points={ddArea} fill="rgba(239, 68, 68, 0.28)" />}

            {curve.length > 0 &&
              [0, Math.floor(curve.length / 2), curve.length - 1].map((idx, tPos, arr) => (
                <text
                  key={idx}
                  x={xPos(idx)}
                  y={totalH - 4}
                  textAnchor={tPos === 0 ? 'start' : tPos === arr.length - 1 ? 'end' : 'middle'}
                  fill="#64748B"
                  fontSize="10"
                  fontFamily="IBM Plex Mono, monospace"
                >
                  {curve[idx].date}
                </text>
              ))}
          </svg>
        </div>
      </section>

      {/* Trade-by-Trade Ledger (Clickable to Inspect on Chart) */}
      <section
        aria-label="Simulated Backtest Trade Ledger"
        className="bg-[#111827] border border-[#1E293B] rounded-lg"
      >
        <div className="p-4 border-b border-[#1E293B] flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-white">
              Simulated Trade Ledger ({result.trades.length} Trades)
            </h3>
            <p className="text-xs text-[#94A3B8] mt-0.5">
              Click any trade row to highlight its exact entry, exit, target, and stop-loss box on the chart above
            </p>
          </div>
          {tradeMode === 'OPTION' && (
            <span className="text-xs font-mono text-[#38BDF8]">
              {optionModeLabel} · Strike Step ₹{instrumentMeta?.strikeStep ?? 50} · Lot {activeSignal.lotSize}
            </span>
          )}
        </div>
        {result.trades.length === 0 ? (
          <div className="p-8 text-center text-xs text-[#94A3B8]">
            No historical trades met the minimum confluence score ({minConfluenceScore}) on {timeframe}. Lower the confluence threshold or switch strategy mode to inspect more setups.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-[#1E293B] text-[11px] text-[#94A3B8] bg-[#0F172A]/60">
                  <th className="py-2.5 px-4">ID</th>
                  <th className="py-2.5 px-3">Entry / Exit Time</th>
                  <th className="py-2.5 px-3">Side</th>
                  {tradeMode === 'OPTION' && <th className="py-2.5 px-3">Auto Option Contract</th>}
                  <th className="py-2.5 px-3 text-right">Entry → Exit ₹</th>
                  <th className="py-2.5 px-3 text-right">SL / Target ₹</th>
                  <th className="py-2.5 px-3 text-right">{tradeMode === 'OPTION' ? 'Lots (Qty)' : 'Qty'}</th>
                  <th className="py-2.5 px-3 text-right">Net PnL ₹</th>
                  <th className="py-2.5 px-3 text-right">R-Mult</th>
                  <th className="py-2.5 px-4">Exit &amp; Factors</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1E293B]/70 font-mono tabular-nums">
                {result.trades
                  .slice()
                  .reverse()
                  .map((t) => {
                    const isSelected = selectedTradeId === t.id;
                    return (
                      <tr
                        key={t.id}
                        onClick={() => setSelectedTradeId(t.id)}
                        className={`cursor-pointer transition-colors ${
                          isSelected ? 'bg-[#1D4ED8]/20' : 'hover:bg-[#1E293B]/45'
                        }`}
                      >
                        <td className="py-2.5 px-4 text-[#CBD5E1] font-semibold">{t.id}</td>
                        <td className="py-2.5 px-3 text-[#CBD5E1] whitespace-nowrap">
                          {t.entryDate} → {t.exitDate}
                        </td>
                        <td
                          className={`py-2.5 px-3 font-sans font-semibold ${
                            t.direction === 'LONG' ? 'text-[#22C55E]' : 'text-[#EF4444]'
                          }`}
                        >
                          {t.direction}
                        </td>
                        {tradeMode === 'OPTION' && (
                          <td className="py-2.5 px-3 whitespace-nowrap">
                            <div
                              className={`font-semibold ${
                                t.optionAction === 'SELL' ? 'text-[#F59E0B]' : 'text-[#38BDF8]'
                              }`}
                            >
                              {t.optionContract ?? '-'}
                            </div>
                            {t.optionEntryPremium !== undefined &&
                              t.optionExitPremium !== undefined && (
                                <div className="text-[11px] text-[#94A3B8]">
                                  {t.optionAction === 'SELL' ? 'Sold' : 'Bought'} ₹
                                  {t.optionEntryPremium.toFixed(1)} → ₹
                                  {t.optionExitPremium.toFixed(1)}
                                </div>
                              )}
                          </td>
                        )}
                        <td className="py-2.5 px-3 text-right text-white whitespace-nowrap">
                          {t.entryPrice.toFixed(1)} → {t.exitPrice.toFixed(1)}
                        </td>
                        <td className="py-2.5 px-3 text-right whitespace-nowrap">
                          <div>
                            <span className="text-[#F23645]">{t.stopLoss.toFixed(1)}</span>
                            <span className="text-[#64748B] mx-1">/</span>
                            <span className="text-[#089981]">{t.target.toFixed(1)}</span>
                          </div>
                          {(t.stopLossSource || t.targetSource) && (
                            <div className="text-[10px] font-sans text-[#64748B] truncate max-w-[160px]" title={`${t.stopLossSource ?? ''} / ${t.targetSource ?? ''}`}>
                              {t.stopLossSource?.split(' (')[0] ?? ''} · {t.targetSource?.split(' (')[0] ?? ''}
                            </div>
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-right text-[#CBD5E1] whitespace-nowrap">
                          {t.tradeMode === 'OPTION' && t.lots
                            ? `${t.lots}L (${t.quantity})`
                            : t.quantity}
                        </td>
                        <td
                          className={`py-2.5 px-3 text-right font-semibold whitespace-nowrap ${
                            t.netPnl >= 0 ? 'text-[#22C55E]' : 'text-[#EF4444]'
                          }`}
                        >
                          {t.netPnl >= 0 ? '+' : ''}
                          {t.netPnl.toLocaleString('en-IN', { maximumFractionDigits: 0 })}
                        </td>
                        <td
                          className={`py-2.5 px-3 text-right whitespace-nowrap ${
                            t.rMultiple >= 0 ? 'text-[#22C55E]' : 'text-[#EF4444]'
                          }`}
                        >
                          {t.rMultiple >= 0 ? '+' : ''}
                          {t.rMultiple.toFixed(2)}R
                        </td>
                        <td className="py-2.5 px-4 font-sans text-[#94A3B8]">
                          <span
                            className={
                              t.exitReason === 'SIGNAL_FLIP'
                                ? 'text-[#F59E0B] font-semibold'
                                : 'text-[#CBD5E1]'
                            }
                          >
                            {t.exitDetail ?? t.exitReason}
                          </span>{' '}
                          · {t.triggerFactors.join(', ')}
                        </td>
                      </tr>
                    );
                  })}
              </tbody>
            </table>
          </div>
        )}
      </section>
        </>
      )}
    </div>
  );
};
