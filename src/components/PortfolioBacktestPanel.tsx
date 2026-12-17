import { apiFetch, apiUrl } from '../engine/api';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { CustomStrategyRuleSet } from '../engine/customStrategy';
import { LiveQuoteTick } from '../engine/liveStream';
import { NseFullUniversePayload, NseUniverseSecurity } from '../engine/nseFullUniverse';
import {
  DailyPortfolioAction,
  PortfolioBacktestConfig,
  PortfolioTrade,
  runMultiYearPortfolioBacktest,
} from '../engine/portfolioBacktest';
import { MarketDataSource, OhlcBar, OptionExecutionMode, TradeMode, isLiveMarketSource } from '../engine/types';
import { NseSymbolPicker } from './NseSymbolPicker';
import { PortfolioTradeInspectorModal } from './PortfolioTradeInspectorModal';

interface PortfolioBacktestPanelProps {
  tradeMode: TradeMode;
  onChangeTradeMode: (mode: TradeMode) => void;
  optionExecutionMode: OptionExecutionMode;
  onChangeOptionExecutionMode: (mode: OptionExecutionMode) => void;
  fallbackInstruments: Record<string, OhlcBar[]>;
  fallbackSectors: Record<string, OhlcBar[]>;
  savedStrategies?: CustomStrategyRuleSet[];
  selectedStrategyId?: string | null;
  onSelectStrategyId?: (id: string | null) => void;
  sharedMinScore?: number;
  onChangeSharedMinScore?: (v: number) => void;
  sharedMaxHoldingBars?: number;
  onChangeSharedMaxHoldingBars?: (v: number) => void;
  sharedAtrStopMult?: number;
  onChangeSharedAtrStopMult?: (v: number) => void;
  sharedRewardRisk?: number;
  onChangeSharedRewardRisk?: (v: number) => void;
  sharedCapital?: number;
  onChangeSharedCapital?: (v: number) => void;
  fullUniverse?: NseFullUniversePayload | null;
  loadedSymbols?: Set<string>;
  liveQuotes?: Record<string, LiveQuoteTick>;
  loadingSymbol?: string | null;
  onLoadNseSecurity?: (sec: NseUniverseSecurity) => Promise<void> | void;
  brokerSyncVersion?: number;
  onLogBacktest: (label: string, returnPct: number, trades: number, sharpe: number) => void;
}

interface PortfolioHistoryResponse {
  source: MarketDataSource;
  years: number;
  instruments: Record<string, OhlcBar[]>;
  sectorBenchmarks: Record<string, OhlcBar[]>;
}

function formatPortfolioFeedLabel(source?: MarketDataSource): { short: string; full: string } {
  switch (source) {
    case 'NSE_FYERS_LIVE':
      return { short: 'Fyers Live', full: 'Fyers API v3 Live' };
    case 'NSE_UPSTOX_LIVE':
      return { short: 'Upstox Live', full: 'Upstox API Live' };
    case 'NSE_ANGEL_LIVE':
      return { short: 'Angel Live', full: 'Angel One SmartAPI Live' };
    case 'NSE_DHAN_LIVE':
      return { short: 'Dhan Live', full: 'DhanHQ Live' };
    case 'NSE_YAHOO_LIVE':
    case 'NSE_GROWW_LIVE':
      return { short: 'NSE Live', full: 'NSE Live History' };
    default:
      return { short: 'Fallback', full: 'NSE Cached History' };
  }
}

function getDateRangeFromBars(bars: OhlcBar[] | undefined): { min: string; max: string } {
  if (!bars || bars.length < 70) {
    const end = new Date().toISOString().slice(0, 10);
    const start = new Date(Date.now() - 365 * 86_400_000).toISOString().slice(0, 10);
    return { min: start, max: end };
  }
  const min = bars[Math.min(55, bars.length - 1)].time.slice(0, 10);
  const max = bars[bars.length - 1].time.slice(0, 10);
  return { min, max };
}

export const PortfolioBacktestPanel: React.FC<PortfolioBacktestPanelProps> = ({
  tradeMode,
  onChangeTradeMode,
  optionExecutionMode,
  onChangeOptionExecutionMode,
  fallbackInstruments,
  fallbackSectors,
  savedStrategies = [],
  selectedStrategyId = null,
  onSelectStrategyId,
  sharedMinScore,
  onChangeSharedMinScore,
  sharedMaxHoldingBars,
  onChangeSharedMaxHoldingBars,
  sharedAtrStopMult,
  onChangeSharedAtrStopMult,
  sharedRewardRisk,
  onChangeSharedRewardRisk,
  sharedCapital,
  onChangeSharedCapital,
  fullUniverse = null,
  loadedSymbols,
  liveQuotes,
  loadingSymbol = null,
  onLoadNseSecurity,
  brokerSyncVersion = 0,
  onLogBacktest,
}) => {
  const [years, setYears] = useState<1 | 2 | 3 | 5>(3);
  const [historyData, setHistoryData] = useState<PortfolioHistoryResponse | null>(null);
  const [loadingHistory, setLoadingHistory] = useState(false);

  const activeCustomStrategy = useMemo(
    () => savedStrategies.find((s) => s.id === selectedStrategyId) ?? null,
    [savedStrategies, selectedStrategyId]
  );

  const [localBudgetInr, setLocalBudgetInr] = useState(1_000_000);
  const [maxOpenPositions, setMaxOpenPositions] = useState(5);
  const [riskPerTradePct, setRiskPerTradePct] = useState(1.5);
  const [localMinRankScore, setLocalMinRankScore] = useState(44);
  const [localMaxHold, setLocalMaxHold] = useState(18);
  const [localAtrMult, setLocalAtrMult] = useState(2.2);
  const [localRewardRisk, setLocalRewardRisk] = useState(1.7);
  const [requireNiftyAlignment, setRequireNiftyAlignment] = useState(false);
  const [requireSectorAlignment, setRequireSectorAlignment] = useState(false);
  const [ledgerTab, setLedgerTab] = useState<'DAILY' | 'TRADES'>('DAILY');
  const [inspectedTradeId, setInspectedTradeId] = useState<string | null>(null);
  const inspectorAnchorRef = useRef<HTMLDivElement | null>(null);

  const budgetInr = sharedCapital ?? localBudgetInr;
  const setBudgetInr = (v: number) => {
    if (onChangeSharedCapital) onChangeSharedCapital(v);
    else setLocalBudgetInr(v);
  };
  const minRankScore = sharedMinScore ?? localMinRankScore;
  const setMinRankScore = (v: number) => {
    if (onChangeSharedMinScore) onChangeSharedMinScore(v);
    else setLocalMinRankScore(v);
  };
  const maxHoldingBars = sharedMaxHoldingBars ?? localMaxHold;
  const setMaxHoldingBars = (v: number) => {
    if (onChangeSharedMaxHoldingBars) onChangeSharedMaxHoldingBars(v);
    else setLocalMaxHold(v);
  };
  const atrStopMult = sharedAtrStopMult ?? localAtrMult;
  const setAtrStopMult = (v: number) => {
    if (onChangeSharedAtrStopMult) onChangeSharedAtrStopMult(v);
    else setLocalAtrMult(v);
  };
  const rewardRisk = sharedRewardRisk ?? localRewardRisk;
  const setRewardRisk = (v: number) => {
    if (onChangeSharedRewardRisk) onChangeSharedRewardRisk(v);
    else setLocalRewardRisk(v);
  };

  const initialBounds = useMemo(
    () => getDateRangeFromBars(fallbackInstruments['NIFTY']),
    [fallbackInstruments]
  );
  const [startDate, setStartDate] = useState(initialBounds.min);
  const [endDate, setEndDate] = useState(initialBounds.max);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    setLoadingHistory(true);

    const refreshParam = brokerSyncVersion > 0 ? '&refresh=1' : '';
    apiFetch(apiUrl(`/api/market/portfolio-history?years=${years}${refreshParam}`), {
      signal: controller.signal,
    })
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error('Portfolio fetch failed'))))
      .then((data: PortfolioHistoryResponse) => {
        if (!active) return;
        setHistoryData(data);
        const bounds = getDateRangeFromBars(data.instruments['NIFTY']);
        setStartDate(bounds.min);
        setEndDate(bounds.max);
      })
      .catch(() => {
        if (active) setHistoryData(null);
      })
      .finally(() => {
        if (active) setLoadingHistory(false);
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [years, brokerSyncVersion]);

  // Merge multi-year core portfolio history with ALL dynamically loaded NSE stocks in the workspace
  const activeInstruments = useMemo(() => {
    const merged: Record<string, OhlcBar[]> = { ...fallbackInstruments };
    if (historyData?.instruments) {
      for (const [sym, bars] of Object.entries(historyData.instruments)) {
        if (bars && bars.length >= 30) {
          merged[sym] = bars;
        }
      }
    }
    return merged;
  }, [historyData?.instruments, fallbackInstruments]);
  const activeSectors = historyData?.sectorBenchmarks ?? fallbackSectors;

  const result = useMemo(() => {
    const cfg: PortfolioBacktestConfig = {
      budgetInr: Math.max(100_000, budgetInr),
      startDate,
      endDate,
      maxOpenPositions: Math.max(1, Math.min(10, maxOpenPositions)),
      riskPerTradePct: Math.max(0.25, Math.min(5, riskPerTradePct)),
      tradeMode,
      optionExecutionMode,
      requireNiftyAlignment,
      requireSectorAlignment,
      slippageBps: 8,
      brokeragePerOrder: 20,
      maxHoldingBars: Math.max(3, Math.min(45, maxHoldingBars)),
      minRankScore: Math.max(25, Math.min(95, minRankScore)),
      atrStopMultiplier: Math.max(0.8, Math.min(4, atrStopMult)),
      rewardRiskTarget: Math.max(1.2, Math.min(5, rewardRisk)),
      customStrategy: activeCustomStrategy,
    };
    return runMultiYearPortfolioBacktest(activeInstruments, activeSectors, cfg);
  }, [
    activeInstruments,
    activeSectors,
    budgetInr,
    startDate,
    endDate,
    maxOpenPositions,
    riskPerTradePct,
    tradeMode,
    optionExecutionMode,
    requireNiftyAlignment,
    requireSectorAlignment,
    maxHoldingBars,
    minRankScore,
    atrStopMult,
    rewardRisk,
    activeCustomStrategy,
  ]);

  const optionModeLabel =
    optionExecutionMode === 'BUY'
      ? 'Option Buying'
      : optionExecutionMode === 'SELL'
        ? 'Option Selling'
        : 'Option Buy + Sell';

  const allInspectableTrades = useMemo(
    () => [...result.trades, ...(result.openPositionsSnapshot ?? [])],
    [result.trades, result.openPositionsSnapshot]
  );

  const inspectedTrade: PortfolioTrade | null = useMemo(() => {
    if (!inspectedTradeId) return null;
    return allInspectableTrades.find((t) => t.id === inspectedTradeId) ?? null;
  }, [inspectedTradeId, allInspectableTrades]);

  const openInspectorForTradeId = (tradeId: string) => {
    setInspectedTradeId(tradeId);
    requestAnimationFrame(() => {
      inspectorAnchorRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  };

  const openInspectorForDailyAction = (act: DailyPortfolioAction) => {
    if (act.tradeId) {
      openInspectorForTradeId(act.tradeId);
      return;
    }
    const matched = allInspectableTrades.find(
      (t) => t.symbol === act.symbol && (t.entryDate === act.date || t.exitDate === act.date)
    );
    if (matched) openInspectorForTradeId(matched.id);
  };

  const handleLogRun = () => {
    onLogBacktest(
      `Portfolio (${years}Y · ₹${Math.round(budgetInr / 100000)}L · ${
        activeCustomStrategy ? activeCustomStrategy.name : tradeMode === 'OPTION' ? optionModeLabel : 'STOCK'
      })`,
      result.totalReturnPct,
      result.totalTrades,
      result.sharpeRatio
    );
  };

  // Equity & Drawdown SVG geometry
  const chartW = 920;
  const eqH = 220;
  const ddTop = 248;
  const ddH = 78;
  const totalH = 346;
  const padL = 64;
  const padR = 20;
  const plotW = chartW - padL - padR;

  const curve = result.equityCurve;
  const allVals = curve.flatMap((p) => [p.equity, p.benchmarkEquity]);
  const minEq = Math.min(...allVals, budgetInr * 0.92);
  const maxEq = Math.max(...allVals, budgetInr * 1.08);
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
    <div className="space-y-6">
      {/* Portfolio Configuration Panel */}
      <section
        aria-label="Multi-Year Portfolio Backtest Controls"
        className="bg-[#111827] border border-[#1E293B] rounded-lg p-5 space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-[#1E293B]">
          <div className="flex flex-wrap items-center gap-3 flex-1 justify-between">
            <div>
              <h2 className="text-base font-semibold text-white">
                Multi-Year Budget Portfolio Backtester &amp; Factor Attribution
              </h2>
              <p className="text-xs text-[#94A3B8] mt-0.5">
                Allocates your budget daily into top-ranked setups across {result.symbolsTested} active NSE stocks (F&amp;O + any added from {fullUniverse ? fullUniverse.totalCount.toLocaleString('en-IN') : '3,400+'} NSE directory), tracks daily buys/sells, and ranks winning indicators
              </p>
            </div>
            {fullUniverse && loadedSymbols && onLoadNseSecurity && (
              <NseSymbolPicker
                universe={fullUniverse}
                loadedSymbols={loadedSymbols}
                liveQuotes={liveQuotes}
                loadingSymbol={loadingSymbol}
                mode="add"
                ariaLabel="Add any NSE stock into Portfolio Backtest basket"
                placeholder={`+ Add from ${fullUniverse.totalCount.toLocaleString('en-IN')} NSE stocks...`}
                className="w-60"
                onSelectSecurity={(sec) => {
                  void onLoadNseSecurity(sec);
                }}
              />
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {/* History Horizon Selector */}
            <div
              role="group"
              aria-label="Multi-year history horizon"
              className="flex items-center gap-1 p-1 bg-[#0B111A] border border-[#1E293B] rounded-md"
            >
              {([1, 2, 3, 5] as const).map((y) => (
                <button
                  key={y}
                  type="button"
                  onClick={() => setYears(y)}
                  className={`px-2.5 py-1 text-xs font-mono font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                    years === y
                      ? 'bg-[#2563EB] text-white'
                      : 'text-[#94A3B8] hover:text-white'
                  }`}
                >
                  {y}Y
                </button>
              ))}
            </div>

            {/* Stock / Option Switch */}
            <div className="flex items-center gap-1 p-1 bg-[#0B111A] border border-[#1E293B] rounded-md">
              <button
                type="button"
                onClick={() => onChangeTradeMode('STOCK')}
                className={`px-2.5 py-1 text-xs font-medium rounded whitespace-nowrap ${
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
                className={`px-2.5 py-1 text-xs font-medium rounded whitespace-nowrap ${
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
              aria-label="Portfolio option strategy mode"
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
                      onChangeOptionExecutionMode(opt.key);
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

            <button
              type="button"
              onClick={handleLogRun}
              className="px-4 py-2 text-xs font-medium bg-[#2563EB] hover:bg-[#1D4ED8] text-white rounded-md transition-colors whitespace-nowrap shrink-0"
            >
              Log Portfolio Run
            </button>
          </div>
        </div>

        {activeCustomStrategy && (
          <div className="px-3.5 py-2.5 bg-[#0B111A] border border-[#38BDF8]/40 rounded-md flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[#38BDF8] font-semibold">
                Active Portfolio Strategy: {activeCustomStrategy.name}
              </span>
              {activeCustomStrategy.tradingAiModules?.rsiSafetyNet.enabled && (
                <span className="font-mono text-[11px] text-[#F59E0B]">
                  · RSI({activeCustomStrategy.tradingAiModules.rsiDivergence.period}) Safety Net ON (
                  {activeCustomStrategy.tradingAiModules.rsiSafetyNet.dailyExitEnabled ? '1D' : ''}
                  {activeCustomStrategy.tradingAiModules.rsiSafetyNet.dailyExitEnabled &&
                  activeCustomStrategy.tradingAiModules.rsiSafetyNet.weeklyExitEnabled
                    ? ' OR '
                    : ''}
                  {activeCustomStrategy.tradingAiModules.rsiSafetyNet.weeklyExitEnabled ? '1W' : ''})
                </span>
              )}
              {activeCustomStrategy.tradingAiModules?.optionsStrike.enabled && (
                <span className="font-mono text-[11px] text-[#089981]">
                  · {activeCustomStrategy.tradingAiModules.optionsStrike.strikeOffsetPct}% Expected Move Strike Offset
                </span>
              )}
            </div>
            <button
              type="button"
              onClick={() => onSelectStrategyId?.(null)}
              className="text-[11px] text-[#94A3B8] hover:text-white underline"
            >
              Reset to Default
            </button>
          </div>
        )}

        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-3 text-xs">
          <div>
            <label htmlFor="pf-budget" className="block text-[#94A3B8] mb-1">
              Total Budget (₹)
            </label>
            <input
              id="pf-budget"
              type="number"
              min={100000}
              step={100000}
              value={budgetInr}
              onChange={(e) => setBudgetInr(Number(e.target.value) || 500000)}
              className="w-full h-9 px-2.5 bg-[#0B111A] border border-[#1E293B] rounded-md text-white font-mono tabular-nums focus:outline-none focus:border-[#3B82F6]"
            />
          </div>

          <div>
            <label htmlFor="pf-start" className="block text-[#94A3B8] mb-1">
              Start Date
            </label>
            <input
              id="pf-start"
              type="date"
              value={startDate}
              onChange={(e) => setStartDate(e.target.value)}
              className="w-full h-9 px-2 bg-[#0B111A] border border-[#1E293B] rounded-md text-white font-mono text-[11px] focus:outline-none focus:border-[#3B82F6]"
            />
          </div>

          <div>
            <label htmlFor="pf-end" className="block text-[#94A3B8] mb-1">
              End Date
            </label>
            <input
              id="pf-end"
              type="date"
              value={endDate}
              onChange={(e) => setEndDate(e.target.value)}
              className="w-full h-9 px-2 bg-[#0B111A] border border-[#1E293B] rounded-md text-white font-mono text-[11px] focus:outline-none focus:border-[#3B82F6]"
            />
          </div>

          <div>
            <label htmlFor="pf-maxpos" className="block text-[#94A3B8] mb-1">
              Max Positions
            </label>
            <input
              id="pf-maxpos"
              type="number"
              min={1}
              max={10}
              value={maxOpenPositions}
              onChange={(e) => setMaxOpenPositions(Number(e.target.value) || 5)}
              className="w-full h-9 px-2.5 bg-[#0B111A] border border-[#1E293B] rounded-md text-white font-mono tabular-nums focus:outline-none focus:border-[#3B82F6]"
            />
          </div>

          <div>
            <label htmlFor="pf-risk" className="block text-[#94A3B8] mb-1">
              Risk / Trade (%)
            </label>
            <input
              id="pf-risk"
              type="number"
              min={0.25}
              max={5}
              step={0.25}
              value={riskPerTradePct}
              onChange={(e) => setRiskPerTradePct(Number(e.target.value) || 1.5)}
              className="w-full h-9 px-2.5 bg-[#0B111A] border border-[#1E293B] rounded-md text-white font-mono tabular-nums focus:outline-none focus:border-[#3B82F6]"
            />
          </div>

          <div>
            <label htmlFor="pf-minrank" className="block text-[#94A3B8] mb-1">
              Min Score
            </label>
            <input
              id="pf-minrank"
              type="number"
              min={25}
              max={95}
              step={1}
              value={minRankScore}
              onChange={(e) => setMinRankScore(Math.max(25, Math.min(95, Number(e.target.value) || 50)))}
              className="w-full h-9 px-2.5 bg-[#0B111A] border border-[#1E293B] rounded-md text-white font-mono tabular-nums focus:outline-none focus:border-[#3B82F6]"
            />
          </div>

          <div>
            <label htmlFor="pf-maxhold" className="block text-[#94A3B8] mb-1">
              Max Hold (Bars)
            </label>
            <input
              id="pf-maxhold"
              type="number"
              min={3}
              max={45}
              step={1}
              value={maxHoldingBars}
              onChange={(e) => setMaxHoldingBars(Math.max(3, Math.min(45, Number(e.target.value) || 18)))}
              className="w-full h-9 px-2.5 bg-[#0B111A] border border-[#1E293B] rounded-md text-white font-mono tabular-nums focus:outline-none focus:border-[#3B82F6]"
            />
          </div>

          <div>
            <label htmlFor="pf-atr" className="block text-[#94A3B8] mb-1">
              ATR Stop Mult
            </label>
            <input
              id="pf-atr"
              type="number"
              min={0.8}
              max={4}
              step={0.1}
              value={atrStopMult}
              onChange={(e) => setAtrStopMult(Number(e.target.value) || 2.0)}
              className="w-full h-9 px-2.5 bg-[#0B111A] border border-[#1E293B] rounded-md text-white font-mono tabular-nums focus:outline-none focus:border-[#3B82F6]"
            />
          </div>

          <div>
            <label htmlFor="pf-rr" className="block text-[#94A3B8] mb-1">
              Target R:R
            </label>
            <input
              id="pf-rr"
              type="number"
              min={1.2}
              max={5}
              step={0.1}
              value={rewardRisk}
              onChange={(e) => setRewardRisk(Number(e.target.value) || 2.0)}
              className="w-full h-9 px-2.5 bg-[#0B111A] border border-[#1E293B] rounded-md text-white font-mono tabular-nums focus:outline-none focus:border-[#3B82F6]"
            />
          </div>

          <div>
            <span className="block text-[#94A3B8] mb-1">Nifty 50 Filter</span>
            <button
              type="button"
              aria-pressed={requireNiftyAlignment}
              onClick={() => setRequireNiftyAlignment((v) => !v)}
              className={`w-full h-9 px-2.5 rounded-md border text-xs font-medium transition-colors whitespace-nowrap ${
                requireNiftyAlignment
                  ? 'bg-[#089981]/20 border-[#089981] text-[#089981]'
                  : 'bg-[#0B111A] border-[#1E293B] text-[#94A3B8] hover:text-white'
              }`}
            >
              {requireNiftyAlignment ? 'Required (ON)' : 'Compare (OFF)'}
            </button>
          </div>

          <div>
            <span className="block text-[#94A3B8] mb-1">Sector Filter</span>
            <button
              type="button"
              aria-pressed={requireSectorAlignment}
              onClick={() => setRequireSectorAlignment((v) => !v)}
              className={`w-full h-9 px-2.5 rounded-md border text-xs font-medium transition-colors whitespace-nowrap ${
                requireSectorAlignment
                  ? 'bg-[#089981]/20 border-[#089981] text-[#089981]'
                  : 'bg-[#0B111A] border-[#1E293B] text-[#94A3B8] hover:text-white'
              }`}
            >
              {requireSectorAlignment ? 'Required (ON)' : 'Compare (OFF)'}
            </button>
          </div>

          <div className="flex flex-col justify-end">
            <div className="h-9 px-2.5 bg-[#0B111A] border border-[#1E293B] rounded-md flex items-center justify-between text-[11px] font-mono text-[#94A3B8]">
              <span>Data</span>
              <span className="text-[#CBD5E1]">
                {loadingHistory ? 'Loading...' : formatPortfolioFeedLabel(historyData?.source).short}
              </span>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-[#94A3B8]">
          <span>
            Window: {result.startDateUsed} → {result.endDateUsed} ({result.tradingDays} trading days across {result.symbolsTested} NSE stocks)
          </span>
          <span>
            {loadingHistory
              ? `Loading ${years}Y live NSE daily history...`
              : isLiveMarketSource(historyData?.source)
                ? `Live ${years}Y ${formatPortfolioFeedLabel(historyData?.source).full}`
                : `${years}Y NSE History`}
          </span>
        </div>
      </section>

      {/* Portfolio KPI Summary Strip */}
      <section
        aria-label="Portfolio Backtest KPIs"
        className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-4"
      >
        <div className="bg-[#111827] border border-[#1E293B] rounded-lg p-4">
          <p className="text-xs text-[#94A3B8]">Final Portfolio Equity</p>
          <p className="text-xl font-bold font-mono tabular-nums text-white mt-1">
            ₹{(result.finalEquity / 100000).toFixed(2)}L
          </p>
          <p
            className={`text-[11px] font-mono tabular-nums mt-1 ${
              result.totalReturnPct >= 0 ? 'text-[#22C55E]' : 'text-[#EF4444]'
            }`}
          >
            {result.totalReturnPct >= 0 ? '+' : ''}
            {result.totalReturnPct.toFixed(2)}% vs Nifty {result.niftyReturnPct >= 0 ? '+' : ''}
            {result.niftyReturnPct.toFixed(1)}%
          </p>
        </div>

        <div className="bg-[#111827] border border-[#1E293B] rounded-lg p-4">
          <p className="text-xs text-[#94A3B8]">CAGR / Sharpe</p>
          <p
            className={`text-xl font-bold font-mono tabular-nums mt-1 ${
              result.cagrPct >= 0 ? 'text-[#22C55E]' : 'text-[#EF4444]'
            }`}
          >
            {result.cagrPct >= 0 ? '+' : ''}
            {result.cagrPct.toFixed(1)}%
          </p>
          <p className="text-[11px] text-[#94A3B8] font-mono tabular-nums mt-1">
            Sharpe {result.sharpeRatio.toFixed(2)}
          </p>
        </div>

        <div className="bg-[#111827] border border-[#1E293B] rounded-lg p-4">
          <p className="text-xs text-[#94A3B8]">Max Drawdown</p>
          <p className="text-xl font-bold font-mono tabular-nums text-[#EF4444] mt-1">
            -{result.maxDrawdownPct.toFixed(2)}%
          </p>
          <p className="text-[11px] text-[#94A3B8] font-mono tabular-nums mt-1">
            Costs ₹{Math.round(result.totalCostsInr).toLocaleString('en-IN')}
          </p>
        </div>

        <div className="bg-[#111827] border border-[#1E293B] rounded-lg p-4">
          <p className="text-xs text-[#94A3B8]">Win Rate / PF</p>
          <p className="text-xl font-bold font-mono tabular-nums text-white mt-1">
            {result.winRatePct.toFixed(1)}%
          </p>
          <p className="text-[11px] text-[#94A3B8] font-mono tabular-nums mt-1">
            PF {result.profitFactor.toFixed(2)} · Avg {result.avgRMultiple >= 0 ? '+' : ''}
            {result.avgRMultiple.toFixed(2)}R
          </p>
        </div>

        <div className="bg-[#111827] border border-[#1E293B] rounded-lg p-4">
          <p className="text-xs text-[#94A3B8]">Total Trades</p>
          <p className="text-xl font-bold font-mono tabular-nums text-white mt-1">
            {result.totalTrades}
          </p>
          <p className="text-[11px] text-[#94A3B8] font-mono tabular-nums mt-1">
            {result.dailyActions.length} daily buy/sell logs
          </p>
        </div>

        <div className="bg-[#111827] border border-[#1E293B] rounded-lg p-4">
          <p className="text-xs text-[#94A3B8]">Budget Utilization</p>
          <p className="text-xl font-bold font-mono tabular-nums text-[#38BDF8] mt-1">
            {result.avgCapitalUtilizationPct.toFixed(1)}%
          </p>
          <p className="text-[11px] text-[#94A3B8] font-mono tabular-nums mt-1">
            Max {maxOpenPositions} open slots
          </p>
        </div>
      </section>

      {/* Portfolio Equity Curve vs Nifty 50 */}
      <section
        aria-label="Multi-Year Portfolio Equity Curve"
        className="bg-[#111827] border border-[#1E293B] rounded-lg p-5"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-[#1E293B]">
          <div>
            <h3 className="text-sm font-semibold text-white">
              Multi-Year Portfolio Equity Curve vs Nifty 50 Benchmark
            </h3>
            <p className="text-xs text-[#94A3B8] mt-0.5">
              Compounded budget equity net of slippage, brokerage &amp; STT with daily reverse-signal exits
            </p>
          </div>
          <div className="flex items-center gap-4 text-xs font-mono">
            <span className="text-[#38BDF8]">— Portfolio Equity</span>
            <span className="text-[#64748B]">— Nifty 50 Buy &amp; Hold</span>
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
            <text x={padL - 8} y={ddTop + 4} textAnchor="end" fill="#94A3B8" fontSize="9.5" fontFamily="IBM Plex Mono, monospace">
              0%
            </text>
            <text x={padL - 8} y={ddTop + ddH - 6} textAnchor="end" fill="#EF4444" fontSize="9.5" fontFamily="IBM Plex Mono, monospace">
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

      {/* Why Trades Worked: Empirical Indicator Priority Ranking + Macro Filter Importance */}
      <section
        aria-label="Indicator Attribution and Ranking Analytics"
        className="bg-[#111827] border border-[#1E293B] rounded-lg p-5 space-y-5"
      >
        <div className="pb-3 border-b border-[#1E293B]">
          <h3 className="text-base font-semibold text-white">
            Why Trades Worked: Empirical Indicator Priority Ranking &amp; Trade-Picking Playbook
          </h3>
          <p className="text-xs text-[#94A3B8] mt-0.5">
            Measured directly from all {result.totalTrades} simulated trades to rank which indicators deserve highest priority and how much Sector Rotation &amp; Nifty 50 matter
          </p>
        </div>

        {/* Self-Backtested SL, Target & Stock-Picking Formula Benchmark */}
        <div className="p-4 bg-[#0B111A] border border-[#1E293B] rounded-lg space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-[#1E293B]">
            <div>
              <h4 className="text-xs font-semibold text-white uppercase tracking-wider">
                Self-Backtested SL, Target &amp; Stock-Picking Formula ({result.slTargetBenchmark.stocksTested} Live NSE F&amp;O Stocks)
              </h4>
              <p className="text-[11px] text-[#94A3B8] mt-0.5">
                Zero-lookahead empirical validation net of NSE brokerage, slippage &amp; STT
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-4 text-xs font-mono tabular-nums">
              <div>
                <span className="text-[#94A3B8] mr-1.5">49-Stock Win Rate:</span>
                <span className="text-[#64748B] line-through mr-1">
                  {result.slTargetBenchmark.oldWinRatePct}%
                </span>
                <span className="text-[#22C55E] font-bold">
                  {result.slTargetBenchmark.newWinRatePct}%
                </span>
              </div>
              <div>
                <span className="text-[#94A3B8] mr-1.5">Profit Factor:</span>
                <span className="text-[#64748B] line-through mr-1">
                  {result.slTargetBenchmark.oldProfitFactor.toFixed(2)}
                </span>
                <span className="text-[#38BDF8] font-bold">
                  {result.slTargetBenchmark.newProfitFactor.toFixed(2)}
                </span>
              </div>
              <div className="text-[#CBD5E1]">
                BE Saves {result.slTargetBenchmark.breakevenLockSaves} · Mom Exits{' '}
                {result.slTargetBenchmark.momentumExits}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
            <div className="p-3 bg-[#111827] border border-[#1E293B] rounded">
              <div className="text-[11px] font-semibold text-[#F23645] uppercase tracking-wide">
                Stop-Loss Formula (2-Layer 2.2x ATR)
              </div>
              <p className="text-[#CBD5E1] mt-1 leading-relaxed">
                {result.slTargetBenchmark.stopLossRule}
              </p>
            </div>
            <div className="p-3 bg-[#111827] border border-[#1E293B] rounded">
              <div className="text-[11px] font-semibold text-[#089981] uppercase tracking-wide">
                Target &amp; 2-Stage Exit Formula
              </div>
              <p className="text-[#CBD5E1] mt-1 leading-relaxed">
                {result.slTargetBenchmark.targetRule}
              </p>
            </div>
            <div className="p-3 bg-[#111827] border border-[#1E293B] rounded">
              <div className="text-[11px] font-semibold text-[#38BDF8] uppercase tracking-wide">
                High-Win-Rate Stock Picking
              </div>
              <p className="text-[#CBD5E1] mt-1 leading-relaxed">
                {result.slTargetBenchmark.stockPickingRule}
              </p>
            </div>
          </div>
        </div>

        {/* Indicator Attribution Table */}
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-[#1E293B] text-[11px] text-[#94A3B8] bg-[#0F172A]/60">
                <th className="py-2.5 px-3">Priority Rank</th>
                <th className="py-2.5 px-3">Indicator</th>
                <th className="py-2.5 px-3 text-right">Trades</th>
                <th className="py-2.5 px-3 text-right">Win Rate</th>
                <th className="py-2.5 px-3 text-right">Profit Factor</th>
                <th className="py-2.5 px-3 text-right">Avg R</th>
                <th className="py-2.5 px-3 text-right">Net PnL (₹)</th>
                <th className="py-2.5 px-3 text-right">Rec. Weight</th>
                <th className="py-2.5 px-3">Empirical Verdict</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#1E293B]/70 font-mono tabular-nums">
              {result.indicatorAttribution.map((row) => (
                <tr key={row.indicator} className="hover:bg-[#1E293B]/40">
                  <td className="py-2.5 px-3 font-bold text-[#38BDF8]">#{row.priorityRank}</td>
                  <td className="py-2.5 px-3 font-sans font-semibold text-white">{row.indicator}</td>
                  <td className="py-2.5 px-3 text-right text-[#CBD5E1]">{row.trades}</td>
                  <td className="py-2.5 px-3 text-right text-white">{row.winRatePct.toFixed(1)}%</td>
                  <td
                    className={`py-2.5 px-3 text-right font-semibold ${
                      row.profitFactor >= 1.3
                        ? 'text-[#22C55E]'
                        : row.profitFactor >= 1.0
                          ? 'text-[#F59E0B]'
                          : 'text-[#EF4444]'
                    }`}
                  >
                    {row.profitFactor.toFixed(2)}
                  </td>
                  <td
                    className={`py-2.5 px-3 text-right ${
                      row.avgR >= 0 ? 'text-[#22C55E]' : 'text-[#EF4444]'
                    }`}
                  >
                    {row.avgR >= 0 ? '+' : ''}
                    {row.avgR.toFixed(2)}R
                  </td>
                  <td
                    className={`py-2.5 px-3 text-right font-semibold ${
                      row.totalPnlInr >= 0 ? 'text-[#22C55E]' : 'text-[#EF4444]'
                    }`}
                  >
                    {row.totalPnlInr >= 0 ? '+' : ''}₹
                    {Math.round(row.totalPnlInr).toLocaleString('en-IN')}
                  </td>
                  <td className="py-2.5 px-3 text-right text-[#38BDF8] font-semibold">
                    {row.recommendedWeightPct}%
                  </td>
                  <td className="py-2.5 px-3 font-sans text-[#94A3B8]">{row.verdict}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* Sector Rotation vs Nifty 50 Importance Comparison */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {[result.sectorImpact, result.niftyImpact].map((metric) => (
            <div
              key={metric.label}
              className="p-4 bg-[#0B111A] border border-[#1E293B] rounded-lg space-y-3"
            >
              <div className="flex items-center justify-between">
                <h4 className="text-sm font-semibold text-white">
                  How Important is {metric.label}?
                </h4>
                <span className="text-xs font-mono font-semibold text-[#38BDF8]">
                  Importance {metric.importanceScore}/100
                </span>
              </div>

              <div className="grid grid-cols-2 gap-3 text-xs font-mono tabular-nums">
                <div className="p-3 bg-[#111827] border border-[#1E293B] rounded">
                  <div className="font-sans text-[11px] text-[#089981] font-medium">
                    Aligned with {metric.label}
                  </div>
                  <div className="text-white text-sm font-bold mt-1">
                    {metric.alignedWinRate.toFixed(1)}% WR · {metric.alignedAvgR >= 0 ? '+' : ''}
                    {metric.alignedAvgR.toFixed(2)}R
                  </div>
                  <div className="text-[11px] text-[#94A3B8] mt-0.5">
                    {metric.alignedTrades} trades · Net ₹
                    {Math.round(metric.alignedPnl).toLocaleString('en-IN')}
                  </div>
                </div>

                <div className="p-3 bg-[#111827] border border-[#1E293B] rounded">
                  <div className="font-sans text-[11px] text-[#F59E0B] font-medium">
                    Counter-Trend vs {metric.label}
                  </div>
                  <div className="text-white text-sm font-bold mt-1">
                    {metric.counterWinRate.toFixed(1)}% WR · {metric.counterAvgR >= 0 ? '+' : ''}
                    {metric.counterAvgR.toFixed(2)}R
                  </div>
                  <div className="text-[11px] text-[#94A3B8] mt-0.5">
                    {metric.counterTrades} trades · Net ₹
                    {Math.round(metric.counterPnl).toLocaleString('en-IN')}
                  </div>
                </div>
              </div>

              <p className="text-xs text-[#CBD5E1] leading-relaxed">{metric.verdict}</p>
            </div>
          ))}
        </div>

        {/* Actionable Playbook Insights */}
        <div className="p-4 bg-[#0B111A] border border-[#1E293B] rounded-lg space-y-2">
          <h4 className="text-xs font-semibold text-[#38BDF8] uppercase tracking-wider">
            Data-Backed Trade Selection Playbook
          </h4>
          <ul className="space-y-1.5 text-xs text-[#CBD5E1]">
            {result.playbookInsights.map((line, i) => (
              <li key={i} className="leading-relaxed">
                {i + 1}. {line}
              </li>
            ))}
          </ul>
        </div>
      </section>

      {/* Trade + Option Chart Inspector (Opens ABOVE Daily Buy/Sell Execution Tracker when a contract is clicked) */}
      <div ref={inspectorAnchorRef}>
        {inspectedTrade && (
          <PortfolioTradeInspectorModal
            trade={inspectedTrade}
            symbolBars={activeInstruments[inspectedTrade.symbol] ?? []}
            sectorBars={activeSectors[inspectedTrade.sector] ?? []}
            niftyBars={activeInstruments['NIFTY'] ?? []}
            onClose={() => setInspectedTradeId(null)}
          />
        )}
      </div>

      {/* Daily Buy/Sell Activity Tracker & Closed Portfolio Trades */}
      <section
        aria-label="Daily Portfolio Buy Sell Tracker"
        className="bg-[#111827] border border-[#1E293B] rounded-lg"
      >
        <div className="p-4 border-b border-[#1E293B] flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-white">
              Daily Buy / Sell Execution Tracker &amp; Portfolio Ledger
            </h3>
            <p className="text-xs text-[#94A3B8] mt-0.5">
              Showing latest 60 chronological executions from {result.dailyActions.length} total daily actions · Click any contract to open its Trade + Option Chart &amp; Sector Direction above
            </p>
          </div>
          <div className="flex items-center gap-1 p-1 bg-[#0B111A] border border-[#1E293B] rounded-md">
            <button
              type="button"
              onClick={() => setLedgerTab('DAILY')}
              className={`px-3 py-1 text-xs font-medium rounded ${
                ledgerTab === 'DAILY'
                  ? 'bg-[#2563EB] text-white'
                  : 'text-[#94A3B8] hover:text-white'
              }`}
            >
              Daily Buys &amp; Sells ({result.dailyActions.length})
            </button>
            <button
              type="button"
              onClick={() => setLedgerTab('TRADES')}
              className={`px-3 py-1 text-xs font-medium rounded ${
                ledgerTab === 'TRADES'
                  ? 'bg-[#2563EB] text-white'
                  : 'text-[#94A3B8] hover:text-white'
              }`}
            >
              Closed Trades ({result.trades.length})
            </button>
          </div>
        </div>

        <div className="overflow-x-auto">
          {ledgerTab === 'DAILY' ? (
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-[#1E293B] text-[11px] text-[#94A3B8] bg-[#0F172A]/60">
                  <th className="py-2.5 px-4">Date</th>
                  <th className="py-2.5 px-3">Daily Action</th>
                  <th className="py-2.5 px-3">Contract (Click for Chart)</th>
                  <th className="py-2.5 px-3 text-right">Spot Price ₹</th>
                  <th className="py-2.5 px-3 text-right">Capital Used ₹</th>
                  <th className="py-2.5 px-3 text-right">Realized PnL ₹</th>
                  <th className="py-2.5 px-4">Trigger / Exit Reason</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1E293B]/70 font-mono tabular-nums">
                {result.dailyActions
                  .slice(-60)
                  .reverse()
                  .map((act, idx) => {
                    const isSelected = Boolean(act.tradeId && act.tradeId === inspectedTradeId);
                    return (
                    <tr
                      key={`${act.date}-${act.symbol}-${idx}`}
                      className={isSelected ? 'bg-[#1D4ED8]/20' : 'hover:bg-[#1E293B]/40'}
                    >
                      <td className="py-2 px-4 text-[#CBD5E1] whitespace-nowrap">{act.date}</td>
                      <td
                        className={`py-2 px-3 font-sans font-semibold whitespace-nowrap ${
                          act.action === 'BUY_ENTRY' || act.action === 'EXIT_WIN'
                            ? 'text-[#089981]'
                            : 'text-[#F23645]'
                        }`}
                      >
                        {act.action === 'BUY_ENTRY'
                          ? 'BUY ENTRY'
                          : act.action === 'SELL_ENTRY'
                            ? 'SELL ENTRY'
                            : act.action === 'EXIT_WIN'
                              ? 'EXIT (PROFIT)'
                              : 'EXIT (LOSS)'}
                      </td>
                      <td className="py-2 px-3 whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => openInspectorForDailyAction(act)}
                          title={`Open Trade & Option Chart for ${act.contractLabel}`}
                          className={`font-semibold text-left hover:underline underline-offset-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#38BDF8] rounded cursor-pointer ${
                            act.contractLabel.startsWith('SELL ')
                              ? 'text-[#F59E0B]'
                              : act.contractLabel.startsWith('BUY ')
                                ? 'text-[#38BDF8]'
                                : 'text-white'
                          }`}
                        >
                          {act.contractLabel}
                        </button>
                      </td>
                      <td className="py-2 px-3 text-right text-white">{act.price.toFixed(1)}</td>
                      <td className="py-2 px-3 text-right text-[#CBD5E1]">
                        ₹{Math.round(act.capitalInr).toLocaleString('en-IN')}
                      </td>
                      <td
                        className={`py-2 px-3 text-right font-semibold ${
                          act.netPnl === undefined
                            ? 'text-[#64748B]'
                            : act.netPnl >= 0
                              ? 'text-[#22C55E]'
                              : 'text-[#EF4444]'
                        }`}
                      >
                        {act.netPnl === undefined
                          ? '—'
                          : `${act.netPnl >= 0 ? '+' : ''}₹${Math.round(act.netPnl).toLocaleString('en-IN')}`}
                      </td>
                      <td className="py-2 px-4 font-sans text-[#94A3B8]">{act.reason}</td>
                    </tr>
                    );
                  })}
              </tbody>
            </table>
          ) : (
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-[#1E293B] text-[11px] text-[#94A3B8] bg-[#0F172A]/60">
                  <th className="py-2.5 px-4">Dates</th>
                  <th className="py-2.5 px-3">Contract / Sector</th>
                  <th className="py-2.5 px-3">Side</th>
                  <th className="py-2.5 px-3 text-right">Entry → Exit ₹</th>
                  <th className="py-2.5 px-3 text-right">Net PnL ₹</th>
                  <th className="py-2.5 px-3 text-right">R</th>
                  <th className="py-2.5 px-3">Macro Alignment</th>
                  <th className="py-2.5 px-4">Indicators &amp; Exit</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1E293B]/70 font-mono tabular-nums">
                {result.trades
                  .slice(-60)
                  .reverse()
                  .map((t) => (
                    <tr
                      key={t.id}
                      className={t.id === inspectedTradeId ? 'bg-[#1D4ED8]/20' : 'hover:bg-[#1E293B]/40'}
                    >
                      <td className="py-2 px-4 text-[#CBD5E1] whitespace-nowrap">
                        {t.entryDate} → {t.exitDate}
                      </td>
                      <td className="py-2 px-3 whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => openInspectorForTradeId(t.id)}
                          title={`Open Trade & Option Chart for ${t.optionContract ?? `${t.symbol} EQ`}`}
                          className={`font-semibold text-left hover:underline underline-offset-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#38BDF8] rounded cursor-pointer ${
                            t.optionAction === 'SELL'
                              ? 'text-[#F59E0B]'
                              : t.optionAction === 'BUY'
                                ? 'text-[#38BDF8]'
                                : 'text-white'
                          }`}
                        >
                          {t.optionContract ?? `${t.symbol} EQ`}
                        </button>
                        <div className="text-[11px] font-sans text-[#64748B]">{t.sector}</div>
                      </td>
                      <td
                        className={`py-2 px-3 font-sans font-semibold ${
                          t.direction === 'LONG' ? 'text-[#089981]' : 'text-[#F23645]'
                        }`}
                      >
                        {t.direction}
                      </td>
                      <td className="py-2 px-3 text-right text-white whitespace-nowrap">
                        {t.entryPrice.toFixed(1)} → {t.exitPrice.toFixed(1)}
                      </td>
                      <td
                        className={`py-2 px-3 text-right font-semibold whitespace-nowrap ${
                          t.netPnl >= 0 ? 'text-[#22C55E]' : 'text-[#EF4444]'
                        }`}
                      >
                        {t.netPnl >= 0 ? '+' : ''}₹{Math.round(t.netPnl).toLocaleString('en-IN')}
                      </td>
                      <td
                        className={`py-2 px-3 text-right ${
                          t.rMultiple >= 0 ? 'text-[#22C55E]' : 'text-[#EF4444]'
                        }`}
                      >
                        {t.rMultiple >= 0 ? '+' : ''}
                        {t.rMultiple.toFixed(2)}R
                      </td>
                      <td className="py-2 px-3 font-sans whitespace-nowrap text-[11px]">
                        <span className={t.niftyAligned ? 'text-[#089981]' : 'text-[#64748B]'}>
                          Nifty {t.niftyAligned ? '✓' : '✕'}
                        </span>
                        <span className="text-[#475569] mx-1">·</span>
                        <span className={t.sectorAligned ? 'text-[#089981]' : 'text-[#64748B]'}>
                          Sector {t.sectorAligned ? '✓' : '✕'}
                        </span>
                      </td>
                      <td className="py-2 px-4 font-sans text-[#94A3B8]">
                        <span
                          className={
                            t.exitReason === 'SIGNAL_FLIP'
                              ? 'text-[#F59E0B] font-semibold'
                              : 'text-[#CBD5E1]'
                          }
                        >
                          {t.exitDetail}
                        </span>{' '}
                        · {t.indicatorsUsed.join(', ')}
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          )}
        </div>
      </section>
    </div>
  );
};
