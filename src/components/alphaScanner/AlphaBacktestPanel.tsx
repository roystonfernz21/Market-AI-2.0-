import React, { useMemo, useState } from 'react';
import { Play } from 'lucide-react';
import {
  AlphaBacktestBreakdownRow,
  AlphaBacktestConfig,
  AlphaScannerConfig,
  AlphaScannerUniverseInput,
  ConditionId,
  DEFAULT_ALPHA_BACKTEST_CONFIG,
  runAlphaScannerBacktest,
} from '../../engine/alphaScanner';

interface AlphaBacktestPanelProps {
  universe: AlphaScannerUniverseInput;
  scannerConfig: AlphaScannerConfig;
  sharedMinScore?: number;
  onChangeSharedMinScore?: (v: number) => void;
  sharedMaxHoldingBars?: number;
  onChangeSharedMaxHoldingBars?: (v: number) => void;
  sharedCapital?: number;
  onChangeSharedCapital?: (v: number) => void;
  onLogBacktest?: (label: string, returnPct: number, trades: number, sharpe: number) => void;
}

const fmtInr = (val: number) =>
  `${val < 0 ? '-' : ''}₹${Math.abs(Math.round(val)).toLocaleString('en-IN')}`;

const BreakdownTable: React.FC<{
  title: string;
  rows: AlphaBacktestBreakdownRow[];
}> = ({ title, rows }) => (
  <div className="bg-[#111827] border border-[#1E293B] rounded-lg overflow-hidden">
    <div className="px-4 py-2.5 border-b border-[#1E293B]">
      <h4 className="text-xs font-semibold uppercase tracking-wider text-[#CBD5E1]">{title}</h4>
    </div>
    <div className="overflow-x-auto">
      <table className="w-full text-left border-collapse text-xs">
        <thead>
          <tr className="border-b border-[#1E293B] bg-[#0B111A] text-[11px] text-[#94A3B8]">
            <th className="py-2 px-3 font-medium">Segment</th>
            <th className="py-2 px-3 font-medium text-right">Trades</th>
            <th className="py-2 px-3 font-medium text-right">Win %</th>
            <th className="py-2 px-3 font-medium text-right">PF</th>
            <th className="py-2 px-3 font-medium text-right">Avg P&amp;L</th>
            <th className="py-2 px-3 font-medium text-right">Net P&amp;L</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-[#1E293B] font-mono tabular-nums">
          {rows.length === 0 ? (
            <tr>
              <td colSpan={6} className="py-4 px-3 text-center font-sans text-[#64748B]">
                No trades in this segment for the selected window.
              </td>
            </tr>
          ) : (
            rows.map((r) => (
              <tr key={r.label} className="hover:bg-[#1E293B]/35">
                <td className="py-2 px-3 font-sans text-white font-medium">{r.label}</td>
                <td className="py-2 px-3 text-right text-[#CBD5E1]">{r.trades}</td>
                <td className="py-2 px-3 text-right text-[#CBD5E1]">{r.winRatePct.toFixed(1)}%</td>
                <td className="py-2 px-3 text-right text-[#CBD5E1]">{r.profitFactor.toFixed(2)}</td>
                <td
                  className={`py-2 px-3 text-right ${
                    r.avgPnlInr >= 0 ? 'text-[#22C55E]' : 'text-[#EF4444]'
                  }`}
                >
                  {fmtInr(r.avgPnlInr)}
                </td>
                <td
                  className={`py-2 px-3 text-right font-semibold ${
                    r.netPnlInr >= 0 ? 'text-[#22C55E]' : 'text-[#EF4444]'
                  }`}
                >
                  {fmtInr(r.netPnlInr)}
                </td>
              </tr>
            ))
          )}
        </tbody>
      </table>
    </div>
  </div>
);

export const AlphaBacktestPanel: React.FC<AlphaBacktestPanelProps> = ({
  universe,
  scannerConfig,
  sharedMinScore,
  onChangeSharedMinScore,
  sharedMaxHoldingBars,
  onChangeSharedMaxHoldingBars,
  sharedCapital,
  onChangeSharedCapital,
  onLogBacktest,
}) => {
  const [btCfg, setBtCfg] = useState<AlphaBacktestConfig>(DEFAULT_ALPHA_BACKTEST_CONFIG);
  const [runNonce, setRunNonce] = useState(0);

  const effectiveCfg: AlphaBacktestConfig = useMemo(
    () => ({
      ...btCfg,
      initialCapital: sharedCapital ?? btCfg.initialCapital,
      minScoreThreshold: sharedMinScore ?? btCfg.minScoreThreshold,
      maxHoldingBars: sharedMaxHoldingBars ?? btCfg.maxHoldingBars,
    }),
    [btCfg, sharedCapital, sharedMinScore, sharedMaxHoldingBars]
  );

  const result = useMemo(() => {
    void runNonce;
    return runAlphaScannerBacktest(universe, scannerConfig, effectiveCfg);
  }, [universe, scannerConfig, effectiveCfg, runNonce]);

  return (
    <div className="space-y-6">
      {/* Parameter Controls */}
      <section className="bg-[#111827] border border-[#1E293B] rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-white">
              Alpha Condition Validator &amp; NSE Statutory Cost Simulator
            </h2>
            <p className="text-xs text-[#94A3B8] mt-0.5">
              Zero-lookahead walk-forward simulation for <span className="text-white font-medium">{scannerConfig.name}</span> — test the combined strategy or isolate any single P1–P9 condition with NSE Brokerage, STT, GST, Stamp Duty, Spread &amp; Theta decay.
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              setRunNonce((n) => n + 1);
              onLogBacktest?.(
                `Alpha Validator (${scannerConfig.name} · ${effectiveCfg.mode})`,
                result.totalReturnPct,
                result.totalTrades,
                result.profitFactor
              );
            }}
            className="h-9 px-4 text-xs font-medium bg-[#2563EB] hover:bg-[#1D4ED8] text-white rounded-md flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <Play className="w-3.5 h-3.5" />
            <span>Run &amp; Log Validation</span>
          </button>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 text-xs pt-3 border-t border-[#1E293B]">
          <label className="space-y-1 col-span-2">
            <span className="text-[#94A3B8]">Test Mode (Combined vs Isolated Condition)</span>
            <select
              aria-label="Alpha condition test mode"
              value={btCfg.mode}
              onChange={(e) =>
                setBtCfg((prev) => ({
                  ...prev,
                  mode: e.target.value as 'COMBINED' | ConditionId,
                }))
              }
              className="w-full h-9 px-2.5 bg-[#0B111A] border border-[#1E293B] rounded-md text-white focus:outline-none focus:border-[#3B82F6]"
            >
              <option value="COMBINED">Combined Strategy ({scannerConfig.name})</option>
              {scannerConfig.conditions.map((c) => (
                <option key={c.id} value={c.id}>
                  Isolate: {c.label}
                </option>
              ))}
            </select>
          </label>
          <label className="space-y-1">
            <span className="text-[#94A3B8]">Capital (₹)</span>
            <input
              aria-label="Alpha validator capital"
              type="number"
              min={100000}
              step={100000}
              value={effectiveCfg.initialCapital}
              onChange={(e) => {
                const v = Math.max(100000, Number(e.target.value) || 1_000_000);
                if (onChangeSharedCapital) onChangeSharedCapital(v);
                else setBtCfg((prev) => ({ ...prev, initialCapital: v }));
              }}
              className="w-full h-9 px-2.5 font-mono tabular-nums bg-[#0B111A] border border-[#1E293B] rounded-md text-white focus:outline-none focus:border-[#3B82F6]"
            />
          </label>
          <label className="space-y-1">
            <span className="text-[#94A3B8]">Min Score</span>
            <input
              aria-label="Alpha validator min score"
              type="number"
              min={25}
              max={95}
              step={1}
              value={effectiveCfg.minScoreThreshold}
              onChange={(e) => {
                const v = Math.max(25, Math.min(95, Number(e.target.value) || 60));
                if (onChangeSharedMinScore) onChangeSharedMinScore(v);
                else setBtCfg((prev) => ({ ...prev, minScoreThreshold: v }));
              }}
              className="w-full h-9 px-2.5 font-mono tabular-nums bg-[#0B111A] border border-[#1E293B] rounded-md text-white focus:outline-none focus:border-[#3B82F6]"
            />
          </label>
          <label className="space-y-1">
            <span className="text-[#94A3B8]">Max Hold (Bars)</span>
            <input
              aria-label="Alpha validator max hold bars"
              type="number"
              min={3}
              max={45}
              step={1}
              value={effectiveCfg.maxHoldingBars}
              onChange={(e) => {
                const v = Math.max(3, Math.min(45, Number(e.target.value) || 18));
                if (onChangeSharedMaxHoldingBars) onChangeSharedMaxHoldingBars(v);
                else setBtCfg((prev) => ({ ...prev, maxHoldingBars: v }));
              }}
              className="w-full h-9 px-2.5 font-mono tabular-nums bg-[#0B111A] border border-[#1E293B] rounded-md text-white focus:outline-none focus:border-[#3B82F6]"
            />
          </label>
          <label className="space-y-1">
            <span className="text-[#94A3B8]">Daily Theta %</span>
            <input
              aria-label="Daily theta decay percent"
              type="number"
              step={0.2}
              min={0}
              max={5}
              value={btCfg.dailyThetaDecayPct}
              onChange={(e) =>
                setBtCfg((prev) => ({
                  ...prev,
                  dailyThetaDecayPct: Number(e.target.value) || 1.6,
                }))
              }
              className="w-full h-9 px-2.5 font-mono tabular-nums bg-[#0B111A] border border-[#1E293B] rounded-md text-white focus:outline-none focus:border-[#3B82F6]"
            />
          </label>
        </div>
      </section>

      {/* Core Performance KPI Strip */}
      <section className="grid grid-cols-2 sm:grid-cols-4 xl:grid-cols-8 gap-3">
        <div className="bg-[#111827] border border-[#1E293B] rounded-lg p-3">
          <div className="text-[11px] text-[#94A3B8]">Net P&amp;L</div>
          <div
            className={`text-sm font-bold font-mono tabular-nums mt-1 ${
              result.totalNetPnlInr >= 0 ? 'text-[#22C55E]' : 'text-[#EF4444]'
            }`}
          >
            {fmtInr(result.totalNetPnlInr)}
          </div>
          <div className="text-[11px] font-mono tabular-nums text-[#94A3B8]">
            {result.totalReturnPct >= 0 ? '+' : ''}
            {result.totalReturnPct.toFixed(2)}%
          </div>
        </div>
        <div className="bg-[#111827] border border-[#1E293B] rounded-lg p-3">
          <div className="text-[11px] text-[#94A3B8]">Win Rate</div>
          <div className="text-sm font-bold font-mono tabular-nums text-white mt-1">
            {result.winRatePct.toFixed(1)}%
          </div>
          <div className="text-[11px] font-mono tabular-nums text-[#94A3B8]">
            {result.totalTrades} trades
          </div>
        </div>
        <div className="bg-[#111827] border border-[#1E293B] rounded-lg p-3">
          <div className="text-[11px] text-[#94A3B8]">Profit Factor</div>
          <div className="text-sm font-bold font-mono tabular-nums text-[#38BDF8] mt-1">
            {result.profitFactor.toFixed(2)}
          </div>
          <div className="text-[11px] text-[#94A3B8]">Gross W / L</div>
        </div>
        <div className="bg-[#111827] border border-[#1E293B] rounded-lg p-3">
          <div className="text-[11px] text-[#94A3B8]">Expectancy</div>
          <div
            className={`text-sm font-bold font-mono tabular-nums mt-1 ${
              result.expectancyInr >= 0 ? 'text-[#22C55E]' : 'text-[#EF4444]'
            }`}
          >
            {fmtInr(result.expectancyInr)}
          </div>
          <div className="text-[11px] text-[#94A3B8]">Per trade</div>
        </div>
        <div className="bg-[#111827] border border-[#1E293B] rounded-lg p-3">
          <div className="text-[11px] text-[#94A3B8]">Avg Profit</div>
          <div className="text-sm font-bold font-mono tabular-nums text-[#22C55E] mt-1">
            {fmtInr(result.avgProfitInr)}
          </div>
          <div className="text-[11px] text-[#94A3B8]">Winning trades</div>
        </div>
        <div className="bg-[#111827] border border-[#1E293B] rounded-lg p-3">
          <div className="text-[11px] text-[#94A3B8]">Avg Loss</div>
          <div className="text-sm font-bold font-mono tabular-nums text-[#EF4444] mt-1">
            {fmtInr(result.avgLossInr)}
          </div>
          <div className="text-[11px] text-[#94A3B8]">Losing trades</div>
        </div>
        <div className="bg-[#111827] border border-[#1E293B] rounded-lg p-3">
          <div className="text-[11px] text-[#94A3B8]">Max Drawdown</div>
          <div className="text-sm font-bold font-mono tabular-nums text-[#F59E0B] mt-1">
            -{result.maxDrawdownPct.toFixed(2)}%
          </div>
          <div className="text-[11px] text-[#94A3B8]">Peak-to-trough</div>
        </div>
        <div className="bg-[#111827] border border-[#1E293B] rounded-lg p-3">
          <div className="text-[11px] text-[#94A3B8]">Avg Hold</div>
          <div className="text-sm font-bold font-mono tabular-nums text-white mt-1">
            {result.avgHoldingBars.toFixed(1)}d
          </div>
          <div className="text-[11px] text-[#94A3B8]">Trading sessions</div>
        </div>
      </section>

      {/* Realistic Indian NSE Transaction Cost Accounting */}
      <section className="bg-[#111827] border border-[#1E293B] rounded-lg px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
        <span className="font-semibold text-[#CBD5E1]">NSE Statutory &amp; Execution Cost Ledger</span>
        <div className="flex flex-wrap items-center gap-4 font-mono tabular-nums text-[#94A3B8]">
          <span>
            Brokerage: <strong className="text-white">{fmtInr(result.costBreakdown.brokerage)}</strong>
          </span>
          <span>
            STT: <strong className="text-white">{fmtInr(result.costBreakdown.stt)}</strong>
          </span>
          <span>
            Exch+GST+Stamp:{' '}
            <strong className="text-white">{fmtInr(result.costBreakdown.exchangeGstStamp)}</strong>
          </span>
          <span>
            Slippage+Spread:{' '}
            <strong className="text-white">{fmtInr(result.costBreakdown.slippageSpread)}</strong>
          </span>
          <span>
            Theta Drag:{' '}
            <strong className="text-[#F59E0B]">{fmtInr(result.costBreakdown.thetaDrag)}</strong>
          </span>
          <span>
            Total Fees:{' '}
            <strong className="text-[#EF4444]">{fmtInr(result.totalCostsInr)}</strong>
          </span>
        </div>
      </section>

      {/* Four Validation Breakdowns */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <BreakdownTable title="CE vs PE Performance" rows={result.byDirection} />
        <BreakdownTable title="Performance by Market Regime" rows={result.byRegime} />
        <BreakdownTable title="Performance by NSE Sector" rows={result.bySector} />
        <BreakdownTable title="Performance by Individual Condition" rows={result.byCondition} />
      </div>

      {/* Closed Backtest Trade Ledger */}
      <section className="bg-[#111827] border border-[#1E293B] rounded-lg overflow-hidden">
        <div className="px-4 py-3 border-b border-[#1E293B] flex items-center justify-between">
          <h3 className="text-sm font-semibold text-white">
            Walk-Forward Option Trade Log ({result.trades.length})
          </h3>
          <span className="text-xs font-mono text-[#94A3B8]">
            Zero look-ahead · Active strategy: {result.scannerConfigName}
          </span>
        </div>
        <div className="overflow-x-auto max-h-96 overflow-y-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead className="sticky top-0 bg-[#0B111A] border-b border-[#1E293B] text-[11px] text-[#94A3B8] uppercase">
              <tr>
                <th className="py-2 px-3">Stock / Contract</th>
                <th className="py-2 px-3">Sector</th>
                <th className="py-2 px-3">Regime</th>
                <th className="py-2 px-3">Entry -&gt; Exit</th>
                <th className="py-2 px-3 text-right">Prem Entry/Exit</th>
                <th className="py-2 px-3 text-right">Score</th>
                <th className="py-2 px-3">Exit Reason</th>
                <th className="py-2 px-3 text-right">Costs</th>
                <th className="py-2 px-3 text-right">Net P&amp;L</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#1E293B] font-mono tabular-nums">
              {result.trades.length === 0 ? (
                <tr>
                  <td colSpan={9} className="py-8 text-center font-sans text-[#64748B]">
                    No historical trades satisfied all strict mandatory filters for this window. Try
                    lowering Min Score or testing an individual condition above.
                  </td>
                </tr>
              ) : (
                result.trades.slice(0, 60).map((t) => (
                  <tr key={t.id} className="hover:bg-[#1E293B]/35">
                    <td className="py-2 px-3 font-sans font-medium text-white">
                      {t.symbol} {t.strike}{' '}
                      <span
                        className={t.optionType === 'CE' ? 'text-[#22C55E]' : 'text-[#EF4444]'}
                      >
                        {t.optionType}
                      </span>
                    </td>
                    <td className="py-2 px-3 font-sans text-[#CBD5E1]">{t.sector}</td>
                    <td className="py-2 px-3 text-[#94A3B8]">{t.marketRegime}</td>
                    <td className="py-2 px-3 text-[#CBD5E1]">
                      {t.entryDate} -&gt; {t.exitDate} ({t.holdingBars}d)
                    </td>
                    <td className="py-2 px-3 text-right text-[#CBD5E1]">
                      ₹{t.optionEntryPremium.toFixed(1)} -&gt; ₹{t.optionExitPremium.toFixed(1)}
                    </td>
                    <td className="py-2 px-3 text-right text-[#38BDF8]">{t.scoreAtEntry}</td>
                    <td className="py-2 px-3 font-sans text-[11px] text-[#CBD5E1]">
                      {t.exitReason.replace(/_/g, ' ')}
                    </td>
                    <td className="py-2 px-3 text-right text-[#94A3B8]">
                      {fmtInr(t.totalCostsInr)}
                    </td>
                    <td
                      className={`py-2 px-3 text-right font-semibold ${
                        t.netPnlInr >= 0 ? 'text-[#22C55E]' : 'text-[#EF4444]'
                      }`}
                    >
                      {fmtInr(t.netPnlInr)}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
};
