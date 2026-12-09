import React, { useEffect, useMemo, useState } from 'react';
import { LiveQuoteTick } from '../engine/liveStream';
import { NseFullUniversePayload, NseUniverseSecurity } from '../engine/nseFullUniverse';
import { evaluatePositionRisk } from '../engine/risk';
import { DEFAULT_TRADING_AI_MODULES, TradingAiModuleConfig } from '../engine/tradingAiModules';
import { PaperPosition, RiskProfile, TradeMode, TradeSignal } from '../engine/types';
import { LivePositionMonitorPanel } from './LivePositionMonitorPanel';
import { NseSymbolPicker } from './NseSymbolPicker';

interface RiskManagerViewProps {
  signals: TradeSignal[];
  liveQuotes: Record<string, LiveQuoteTick>;
  selectedSymbol: string;
  onSelectSymbol: (symbol: string) => void;
  onInspectSymbol?: (symbol: string) => void;
  fullUniverse?: NseFullUniversePayload | null;
  loadedSymbols?: Set<string>;
  loadingSymbol?: string | null;
  onLoadNseSecurity?: (sec: NseUniverseSecurity) => Promise<void> | void;
  tradeMode: TradeMode;
  onChangeTradeMode: (mode: TradeMode) => void;
  riskProfile: RiskProfile;
  onUpdateRiskProfile: (profile: RiskProfile) => void;
  openPositions: PaperPosition[];
  dailyRealizedPnl: number;
  onChangeDailyPnl: (val: number) => void;
  moduleConfig?: TradingAiModuleConfig;
  onStageOrder: (
    signal: TradeSignal,
    instrumentType: 'STOCK' | 'FUTURES' | 'OPTION',
    lots: number,
    quantity: number,
    estimatedRiskInr: number
  ) => void;
  onClosePosition: (id: string) => void;
}

export const RiskManagerView: React.FC<RiskManagerViewProps> = ({
  signals,
  liveQuotes,
  selectedSymbol,
  onSelectSymbol,
  onInspectSymbol,
  fullUniverse = null,
  loadedSymbols,
  loadingSymbol = null,
  onLoadNseSecurity,
  tradeMode,
  onChangeTradeMode,
  riskProfile,
  onUpdateRiskProfile,
  openPositions,
  dailyRealizedPnl,
  onChangeDailyPnl,
  moduleConfig = DEFAULT_TRADING_AI_MODULES,
  onStageOrder,
  onClosePosition,
}) => {
  const [instrumentType, setInstrumentType] = useState<'STOCK' | 'OPTION' | 'FUTURES'>(
    tradeMode === 'STOCK' ? 'STOCK' : 'OPTION'
  );

  // Sync local instrumentType whenever the global Stock / Option toggle changes
  useEffect(() => {
    setInstrumentType(tradeMode === 'STOCK' ? 'STOCK' : 'OPTION');
  }, [tradeMode]);

  const handleSelectInstrumentType = (next: 'STOCK' | 'OPTION' | 'FUTURES') => {
    setInstrumentType(next);
    if (next === 'STOCK') onChangeTradeMode('STOCK');
    if (next === 'OPTION') onChangeTradeMode('OPTION');
  };

  const activeSignal = useMemo(
    () => signals.find((s) => s.symbol === selectedSymbol) ?? signals[0],
    [signals, selectedSymbol]
  );

  const check = useMemo(() => {
    if (!activeSignal) return null;
    return evaluatePositionRisk(
      activeSignal,
      riskProfile,
      openPositions,
      dailyRealizedPnl,
      instrumentType
    );
  }, [activeSignal, riskProfile, openPositions, dailyRealizedPnl, instrumentType]);

  const currentHeatInr = openPositions.reduce((s, p) => s + p.riskInr, 0);
  const currentHeatPct = (currentHeatInr / Math.max(1, riskProfile.accountCapital)) * 100;

  if (!activeSignal || !check) return null;

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-stretch">
        {/* Left 6 cols: Risk Governance Policy */}
        <section
          aria-label="Risk Governance Policy"
          className="xl:col-span-6 bg-[#111827] border border-[#1E293B] rounded-lg p-5 space-y-4"
        >
          <div className="pb-3 border-b border-[#1E293B]">
            <h2 className="text-base font-semibold text-white">
              Portfolio Risk Governance &amp; Circuit Breakers
            </h2>
            <p className="text-xs text-[#94A3B8] mt-0.5">
              Hard pre-trade risk gates evaluated automatically before every Stock, Option, or Futures order fill
            </p>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 gap-4 text-xs">
            <div>
              <label htmlFor="rk-capital" className="block text-[#94A3B8] mb-1">
                Account Capital (₹)
              </label>
              <input
                id="rk-capital"
                type="number"
                min={50000}
                step={50000}
                value={riskProfile.accountCapital}
                onChange={(e) =>
                  onUpdateRiskProfile({
                    ...riskProfile,
                    accountCapital: Math.max(50000, Number(e.target.value) || 500000),
                  })
                }
                className="w-full h-9 px-2.5 bg-[#0B111A] border border-[#1E293B] rounded-md text-white font-mono tabular-nums focus:outline-none focus:border-[#3B82F6]"
              />
            </div>

            <div>
              <label htmlFor="rk-trade-pct" className="block text-[#94A3B8] mb-1">
                Risk / Trade (%)
              </label>
              <input
                id="rk-trade-pct"
                type="number"
                min={0.25}
                max={5}
                step={0.25}
                value={riskProfile.riskPerTradePct}
                onChange={(e) =>
                  onUpdateRiskProfile({
                    ...riskProfile,
                    riskPerTradePct: Number(e.target.value) || 1,
                  })
                }
                className="w-full h-9 px-2.5 bg-[#0B111A] border border-[#1E293B] rounded-md text-white font-mono tabular-nums focus:outline-none focus:border-[#3B82F6]"
              />
            </div>

            <div>
              <label htmlFor="rk-daily-limit" className="block text-[#94A3B8] mb-1">
                Daily Loss Breaker (%)
              </label>
              <input
                id="rk-daily-limit"
                type="number"
                min={0.5}
                max={10}
                step={0.5}
                value={riskProfile.maxDailyLossPct}
                onChange={(e) =>
                  onUpdateRiskProfile({
                    ...riskProfile,
                    maxDailyLossPct: Number(e.target.value) || 3,
                  })
                }
                className="w-full h-9 px-2.5 bg-[#0B111A] border border-[#1E293B] rounded-md text-white font-mono tabular-nums focus:outline-none focus:border-[#3B82F6]"
              />
            </div>

            <div>
              <label htmlFor="rk-heat-cap" className="block text-[#94A3B8] mb-1">
                Max Open Heat (%)
              </label>
              <input
                id="rk-heat-cap"
                type="number"
                min={1}
                max={15}
                step={0.5}
                value={riskProfile.maxOpenHeatPct}
                onChange={(e) =>
                  onUpdateRiskProfile({
                    ...riskProfile,
                    maxOpenHeatPct: Number(e.target.value) || 6,
                  })
                }
                className="w-full h-9 px-2.5 bg-[#0B111A] border border-[#1E293B] rounded-md text-white font-mono tabular-nums focus:outline-none focus:border-[#3B82F6]"
              />
            </div>

            <div>
              <label htmlFor="rk-sector-cap" className="block text-[#94A3B8] mb-1">
                Sector Exposure Cap (%)
              </label>
              <input
                id="rk-sector-cap"
                type="number"
                min={10}
                max={100}
                step={5}
                value={riskProfile.maxSectorExposurePct}
                onChange={(e) =>
                  onUpdateRiskProfile({
                    ...riskProfile,
                    maxSectorExposurePct: Number(e.target.value) || 35,
                  })
                }
                className="w-full h-9 px-2.5 bg-[#0B111A] border border-[#1E293B] rounded-md text-white font-mono tabular-nums focus:outline-none focus:border-[#3B82F6]"
              />
            </div>

            <div>
              <label htmlFor="rk-sizing-method" className="block text-[#94A3B8] mb-1">
                Sizing Model
              </label>
              <select
                id="rk-sizing-method"
                value={riskProfile.sizingMethod}
                onChange={(e) =>
                  onUpdateRiskProfile({
                    ...riskProfile,
                    sizingMethod: e.target.value as RiskProfile['sizingMethod'],
                  })
                }
                className="w-full h-9 px-2.5 bg-[#0B111A] border border-[#1E293B] rounded-md text-white focus:outline-none focus:border-[#3B82F6]"
              >
                <option value="FIXED_FRACTIONAL">Fixed Fractional</option>
                <option value="HALF_KELLY">Half-Kelly Adaptive</option>
              </select>
            </div>
          </div>

          {/* Daily Realized PnL & Portfolio Heat Gauge */}
          <div className="pt-4 border-t border-[#1E293B] space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <label htmlFor="rk-daily-pnl" className="text-[#94A3B8]">
                Today&apos;s Realized PnL (₹ — test circuit breaker)
              </label>
              <input
                id="rk-daily-pnl"
                type="number"
                step={5000}
                value={dailyRealizedPnl}
                onChange={(e) => onChangeDailyPnl(Number(e.target.value) || 0)}
                className="w-36 h-8 px-2.5 bg-[#0B111A] border border-[#1E293B] rounded-md text-white font-mono tabular-nums text-right focus:outline-none focus:border-[#3B82F6]"
              />
            </div>

            <div>
              <div className="flex items-center justify-between text-xs mb-1.5">
                <span className="text-[#94A3B8]">Current Open Portfolio Heat</span>
                <span className="font-mono tabular-nums text-white">
                  {currentHeatPct.toFixed(2)}% / {riskProfile.maxOpenHeatPct}% cap (₹
                  {Math.round(currentHeatInr).toLocaleString('en-IN')})
                </span>
              </div>
              <div className="w-full h-2 bg-[#0B111A] rounded overflow-hidden border border-[#1E293B]">
                <div
                  className={`h-full transition-all ${
                    currentHeatPct >= riskProfile.maxOpenHeatPct
                      ? 'bg-[#EF4444]'
                      : currentHeatPct >= riskProfile.maxOpenHeatPct * 0.75
                        ? 'bg-[#F59E0B]'
                        : 'bg-[#22C55E]'
                  }`}
                  style={{
                    width: `${Math.min(100, (currentHeatPct / Math.max(1, riskProfile.maxOpenHeatPct)) * 100)}%`,
                  }}
                />
              </div>
            </div>
          </div>
        </section>

        {/* Right 6 cols: Pre-Trade Position Sizer & Risk Gate */}
        <section
          aria-label="Pre-Trade NSE Position Sizer"
          className="xl:col-span-6 bg-[#111827] border border-[#1E293B] rounded-lg p-5 flex flex-col justify-between gap-4"
        >
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-[#1E293B]">
              <div>
                <h2 className="text-base font-semibold text-white">
                  Pre-Trade Position Sizer &amp; Risk Gate
                </h2>
                <p className="text-xs text-[#94A3B8] mt-0.5">
                  {instrumentType === 'STOCK'
                    ? 'Calculates cash equity share count strictly from stop-loss risk budget'
                    : instrumentType === 'OPTION'
                      ? `Auto-picked strike: ${activeSignal.optionIdea.contractLabel} (Lot ${activeSignal.lotSize})`
                      : `Snaps futures quantity to exact NSE lot multiples (Lot ${activeSignal.lotSize})`}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {fullUniverse && loadedSymbols && onLoadNseSecurity ? (
                  <NseSymbolPicker
                    universe={fullUniverse}
                    loadedSymbols={loadedSymbols}
                    liveQuotes={liveQuotes}
                    value={activeSignal.symbol}
                    loadingSymbol={loadingSymbol}
                    mode="select"
                    ariaLabel="Select any NSE instrument to size"
                    className="w-56"
                    onSelectSecurity={(sec) => {
                      if (loadedSymbols.has(sec.symbol)) {
                        onSelectSymbol(sec.symbol);
                      } else {
                        void onLoadNseSecurity(sec);
                      }
                    }}
                  />
                ) : (
                  <>
                    <label className="sr-only" htmlFor="rk-symbol-select">
                      Select instrument to size
                    </label>
                    <select
                      id="rk-symbol-select"
                      value={activeSignal.symbol}
                      onChange={(e) => onSelectSymbol(e.target.value)}
                      className="h-8 px-2.5 text-xs bg-[#0B111A] border border-[#1E293B] rounded-md text-white focus:outline-none focus:border-[#3B82F6]"
                    >
                      {signals.map((s) => (
                        <option key={s.symbol} value={s.symbol}>
                          {s.symbol} ({s.action})
                        </option>
                      ))}
                    </select>
                  </>
                )}

                <div className="flex items-center gap-1 p-1 bg-[#0B111A] border border-[#1E293B] rounded-md">
                  <button
                    type="button"
                    onClick={() => handleSelectInstrumentType('STOCK')}
                    className={`px-2.5 py-1 text-xs font-medium rounded whitespace-nowrap ${
                      instrumentType === 'STOCK'
                        ? 'bg-[#2563EB] text-white'
                        : 'text-[#94A3B8] hover:text-white'
                    }`}
                  >
                    Stock
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSelectInstrumentType('OPTION')}
                    className={`px-2.5 py-1 text-xs font-medium rounded whitespace-nowrap ${
                      instrumentType === 'OPTION'
                        ? 'bg-[#089981] text-white'
                        : 'text-[#94A3B8] hover:text-white'
                    }`}
                  >
                    Option
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSelectInstrumentType('FUTURES')}
                    className={`px-2.5 py-1 text-xs font-medium rounded whitespace-nowrap ${
                      instrumentType === 'FUTURES'
                        ? 'bg-[#2563EB] text-white'
                        : 'text-[#94A3B8] hover:text-white'
                    }`}
                  >
                    Futures
                  </button>
                </div>
              </div>
            </div>

            {/* Sizing Readout */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs font-mono tabular-nums">
              <div className="p-3 bg-[#0B111A] border border-[#1E293B] rounded-md">
                <span className="font-sans text-[#94A3B8] block">Recommended</span>
                <span className="text-base font-bold text-white">
                  {instrumentType === 'STOCK'
                    ? `${check.quantity.toLocaleString('en-IN')} Sh`
                    : `${check.recommendedLots} ${check.recommendedLots === 1 ? 'Lot' : 'Lots'}`}
                </span>
                <span className="block text-[11px] text-[#94A3B8]">
                  {instrumentType === 'STOCK'
                    ? 'Cash Equity'
                    : `${check.quantity.toLocaleString('en-IN')} qty`}
                </span>
              </div>

              <div className="p-3 bg-[#0B111A] border border-[#1E293B] rounded-md">
                <span className="font-sans text-[#94A3B8] block">Trade Risk</span>
                <span className="text-base font-bold text-[#EF4444]">
                  ₹{check.estimatedRiskInr.toLocaleString('en-IN')}
                </span>
                <span className="block text-[11px] text-[#94A3B8]">
                  {check.riskPctOfCapital.toFixed(2)}% of cap
                </span>
              </div>

              <div className="p-3 bg-[#0B111A] border border-[#1E293B] rounded-md">
                <span className="font-sans text-[#94A3B8] block">Projected Heat</span>
                <span className="text-base font-bold text-white">
                  {check.projectedPortfolioHeatPct.toFixed(2)}%
                </span>
                <span className="block text-[11px] text-[#94A3B8]">
                  Cap {riskProfile.maxOpenHeatPct}%
                </span>
              </div>

              <div className="p-3 bg-[#0B111A] border border-[#1E293B] rounded-md">
                <span className="font-sans text-[#94A3B8] block">Capital / Notional</span>
                <span className="text-base font-bold text-white">
                  ₹{(check.notionalValue / 100000).toFixed(2)}L
                </span>
                <span className="block text-[11px] text-[#94A3B8]">
                  {instrumentType === 'OPTION'
                    ? `${activeSignal.optionIdea.strike} ${activeSignal.optionIdea.optionType}`
                    : instrumentType === 'STOCK'
                      ? 'NSE EQ'
                      : 'FUT'}
                </span>
              </div>
            </div>

            {/* Gate Status & Messages */}
            <div className="space-y-2 text-xs">
              <div className="flex items-center justify-between">
                <span className="text-[#94A3B8]">Pre-Trade Risk Verdict</span>
                <span
                  className={`font-semibold ${
                    check.approved ? 'text-[#22C55E]' : 'text-[#EF4444]'
                  }`}
                >
                  {check.approved ? 'APPROVED — ALL GATES PASSED' : 'BLOCKED — RISK LIMIT BREACHED'}
                </span>
              </div>

              {check.blockers.map((b, i) => (
                <p
                  key={`blk-${i}`}
                  className="text-[#FCA5A5] bg-[#7F1D1D]/30 border border-[#DC2626]/40 rounded px-3 py-2"
                >
                  Blocker: {b}
                </p>
              ))}
              {check.warnings.map((w, i) => (
                <p
                  key={`wrn-${i}`}
                  className="text-[#FDE68A] bg-[#78350F]/30 border border-[#D97706]/40 rounded px-3 py-2"
                >
                  Notice: {w}
                </p>
              ))}
            </div>
          </div>

          <button
            type="button"
            disabled={!check.approved}
            onClick={() =>
              onStageOrder(
                activeSignal,
                instrumentType,
                check.recommendedLots,
                check.quantity,
                check.estimatedRiskInr
              )
            }
            className="w-full py-2.5 px-4 bg-[#2563EB] hover:bg-[#1D4ED8] disabled:bg-[#1E293B] disabled:text-[#64748B] disabled:cursor-not-allowed text-white text-sm font-medium rounded-md transition-colors whitespace-nowrap"
          >
            {check.approved
              ? `Stage Paper Order (${
                  instrumentType === 'OPTION'
                    ? activeSignal.optionIdea.contractLabel
                    : instrumentType === 'STOCK'
                      ? `${activeSignal.symbol} EQ · ${check.quantity} Shares`
                      : `${activeSignal.symbol} FUT · ${check.recommendedLots} Lot`
                })`
              : 'Execution Blocked by Risk Policy'}
          </button>
        </section>
      </div>

      {/* Live Position Monitoring + Inverse RSI(6) Safety Net + Options Contract Validation */}
      <LivePositionMonitorPanel
        positions={openPositions}
        signals={signals}
        liveQuotes={liveQuotes}
        moduleConfig={moduleConfig}
        onClosePosition={onClosePosition}
        onInspectSymbol={onInspectSymbol}
      />
    </div>
  );
};
