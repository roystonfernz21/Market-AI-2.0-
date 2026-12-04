import { calculateEMA, round2 } from '../indicators';
import { aggregateDailyToWeekly } from '../tradingAiModules';
import { OhlcBar } from '../types';
import {
  MarketDirectionConfig,
  MarketDirectionResult,
  TimeframeTrendDetail,
} from './types';

function evaluateSingleTimeframeEma(
  bars: OhlcBar[],
  timeframe: '1D' | '1W',
  enabled: boolean,
  cfg: MarketDirectionConfig
): TimeframeTrendDetail {
  const len1 = Math.max(3, Math.min(200, Math.round(cfg.emaLength1)));
  const len2 = Math.max(len1 + 1, Math.min(250, Math.round(cfg.emaLength2)));

  if (!enabled) {
    return {
      timeframe,
      enabled: false,
      dataAvailable: bars.length > 0,
      price: bars.length > 0 ? round2(bars[bars.length - 1].close) : 0,
      ema1: 0,
      ema2: 0,
      ema1Slope: 'FLAT',
      ema2Slope: 'FLAT',
      priceAboveEmas: false,
      priceBelowEmas: false,
      trend: 'NEUTRAL',
      summary: `${timeframe} EMA filter disabled in configuration.`,
    };
  }

  if (bars.length < Math.min(len2 + 2, 12)) {
    return {
      timeframe,
      enabled: true,
      dataAvailable: false,
      price: bars.length > 0 ? round2(bars[bars.length - 1].close) : 0,
      ema1: 0,
      ema2: 0,
      ema1Slope: 'FLAT',
      ema2Slope: 'FLAT',
      priceAboveEmas: false,
      priceBelowEmas: false,
      trend: 'NEUTRAL',
      summary: `${timeframe} DATA UNAVAILABLE (need >= ${len2 + 2} completed bars, found ${bars.length}).`,
    };
  }

  const closes = bars.map((b) => b.close);
  const effectiveLen2 = Math.min(len2, Math.max(len1 + 1, bars.length - 3));
  const ema1Series = calculateEMA(closes, len1);
  const ema2Series = calculateEMA(closes, effectiveLen2);

  const lastIdx = bars.length - 1;
  const slopeStep = Math.min(3, Math.max(1, lastIdx));
  const price = closes[lastIdx];
  const ema1 = ema1Series[lastIdx] ?? price;
  const ema2 = ema2Series[lastIdx] ?? price;
  const prevEma1 = ema1Series[Math.max(0, lastIdx - slopeStep)] ?? ema1;
  const prevEma2 = ema2Series[Math.max(0, lastIdx - slopeStep)] ?? ema2;

  const ema1DeltaPct = ((ema1 - prevEma1) / Math.max(1, prevEma1)) * 100;
  const ema2DeltaPct = ((ema2 - prevEma2) / Math.max(1, prevEma2)) * 100;

  const ema1Slope: 'RISING' | 'FALLING' | 'FLAT' =
    ema1DeltaPct > 0.05 ? 'RISING' : ema1DeltaPct < -0.05 ? 'FALLING' : 'FLAT';
  const ema2Slope: 'RISING' | 'FALLING' | 'FLAT' =
    ema2DeltaPct > 0.03 ? 'RISING' : ema2DeltaPct < -0.03 ? 'FALLING' : 'FLAT';

  const priceAboveEmas = price > ema1 && price > ema2;
  const priceBelowEmas = price < ema1 && price < ema2;

  const bullStack = ema1 > ema2;
  const bearStack = ema1 < ema2;

  const bullPriceOk = !cfg.requirePriceVsEma || priceAboveEmas;
  const bearPriceOk = !cfg.requirePriceVsEma || priceBelowEmas;

  const bullSlopeOk = !cfg.requireEmaSlope || ema1Slope === 'RISING';
  const bearSlopeOk = !cfg.requireEmaSlope || ema1Slope === 'FALLING';

  let trend: 'BULLISH' | 'BEARISH' | 'NEUTRAL' = 'NEUTRAL';
  if (bullStack && bullPriceOk && bullSlopeOk) {
    trend = 'BULLISH';
  } else if (bearStack && bearPriceOk && bearSlopeOk) {
    trend = 'BEARISH';
  } else if (!cfg.requirePriceVsEma && !cfg.requireEmaSlope) {
    trend = bullStack ? 'BULLISH' : bearStack ? 'BEARISH' : 'NEUTRAL';
  } else if (priceAboveEmas && ema1Slope === 'RISING') {
    trend = 'BULLISH';
  } else if (priceBelowEmas && ema1Slope === 'FALLING') {
    trend = 'BEARISH';
  }

  const summary = `${timeframe} NIFTY ₹${round2(price).toLocaleString('en-IN')} · EMA(${len1}) ${round2(ema1)} (${ema1Slope}) vs EMA(${effectiveLen2}) ${round2(ema2)} (${ema2Slope}) -> ${trend}`;

  return {
    timeframe,
    enabled: true,
    dataAvailable: true,
    price: round2(price),
    ema1: round2(ema1),
    ema2: round2(ema2),
    ema1Slope,
    ema2Slope,
    priceAboveEmas,
    priceBelowEmas,
    trend,
    summary,
  };
}

/**
 * Module 1 — NIFTY Market Direction Engine.
 * Evaluates Daily and Weekly NIFTY 50 EMA trends strictly without fabricating missing bars.
 * - Daily Bullish + Weekly Bullish => CE_ONLY
 * - Daily Bearish + Weekly Bearish => PE_ONLY
 * - Conflicting => NONE (NO_TRADE default) or reduced-confidence countertrend when configured
 */
export function evaluateNiftyMarketDirection(
  niftyDailyBars: OhlcBar[],
  cfg: MarketDirectionConfig,
  niftyWeeklyBarsOverride?: OhlcBar[]
): MarketDirectionResult {
  if (!niftyDailyBars || niftyDailyBars.length < 15) {
    const emptyDaily = evaluateSingleTimeframeEma([], '1D', cfg.dailyEnabled, cfg);
    const emptyWeekly = evaluateSingleTimeframeEma([], '1W', cfg.weeklyEnabled, cfg);
    return {
      overallDirection: 'DATA_UNAVAILABLE',
      eligibleOptionSide: 'NONE',
      conflictDetected: false,
      confidenceMultiplier: 0,
      scoreRatio: 0,
      daily: emptyDaily,
      weekly: emptyWeekly,
      lastBarDate: 'N/A',
      explanation: 'NIFTY 50 market data unavailable — trading filter locked to NO TRADE.',
    };
  }

  const weeklyBars = niftyWeeklyBarsOverride ?? aggregateDailyToWeekly(niftyDailyBars);
  const daily = evaluateSingleTimeframeEma(niftyDailyBars, '1D', cfg.dailyEnabled, cfg);
  const weekly = evaluateSingleTimeframeEma(weeklyBars, '1W', cfg.weeklyEnabled, cfg);
  const lastBarDate = niftyDailyBars[niftyDailyBars.length - 1].time;

  // Handle single-timeframe enabled cases cleanly
  if (!cfg.dailyEnabled && !cfg.weeklyEnabled) {
    return {
      overallDirection: 'NEUTRAL',
      eligibleOptionSide: 'NONE',
      conflictDetected: false,
      confidenceMultiplier: 1,
      scoreRatio: 0,
      daily,
      weekly,
      lastBarDate,
      explanation: 'Both Daily and Weekly NIFTY filters are disabled.',
    };
  }

  if (cfg.dailyEnabled && !cfg.weeklyEnabled) {
    if (!daily.dataAvailable) {
      return {
        overallDirection: 'DATA_UNAVAILABLE',
        eligibleOptionSide: 'NONE',
        conflictDetected: false,
        confidenceMultiplier: 0,
        scoreRatio: 0,
        daily,
        weekly,
        lastBarDate,
        explanation: 'NIFTY Daily EMA data unavailable.',
      };
    }
    if (daily.trend === 'BULLISH') {
      return {
        overallDirection: 'BULLISH',
        eligibleOptionSide: 'CE_ONLY',
        conflictDetected: false,
        confidenceMultiplier: 1,
        scoreRatio: 1,
        daily,
        weekly,
        lastBarDate,
        explanation: 'NIFTY Daily EMA bullish (Weekly filter disabled) — CE setups eligible.',
      };
    }
    if (daily.trend === 'BEARISH') {
      return {
        overallDirection: 'BEARISH',
        eligibleOptionSide: 'PE_ONLY',
        conflictDetected: false,
        confidenceMultiplier: 1,
        scoreRatio: 1,
        daily,
        weekly,
        lastBarDate,
        explanation: 'NIFTY Daily EMA bearish (Weekly filter disabled) — PE setups eligible.',
      };
    }
    return {
      overallDirection: 'NEUTRAL',
      eligibleOptionSide: 'NONE',
      conflictDetected: true,
      confidenceMultiplier: 0,
      scoreRatio: 0.25,
      daily,
      weekly,
      lastBarDate,
      explanation: 'NIFTY Daily EMA neutral/choppy — NO TRADE.',
    };
  }

  if (!cfg.dailyEnabled && cfg.weeklyEnabled) {
    if (!weekly.dataAvailable) {
      return {
        overallDirection: 'DATA_UNAVAILABLE',
        eligibleOptionSide: 'NONE',
        conflictDetected: false,
        confidenceMultiplier: 0,
        scoreRatio: 0,
        daily,
        weekly,
        lastBarDate,
        explanation: 'NIFTY Weekly EMA data unavailable.',
      };
    }
    if (weekly.trend === 'BULLISH') {
      return {
        overallDirection: 'BULLISH',
        eligibleOptionSide: 'CE_ONLY',
        conflictDetected: false,
        confidenceMultiplier: 1,
        scoreRatio: 1,
        daily,
        weekly,
        lastBarDate,
        explanation: 'NIFTY Weekly EMA bullish (Daily filter disabled) — CE setups eligible.',
      };
    }
    if (weekly.trend === 'BEARISH') {
      return {
        overallDirection: 'BEARISH',
        eligibleOptionSide: 'PE_ONLY',
        conflictDetected: false,
        confidenceMultiplier: 1,
        scoreRatio: 1,
        daily,
        weekly,
        lastBarDate,
        explanation: 'NIFTY Weekly EMA bearish (Daily filter disabled) — PE setups eligible.',
      };
    }
    return {
      overallDirection: 'NEUTRAL',
      eligibleOptionSide: 'NONE',
      conflictDetected: true,
      confidenceMultiplier: 0,
      scoreRatio: 0.25,
      daily,
      weekly,
      lastBarDate,
      explanation: 'NIFTY Weekly EMA neutral — NO TRADE.',
    };
  }

  // Both Daily and Weekly enabled (Default)
  if (!daily.dataAvailable || !weekly.dataAvailable) {
    return {
      overallDirection: 'DATA_UNAVAILABLE',
      eligibleOptionSide: 'NONE',
      conflictDetected: false,
      confidenceMultiplier: 0,
      scoreRatio: 0,
      daily,
      weekly,
      lastBarDate,
      explanation: 'Incomplete Daily or Weekly NIFTY EMA history — NO TRADE.',
    };
  }

  if (daily.trend === 'BULLISH' && weekly.trend === 'BULLISH') {
    return {
      overallDirection: 'BULLISH',
      eligibleOptionSide: 'CE_ONLY',
      conflictDetected: false,
      confidenceMultiplier: 1.0,
      scoreRatio: 1.0,
      daily,
      weekly,
      lastBarDate,
      explanation: 'Daily Bullish + Weekly Bullish NIFTY 50 alignment -> CE ONLY (PE strictly blocked).',
    };
  }

  if (daily.trend === 'BEARISH' && weekly.trend === 'BEARISH') {
    return {
      overallDirection: 'BEARISH',
      eligibleOptionSide: 'PE_ONLY',
      conflictDetected: false,
      confidenceMultiplier: 1.0,
      scoreRatio: 1.0,
      daily,
      weekly,
      lastBarDate,
      explanation: 'Daily Bearish + Weekly Bearish NIFTY 50 alignment -> PE ONLY (CE strictly blocked).',
    };
  }

  // Trend conflict or partial neutral
  if (cfg.conflictHandling === 'COUNTERTREND_REDUCED') {
    // Prefer Weekly bias if defined, else Daily bias, with reduced confidence
    const bias = weekly.trend !== 'NEUTRAL' ? weekly.trend : daily.trend;
    if (bias === 'BULLISH') {
      return {
        overallDirection: 'CONFLICT',
        eligibleOptionSide: 'CE_REDUCED',
        conflictDetected: true,
        confidenceMultiplier: 0.75,
        scoreRatio: 0.55,
        daily,
        weekly,
        lastBarDate,
        explanation: `Timeframe conflict (1W ${weekly.trend} vs 1D ${daily.trend}) -> CE allowed with reduced confidence per config.`,
      };
    }
    if (bias === 'BEARISH') {
      return {
        overallDirection: 'CONFLICT',
        eligibleOptionSide: 'PE_REDUCED',
        conflictDetected: true,
        confidenceMultiplier: 0.75,
        scoreRatio: 0.55,
        daily,
        weekly,
        lastBarDate,
        explanation: `Timeframe conflict (1W ${weekly.trend} vs 1D ${daily.trend}) -> PE allowed with reduced confidence per config.`,
      };
    }
  }

  return {
    overallDirection: 'CONFLICT',
    eligibleOptionSide: 'NONE',
    conflictDetected: true,
    confidenceMultiplier: 0,
    scoreRatio: 0,
    daily,
    weekly,
    lastBarDate,
    explanation: `NIFTY 50 trend conflict (Weekly ${weekly.trend} vs Daily ${daily.trend}) -> NO TRADE (default protection).`,
  };
}
