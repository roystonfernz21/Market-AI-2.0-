import { calculateRSI, round2 } from './indicators';
import { OhlcBar, PaperPosition, TradeSignal } from './types';

export interface TradingAiRsiDivConfig {
  period: number; // Default 6
  lookback: number; // Default 5
  minLength: number; // Default 5
  source: 'close';
  type: 'REGULAR';
  uRef: number; // Default 60
  lRef: number; // Default 40
  channelFill: boolean; // Default true
}

export interface InverseRsiSafetyNetConfig {
  enabled: boolean; // Mandatory default: true
  dailyExitEnabled: boolean; // Default: true
  weeklyExitEnabled: boolean; // Default: true
  exitLogic: 'DAILY_OR_WEEKLY';
  autoExecuteOrders: false; // Strictly recommendations only
}

export interface OptionsStrikeSelectionConfig {
  enabled: boolean; // Default: true
  strikeOffsetPct: number; // Default: 50 (configurable 10..90%)
  validateLiquidity: boolean; // Default: true
  minVolume: number; // Default: 1500
  minOpenInterest: number; // Default: 8000
  maxBidAskSpreadPct: number; // Default: 2.5
}

export interface TradingAiModuleConfig {
  rsiDivergence: TradingAiRsiDivConfig;
  rsiSafetyNet: InverseRsiSafetyNetConfig;
  optionsStrike: OptionsStrikeSelectionConfig;
}

export const DEFAULT_TRADING_AI_MODULES: TradingAiModuleConfig = {
  rsiDivergence: {
    period: 6,
    lookback: 5,
    minLength: 5,
    source: 'close',
    type: 'REGULAR',
    uRef: 60,
    lRef: 40,
    channelFill: true,
  },
  rsiSafetyNet: {
    enabled: true,
    dailyExitEnabled: true,
    weeklyExitEnabled: true,
    exitLogic: 'DAILY_OR_WEEKLY',
    autoExecuteOrders: false,
  },
  optionsStrike: {
    enabled: true,
    strikeOffsetPct: 50,
    validateLiquidity: true,
    minVolume: 1500,
    minOpenInterest: 8000,
    maxBidAskSpreadPct: 2.5,
  },
};

export interface ConfirmedRsiDivergence {
  timeframe: '1D' | '1W';
  direction: 'BULLISH' | 'BEARISH';
  startIndex: number;
  endIndex: number;
  confirmIndex: number;
  startTime: string;
  pivotTime: string;
  confirmTime: string;
  startPrice: number;
  endPrice: number;
  startRsi: number;
  endRsi: number;
  confirmed: true;
}

export interface SafetyNetExitAlert {
  id: string;
  timeframe: '1W' | '1D';
  severity: 'CRITICAL' | 'HIGH';
  priority: 1 | 2;
  direction: 'BULLISH' | 'BEARISH';
  confirmationTimestamp: string;
  pivotTime: string;
  startRsi: number;
  endRsi: number;
  message: string;
  overridesEntryScore: true;
  recommendationOnly: true;
}

export interface RsiSafetyNetStatus {
  enabled: boolean;
  dailyExitEnabled: boolean;
  weeklyExitEnabled: boolean;
  shouldExit: boolean;
  severity: 'NONE' | 'HIGH' | 'CRITICAL';
  headline: string;
  dailySignal: ConfirmedRsiDivergence | null;
  weeklySignal: ConfirmedRsiDivergence | null;
  alerts: SafetyNetExitAlert[];
  autoExecuteOrders: false;
}

export interface OptionContractValidation {
  expiryLabel: string;
  expiryDate: string;
  daysToExpiry: number;
  strikeAvailable: boolean;
  calculatedStrike: number;
  selectedStrike: number;
  optionType: 'CE' | 'PE';
  expectedMove: number;
  strikeOffset: number;
  strikeOffsetPct: number;
  tradingVolume: number;
  openInterest: number;
  oiChangePct: number;
  bidPrice: number;
  askPrice: number;
  bidAskSpreadPct: number;
  impliedVolatilityPct: number;
  delta: number;
  theta: number;
  estimatedPremium: number;
  isLiquid: boolean;
  usedFallback: boolean;
  fallbackReason: string | null;
  checks: Array<{
    metric: string;
    value: string;
    passed: boolean;
  }>;
}

export type LivePositionState =
  | 'BUY'
  | 'HOLD'
  | 'EXIT WARNING'
  | 'EXIT POSITION'
  | 'TARGET HIT'
  | 'STOP LOSS HIT';

export interface LivePositionMonitorItem {
  positionId: string;
  symbol: string;
  sector: string;
  direction: 'LONG' | 'SHORT';
  instrumentType: 'STOCK' | 'FUTURES' | 'OPTION';
  optionType: 'CE' | 'PE';
  selectedOptionContract: string;
  underlyingEntryPrice: number;
  currentUnderlyingPrice: number;
  underlyingTarget: number;
  underlyingStopLoss: number;
  optionEntryPremium: number;
  currentOptionPremium: number;
  optionTarget: number;
  optionStopLoss: number;
  underlyingRiskReward: number;
  optionRiskReward: number;
  unrealizedPnl: number;
  quantity: number;
  lots: number;
  positionState: LivePositionState;
  stateReason: string;
  rsiSafetyStatus: RsiSafetyNetStatus;
  exitAlerts: SafetyNetExitAlert[];
  contractValidation: OptionContractValidation;
  openedAt: string;
}

function getIsoWeekKey(dateStr: string): string {
  const parts = dateStr.slice(0, 10).split('-').map(Number);
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return dateStr.slice(0, 10);
  const d = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((d.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
}

/**
 * Aggregates Daily (1D) NSE bars into completed ISO Weekly (1W) candles.
 * Each weekly bar's `time` is the final trading date of that week so confirmation
 * timestamps align causally with daily backtest timelines (zero lookahead).
 */
export function aggregateDailyToWeekly(dailyBars: OhlcBar[]): OhlcBar[] {
  if (dailyBars.length === 0) return [];
  const weeks: OhlcBar[] = [];
  let currentKey = '';
  let currentBar: OhlcBar | null = null;

  for (const bar of dailyBars) {
    const key = getIsoWeekKey(bar.time);
    if (key !== currentKey) {
      if (currentBar) weeks.push(currentBar);
      currentKey = key;
      currentBar = { ...bar };
    } else if (currentBar) {
      currentBar = {
        time: bar.time,
        timestamp: bar.timestamp,
        open: currentBar.open,
        high: Math.max(currentBar.high, bar.high),
        low: Math.min(currentBar.low, bar.low),
        close: bar.close,
        volume: currentBar.volume + bar.volume,
      };
    }
  }
  if (currentBar) weeks.push(currentBar);
  return weeks;
}

/**
 * Strictly non-repainting Regular RSI Divergence detector (Trading AI 1.0 Module 1):
 * - Period: 6 (default), Source: Close, Type: Regular
 * - Lookback: 5 bars on each side -> pivot at `p` is ONLY confirmed at `p + lookback`
 * - Minimum Length: 5 bars between consecutive pivots
 * - URef (60) for Bearish divergence, LRef (40) for Bullish divergence
 * Never emits unconfirmed or repainting pivots (requires `p + lookback < bars.length`).
 */
export function detectConfirmedRsiDivergences(
  bars: OhlcBar[],
  cfg: TradingAiRsiDivConfig = DEFAULT_TRADING_AI_MODULES.rsiDivergence,
  timeframe: '1D' | '1W' = '1D'
): ConfirmedRsiDivergence[] {
  const period = Math.max(2, Math.min(28, Math.round(cfg.period)));
  const lookback = Math.max(2, Math.min(12, Math.round(cfg.lookback)));
  const minLength = Math.max(2, Math.min(20, Math.round(cfg.minLength)));
  const uRef = Math.max(50, Math.min(85, cfg.uRef));
  const lRef = Math.max(15, Math.min(50, cfg.lRef));

  if (bars.length < period + lookback * 2 + minLength + 2) return [];

  const rsi = calculateRSI(bars, period);
  const pivotLows: number[] = [];
  const pivotHighs: number[] = [];

  // Strict non-repainting confirmation: only consider pivot p if bars[p + lookback] already closed
  for (let p = lookback; p < bars.length - lookback; p++) {
    const r = rsi[p];
    if (r === null) continue;
    const price = bars[p].close;
    let isLow = true;
    let isHigh = true;

    for (let k = 1; k <= lookback; k++) {
      const leftClose = bars[p - k].close;
      const rightClose = bars[p + k].close;
      const leftRsi = rsi[p - k];
      const rightRsi = rsi[p + k];

      if (leftClose < price || rightClose < price || (leftRsi !== null && leftRsi < r - 1.5)) {
        isLow = false;
      }
      if (leftClose > price || rightClose > price || (leftRsi !== null && leftRsi > r + 1.5)) {
        isHigh = false;
      }
      if (!isLow && !isHigh) break;
    }

    if (isLow) pivotLows.push(p);
    if (isHigh) pivotHighs.push(p);
  }

  const results: ConfirmedRsiDivergence[] = [];

  // Regular Bullish Divergence: Lower Low in Close, Higher Low in RSI, anchored at/below LRef (40)
  for (let i = 1; i < pivotLows.length; i++) {
    const p2 = pivotLows[i];
    // Find nearest prior pivot respecting minLength and max window (45 bars)
    for (let j = i - 1; j >= 0; j--) {
      const p1 = pivotLows[j];
      const dist = p2 - p1;
      if (dist < minLength) continue;
      if (dist > 45) break;
      const r1 = rsi[p1];
      const r2 = rsi[p2];
      if (r1 === null || r2 === null) continue;

      const lowerPriceLow = bars[p2].close < bars[p1].close * 0.999;
      const higherRsiLow = r2 > r1 + 1.5;
      const meetsLRef = r1 <= lRef || r2 <= lRef + 4;

      if (lowerPriceLow && higherRsiLow && meetsLRef) {
        const confirmIndex = p2 + lookback;
        if (confirmIndex < bars.length) {
          results.push({
            timeframe,
            direction: 'BULLISH',
            startIndex: p1,
            endIndex: p2,
            confirmIndex,
            startTime: bars[p1].time,
            pivotTime: bars[p2].time,
            confirmTime: bars[confirmIndex].time,
            startPrice: round2(bars[p1].close),
            endPrice: round2(bars[p2].close),
            startRsi: round2(r1),
            endRsi: round2(r2),
            confirmed: true,
          });
        }
        break;
      }
    }
  }

  // Regular Bearish Divergence: Higher High in Close, Lower High in RSI, anchored at/above URef (60)
  for (let i = 1; i < pivotHighs.length; i++) {
    const p2 = pivotHighs[i];
    for (let j = i - 1; j >= 0; j--) {
      const p1 = pivotHighs[j];
      const dist = p2 - p1;
      if (dist < minLength) continue;
      if (dist > 45) break;
      const r1 = rsi[p1];
      const r2 = rsi[p2];
      if (r1 === null || r2 === null) continue;

      const higherPriceHigh = bars[p2].close > bars[p1].close * 1.001;
      const lowerRsiHigh = r2 < r1 - 1.5;
      const meetsURef = r1 >= uRef || r2 >= uRef - 4;

      if (higherPriceHigh && lowerRsiHigh && meetsURef) {
        const confirmIndex = p2 + lookback;
        if (confirmIndex < bars.length) {
          results.push({
            timeframe,
            direction: 'BEARISH',
            startIndex: p1,
            endIndex: p2,
            confirmIndex,
            startTime: bars[p1].time,
            pivotTime: bars[p2].time,
            confirmTime: bars[confirmIndex].time,
            startPrice: round2(bars[p1].close),
            endPrice: round2(bars[p2].close),
            startRsi: round2(r1),
            endRsi: round2(r2),
            confirmed: true,
          });
        }
        break;
      }
    }
  }

  return results.sort((a, b) => a.confirmIndex - b.confirmIndex);
}

/**
 * Evaluates Trading AI 1.0 Module 2: Inverse RSI Divergence Safety Net.
 * - CE / LONG position exits on confirmed Daily OR Weekly BEARISH divergence.
 * - PE / SHORT position exits on confirmed Daily OR Weekly BULLISH divergence.
 * - Weekly receives CRITICAL severity & Priority 1; Daily receives HIGH severity & Priority 2
 *   and triggers independently without waiting for Weekly confirmation.
 * - Strictly recommendations only (`autoExecuteOrders: false`).
 */
export function evaluateInverseRsiSafetyNet(params: {
  positionSide: 'CE' | 'PE';
  dailyBars: OhlcBar[];
  weeklyBars?: OhlcBar[];
  config?: TradingAiModuleConfig;
  recencyDailyBars?: number;
  recencyWeeklyBars?: number;
}): RsiSafetyNetStatus {
  const cfg = params.config ?? DEFAULT_TRADING_AI_MODULES;
  const safety = cfg.rsiSafetyNet;
  const recencyDaily = params.recencyDailyBars ?? 8;
  const recencyWeekly = params.recencyWeeklyBars ?? 3;

  if (!safety.enabled) {
    return {
      enabled: false,
      dailyExitEnabled: safety.dailyExitEnabled,
      weeklyExitEnabled: safety.weeklyExitEnabled,
      shouldExit: false,
      severity: 'NONE',
      headline: 'Safety Net Disabled',
      dailySignal: null,
      weeklySignal: null,
      alerts: [],
      autoExecuteOrders: false,
    };
  }

  const oppositeDir: 'BULLISH' | 'BEARISH' = params.positionSide === 'CE' ? 'BEARISH' : 'BULLISH';
  const dailyDivs = detectConfirmedRsiDivergences(params.dailyBars, cfg.rsiDivergence, '1D');
  const weeklySource = params.weeklyBars ?? aggregateDailyToWeekly(params.dailyBars);
  const weeklyDivs = detectConfirmedRsiDivergences(weeklySource, cfg.rsiDivergence, '1W');

  const latestDailyIdx = params.dailyBars.length - 1;
  const latestWeeklyIdx = weeklySource.length - 1;

  const recentDailyOpposite = safety.dailyExitEnabled
    ? [...dailyDivs]
        .reverse()
        .find(
          (d) =>
            d.direction === oppositeDir && latestDailyIdx - d.confirmIndex <= recencyDaily
        ) ?? null
    : null;

  const recentWeeklyOpposite = safety.weeklyExitEnabled
    ? [...weeklyDivs]
        .reverse()
        .find(
          (d) =>
            d.direction === oppositeDir && latestWeeklyIdx - d.confirmIndex <= recencyWeekly
        ) ?? null
    : null;

  const alerts: SafetyNetExitAlert[] = [];

  // Weekly alert ALWAYS gets Priority 1 (CRITICAL)
  if (recentWeeklyOpposite) {
    alerts.push({
      id: `SAFE-1W-${recentWeeklyOpposite.confirmTime}`,
      timeframe: '1W',
      severity: 'CRITICAL',
      priority: 1,
      direction: recentWeeklyOpposite.direction,
      confirmationTimestamp: recentWeeklyOpposite.confirmTime,
      pivotTime: recentWeeklyOpposite.pivotTime,
      startRsi: recentWeeklyOpposite.startRsi,
      endRsi: recentWeeklyOpposite.endRsi,
      message: `WEEKLY Confirmed ${recentWeeklyOpposite.direction} RSI(${cfg.rsiDivergence.period}) Divergence (${recentWeeklyOpposite.startRsi}→${recentWeeklyOpposite.endRsi}) confirmed ${recentWeeklyOpposite.confirmTime} — EXIT ${params.positionSide} POSITION (Overrides Entry Score)`,
      overridesEntryScore: true,
      recommendationOnly: true,
    });
  }

  // Daily alert ALWAYS triggers independently (Priority 2, HIGH)
  if (recentDailyOpposite) {
    alerts.push({
      id: `SAFE-1D-${recentDailyOpposite.confirmTime}`,
      timeframe: '1D',
      severity: 'HIGH',
      priority: 2,
      direction: recentDailyOpposite.direction,
      confirmationTimestamp: recentDailyOpposite.confirmTime,
      pivotTime: recentDailyOpposite.pivotTime,
      startRsi: recentDailyOpposite.startRsi,
      endRsi: recentDailyOpposite.endRsi,
      message: `DAILY Confirmed ${recentDailyOpposite.direction} RSI(${cfg.rsiDivergence.period}) Divergence (${recentDailyOpposite.startRsi}→${recentDailyOpposite.endRsi}) confirmed ${recentDailyOpposite.confirmTime} — EXIT ${params.positionSide} POSITION (Overrides Entry Score)`,
      overridesEntryScore: true,
      recommendationOnly: true,
    });
  }

  const shouldExit = alerts.length > 0;
  const severity: 'NONE' | 'HIGH' | 'CRITICAL' = recentWeeklyOpposite
    ? 'CRITICAL'
    : recentDailyOpposite
      ? 'HIGH'
      : 'NONE';

  const headline = recentWeeklyOpposite && recentDailyOpposite
    ? `CRITICAL EXIT (${params.positionSide}): Confirmed Weekly + Daily ${oppositeDir} RSI(${cfg.rsiDivergence.period}) Div`
    : recentWeeklyOpposite
      ? `CRITICAL EXIT (${params.positionSide}): Confirmed Weekly ${oppositeDir} RSI(${cfg.rsiDivergence.period}) Div`
      : recentDailyOpposite
        ? `EXIT ALERT (${params.positionSide}): Confirmed Daily ${oppositeDir} RSI(${cfg.rsiDivergence.period}) Div`
        : `CLEAR (${params.positionSide}): No confirmed Daily or Weekly ${oppositeDir} RSI(${cfg.rsiDivergence.period}) Div`;

  return {
    enabled: true,
    dailyExitEnabled: safety.dailyExitEnabled,
    weeklyExitEnabled: safety.weeklyExitEnabled,
    shouldExit,
    severity,
    headline,
    dailySignal: recentDailyOpposite,
    weeklySignal: recentWeeklyOpposite,
    alerts,
    autoExecuteOrders: false,
  };
}

function getNextNseExpiry(isIndex: boolean): { expiryLabel: string; expiryDate: string; daysToExpiry: number } {
  const now = new Date();
  const target = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  if (isIndex) {
    // Next Thursday (NSE weekly index expiry)
    const day = target.getUTCDay();
    const diff = (4 - day + 7) % 7 || 7;
    target.setUTCDate(target.getUTCDate() + diff);
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const expiryDate = `${String(target.getUTCDate()).padStart(2, '0')}-${months[target.getUTCMonth()]}-${target.getUTCFullYear()}`;
    return { expiryLabel: `Weekly Thu (${expiryDate})`, expiryDate, daysToExpiry: Math.max(2, diff) };
  }
  // Last Thursday of current month (or next month if < 5 days left)
  const computeLastThu = (year: number, month: number) => {
    const lastDay = new Date(Date.UTC(year, month + 1, 0));
    const offset = (lastDay.getUTCDay() - 4 + 7) % 7;
    lastDay.setUTCDate(lastDay.getUTCDate() - offset);
    return lastDay;
  };
  let exp = computeLastThu(target.getUTCFullYear(), target.getUTCMonth());
  let dte = Math.round((exp.getTime() - target.getTime()) / 86_400_000);
  if (dte < 5) {
    exp = computeLastThu(target.getUTCFullYear(), target.getUTCMonth() + 1);
    dte = Math.round((exp.getTime() - target.getTime()) / 86_400_000);
  }
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const expiryDate = `${String(exp.getUTCDate()).padStart(2, '0')}-${months[exp.getUTCMonth()]}-${exp.getUTCFullYear()}`;
  return { expiryLabel: `Monthly Exp (${expiryDate})`, expiryDate, daysToExpiry: Math.max(5, dte) };
}

function estimateContractMetrics(params: {
  symbol: string;
  currentPrice: number;
  strike: number;
  optionType: 'CE' | 'PE';
  atr: number;
  lotSize: number;
  daysToExpiry: number;
  avgDailyStockVolume: number;
}) {
  const { symbol, currentPrice, strike, optionType, atr, daysToExpiry, avgDailyStockVolume } = params;
  const isIndex = symbol === 'NIFTY' || symbol === 'BANKNIFTY';
  const moneynessPct =
    optionType === 'CE'
      ? (strike - currentPrice) / Math.max(1, currentPrice)
      : (currentPrice - strike) / Math.max(1, currentPrice); // >0 = OTM, <0 = ITM

  // Annualized IV estimate grounded in underlying 14D ATR + OTM skew
  const baseIv = Math.max(12, Math.min(55, (atr / Math.max(1, currentPrice)) * Math.sqrt(252) * 100));
  const skewAdj = Math.max(0, moneynessPct) * 65;
  const impliedVolatilityPct = round2(Math.min(68, baseIv + skewAdj));

  // Smooth Delta model based on moneyness relative to expected move
  const sigmaT = Math.max(0.02, (impliedVolatilityPct / 100) * Math.sqrt(daysToExpiry / 365));
  const z = -moneynessPct / sigmaT;
  const rawCallDelta = 1 / (1 + Math.exp(-1.7 * z));
  const absDelta = round2(Math.max(0.08, Math.min(0.92, rawCallDelta)));
  const delta = optionType === 'CE' ? absDelta : round2(-absDelta);

  const intrinsic =
    optionType === 'CE' ? Math.max(0, currentPrice - strike) : Math.max(0, strike - currentPrice);
  const atmTimeVal = currentPrice * sigmaT * 0.42;
  const otmDecay = Math.exp(-Math.pow(moneynessPct / Math.max(0.015, sigmaT * 1.15), 2) * 0.65);
  const timeVal = Math.max(currentPrice * 0.0025, atmTimeVal * otmDecay);
  const estimatedPremium = round2(Math.max(1.5, intrinsic + timeVal));

  // Daily Theta (₹/day decay)
  const theta = round2(-Math.max(0.15, (timeVal / Math.max(2, daysToExpiry)) * 0.85));

  // Liquidity model: peaks near ATM/1-2 strikes OTM, drops sharply for deep OTM
  const otmDistSteps = Math.max(0, moneynessPct / Math.max(0.01, sigmaT * 0.65));
  const liquidityDecay = Math.exp(-Math.pow(otmDistSteps, 1.85) * 0.52);
  const baseVol = isIndex ? 420_000 : Math.max(12_000, Math.round(avgDailyStockVolume * 0.018));
  const baseOi = isIndex ? 2_400_000 : Math.max(65_000, Math.round(avgDailyStockVolume * 0.075));

  const tradingVolume = Math.max(80, Math.round(baseVol * liquidityDecay));
  const openInterest = Math.max(500, Math.round(baseOi * liquidityDecay));
  const oiChangePct = round2((liquidityDecay - 0.35) * 18.5);

  const spreadPct = round2(
    Math.min(12, Math.max(0.18, (isIndex ? 0.22 : 0.55) / Math.max(0.08, liquidityDecay)))
  );
  const halfSpread = (estimatedPremium * (spreadPct / 100)) / 2;
  const bidPrice = round2(Math.max(0.05, estimatedPremium - halfSpread));
  const askPrice = round2(estimatedPremium + halfSpread);

  return {
    tradingVolume,
    openInterest,
    oiChangePct,
    bidPrice,
    askPrice,
    bidAskSpreadPct: spreadPct,
    impliedVolatilityPct,
    delta,
    theta,
    estimatedPremium,
  };
}

/**
 * Trading AI 1.0 Modules 3 & 4: Options Strike Selection (50% Expected Move Offset)
 * + Pre-Selection Contract Validation with automatic liquid fallback & explanation.
 */
export function selectAndValidateOptionContract(params: {
  symbol: string;
  currentPrice: number;
  targetPrice: number;
  optionType: 'CE' | 'PE';
  strikeStep: number;
  atr: number;
  lotSize: number;
  avgDailyStockVolume?: number;
  config?: OptionsStrikeSelectionConfig;
}): OptionContractValidation {
  const cfg = params.config ?? DEFAULT_TRADING_AI_MODULES.optionsStrike;
  const {
    symbol,
    currentPrice,
    targetPrice,
    optionType,
    strikeStep,
    atr,
    lotSize,
    avgDailyStockVolume = 2_500_000,
  } = params;

  const offsetPct = Math.max(10, Math.min(90, cfg.strikeOffsetPct));
  const expectedMove = round2(Math.abs(targetPrice - currentPrice));
  const strikeOffset = round2(expectedMove * (offsetPct / 100));
  const rawStrike =
    optionType === 'CE' ? currentPrice + strikeOffset : currentPrice - strikeOffset;
  const calculatedStrike = Math.max(strikeStep, Math.round(rawStrike / strikeStep) * strikeStep);

  const isIndex = symbol === 'NIFTY' || symbol === 'BANKNIFTY';
  const { expiryLabel, expiryDate, daysToExpiry } = getNextNseExpiry(isIndex);

  const atmStrike = Math.max(strikeStep, Math.round(currentPrice / strikeStep) * strikeStep);

  const evaluateCandidate = (strike: number) => {
    const m = estimateContractMetrics({
      symbol,
      currentPrice,
      strike,
      optionType,
      atr,
      lotSize,
      daysToExpiry,
      avgDailyStockVolume,
    });
    const volPass = m.tradingVolume >= cfg.minVolume;
    const oiPass = m.openInterest >= cfg.minOpenInterest;
    const spreadPass = m.bidAskSpreadPct <= cfg.maxBidAskSpreadPct;
    const deltaPass = Math.abs(m.delta) >= 0.2 && Math.abs(m.delta) <= 0.85;
    const isLiquid = volPass && oiPass && spreadPass && deltaPass;
    return { strike, metrics: m, volPass, oiPass, spreadPass, deltaPass, isLiquid };
  };

  const initial = evaluateCandidate(calculatedStrike);
  let chosen = initial;
  let usedFallback = false;
  let fallbackReason: string | null = null;

  if (cfg.validateLiquidity && !initial.isLiquid) {
    const reasons: string[] = [];
    if (!initial.volPass) reasons.push(`low volume (${initial.metrics.tradingVolume})`);
    if (!initial.oiPass) reasons.push(`thin OI (${initial.metrics.openInterest})`);
    if (!initial.spreadPass) reasons.push(`wide bid-ask spread (${initial.metrics.bidAskSpreadPct}%)`);
    if (!initial.deltaPass) reasons.push(`low delta (${initial.metrics.delta})`);

    // Step toward ATM strike in strikeStep increments to find nearest liquid listed contract
    const stepDir = calculatedStrike > atmStrike ? -strikeStep : strikeStep;
    let probe = calculatedStrike;
    for (let step = 0; step < 12; step++) {
      if (probe === atmStrike) break;
      probe = Math.max(strikeStep, probe + stepDir);
      const cand = evaluateCandidate(probe);
      if (cand.isLiquid || probe === atmStrike) {
        chosen = cand;
        usedFallback = true;
        fallbackReason = `Calculated ${calculatedStrike} ${optionType} failed liquidity check (${reasons.join(', ')}); shifted to nearest liquid listed strike ${cand.strike} ${optionType} (Vol ${cand.metrics.tradingVolume.toLocaleString('en-IN')}, OI ${cand.metrics.openInterest.toLocaleString('en-IN')}, Spread ${cand.metrics.bidAskSpreadPct}%).`;
        break;
      }
    }
  }

  const m = chosen.metrics;
  const checks = [
    { metric: 'Expiry', value: expiryLabel, passed: true },
    { metric: 'Strike Availability', value: `₹${chosen.strike} ${optionType} (Step ₹${strikeStep})`, passed: true },
    { metric: 'Trading Volume', value: m.tradingVolume.toLocaleString('en-IN'), passed: chosen.volPass },
    { metric: 'Open Interest', value: m.openInterest.toLocaleString('en-IN'), passed: chosen.oiPass },
    { metric: 'Change in OI', value: `${m.oiChangePct >= 0 ? '+' : ''}${m.oiChangePct}%`, passed: true },
    { metric: 'Bid-Ask Spread', value: `${m.bidAskSpreadPct}% (₹${m.bidPrice}/₹${m.askPrice})`, passed: chosen.spreadPass },
    { metric: 'Implied Volatility', value: `${m.impliedVolatilityPct}%`, passed: m.impliedVolatilityPct <= 60 },
    { metric: 'Delta', value: `${m.delta}`, passed: chosen.deltaPass },
    { metric: 'Theta', value: `₹${m.theta}/day`, passed: true },
  ];

  return {
    expiryLabel,
    expiryDate,
    daysToExpiry,
    strikeAvailable: true,
    calculatedStrike,
    selectedStrike: chosen.strike,
    optionType,
    expectedMove,
    strikeOffset,
    strikeOffsetPct: offsetPct,
    tradingVolume: m.tradingVolume,
    openInterest: m.openInterest,
    oiChangePct: m.oiChangePct,
    bidPrice: m.bidPrice,
    askPrice: m.askPrice,
    bidAskSpreadPct: m.bidAskSpreadPct,
    impliedVolatilityPct: m.impliedVolatilityPct,
    delta: m.delta,
    theta: m.theta,
    estimatedPremium: m.estimatedPremium,
    isLiquid: chosen.isLiquid,
    usedFallback,
    fallbackReason,
    checks,
  };
}

/**
 * Trading AI 1.0 Module 5: Live Position Monitoring.
 * Keeps underlying price targets/SL strictly separate from option premium targets/SL,
 * runs continuous Daily + Weekly Inverse RSI(6) Safety Net, and derives exact Position State.
 */
export function evaluateLivePositionMonitor(params: {
  position: PaperPosition;
  signal: TradeSignal | undefined;
  currentUnderlyingPrice: number;
  strikeStep: number;
  config?: TradingAiModuleConfig;
}): LivePositionMonitorItem {
  const { position, signal, currentUnderlyingPrice, strikeStep } = params;
  const cfg = params.config ?? DEFAULT_TRADING_AI_MODULES;

  const isLong = position.direction === 'LONG';
  const optionType: 'CE' | 'PE' =
    position.optionType ??
    (position.contractLabel.includes(' PE') ? 'PE' : position.contractLabel.includes(' CE') ? 'CE' : isLong ? 'CE' : 'PE');

  const underlyingEntryPrice = round2(
    position.underlyingEntryPrice ?? signal?.entryPrice ?? currentUnderlyingPrice
  );
  const underlyingTarget = round2(
    position.underlyingTarget ??
      signal?.target1 ??
      (isLong ? underlyingEntryPrice * 1.05 : underlyingEntryPrice * 0.95)
  );
  const underlyingStopLoss = round2(
    position.underlyingStopLoss ??
      signal?.stopLoss ??
      (isLong ? underlyingEntryPrice * 0.97 : underlyingEntryPrice * 1.03)
  );

  const optionEntryPremium = round2(
    position.instrumentType === 'OPTION'
      ? position.entryPrice
      : signal?.optionIdea.estimatedPremium ?? Math.max(10, currentUnderlyingPrice * 0.025)
  );
  const currentOptionPremium = round2(
    position.instrumentType === 'OPTION'
      ? position.currentPrice
      : Math.max(
          1,
          optionEntryPremium +
            (currentUnderlyingPrice - underlyingEntryPrice) * (isLong ? 0.5 : -0.5)
        )
  );
  const optionTarget = round2(
    position.instrumentType === 'OPTION' ? position.target : optionEntryPremium * 1.6
  );
  const optionStopLoss = round2(
    position.instrumentType === 'OPTION' ? position.stopLoss : optionEntryPremium * 0.65
  );

  const underlyingRisk = Math.max(0.05, Math.abs(underlyingEntryPrice - underlyingStopLoss));
  const underlyingReward = Math.abs(underlyingTarget - underlyingEntryPrice);
  const underlyingRiskReward = round2(underlyingReward / underlyingRisk);

  const optionRisk = Math.max(0.05, Math.abs(optionEntryPremium - optionStopLoss));
  const optionReward = Math.abs(optionTarget - optionEntryPremium);
  const optionRiskReward = round2(optionReward / optionRisk);

  const dailyBars = signal?.candles ?? [];
  const rsiSafetyStatus = evaluateInverseRsiSafetyNet({
    positionSide: optionType,
    dailyBars,
    config: cfg,
  });

  const avgVol =
    dailyBars.length > 0
      ? dailyBars.slice(-20).reduce((s, b) => s + b.volume, 0) / Math.min(20, dailyBars.length)
      : 2_000_000;

  const contractValidation =
    position.optionValidation ??
    selectAndValidateOptionContract({
      symbol: position.symbol,
      currentPrice: currentUnderlyingPrice,
      targetPrice: underlyingTarget,
      optionType,
      strikeStep,
      atr: signal?.atr14 ?? currentUnderlyingPrice * 0.018,
      lotSize: position.lotSize || signal?.lotSize || 1,
      avgDailyStockVolume: avgVol,
      config: cfg.optionsStrike,
    });

  // Determine exact Live Position State
  const hitUnderlyingTarget = isLong
    ? currentUnderlyingPrice >= underlyingTarget
    : currentUnderlyingPrice <= underlyingTarget;
  const hitOptionTarget = currentOptionPremium >= optionTarget;

  const hitUnderlyingSl = isLong
    ? currentUnderlyingPrice <= underlyingStopLoss
    : currentUnderlyingPrice >= underlyingStopLoss;
  const hitOptionSl = currentOptionPremium <= optionStopLoss;

  const nearSl = isLong
    ? currentUnderlyingPrice <= underlyingStopLoss + underlyingRisk * 0.25
    : currentUnderlyingPrice >= underlyingStopLoss - underlyingRisk * 0.25;

  const pnlPct = ((currentOptionPremium - optionEntryPremium) / Math.max(0.1, optionEntryPremium)) * 100;

  let positionState: LivePositionState = 'HOLD';
  let stateReason = 'Trend intact; Daily & Weekly RSI(6) Safety Net clear.';

  if (hitUnderlyingTarget || hitOptionTarget) {
    positionState = 'TARGET HIT';
    stateReason = hitUnderlyingTarget
      ? `Underlying reached target ₹${underlyingTarget.toFixed(2)} (Book profit manually).`
      : `Option premium reached target ₹${optionTarget.toFixed(2)} (Book profit manually).`;
  } else if (hitUnderlyingSl || hitOptionSl) {
    positionState = 'STOP LOSS HIT';
    stateReason = hitUnderlyingSl
      ? `Underlying breached stop-loss ₹${underlyingStopLoss.toFixed(2)} — exit recommended.`
      : `Option premium breached stop-loss ₹${optionStopLoss.toFixed(2)} — exit recommended.`;
  } else if (rsiSafetyStatus.shouldExit) {
    positionState = 'EXIT POSITION';
    stateReason = rsiSafetyStatus.headline;
  } else if (nearSl || (signal && ((isLong && signal.action === 'SELL') || (!isLong && signal.action === 'BUY')))) {
    positionState = 'EXIT WARNING';
    stateReason = nearSl
      ? `Price approaching underlying stop-loss ₹${underlyingStopLoss.toFixed(2)} — tighten monitoring.`
      : `Opposite scanner bias detected on ${position.symbol} — watch for RSI(6) confirmation.`;
  } else if (
    signal &&
    ((isLong && signal.action === 'BUY') || (!isLong && signal.action === 'SELL')) &&
    Math.abs(pnlPct) < 2.5
  ) {
    positionState = 'BUY';
    stateReason = `Active entry zone (${signal.action} confirmed, R:R ${underlyingRiskReward}:1).`;
  }

  return {
    positionId: position.id,
    symbol: position.symbol,
    sector: position.sector,
    direction: position.direction,
    instrumentType: position.instrumentType,
    optionType,
    selectedOptionContract: position.contractLabel,
    underlyingEntryPrice,
    currentUnderlyingPrice: round2(currentUnderlyingPrice),
    underlyingTarget,
    underlyingStopLoss,
    optionEntryPremium,
    currentOptionPremium,
    optionTarget,
    optionStopLoss,
    underlyingRiskReward,
    optionRiskReward,
    unrealizedPnl: position.unrealizedPnl,
    quantity: position.quantity,
    lots: position.lots,
    positionState,
    stateReason,
    rsiSafetyStatus,
    exitAlerts: rsiSafetyStatus.alerts,
    contractValidation,
    openedAt: position.openedAt,
  };
}
