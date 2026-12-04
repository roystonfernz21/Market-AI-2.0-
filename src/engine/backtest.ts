import {
  calculateATR,
  calculateEMA,
  calculateRSI,
  calculateVolumeProfile,
  detectCausalOrderBlocks,
  detectEmaInteractionAt,
  detectRsiDivergences,
  resolveStructuralLevels,
  round2,
} from './indicators';
import { resolveCustomSlTarget } from './customStrategy';
import { getInstrumentMeta } from './nseUniverse';
import { runRoystonOrderFlow } from './roystonOrderFlow';
import {
  aggregateDailyToWeekly,
  ConfirmedRsiDivergence,
  detectConfirmedRsiDivergences,
  selectAndValidateOptionContract,
} from './tradingAiModules';
import {
  BacktestConfig,
  BacktestResult,
  BacktestTrade,
  EmaSignalDetail,
  EquityPoint,
  OhlcBar,
  OptionExecutionMode,
  RotationQuadrant,
  TradeMode,
  YearlyPivots,
} from './types';

function resolveOptionAction(
  mode: OptionExecutionMode,
  triggerFactors: string[]
): 'BUY' | 'SELL' {
  if (mode === 'BUY') return 'BUY';
  if (mode === 'SELL') return 'SELL';
  // Adaptive BOTH mode: use Option Buying on momentum breakouts for gamma expansion,
  // and Option Selling on reversals / divergences / order-block retests to harvest theta decay.
  const hasBreakout = triggerFactors.some((f) => /breakout|breakdown/i.test(f));
  const hasReversalOrDiv = triggerFactors.some((f) =>
    /reversal|div|order block|\bob\b/i.test(f)
  );
  if (hasBreakout) return 'BUY';
  if (hasReversalOrDiv) return 'SELL';
  return 'BUY';
}

function pickAutoOptionStrike(
  price: number,
  direction: 'LONG' | 'SHORT',
  strikeStep: number,
  atr: number,
  symbol: string,
  optionAction: 'BUY' | 'SELL'
): {
  strike: number;
  optionType: 'CE' | 'PE';
  optionAction: 'BUY' | 'SELL';
  contractLabel: string;
  entryPremium: number;
} {
  const isLong = direction === 'LONG';
  if (optionAction === 'SELL') {
    // Bullish signal -> SELL ~30-delta OTM PE (~1.2x ATR outside spot); Bearish -> SELL ~30-delta OTM CE
    const optionType: 'CE' | 'PE' = isLong ? 'PE' : 'CE';
    const otmOffset = Math.max(strikeStep, Math.round((atr * 1.2) / strikeStep) * strikeStep);
    const rawStrike = isLong
      ? Math.floor((price - otmOffset) / strikeStep) * strikeStep
      : Math.ceil((price + otmOffset) / strikeStep) * strikeStep;
    const strike = Math.max(strikeStep, rawStrike);
    const intrinsic = optionType === 'CE' ? Math.max(0, price - strike) : Math.max(0, strike - price);
    const timeValue = Math.max(price * 0.009, atr * 0.68);
    const entryPremium = round2(intrinsic + timeValue);
    return {
      strike,
      optionType,
      optionAction: 'SELL',
      contractLabel: `SELL ${symbol} ${strike} ${optionType}`,
      entryPremium,
    };
  }

  // Option Buying: Bullish -> BUY ATM/ITM CE; Bearish -> BUY ATM/ITM PE
  const optionType: 'CE' | 'PE' = isLong ? 'CE' : 'PE';
  const rawStrike = isLong
    ? Math.floor(price / strikeStep) * strikeStep
    : Math.ceil(price / strikeStep) * strikeStep;
  const strike = Math.max(strikeStep, rawStrike);
  const intrinsic = isLong ? Math.max(0, price - strike) : Math.max(0, strike - price);
  const timeValue = Math.max(price * 0.014, atr * 1.15);
  const entryPremium = round2(intrinsic + timeValue);
  return {
    strike,
    optionType,
    optionAction: 'BUY',
    contractLabel: `BUY ${symbol} ${strike} ${optionType}`,
    entryPremium,
  };
}

interface DailySignalSnapshot {
  dateKey: string;
  ema20: number;
  ema50: number;
  ema100: number;
  rsi2: number;
  rsi2Prev: number;
  greenDot: { accuracyScore: number; price: number } | null;
  redDot: { accuracyScore: number; price: number } | null;
  rsiDivBias: 'POSITIVE' | 'NEGATIVE' | null;
  rsiDivLabel: string | null;
  emaSignal: EmaSignalDetail;
  hasBullOb: boolean;
  hasBearOb: boolean;
  bullObBottom: number | null;
  bearObTop: number | null;
  yearlyPivots: YearlyPivots;
}

/**
 * Builds a strictly zero-lookahead map of Daily (1D) directional triggers keyed by YYYY-MM-DD:
 * - Always evaluates Royston Dot (Green/Red) on the 1D timeframe (with 2-day pullback recency)
 * - Evaluates Daily RSI Divergence (Regular & Hidden) with confirmation offset (+3 pivot bars)
 * - Evaluates Daily EMA20 / EMA50 Touch Reversals & Breakouts + EMA100 Institutional Trend Regime
 * - Evaluates Daily RSI(2) short-term pullback exhaustion (empirically highest-WR NSE swing trigger)
 * - Evaluates strictly causal Daily Order Blocks (confirmIndex < i && mitigatedAt > i)
 */
function buildDailySignalMap(
  dailyBars: OhlcBar[],
  sectorQuadrant: RotationQuadrant
): Map<string, DailySignalSnapshot> {
  const map = new Map<string, DailySignalSnapshot>();
  if (dailyBars.length < 30) return map;

  const closes = dailyBars.map((b) => b.close);
  const ema20 = calculateEMA(closes, 20);
  const ema50 = calculateEMA(closes, 50);
  const ema100 = calculateEMA(closes, 100);
  const rsi14 = calculateRSI(dailyBars, 14);
  const rsi2 = calculateRSI(dailyBars, 2);
  const atr14 = calculateATR(dailyBars, 14);
  const royston = runRoystonOrderFlow(dailyBars, rsi14, ema50, sectorQuadrant, 3, 3, 200);
  const divs = detectRsiDivergences(dailyBars, rsi14, 3);
  const causalObs = detectCausalOrderBlocks(dailyBars, atr14);

  const greenByBar = new Map<number, { accuracyScore: number; price: number }>();
  const redByBar = new Map<number, { accuracyScore: number; price: number }>();
  for (const d of royston.allDots) {
    if (d.type === 'GREEN_DOT') {
      greenByBar.set(d.barIndex, { accuracyScore: d.accuracyScore, price: d.price });
    } else {
      redByBar.set(d.barIndex, { accuracyScore: d.accuracyScore, price: d.price });
    }
  }

  // Zero-lookahead RSI divergence confirmation: pivotWindow = 3, so divergence ending at endIndex is confirmed at endIndex + 3
  const divConfirmedByBar = new Map<
    number,
    { bias: 'POSITIVE' | 'NEGATIVE'; label: string }
  >();
  for (const div of divs) {
    const confirmIdx = Math.min(dailyBars.length - 1, div.endIndex + 3);
    const isBull = div.type === 'REGULAR_BULLISH' || div.type === 'HIDDEN_BULLISH';
    const label = isBull
      ? `Positive Daily RSI Div (${div.startRsi}→${div.endRsi})`
      : `Negative Daily RSI Div (${div.startRsi}→${div.endRsi})`;
    for (let k = confirmIdx; k <= Math.min(dailyBars.length - 1, confirmIdx + 3); k++) {
      divConfirmedByBar.set(k, { bias: isBull ? 'POSITIVE' : 'NEGATIVE', label });
    }
  }

  for (let i = 0; i < dailyBars.length; i++) {
    const bar = dailyBars[i];
    const dateKey = bar.time.slice(0, 10);
    const divInfo = divConfirmedByBar.get(i) ?? null;
    const emaSignal = detectEmaInteractionAt(dailyBars, ema20, ema50, i);
    const a = atr14[i] ?? bar.close * 0.015;

    // Strictly causal active OBs: confirmed at i+2 before current bar and not yet mitigated at bar i
    const activeBullObs = causalObs.filter(
      (ob) =>
        ob.type === 'BULLISH' &&
        ob.confirmIndex < i &&
        ob.mitigatedAt > i &&
        bar.low <= ob.top + a * 0.35 &&
        bar.close >= ob.bottom * 0.99
    );
    const activeBearObs = causalObs.filter(
      (ob) =>
        ob.type === 'BEARISH' &&
        ob.confirmIndex < i &&
        ob.mitigatedAt > i &&
        bar.high >= ob.bottom - a * 0.35 &&
        bar.close <= ob.top * 1.01
    );

    const recentGreen =
      greenByBar.get(i) ?? greenByBar.get(i - 1) ?? greenByBar.get(i - 2) ?? null;
    const recentRed =
      redByBar.get(i) ?? redByBar.get(i - 1) ?? redByBar.get(i - 2) ?? null;

    map.set(dateKey, {
      dateKey,
      ema20: ema20[i] ?? bar.close,
      ema50: ema50[i] ?? bar.close,
      ema100: ema100[i] ?? ema50[i] ?? bar.close,
      rsi2: rsi2[i] ?? 50,
      rsi2Prev: rsi2[Math.max(0, i - 1)] ?? 50,
      greenDot: recentGreen,
      redDot: recentRed,
      rsiDivBias: divInfo?.bias ?? null,
      rsiDivLabel: divInfo?.label ?? null,
      emaSignal,
      hasBullOb: activeBullObs.length > 0,
      hasBearOb: activeBearObs.length > 0,
      bullObBottom: activeBullObs.length > 0 ? activeBullObs[activeBullObs.length - 1].bottom : null,
      bearObTop: activeBearObs.length > 0 ? activeBearObs[activeBearObs.length - 1].top : null,
      yearlyPivots: royston.yearlyPivots,
    });
  }

  return map;
}

/**
 * Walk-forward event-driven swing backtester with zero lookahead bias:
 * 1) Always anchors Royston Dot, RSI Divergence, and EMA Reversal/Breakout filters to the Daily (1D) timeframe
 * 2) Enforces Daily RSI Divergence directional rule (Negative -> SHORT bias / blocks LONG; Positive -> LONG bias / blocks SHORT)
 * 3) Symmetric Reverse Exit Strategy: any reverse entry trigger on the Daily timeframe exits an open trade immediately (SIGNAL_FLIP)
 * 4) Resolves Stop-Loss & Targets from 1H Order Blocks + Yearly Pivots + Chart Highs/Lows
 * 5) Supports both STOCK (Equity Swing) and OPTION (Auto-Strike CE/PE with authentic NSE lot multiples)
 */
export function runSwingBacktest(
  candles: OhlcBar[],
  config: BacktestConfig,
  sectorQuadrant: RotationQuadrant = 'LEADING',
  dailyCandles?: OhlcBar[],
  hourlyCandles?: OhlcBar[]
): BacktestResult {
  if (candles.length < 65) {
    return {
      config,
      totalReturnPct: 0,
      benchmarkReturnPct: 0,
      cagrPct: 0,
      sharpeRatio: 0,
      sortinoRatio: 0,
      maxDrawdownPct: 0,
      winRatePct: 0,
      profitFactor: 0,
      expectancyInr: 0,
      avgRMultiple: 0,
      totalTrades: 0,
      totalCostsInr: 0,
      equityCurve: [],
      trades: [],
    };
  }

  const meta = getInstrumentMeta(config.symbol);
  const tradeMode: TradeMode = config.tradeMode ?? 'STOCK';
  const optionExecutionMode: OptionExecutionMode = config.optionExecutionMode ?? 'BUY';
  const lotSize = config.lotSize ?? meta?.lotSize ?? 100;
  const strikeStep = config.strikeStep ?? meta?.strikeStep ?? 20;

  const effectiveDaily = dailyCandles && dailyCandles.length >= 60 ? dailyCandles : candles;
  const dailyMap = buildDailySignalMap(effectiveDaily, sectorQuadrant);

  // Precompute strictly non-repainting Daily & Weekly RSI(6) divergences when Trading AI 1.0 modules are active
  const taiModules =
    config.strategyMode === 'CUSTOM_STRATEGY' ? config.customStrategy?.tradingAiModules : undefined;
  const taiDailyDivs: ConfirmedRsiDivergence[] = taiModules
    ? detectConfirmedRsiDivergences(effectiveDaily, taiModules.rsiDivergence, '1D')
    : [];
  const taiWeeklyDivs: ConfirmedRsiDivergence[] = taiModules
    ? detectConfirmedRsiDivergences(
        aggregateDailyToWeekly(effectiveDaily),
        taiModules.rsiDivergence,
        '1W'
      )
    : [];

  const closes = candles.map((c) => c.close);
  const ema20 = calculateEMA(closes, 20);
  const ema50 = calculateEMA(closes, 50);
  const ema100 = calculateEMA(closes, 100);
  const rsi14 = calculateRSI(candles, 14);
  const rsi2 = calculateRSI(candles, 2);
  const atr14 = calculateATR(candles, 14);
  const causalChartObs = detectCausalOrderBlocks(candles, atr14);

  const startBar = 55;
  const benchmarkStart = candles[startBar].close;
  let equity = config.initialCapital;
  let peakEquity = equity;
  let maxDrawdownPct = 0;
  let totalCostsInr = 0;

  const trades: BacktestTrade[] = [];
  const equityCurve: EquityPoint[] = [];
  const dailyReturns: number[] = [];

  interface OpenPos {
    direction: 'LONG' | 'SHORT';
    entryDate: string;
    entryIndex: number;
    entryPrice: number;
    initialStopLoss: number;
    stopLoss: number;
    stopLossSource: string;
    target1: number;
    target2: number;
    targetSource: string;
    atrAtEntry: number;
    t1Hit: boolean;
    partialGrossPnl: number;
    quantity: number;
    lots?: number;
    riskPerUnit: number;
    riskTotalInr: number;
    optionAction?: 'BUY' | 'SELL';
    optionContract?: string;
    optionStrike?: number;
    optionType?: 'CE' | 'PE';
    optionEntryPremium?: number;
    triggerFactors: string[];
  }

  let openPos: OpenPos | null = null;
  let prevEquity = equity;

  const slippageFrac = config.slippageBps / 10000;
  const taxFrac = config.sttAndChargesBps / 10000;

  const priceOptionAtSpot = (pos: OpenPos, spotPrice: number, barsHeld: number): number => {
    const entryPrem = pos.optionEntryPremium ?? 50;
    const isCall = pos.optionType === 'CE';
    const isSelling = pos.optionAction === 'SELL';
    const spotMove = isCall ? spotPrice - pos.entryPrice : pos.entryPrice - spotPrice;
    const baseDelta = isSelling ? 0.42 : 0.56;
    const gammaBoost =
      spotMove > 0
        ? Math.min(0.28, (spotMove / Math.max(1, pos.entryPrice)) * 3.2)
        : -Math.min(0.2, (Math.abs(spotMove) / Math.max(1, pos.entryPrice)) * 2.5);
    const effectiveDelta = Math.max(0.14, Math.min(0.88, baseDelta + gammaBoost));
    const thetaDrag = entryPrem * (isSelling ? 0.022 : 0.016) * barsHeld;
    const est = entryPrem + spotMove * effectiveDelta - thetaDrag;
    const intrinsicFloor = isCall
      ? Math.max(0.5, spotPrice - (pos.optionStrike ?? spotPrice))
      : Math.max(0.5, (pos.optionStrike ?? spotPrice) - spotPrice);
    return round2(Math.max(intrinsicFloor, Math.max(0.5, est)));
  };

  for (let i = startBar; i < candles.length; i++) {
    const bar = candles[i];
    const dateKey = bar.time.slice(0, 10);
    const daySnap = dailyMap.get(dateKey) ?? null;

    // 1) Manage existing open trade: Stop-Loss -> 50% T1 Bank + Breakeven Lock -> T2 / RSI(2) Momentum Target -> Confirmed Reverse Exit -> Time Exit
    if (openPos) {
      let exitUnderlying: number | null = null;
      let exitReason: BacktestTrade['exitReason'] | null = null;
      let exitDetail: string | undefined;
      const barsHeld = i - openPos.entryIndex;
      const curRsi2 = daySnap?.rsi2 ?? rsi2[i] ?? 50;

      // Confirmed Reverse Exit + Trading AI 1.0 Inverse RSI(6) Safety Net (Weekly CRITICAL > Daily HIGH)
      const checkConfirmedReverse = (dir: 'LONG' | 'SHORT'): string | null => {
        if (taiModules?.rsiSafetyNet.enabled && barsHeld >= 1) {
          const oppDir: 'BULLISH' | 'BEARISH' = dir === 'LONG' ? 'BEARISH' : 'BULLISH';
          const entryDayKey = openPos!.entryDate.slice(0, 10);
          // Priority 1: Confirmed Weekly opposite divergence (CRITICAL)
          if (taiModules.rsiSafetyNet.weeklyExitEnabled) {
            const wDiv = taiWeeklyDivs.find(
              (d) =>
                d.direction === oppDir &&
                d.confirmTime.slice(0, 10) >= entryDayKey &&
                d.confirmTime.slice(0, 10) <= dateKey
            );
            if (wDiv) {
              return `SAFETY NET CRITICAL (1W): Confirmed Weekly ${oppDir} RSI(${taiModules.rsiDivergence.period}) Div (${wDiv.startRsi}→${wDiv.endRsi}) on ${wDiv.confirmTime}`;
            }
          }
          // Priority 2: Confirmed Daily opposite divergence (HIGH) — triggers independently without waiting for Weekly
          if (taiModules.rsiSafetyNet.dailyExitEnabled) {
            const dDiv = taiDailyDivs.find(
              (d) =>
                d.direction === oppDir &&
                d.confirmTime.slice(0, 10) >= entryDayKey &&
                d.confirmTime.slice(0, 10) <= dateKey
            );
            if (dDiv) {
              return `SAFETY NET HIGH (1D): Confirmed Daily ${oppDir} RSI(${taiModules.rsiDivergence.period}) Div (${dDiv.startRsi}→${dDiv.endRsi}) on ${dDiv.confirmTime}`;
            }
          }
        }

        if (!daySnap || barsHeld < 2) return null;
        if (dir === 'LONG') {
          if (daySnap.rsiDivBias === 'NEGATIVE') {
            return `Reverse Exit: ${daySnap.rsiDivLabel ?? 'Negative Daily RSI Div'}`;
          }
          if (daySnap.redDot && openPos!.t1Hit) {
            return `Reverse Exit (Runner): Daily Red Dot (₹${daySnap.redDot.price})`;
          }
        } else {
          if (daySnap.rsiDivBias === 'POSITIVE') {
            return `Reverse Exit: ${daySnap.rsiDivLabel ?? 'Positive Daily RSI Div'}`;
          }
          if (daySnap.greenDot && openPos!.t1Hit) {
            return `Reverse Exit (Runner): Daily Green Dot (₹${daySnap.greenDot.price})`;
          }
        }
        return null;
      };

      const bookPartialAtT1 = (t1FillSpot: number) => {
        if (!openPos || openPos.t1Hit) return;
        openPos.t1Hit = true;
        const halfQty = openPos.quantity * 0.5;
        if (tradeMode === 'OPTION' && openPos.optionEntryPremium !== undefined) {
          const rawPrem = priceOptionAtSpot(openPos, t1FillSpot, Math.max(1, barsHeld));
          const prem =
            openPos.optionAction === 'SELL'
              ? round2(rawPrem * (1 + slippageFrac))
              : round2(rawPrem * (1 - slippageFrac));
          openPos.partialGrossPnl =
            openPos.optionAction === 'SELL'
              ? (openPos.optionEntryPremium - prem) * halfQty
              : (prem - openPos.optionEntryPremium) * halfQty;
        } else {
          openPos.partialGrossPnl =
            openPos.direction === 'LONG'
              ? (t1FillSpot - openPos.entryPrice) * halfQty
              : (openPos.entryPrice - t1FillSpot) * halfQty;
        }
        // Move SL to Breakeven + 0.12x ATR buffer
        openPos.stopLoss =
          openPos.direction === 'LONG'
            ? round2(openPos.entryPrice + openPos.atrAtEntry * 0.12)
            : round2(openPos.entryPrice - openPos.atrAtEntry * 0.12);
      };

      if (
        tradeMode === 'OPTION' &&
        openPos.optionAction === 'SELL' &&
        openPos.optionEntryPremium !== undefined &&
        barsHeld >= 1
      ) {
        const worstSpot = openPos.direction === 'LONG' ? bar.low : bar.high;
        const bestSpot = openPos.direction === 'LONG' ? bar.high : bar.low;
        const worstPrem = priceOptionAtSpot(openPos, worstSpot, barsHeld);
        const bestPrem = priceOptionAtSpot(openPos, bestSpot, barsHeld);
        if (worstPrem >= openPos.optionEntryPremium * 2.1) {
          exitUnderlying = worstSpot;
          exitReason = 'STOP_LOSS';
          exitDetail = 'Option Seller 2.1x Premium SL';
        } else if (bestPrem <= openPos.optionEntryPremium * 0.45) {
          exitUnderlying = bestSpot;
          exitReason = 'TARGET';
          exitDetail = 'Option Seller 55% Theta Decay Target';
        }
      }

      if (exitUnderlying !== null) {
        // Option Seller premium SL / target already triggered above
      } else if (openPos.direction === 'LONG') {
        const hardCatSl = openPos.initialStopLoss - openPos.atrAtEntry * 1.1;
        if (!openPos.t1Hit && bar.low <= hardCatSl) {
          exitUnderlying = hardCatSl * (1 - slippageFrac);
          exitReason = 'STOP_LOSS';
          exitDetail = `Hard Catastrophe SL hit`;
        } else if (openPos.t1Hit ? bar.low <= openPos.stopLoss : barsHeld >= 1 && bar.close <= openPos.stopLoss) {
          exitUnderlying = (openPos.t1Hit ? openPos.stopLoss : bar.close) * (1 - slippageFrac);
          exitReason = openPos.t1Hit ? 'TARGET' : 'STOP_LOSS';
          exitDetail = openPos.t1Hit
            ? `50% T1 Banked + Breakeven Stop Lock`
            : `Daily Close Stop hit (${openPos.stopLossSource})`;
        } else {
          if (!openPos.t1Hit && bar.high >= openPos.target1) {
            bookPartialAtT1(openPos.target1 * (1 - slippageFrac));
          }
          const gainAtr = (bar.close - openPos.entryPrice) / Math.max(0.01, openPos.atrAtEntry);
          if (bar.high >= openPos.target2) {
            exitUnderlying = openPos.target2 * (1 - slippageFrac);
            exitReason = 'TARGET';
            exitDetail = `T2 Runner Target hit (${openPos.targetSource})`;
          } else if (barsHeld >= 1 && gainAtr >= 0.55 && curRsi2 > 80) {
            exitUnderlying = bar.close * (1 - slippageFrac);
            exitReason = 'TARGET';
            exitDetail = openPos.t1Hit
              ? `50% T1 + Momentum Target RSI(2)=${curRsi2.toFixed(0)}`
              : `Momentum Target RSI(2)=${curRsi2.toFixed(0)} (+${gainAtr.toFixed(1)} ATR)`;
          } else {
            const rev = checkConfirmedReverse('LONG');
            if (rev) {
              exitUnderlying = bar.close * (1 - slippageFrac);
              exitReason = 'SIGNAL_FLIP';
              exitDetail = rev;
            } else if (barsHeld >= config.maxHoldingBars) {
              exitUnderlying = bar.close * (1 - slippageFrac);
              exitReason = 'TIME_EXIT';
              exitDetail = openPos.t1Hit
                ? `50% T1 + ${config.maxHoldingBars}-bar runner exit`
                : `Max ${config.maxHoldingBars}-bar hold reached`;
            }
          }
        }
      } else {
        const hardCatSl = openPos.initialStopLoss + openPos.atrAtEntry * 1.1;
        if (!openPos.t1Hit && bar.high >= hardCatSl) {
          exitUnderlying = hardCatSl * (1 + slippageFrac);
          exitReason = 'STOP_LOSS';
          exitDetail = `Hard Catastrophe SL hit`;
        } else if (openPos.t1Hit ? bar.high >= openPos.stopLoss : barsHeld >= 1 && bar.close >= openPos.stopLoss) {
          exitUnderlying = (openPos.t1Hit ? openPos.stopLoss : bar.close) * (1 + slippageFrac);
          exitReason = openPos.t1Hit ? 'TARGET' : 'STOP_LOSS';
          exitDetail = openPos.t1Hit
            ? `50% T1 Banked + Breakeven Stop Lock`
            : `Daily Close Stop hit (${openPos.stopLossSource})`;
        } else {
          if (!openPos.t1Hit && bar.low <= openPos.target1) {
            bookPartialAtT1(openPos.target1 * (1 + slippageFrac));
          }
          const gainAtr = (openPos.entryPrice - bar.close) / Math.max(0.01, openPos.atrAtEntry);
          if (bar.low <= openPos.target2) {
            exitUnderlying = openPos.target2 * (1 + slippageFrac);
            exitReason = 'TARGET';
            exitDetail = `T2 Runner Target hit (${openPos.targetSource})`;
          } else if (barsHeld >= 1 && gainAtr >= 0.55 && curRsi2 < 20) {
            exitUnderlying = bar.close * (1 + slippageFrac);
            exitReason = 'TARGET';
            exitDetail = openPos.t1Hit
              ? `50% T1 + Momentum Target RSI(2)=${curRsi2.toFixed(0)}`
              : `Momentum Target RSI(2)=${curRsi2.toFixed(0)} (+${gainAtr.toFixed(1)} ATR)`;
          } else {
            const rev = checkConfirmedReverse('SHORT');
            if (rev) {
              exitUnderlying = bar.close * (1 + slippageFrac);
              exitReason = 'SIGNAL_FLIP';
              exitDetail = rev;
            } else if (barsHeld >= config.maxHoldingBars) {
              exitUnderlying = bar.close * (1 + slippageFrac);
              exitReason = 'TIME_EXIT';
              exitDetail = openPos.t1Hit
                ? `50% T1 + ${config.maxHoldingBars}-bar runner exit`
                : `Max ${config.maxHoldingBars}-bar hold reached`;
            }
          }
        }
      }

      if (exitUnderlying !== null && exitReason !== null) {
        const held = Math.max(1, barsHeld);
        const remQty = openPos.t1Hit ? openPos.quantity * 0.5 : openPos.quantity;
        let remGrossPnl = 0;
        let turnover = 0;
        let optionExitPremium: number | undefined;

        if (tradeMode === 'OPTION' && openPos.optionEntryPremium !== undefined) {
          const rawExitPrem = priceOptionAtSpot(openPos, exitUnderlying, held);
          if (openPos.optionAction === 'SELL') {
            optionExitPremium = round2(rawExitPrem * (1 + slippageFrac));
            remGrossPnl = (openPos.optionEntryPremium - optionExitPremium) * remQty;
          } else {
            optionExitPremium = round2(rawExitPrem * (1 - slippageFrac));
            remGrossPnl = (optionExitPremium - openPos.optionEntryPremium) * remQty;
          }
          turnover = (openPos.optionEntryPremium + optionExitPremium) * openPos.quantity;
        } else {
          remGrossPnl =
            openPos.direction === 'LONG'
              ? (exitUnderlying - openPos.entryPrice) * remQty
              : (openPos.entryPrice - exitUnderlying) * remQty;
          turnover = (openPos.entryPrice + exitUnderlying) * openPos.quantity;
        }

        const grossPnl = openPos.partialGrossPnl + remGrossPnl;
        const costs = config.brokeragePerOrder * (openPos.t1Hit ? 3 : 2) + turnover * taxFrac;
        const netPnl = grossPnl - costs;

        equity += netPnl;
        totalCostsInr += costs;

        trades.push({
          id: `BT-${trades.length + 1}`,
          entryIndex: openPos.entryIndex,
          exitIndex: i,
          entryDate: openPos.entryDate,
          exitDate: bar.time,
          direction: openPos.direction,
          tradeMode,
          entryPrice: round2(openPos.entryPrice),
          exitPrice: round2(exitUnderlying),
          stopLoss: round2(openPos.initialStopLoss),
          stopLossSource: openPos.stopLossSource,
          target: round2(openPos.target1),
          targetSource: openPos.targetSource,
          quantity: openPos.quantity,
          lots: openPos.lots,
          optionAction: openPos.optionAction,
          optionContract: openPos.optionContract,
          optionStrike: openPos.optionStrike,
          optionType: openPos.optionType,
          optionEntryPremium: openPos.optionEntryPremium,
          optionExitPremium,
          grossPnl: round2(grossPnl),
          costs: round2(costs),
          netPnl: round2(netPnl),
          rMultiple: round2(netPnl / Math.max(1, openPos.riskTotalInr)),
          exitReason,
          exitDetail,
          triggerFactors: openPos.triggerFactors,
        });
        openPos = null;
      }
    }

    // 2) Evaluate new entry signal at close of bar i -> execute on bar i+1 open
    if (!openPos && i < candles.length - 1) {
      const e20 = ema20[i];
      const e50 = ema50[i];
      const r = rsi14[i];
      const a = atr14[i];

      if (e20 !== null && e50 !== null && r !== null && a !== null && a > 0) {
        const nextBar = candles[i + 1];
        const riskBudget = Math.max(500, equity * (config.riskPerTradePct / 100));

        // Filter hourly candles up to bar.timestamp for zero-lookahead 1H OB resolution
        const validHourlySlice =
          hourlyCandles && hourlyCandles.length >= 25
            ? hourlyCandles.filter((hb) => hb.timestamp <= bar.timestamp).slice(-140)
            : undefined;

        const buildOpenTrade = (
          direction: 'LONG' | 'SHORT',
          fillPrice: number,
          dailyRaidPrice: number | null,
          triggerFactors: string[]
        ): OpenPos => {
          const histWindow = candles.slice(Math.max(0, i - 60), i + 1);
          const fallbackPivots: YearlyPivots = daySnap?.yearlyPivots ?? {
            pp: fillPrice,
            r1: fillPrice * 1.05,
            s1: fillPrice * 0.95,
            r2: fillPrice * 1.1,
            s2: fillPrice * 0.9,
          };

          const effectiveCustomStrategy = config.customStrategy
            ? {
                ...config.customStrategy,
                slTarget: {
                  ...config.customStrategy.slTarget,
                  atrStopMult: config.atrStopMultiplier,
                  rewardRiskRatio: config.rewardRiskTarget,
                  maxHoldingBars: config.maxHoldingBars,
                },
              }
            : null;

          const resolved = effectiveCustomStrategy
            ? resolveCustomSlTarget({
                direction,
                entryPrice: fillPrice,
                atr: a,
                candles: histWindow,
                hourlyCandles: validHourlySlice,
                yearlyPivots: fallbackPivots,
                dailyRaidPrice,
                strategy: effectiveCustomStrategy,
              })
            : resolveStructuralLevels({
                direction,
                entryPrice: fillPrice,
                atr: a,
                dailyCandles: histWindow,
                hourlyCandles: validHourlySlice,
                yearlyPivots: fallbackPivots,
                dailyRaidPrice,
                dailyObEdge:
                  direction === 'LONG' ? daySnap?.bullObBottom ?? null : daySnap?.bearObTop ?? null,
                atrStopMult: Math.max(2.2, config.atrStopMultiplier),
                rewardRiskTarget: Math.max(1.55, config.rewardRiskTarget),
              });

          const riskDist = Math.max(fillPrice * 0.008, Math.abs(fillPrice - resolved.stopLoss));

          if (tradeMode === 'OPTION') {
            const optAction = resolveOptionAction(optionExecutionMode, triggerFactors);
            let opt = pickAutoOptionStrike(
              fillPrice,
              direction,
              strikeStep,
              a,
              config.symbol,
              optAction
            );
            if (optAction === 'BUY' && taiModules?.optionsStrike.enabled) {
              const optionType: 'CE' | 'PE' = direction === 'LONG' ? 'CE' : 'PE';
              const avgVol =
                histWindow.length > 0
                  ? histWindow.slice(-20).reduce((s, b) => s + b.volume, 0) /
                    Math.min(20, histWindow.length)
                  : 2_000_000;
              const val = selectAndValidateOptionContract({
                symbol: config.symbol,
                currentPrice: fillPrice,
                targetPrice: resolved.target1,
                optionType,
                strikeStep,
                atr: a,
                lotSize,
                avgDailyStockVolume: avgVol,
                config: taiModules.optionsStrike,
              });
              opt = {
                strike: val.selectedStrike,
                optionType,
                optionAction: 'BUY',
                contractLabel: `BUY ${config.symbol} ${val.selectedStrike} ${optionType}`,
                entryPremium: val.estimatedPremium,
              };
            }
            const entryPrem = round2(
              optAction === 'SELL'
                ? opt.entryPremium * (1 - slippageFrac)
                : opt.entryPremium * (1 + slippageFrac)
            );
            const marginPerLot =
              optAction === 'SELL'
                ? Math.max(entryPrem * lotSize * 2, round2(fillPrice * lotSize * 0.18))
                : Math.max(1, entryPrem * lotSize);
            const estRiskPerOptionUnit = Math.max(
              1,
              optAction === 'SELL' ? entryPrem * 0.65 : entryPrem * 0.38
            );
            const riskPerLot = estRiskPerOptionUnit * lotSize;
            const lots = Math.max(
              1,
              Math.min(
                Math.floor((equity * 0.6) / Math.max(1, marginPerLot)),
                Math.floor(riskBudget / Math.max(1, riskPerLot))
              )
            );
            const finalLots = Math.max(1, lots);
            const qty = finalLots * lotSize;
            return {
              direction,
              entryDate: nextBar.time,
              entryIndex: i + 1,
              entryPrice: fillPrice,
              initialStopLoss: resolved.stopLoss,
              stopLoss: resolved.stopLoss,
              stopLossSource: resolved.stopLossSource,
              target1: resolved.target1,
              target2: resolved.target2,
              targetSource: resolved.target1Source,
              atrAtEntry: a,
              t1Hit: false,
              partialGrossPnl: 0,
              quantity: qty,
              lots: finalLots,
              riskPerUnit: estRiskPerOptionUnit,
              riskTotalInr: Math.max(1, riskPerLot * finalLots),
              optionAction: optAction,
              optionContract: opt.contractLabel,
              optionStrike: opt.strike,
              optionType: opt.optionType,
              optionEntryPremium: entryPrem,
              triggerFactors,
            };
          }

          const qty = Math.max(1, Math.floor(riskBudget / riskDist));
          const maxAffordable = Math.max(1, Math.floor((equity * 2.5) / fillPrice));
          const finalQty = Math.min(qty, maxAffordable);
          return {
            direction,
            entryDate: nextBar.time,
            entryIndex: i + 1,
            entryPrice: fillPrice,
            initialStopLoss: resolved.stopLoss,
            stopLoss: resolved.stopLoss,
            stopLossSource: resolved.stopLossSource,
            target1: resolved.target1,
            target2: resolved.target2,
            targetSource: resolved.target1Source,
            atrAtEntry: a,
            t1Hit: false,
            partialGrossPnl: 0,
            quantity: finalQty,
            riskPerUnit: riskDist,
            riskTotalInr: Math.max(1, riskDist * finalQty),
            triggerFactors,
          };
        };

        // Shared Daily RSI Divergence, Daily EMA, Daily Dot, EMA100 Trend & RSI(2) Pullback Filters
        const dayDivBias = daySnap?.rsiDivBias ?? null;
        const dayEma = daySnap?.emaSignal ?? detectEmaInteractionAt(candles, ema20, ema50, i);
        const curE100 = daySnap?.ema100 ?? ema100[i] ?? e50;
        const curRsi2 = daySnap?.rsi2 ?? rsi2[i] ?? 50;
        const prevRsi2 = daySnap?.rsi2Prev ?? rsi2[Math.max(0, i - 1)] ?? 50;
        const isUpRegime = bar.close > curE100 && e50 >= curE100 * 0.992;
        const isDownRegime = bar.close < curE100 && e50 <= curE100 * 1.008;

        if (config.strategyMode === 'CUSTOM_STRATEGY' && config.customStrategy) {
          const cs = config.customStrategy;
          const gDot = daySnap?.greenDot ?? null;
          const rDot = daySnap?.redDot ?? null;
          const bullEmaRev = dayEma.type === 'BULLISH_REVERSAL';
          const bullEmaBrk = dayEma.type === 'BULLISH_BREAKOUT';
          const bearEmaRev = dayEma.type === 'BEARISH_REVERSAL';
          const bearEmaBrk = dayEma.type === 'BEARISH_BREAKOUT';

          // Recent strictly causal Daily / Weekly RSI(6) divergences (within 10 calendar days of bar)
          const barTs = bar.timestamp;
          const tenDaysMs = 12 * 86_400_000;
          const recentTaiDaily = taiDailyDivs
            .filter((d) => {
              const dt = Date.parse(d.confirmTime);
              return Number.isFinite(dt) && dt <= barTs && barTs - dt <= tenDaysMs;
            })
            .at(-1);
          const recentTaiWeekly = taiWeeklyDivs
            .filter((d) => {
              const dt = Date.parse(d.confirmTime);
              return Number.isFinite(dt) && dt <= barTs && barTs - dt <= 28 * 86_400_000;
            })
            .at(-1);
          const combinedDivBias: 'POSITIVE' | 'NEGATIVE' | null =
            recentTaiWeekly?.direction === 'BULLISH' || recentTaiDaily?.direction === 'BULLISH'
              ? 'POSITIVE'
              : recentTaiWeekly?.direction === 'BEARISH' || recentTaiDaily?.direction === 'BEARISH'
                ? 'NEGATIVE'
                : dayDivBias;

          const minDotScore =
            cs.volumeDot.minGrade === 'A+'
              ? 82
              : cs.volumeDot.minGrade === 'A'
                ? 70
                : cs.volumeDot.minGrade === 'B'
                  ? 55
                  : 0;

          const maxObDist = cs.orderBlock.maxDistancePct / 100;
          const hasBullOb =
            daySnap?.hasBullOb ||
            causalChartObs.some(
              (ob) =>
                ob.type === 'BULLISH' &&
                ob.confirmIndex < i &&
                ob.mitigatedAt > i &&
                Math.abs(bar.close - ob.midpoint) / Math.max(1, bar.close) <= maxObDist
            );
          const hasBearOb =
            daySnap?.hasBearOb ||
            causalChartObs.some(
              (ob) =>
                ob.type === 'BEARISH' &&
                ob.confirmIndex < i &&
                ob.mitigatedAt > i &&
                Math.abs(bar.close - ob.midpoint) / Math.max(1, bar.close) <= maxObDist
            );

          // Average 20-bar volume ratio for Alpha volume confirmation
          const volSlice = candles.slice(Math.max(0, i - 20), i);
          const avgVol20 =
            volSlice.length > 0
              ? volSlice.reduce((s, b) => s + b.volume, 0) / volSlice.length
              : Math.max(1, bar.volume);
          const curVolRatio = bar.volume / Math.max(1, avgVol20);

          const alphaCfg = cs.alphaConfig;

          const evaluateAlphaDir = (dir: 'LONG' | 'SHORT') => {
            if (!alphaCfg) return null;
            const isLong = dir === 'LONG';
            const getC = (id: string) => alphaCfg.conditions.find((c) => c.id === id);
            const enabledConds = alphaCfg.conditions.filter((c) => c.enabled);
            const totalW = enabledConds.reduce((s, c) => s + Math.max(0, c.weight), 0) || 100;
            const normW = (id: string) => {
              const c = getC(id);
              if (!c || !c.enabled) return 0;
              return (Math.max(0, c.weight) / totalW) * 100;
            };

            // Causal trend / market direction alignment for single-stock history
            const stockTrendAligned = isLong ? isUpRegime || bar.close > e50 : isDownRegime || bar.close < e50;
            const ret20 =
              i >= 20 ? ((bar.close - candles[i - 20].close) / Math.max(1, candles[i - 20].close)) * 100 : 0;
            const momentumAligned = isLong ? ret20 > -2 : ret20 < 2;

            // Directional RSI(6) divergence veto
            const wantsDiv = isLong ? 'POSITIVE' : 'NEGATIVE';
            const oppDiv = isLong ? 'NEGATIVE' : 'POSITIVE';
            const rsiCond = getC('RSI_DIVERGENCE');
            if (rsiCond?.enabled && combinedDivBias === oppDiv) return null;

            const dot = isLong ? gDot : rDot;
            const volRatioPass = curVolRatio >= alphaCfg.volumeConfirmation.minVolRatio20;
            const volPass = dot !== null || volRatioPass;
            const obPass = isLong ? hasBullOb : hasBearOb;
            const divPass = combinedDivBias === wantsDiv;
            const emaHit = isLong ? bullEmaRev || bullEmaBrk : bearEmaRev || bearEmaBrk;
            const pullbackHit = isLong
              ? curRsi2 < 24 || (r >= 32 && r <= 62 && bar.close >= e50 * 0.98)
              : curRsi2 > 76 || (r >= 38 && r <= 68 && bar.close <= e50 * 1.02);

            // Enforce stock-level mandatory conditions (note: do NOT reject entire history on static sectorQuadrant)
            const volCond = getC('VOLUME_CONFIRMATION');
            const dObCond = getC('DAILY_ORDER_BLOCK');
            const wObCond = getC('WEEKLY_ORDER_BLOCK');
            if (volCond?.enabled && volCond.mandatory && !volPass) return null;
            if (rsiCond?.enabled && rsiCond.mandatory && !divPass) return null;
            if (dObCond?.enabled && dObCond.mandatory && !obPass) return null;

            // Must have at least one actionable price/volume/indicator trigger on this bar
            if (!dot && !divPass && !obPass && !emaHit && !(stockTrendAligned && pullbackHit && volRatioPass)) {
              return null;
            }

            let composite = 0;
            const factors: string[] = [];

            // 1. Market/Trend Direction weight
            if (stockTrendAligned) {
              composite += normW('MARKET_DIRECTION');
              factors.push(isLong ? 'EMA Trend Bullish' : 'EMA Trend Bearish');
            } else if (momentumAligned) {
              composite += normW('MARKET_DIRECTION') * 0.45;
            }

            // 2. Sector Rotation & 3. Stock Rotation weights (causal momentum proxy + static quadrant bonus)
            const secAligned = isLong
              ? cs.sectorRotation.buyAllowedQuadrants.includes(sectorQuadrant)
              : cs.sectorRotation.sellAllowedQuadrants.includes(sectorQuadrant);
            composite += normW('SECTOR_ROTATION') * (secAligned ? 1.0 : momentumAligned ? 0.65 : 0.25);
            composite += normW('STOCK_ROTATION') * (stockTrendAligned && momentumAligned ? 1.0 : momentumAligned ? 0.65 : 0.2);

            // 4. Weekly & 5. Daily Order Blocks
            if (obPass) {
              composite += normW('DAILY_ORDER_BLOCK') + (wObCond?.enabled ? normW('WEEKLY_ORDER_BLOCK') * 0.85 : 0);
              factors.push(isLong ? 'Alpha Bull OB' : 'Alpha Bear OB');
            } else if (emaHit) {
              composite += (normW('DAILY_ORDER_BLOCK') + normW('WEEKLY_ORDER_BLOCK')) * 0.4;
            }

            // 6. Volume Confirmation
            if (dot) {
              composite += normW('VOLUME_CONFIRMATION');
              factors.push(`Royston ${isLong ? 'Green' : 'Red'} Dot (${dot.accuracyScore})`);
            } else if (volRatioPass) {
              composite += normW('VOLUME_CONFIRMATION') * 0.78;
              factors.push(`Vol ${curVolRatio.toFixed(1)}x`);
            }

            // 7. RSI(6) Divergence
            if (divPass) {
              composite += normW('RSI_DIVERGENCE');
              factors.push(`${isLong ? '+' : '-'}RSI(${alphaCfg.rsiDivergence.period}) Div`);
            } else if (pullbackHit) {
              composite += normW('RSI_DIVERGENCE') * 0.5;
            }

            // 8. S/R & EMA Structure
            if (emaHit) {
              composite += normW('SR_LEVELS');
              factors.push(dayEma.label);
            } else if (pullbackHit) {
              composite += normW('SR_LEVELS') * 0.6;
            }

            // 9. Target & SL Feasibility
            if (a / Math.max(1, bar.close) <= (alphaCfg.targetSl.maxStopLossPct / 100) * 1.15) {
              composite += normW('TARGET_SL');
            } else {
              composite += normW('TARGET_SL') * 0.5;
            }

            const finalScore = Math.round(Math.min(100, Math.max(0, composite)));
            if (finalScore < config.minConfluenceScore) return null;

            return {
              score: finalScore,
              factors: [`Alpha Score ${finalScore}`, ...factors].slice(0, 4),
              raidPrice: dot?.price ?? null,
            };
          };

          const evaluateCustomDir = (dir: 'LONG' | 'SHORT') => {
            if (alphaCfg) return evaluateAlphaDir(dir);

            const isLong = dir === 'LONG';
            if (isLong && !cs.buySell.allowBuy) return null;
            if (!isLong && !cs.buySell.allowSell) return null;

            const allowedQuads = isLong
              ? cs.sectorRotation.buyAllowedQuadrants
              : cs.sectorRotation.sellAllowedQuadrants;
            if (cs.sectorRotation.enforceStrictFilter && !allowedQuads.includes(sectorQuadrant)) {
              return null;
            }
            if (isLong && cs.buySell.requirePriceAboveEma20ForBuy && bar.close < e20) return null;
            if (!isLong && cs.buySell.requirePriceBelowEma20ForSell && bar.close > e20) return null;
            if (isLong && cs.buySell.requireUptrendEma100ForBuy && !isUpRegime) return null;

            let triggers = 0;
            let cScore = 24 + (isLong ? (isUpRegime ? 14 : 4) : isDownRegime ? 14 : 4);
            if (allowedQuads.includes(sectorQuadrant)) cScore += 8;
            const factors: string[] = [];

            // Volume Dot
            const dot = isLong ? gDot : rDot;
            const dotOk = dot !== null && dot.accuracyScore >= minDotScore;
            if (cs.volumeDot.mode === 'REQUIRED' && !dotOk) return null;
            if (cs.volumeDot.mode !== 'IGNORE' && dotOk && dot) {
              triggers++;
              cScore += 22;
              factors.push(`1D ${isLong ? 'Green' : 'Red'} Dot (${dot.accuracyScore})`);
            }

            // RSI & Divergence (including confirmed Daily/Weekly RSI(6) divergences)
            const wantsDiv = isLong ? 'POSITIVE' : 'NEGATIVE';
            const oppDiv = isLong ? 'NEGATIVE' : 'POSITIVE';
            if (cs.rsiDivergence.mode === 'DIRECTIONAL_VETO' && combinedDivBias === oppDiv) return null;
            if (cs.rsiDivergence.mode === 'REQUIRED' && combinedDivBias !== wantsDiv) return null;
            if (cs.rsiDivergence.mode !== 'IGNORE' && combinedDivBias === wantsDiv) {
              triggers++;
              cScore += 24;
              factors.push(`${isLong ? '+' : '-'}RSI Div`);
            } else {
              const rsiMin = isLong ? cs.rsiDivergence.buyRsiMin : cs.rsiDivergence.sellRsiMin;
              const rsiMax = isLong ? cs.rsiDivergence.buyRsiMax : cs.rsiDivergence.sellRsiMax;
              if (r < rsiMin || r > rsiMax) {
                if (!(cs.rsiDivergence.useRsi2Pullback && isLong && curRsi2 < 18)) {
                  return null;
                }
              }
              if (cs.rsiDivergence.useRsi2Pullback && isLong && (curRsi2 < 16 || curRsi2 + prevRsi2 < 34)) {
                triggers++;
                cScore += 20;
                factors.push(`RSI(2) Pullback (${curRsi2.toFixed(0)})`);
              } else if (cs.rsiDivergence.useRsi2Pullback && !isLong && curRsi2 > 84) {
                triggers++;
                cScore += 20;
                factors.push(`RSI(2) Exhaustion (${curRsi2.toFixed(0)})`);
              }
            }

            // Order Block
            const obOk = isLong ? hasBullOb : hasBearOb;
            if (cs.orderBlock.mode === 'REQUIRED' && !obOk) return null;
            if (cs.orderBlock.mode !== 'IGNORE' && obOk) {
              triggers++;
              cScore += 18;
              factors.push(isLong ? '1D Bull OB' : '1D Bear OB');
            }

            // EMA Reversal / Breakout
            if (cs.buySell.emaInteractionMode !== 'OFF') {
              const emaHit =
                cs.buySell.emaInteractionMode === 'REVERSAL_ONLY'
                  ? isLong
                    ? bullEmaRev
                    : bearEmaRev
                  : cs.buySell.emaInteractionMode === 'BREAKOUT_ONLY'
                    ? isLong
                      ? bullEmaBrk
                      : bearEmaBrk
                    : isLong
                      ? bullEmaRev || bullEmaBrk
                      : bearEmaRev || bearEmaBrk;
              if (emaHit) {
                triggers++;
                cScore += 16;
                factors.push(dayEma.label);
              }
            }

            if (triggers < cs.buySell.minConditionsToTrigger) return null;
            const finalScore = Math.min(100, Math.round(cScore));
            if (finalScore < config.minConfluenceScore) return null;

            return {
              score: finalScore,
              factors: factors.length > 0 ? [`Score ${finalScore}`, ...factors] : [cs.name],
              raidPrice: dot?.price ?? null,
            };
          };

          const longHit = evaluateCustomDir('LONG');
          const shortHit = evaluateCustomDir('SHORT');
          if (longHit && (!shortHit || longHit.score >= shortHit.score)) {
            openPos = buildOpenTrade(
              'LONG',
              nextBar.open * (1 + slippageFrac),
              longHit.raidPrice,
              longHit.factors
            );
          } else if (shortHit) {
            openPos = buildOpenTrade(
              'SHORT',
              nextBar.open * (1 - slippageFrac),
              shortHit.raidPrice,
              shortHit.factors
            );
          }
        } else if (config.strategyMode === 'ROYSTON_GREEN_DOT') {
          const gDot = daySnap?.greenDot ?? null;
          const rDot = daySnap?.redDot ?? null;
          const bullEmaTrigger =
            dayEma.type === 'BULLISH_REVERSAL' || dayEma.type === 'BULLISH_BREAKOUT';
          const bearEmaTrigger =
            dayEma.type === 'BEARISH_REVERSAL' || dayEma.type === 'BEARISH_BREAKOUT';
          const deepPullbackLong = isUpRegime && (curRsi2 < 12 || curRsi2 + prevRsi2 < 28);
          const controlledPullbackLong = isUpRegime && curRsi2 < 35;

          if (
            controlledPullbackLong &&
            dayDivBias !== 'NEGATIVE' &&
            (deepPullbackLong ||
              (gDot && gDot.accuracyScore >= config.minConfluenceScore) ||
              (dayDivBias === 'POSITIVE' && (bullEmaTrigger || daySnap?.hasBullOb)))
          ) {
            const factors: string[] = [];
            if (gDot) factors.push(`1D Green Dot (${gDot.accuracyScore})`);
            if (deepPullbackLong) factors.push(`1D RSI(2) Pullback (${curRsi2.toFixed(0)})`);
            if (dayDivBias === 'POSITIVE') factors.push('+1D RSI Div');
            if (bullEmaTrigger) factors.push(dayEma.label);
            if (daySnap?.hasBullOb) factors.push('1D Bull OB');
            openPos = buildOpenTrade(
              'LONG',
              nextBar.open * (1 + slippageFrac),
              gDot?.price ?? null,
              factors
            );
          } else if (
            isDownRegime &&
            dayDivBias === 'NEGATIVE' &&
            curRsi2 > 76 &&
            ((rDot && rDot.accuracyScore >= config.minConfluenceScore) ||
              bearEmaTrigger ||
              daySnap?.hasBearOb)
          ) {
            const factors: string[] = [];
            if (rDot) factors.push(`1D Red Dot (${rDot.accuracyScore})`);
            factors.push(`-1D RSI Div (RSI2 ${curRsi2.toFixed(0)})`);
            if (bearEmaTrigger) factors.push(dayEma.label);
            if (daySnap?.hasBearOb) factors.push('1D Bear OB');
            openPos = buildOpenTrade(
              'SHORT',
              nextBar.open * (1 - slippageFrac),
              rDot?.price ?? null,
              factors
            );
          }
        } else {
          // Empirically Upgraded 4-Pillar Confluence + Strictly Causal OB + Trend-Aligned Pullback Engine
          const windowSlice = candles.slice(Math.max(0, i - 60), i + 1);
          const vp = calculateVolumeProfile(windowSlice, 16);

          let longScore = 0;
          let shortScore = 0;
          const longFactors: string[] = [];
          const shortFactors: string[] = [];

          if (daySnap?.greenDot) {
            longScore += 28;
            longFactors.push(`1D Green Dot (${daySnap.greenDot.accuracyScore})`);
          }
          if (daySnap?.redDot) {
            shortScore += 28;
            shortFactors.push(`1D Red Dot (${daySnap.redDot.accuracyScore})`);
          }
          if (dayDivBias === 'POSITIVE') {
            longScore += 26;
            longFactors.push('+1D RSI Div');
          } else if (dayDivBias === 'NEGATIVE') {
            shortScore += 26;
            shortFactors.push('-1D RSI Div');
          }
          if (isUpRegime && (curRsi2 < 14 || curRsi2 + prevRsi2 < 32)) {
            longScore += 28;
            longFactors.push(`Uptrend RSI(2) Pullback (${curRsi2.toFixed(0)})`);
          } else if (isDownRegime && (curRsi2 > 86 || curRsi2 + prevRsi2 > 168)) {
            shortScore += 24;
            shortFactors.push(`Downtrend RSI(2) Rally (${curRsi2.toFixed(0)})`);
          }
          if (dayEma.type === 'BULLISH_REVERSAL' || dayEma.type === 'BULLISH_BREAKOUT') {
            longScore += 20;
            longFactors.push(dayEma.label);
          } else if (dayEma.type === 'BEARISH_REVERSAL' || dayEma.type === 'BEARISH_BREAKOUT') {
            shortScore += 20;
            shortFactors.push(dayEma.label);
          }
          if (sectorQuadrant === 'LEADING' || sectorQuadrant === 'IMPROVING') {
            longScore += 12;
            longFactors.push('Sector Rotation');
          } else {
            shortScore += 12;
            shortFactors.push('Sector Weakness');
          }
          if (vp.pricePosition === 'ABOVE_VAH' || vp.pricePosition === 'INSIDE_VA_UPPER') {
            longScore += 10;
            longFactors.push('Above VP POC');
          } else {
            shortScore += 10;
            shortFactors.push('Below VP POC');
          }
          if (isUpRegime) {
            longScore += 14;
            longFactors.push('EMA100 Uptrend');
          } else if (isDownRegime) {
            shortScore += 12;
            shortFactors.push('EMA100 Downtrend');
          }

          // Strictly causal chart OBs: confirmIndex < i && mitigatedAt > i
          const nearBullOb =
            daySnap?.hasBullOb ||
            causalChartObs.some(
              (ob) =>
                ob.type === 'BULLISH' &&
                ob.confirmIndex < i &&
                ob.mitigatedAt > i &&
                bar.low <= ob.top + a * 0.35 &&
                bar.close >= ob.bottom * 0.99
            );
          const nearBearOb =
            daySnap?.hasBearOb ||
            causalChartObs.some(
              (ob) =>
                ob.type === 'BEARISH' &&
                ob.confirmIndex < i &&
                ob.mitigatedAt > i &&
                bar.high >= ob.bottom - a * 0.35 &&
                bar.close <= ob.top * 1.01
            );
          if (nearBullOb) {
            longScore += 18;
            longFactors.push('1D Bull OB');
          }
          if (nearBearOb) {
            shortScore += 18;
            shortFactors.push('1D Bear OB');
          }

          // Enforce Daily RSI Divergence directional gate + pullback/trend discipline
          if (
            dayDivBias !== 'NEGATIVE' &&
            longScore >= config.minConfluenceScore &&
            longScore > shortScore + 8 &&
            (isUpRegime || curRsi2 < 25 || dayDivBias === 'POSITIVE')
          ) {
            openPos = buildOpenTrade(
              'LONG',
              nextBar.open * (1 + slippageFrac),
              daySnap?.greenDot?.price ?? null,
              longFactors
            );
          } else if (
            isDownRegime &&
            dayDivBias !== 'POSITIVE' &&
            shortScore >= config.minConfluenceScore &&
            shortScore > longScore + 8
          ) {
            openPos = buildOpenTrade(
              'SHORT',
              nextBar.open * (1 - slippageFrac),
              daySnap?.redDot?.price ?? null,
              shortFactors
            );
          }
        }
      }
    }

    // Mark-to-market equity for drawdown curve (accurately handles Option Selling & 50% partial profits)
    let mtm = equity;
    if (openPos) {
      const remQty = openPos.t1Hit ? openPos.quantity * 0.5 : openPos.quantity;
      mtm += openPos.partialGrossPnl;
      if (tradeMode === 'OPTION' && openPos.optionEntryPremium !== undefined) {
        const curPrem = priceOptionAtSpot(openPos, bar.close, Math.max(1, i - openPos.entryIndex));
        mtm +=
          openPos.optionAction === 'SELL'
            ? (openPos.optionEntryPremium - curPrem) * remQty
            : (curPrem - openPos.optionEntryPremium) * remQty;
      } else {
        mtm +=
          openPos.direction === 'LONG'
            ? (bar.close - openPos.entryPrice) * remQty
            : (openPos.entryPrice - bar.close) * remQty;
      }
    }

    if (mtm > peakEquity) peakEquity = mtm;
    const ddPct = peakEquity > 0 ? ((peakEquity - mtm) / peakEquity) * 100 : 0;
    if (ddPct > maxDrawdownPct) maxDrawdownPct = ddPct;

    if (prevEquity > 0) {
      dailyReturns.push((mtm - prevEquity) / prevEquity);
    }
    prevEquity = mtm;

    equityCurve.push({
      date: bar.time,
      equity: round2(mtm),
      benchmarkEquity: round2(config.initialCapital * (bar.close / benchmarkStart)),
      drawdownPct: round2(-ddPct),
    });
  }

  const finalEquity =
    equityCurve.length > 0 ? equityCurve[equityCurve.length - 1].equity : config.initialCapital;
  const totalReturnPct = round2(
    ((finalEquity - config.initialCapital) / config.initialCapital) * 100
  );
  const benchmarkReturnPct = round2(
    ((candles[candles.length - 1].close - benchmarkStart) / benchmarkStart) * 100
  );

  const years = Math.max(0.25, (candles.length - startBar) / 252);
  const cagrPct = round2((Math.pow(Math.max(0.01, finalEquity / config.initialCapital), 1 / years) - 1) * 100);

  const meanRet =
    dailyReturns.length > 0
      ? dailyReturns.reduce((s, r) => s + r, 0) / dailyReturns.length
      : 0;
  const variance =
    dailyReturns.length > 1
      ? dailyReturns.reduce((s, r) => s + Math.pow(r - meanRet, 2), 0) / (dailyReturns.length - 1)
      : 0;
  const stdDev = Math.sqrt(variance);
  const sharpeRatio = stdDev > 0 ? round2((meanRet / stdDev) * Math.sqrt(252)) : 0;

  const downside = dailyReturns.filter((r) => r < 0);
  const downVar =
    downside.length > 1
      ? downside.reduce((s, r) => s + r * r, 0) / downside.length
      : 0;
  const downDev = Math.sqrt(downVar);
  const sortinoRatio = downDev > 0 ? round2((meanRet / downDev) * Math.sqrt(252)) : sharpeRatio;

  const winners = trades.filter((t) => t.netPnl > 0);
  const losers = trades.filter((t) => t.netPnl <= 0);
  const grossWin = winners.reduce((s, t) => s + t.netPnl, 0);
  const grossLoss = Math.abs(losers.reduce((s, t) => s + t.netPnl, 0));

  const winRatePct = trades.length > 0 ? round2((winners.length / trades.length) * 100) : 0;
  const profitFactor =
    grossLoss > 0 ? round2(grossWin / grossLoss) : grossWin > 0 ? 9.99 : 0;
  const expectancyInr =
    trades.length > 0
      ? round2(trades.reduce((s, t) => s + t.netPnl, 0) / trades.length)
      : 0;
  const avgRMultiple =
    trades.length > 0
      ? round2(trades.reduce((s, t) => s + t.rMultiple, 0) / trades.length)
      : 0;

  return {
    config,
    totalReturnPct,
    benchmarkReturnPct,
    cagrPct,
    sharpeRatio,
    sortinoRatio,
    maxDrawdownPct: round2(maxDrawdownPct),
    winRatePct,
    profitFactor,
    expectancyInr,
    avgRMultiple,
    totalTrades: trades.length,
    totalCostsInr: round2(totalCostsInr),
    equityCurve,
    trades,
  };
}
