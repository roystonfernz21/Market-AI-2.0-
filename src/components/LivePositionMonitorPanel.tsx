import React, { useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, ChevronDown, ChevronUp, ShieldAlert, ShieldCheck } from 'lucide-react';
import { LiveQuoteTick } from '../engine/liveStream';
import { getInstrumentMeta } from '../engine/nseUniverse';
import {
  DEFAULT_TRADING_AI_MODULES,
  evaluateLivePositionMonitor,
  LivePositionMonitorItem,
  LivePositionState,
  TradingAiModuleConfig,
} from '../engine/tradingAiModules';
import { PaperPosition, TradeSignal } from '../engine/types';

interface LivePositionMonitorPanelProps {
  positions: PaperPosition[];
  signals: TradeSignal[];
  liveQuotes: Record<string, LiveQuoteTick>;
  moduleConfig?: TradingAiModuleConfig;
  onClosePosition: (id: string) => void;
  onInspectSymbol?: (symbol: string) => void;
}

const STATE_STYLES: Record<LivePositionState, { text: string; border: string; bg: string }> = {
  BUY: { text: 'text-[#38BDF8]', border: 'border-[#38BDF8]/50', bg: 'bg-[#38BDF8]/10' },
  HOLD: { text: 'text-[#22C55E]', border: 'border-[#22C55E]/40', bg: 'bg-[#22C55E]/10' },
  'EXIT WARNING': { text: 'text-[#F59E0B]', border: 'border-[#F59E0B]/50', bg: 'bg-[#F59E0B]/15' },
  'EXIT POSITION': { text: 'text-[#EF4444]', border: 'border-[#EF4444]/60', bg: 'bg-[#EF4444]/15' },
  'TARGET HIT': { text: 'text-[#089981]', border: 'border-[#089981]/60', bg: 'bg-[#089981]/15' },
  'STOP LOSS HIT': { text: 'text-[#F23645]', border: 'border-[#F23645]/60', bg: 'bg-[#F23645]/15' },
};

export const LivePositionMonitorPanel: React.FC<LivePositionMonitorPanelProps> = ({
  positions,
  signals,
  liveQuotes,
  moduleConfig = DEFAULT_TRADING_AI_MODULES,
  onClosePosition,
  onInspectSymbol,
}) => {
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const monitored: LivePositionMonitorItem[] = useMemo(() => {
    const signalMap = new Map(signals.map((s) => [s.symbol, s]));
    return positions.map((pos) => {
      const sig = signalMap.get(pos.symbol);
      const tick = liveQuotes[pos.symbol];
      const meta = getInstrumentMeta(pos.symbol);
      const currentUnderlying =
        tick?.price ?? sig?.ltp ?? pos.underlyingEntryPrice ?? pos.currentPrice;

      return evaluateLivePositionMonitor({
        position: pos,
        signal: sig,
        currentUnderlyingPrice: currentUnderlying,
        strikeStep: meta?.strikeStep ?? 50,
        config: moduleConfig,
      });
    });
  }, [positions, signals, liveQuotes, moduleConfig]);

  const totalUnrealizedPnl = positions.reduce((s, p) => s + p.unrealizedPnl, 0);
  const allAlerts = monitored.flatMap((m) =>
    m.exitAlerts.map((a) => ({ ...a, symbol: m.symbol, contract: m.selectedOptionContract, positionId: m.positionId }))
  );
  // Priority 1 (Weekly CRITICAL) always surfaces before Priority 2 (Daily HIGH)
  allAlerts.sort((a, b) => a.priority - b.priority);

  return (
    <section
      aria-label="Live Position Monitoring and Inverse RSI Safety Net"
      className="bg-[#111827] border border-[#1E293B] rounded-lg overflow-hidden"
    >
      {/* Header Bar */}
      <div className="p-4 border-b border-[#1E293B] flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-semibold text-white">
              Live Position Monitor &amp; Inverse RSI({moduleConfig.rsiDivergence.period}) Safety Net ({positions.length} Open)
            </h3>
            <span className="text-[11px] font-mono text-[#94A3B8]">
              · Recommendations Only (Auto-Execution Disabled)
            </span>
          </div>
          <p className="text-xs text-[#94A3B8] mt-0.5">
            Tracks underlying price targets separately from option premium targets · Continuous Daily &amp; Weekly confirmed opposite divergence monitoring
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-4 text-xs font-mono tabular-nums">
          <span
            className={`font-semibold ${
              moduleConfig.rsiSafetyNet.enabled ? 'text-[#089981]' : 'text-[#64748B]'
            }`}
          >
            Safety Net: {moduleConfig.rsiSafetyNet.enabled ? 'ENABLED (1D OR 1W)' : 'DISABLED'}
          </span>
          <div>
            <span className="text-[#94A3B8] mr-1.5">Unrealized PnL:</span>
            <span
              className={`font-semibold ${
                totalUnrealizedPnl >= 0 ? 'text-[#22C55E]' : 'text-[#EF4444]'
              }`}
            >
              {totalUnrealizedPnl >= 0 ? '+' : ''}₹
              {Math.round(totalUnrealizedPnl).toLocaleString('en-IN')}
            </span>
          </div>
        </div>
      </div>

      {/* Priority Exit Alert Queue (Weekly CRITICAL > Daily HIGH) */}
      {allAlerts.length > 0 && (
        <div className="px-4 py-3 bg-[#7F1D1D]/25 border-b border-[#DC2626]/40 space-y-2">
          <div className="flex items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2 font-semibold text-[#FCA5A5]">
              <ShieldAlert className="w-4 h-4 text-[#EF4444] shrink-0" />
              <span>
                Active Safety Net Exit Alerts ({allAlerts.length}) — Overrides Original Entry Score
              </span>
            </div>
            <span className="text-[11px] font-mono text-[#FCA5A5]">
              Manual Action Required · Auto-Order Off
            </span>
          </div>
          <div className="space-y-1.5">
            {allAlerts.map((al) => (
              <div
                key={`${al.positionId}-${al.id}`}
                className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 bg-[#0B111A] border border-[#EF4444]/40 rounded text-xs"
              >
                <div className="min-w-0 flex-1">
                  <span
                    className={`font-mono font-bold mr-2 ${
                      al.severity === 'CRITICAL' ? 'text-[#EF4444]' : 'text-[#F59E0B]'
                    }`}
                  >
                    [{al.severity} · {al.timeframe}]
                  </span>
                  <span className="font-semibold text-white mr-2">{al.contract}</span>
                  <span className="text-[#CBD5E1]">{al.message}</span>
                </div>
                <button
                  type="button"
                  onClick={() => onClosePosition(al.positionId)}
                  className="px-2.5 py-1 text-xs font-medium bg-[#DC2626] hover:bg-[#B91C1C] text-white rounded whitespace-nowrap shrink-0"
                >
                  Exit Manually
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Positions List */}
      {monitored.length === 0 ? (
        <div className="p-8 text-center text-xs text-[#94A3B8]">
          No active positions open. Use the Pre-Trade Position Sizer above to stage a compliant trade and activate continuous Daily &amp; Weekly RSI Safety Net monitoring.
        </div>
      ) : (
        <div className="divide-y divide-[#1E293B]">
          {monitored.map((item) => {
            const st = STATE_STYLES[item.positionState];
            const isExpanded = expandedId === item.positionId;
            const underlyingChgPct =
              item.underlyingEntryPrice > 0
                ? ((item.currentUnderlyingPrice - item.underlyingEntryPrice) /
                    item.underlyingEntryPrice) *
                  100
                : 0;
            const optionChgPct =
              item.optionEntryPremium > 0
                ? ((item.currentOptionPremium - item.optionEntryPremium) /
                    item.optionEntryPremium) *
                  100
                : 0;

            return (
              <div key={item.positionId} className="p-4 space-y-3 hover:bg-[#0F172A]/40 transition-colors">
                {/* Row 1: Contract Title, Position State, Unrealized PnL & Actions */}
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <span
                      className={`px-2 py-0.5 text-[11px] font-mono font-bold border rounded ${st.text} ${st.border} ${st.bg}`}
                    >
                      {item.positionState}
                    </span>
                    <button
                      type="button"
                      onClick={() => onInspectSymbol?.(item.symbol)}
                      className="text-sm font-bold text-white hover:text-[#38BDF8] font-mono transition-colors"
                    >
                      {item.selectedOptionContract}
                    </button>
                    <span className="text-xs text-[#94A3B8]">
                      {item.symbol} ({item.sector}) · {item.direction} ·{' '}
                      {item.instrumentType === 'STOCK'
                        ? `${item.quantity} Sh`
                        : `${item.lots}L (${item.quantity} qty)`}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-3">
                    <div className="text-right font-mono tabular-nums text-xs">
                      <span className="text-[#94A3B8] mr-1.5">MTM PnL:</span>
                      <span
                        className={`font-bold ${
                          item.unrealizedPnl >= 0 ? 'text-[#22C55E]' : 'text-[#EF4444]'
                        }`}
                      >
                        {item.unrealizedPnl >= 0 ? '+' : ''}₹
                        {Math.round(item.unrealizedPnl).toLocaleString('en-IN')}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setExpandedId(isExpanded ? null : item.positionId)}
                      className="px-2.5 py-1 text-xs font-medium bg-[#0B111A] border border-[#1E293B] hover:border-[#334155] text-[#CBD5E1] rounded flex items-center gap-1 whitespace-nowrap"
                    >
                      <span>Contract Validation</span>
                      {isExpanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                    </button>
                    <button
                      type="button"
                      onClick={() => onClosePosition(item.positionId)}
                      className="px-2.5 py-1 text-xs font-medium bg-[#1E293B] hover:bg-[#334155] text-white rounded transition-colors whitespace-nowrap"
                    >
                      Close Position
                    </button>
                  </div>
                </div>

                {/* Row 2: Strictly Separated Underlying Metrics vs Option Premium Metrics + RSI Safety Status */}
                <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 text-xs">
                  {/* Underlying Price Block (Separate from Option Targets) */}
                  <div className="lg:col-span-4 p-3 bg-[#0B111A] border border-[#1E293B] rounded-md space-y-2">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="font-semibold text-[#94A3B8] uppercase tracking-wider">
                        Underlying ({item.symbol})
                      </span>
                      <span className="font-mono text-[#38BDF8]">
                        R:R {item.underlyingRiskReward.toFixed(2)}:1
                      </span>
                    </div>
                    <div className="grid grid-cols-2 gap-2 font-mono tabular-nums">
                      <div>
                        <span className="font-sans text-[10px] text-[#64748B] block">Entry Price</span>
                        <span className="text-white font-semibold">₹{item.underlyingEntryPrice.toFixed(2)}</span>
                      </div>
                      <div>
                        <span className="font-sans text-[10px] text-[#64748B] block">Current Spot</span>
                        <span className="text-white font-semibold">
                          ₹{item.currentUnderlyingPrice.toFixed(2)}{' '}
                          <span className={underlyingChgPct >= 0 ? 'text-[#22C55E]' : 'text-[#EF4444]'}>
                            ({underlyingChgPct >= 0 ? '+' : ''}
                            {underlyingChgPct.toFixed(1)}%)
                          </span>
                        </span>
                      </div>
                      <div>
                        <span className="font-sans text-[10px] text-[#64748B] block">Underlying Target</span>
                        <span className="text-[#089981] font-semibold">₹{item.underlyingTarget.toFixed(2)}</span>
                      </div>
                      <div>
                        <span className="font-sans text-[10px] text-[#64748B] block">Underlying Stop-Loss</span>
                        <span className="text-[#F23645] font-semibold">₹{item.underlyingStopLoss.toFixed(2)}</span>
                      </div>
                    </div>
                  </div>

                  {/* Option Premium Block (Strictly Separated) */}
                  <div className="lg:col-span-4 p-3 bg-[#0B111A] border border-[#1E293B] rounded-md space-y-2">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="font-semibold text-[#94A3B8] uppercase tracking-wider">
                        Option Contract ({item.contractValidation.selectedStrike} {item.optionType})
                      </span>
                      <span className="font-mono text-[#38BDF8]">
                        Opt R:R {item.optionRiskReward.toFixed(2)}:1
                      </span>
                    </div>
                    <div className="grid grid-cols-2 gap-2 font-mono tabular-nums">
                      <div>
                        <span className="font-sans text-[10px] text-[#64748B] block">Entry Premium</span>
                        <span className="text-white font-semibold">₹{item.optionEntryPremium.toFixed(2)}</span>
                      </div>
                      <div>
                        <span className="font-sans text-[10px] text-[#64748B] block">Current Premium</span>
                        <span className="text-white font-semibold">
                          ₹{item.currentOptionPremium.toFixed(2)}{' '}
                          <span className={optionChgPct >= 0 ? 'text-[#22C55E]' : 'text-[#EF4444]'}>
                            ({optionChgPct >= 0 ? '+' : ''}
                            {optionChgPct.toFixed(1)}%)
                          </span>
                        </span>
                      </div>
                      <div>
                        <span className="font-sans text-[10px] text-[#64748B] block">Option Target</span>
                        <span className="text-[#089981] font-semibold">₹{item.optionTarget.toFixed(2)}</span>
                      </div>
                      <div>
                        <span className="font-sans text-[10px] text-[#64748B] block">Option Stop-Loss</span>
                        <span className="text-[#F23645] font-semibold">₹{item.optionStopLoss.toFixed(2)}</span>
                      </div>
                    </div>
                  </div>

                  {/* Inverse RSI(6) Safety Net Status Block */}
                  <div className="lg:col-span-4 p-3 bg-[#0B111A] border border-[#1E293B] rounded-md space-y-2">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="font-semibold text-[#94A3B8] uppercase tracking-wider">
                        RSI({moduleConfig.rsiDivergence.period}) Safety Net Status
                      </span>
                      <span
                        className={`font-mono font-semibold flex items-center gap-1 ${
                          item.rsiSafetyStatus.shouldExit
                            ? item.rsiSafetyStatus.severity === 'CRITICAL'
                              ? 'text-[#EF4444]'
                              : 'text-[#F59E0B]'
                            : 'text-[#089981]'
                        }`}
                      >
                        {item.rsiSafetyStatus.shouldExit ? (
                          <AlertTriangle className="w-3.5 h-3.5" />
                        ) : (
                          <ShieldCheck className="w-3.5 h-3.5" />
                        )}
                        {item.rsiSafetyStatus.shouldExit ? item.rsiSafetyStatus.severity : 'CLEAR'}
                      </span>
                    </div>
                    <p className="text-[11px] text-[#CBD5E1] leading-snug">{item.stateReason}</p>
                    <div className="grid grid-cols-2 gap-2 text-[11px] font-mono pt-0.5">
                      <div className="text-[#94A3B8]">
                        Daily (1D):{' '}
                        <span
                          className={
                            item.rsiSafetyStatus.dailySignal ? 'text-[#F59E0B] font-semibold' : 'text-[#089981]'
                          }
                        >
                          {item.rsiSafetyStatus.dailySignal
                            ? `EXIT (${item.rsiSafetyStatus.dailySignal.confirmTime})`
                            : 'Clear'}
                        </span>
                      </div>
                      <div className="text-[#94A3B8]">
                        Weekly (1W):{' '}
                        <span
                          className={
                            item.rsiSafetyStatus.weeklySignal ? 'text-[#EF4444] font-semibold' : 'text-[#089981]'
                          }
                        >
                          {item.rsiSafetyStatus.weeklySignal
                            ? `CRITICAL (${item.rsiSafetyStatus.weeklySignal.confirmTime})`
                            : 'Clear'}
                        </span>
                      </div>
                    </div>
                  </div>
                </div>

                {/* Expandable 9-Metric Options Contract Validation Matrix */}
                {isExpanded && (
                  <div className="p-3 bg-[#0B111A] border border-[#1E293B] rounded-md space-y-2.5 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-[#1E293B]">
                      <div className="font-semibold text-white">
                        Pre-Selection Options Contract Validation ({item.contractValidation.strikeOffsetPct}% Expected Move Offset)
                      </div>
                      <div className="font-mono text-[11px] text-[#94A3B8]">
                        Expected Move ₹{item.contractValidation.expectedMove} × {item.contractValidation.strikeOffsetPct}% = Offset ₹
                        {item.contractValidation.strikeOffset} → Calc ₹{item.contractValidation.calculatedStrike} {item.optionType}
                      </div>
                    </div>

                    {item.contractValidation.usedFallback && item.contractValidation.fallbackReason && (
                      <div className="p-2.5 bg-[#78350F]/25 border border-[#D97706]/40 rounded text-[11px] text-[#FDE68A]">
                        Liquidity Fallback Applied: {item.contractValidation.fallbackReason}
                      </div>
                    )}

                    <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-9 gap-2 font-mono tabular-nums text-[11px]">
                      {item.contractValidation.checks.map((chk) => (
                        <div
                          key={chk.metric}
                          className="p-2 bg-[#111827] border border-[#1E293B] rounded space-y-0.5"
                        >
                          <div className="font-sans text-[10px] text-[#94A3B8] flex items-center justify-between gap-1">
                            <span className="truncate">{chk.metric}</span>
                            {chk.passed ? (
                              <CheckCircle2 className="w-3 h-3 text-[#089981] shrink-0" />
                            ) : (
                              <AlertTriangle className="w-3 h-3 text-[#F59E0B] shrink-0" />
                            )}
                          </div>
                          <div className="text-white font-semibold truncate" title={chk.value}>
                            {chk.value}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
};
