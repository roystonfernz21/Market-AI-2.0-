import { calculateEMA, calculateRSI, round2 } from '../indicators';
import { runRoystonOrderFlow } from '../roystonOrderFlow';
import { aggregateDailyToWeekly } from '../tradingAiModules';
import { ManipulationDot, OhlcBar, RoystonOrderBlock } from '../types';
import {
  MultiTfOrderBlockResult,
  OrderBlockEngineConfig,
  TimeframeOrderBlockStatus,
  VolumeConfirmationConfig,
  VolumeConfirmationResult,
} from './types';

function evaluateSingleTimeframeOrderBlock(params: {
  bars: OhlcBar[] | undefined;
  timeframe: '1W' | '1D' | '1H';
  enabled: boolean;
  targetDirection: 'CE' | 'PE' | 'NONE';
  obCfg: OrderBlockEngineConfig;
  volCfg: VolumeConfirmationConfig;
}): TimeframeOrderBlockStatus {
  const { bars, timeframe, enabled, targetDirection, obCfg, volCfg } = params;

  if (!enabled) {
    return {
      timeframe,
      dataAvailable: Boolean(bars && bars.length > 0),
      hasAlignedOb: false,
      obType: null,
      obHigh: null,
      obLow: null,
      obTime: null,
      mitigated: false,
      displacementPct: 0,
      distanceToZonePct: null,
      inOrNearZone: false,
      hasRoystonVolumeDot: false,
      dotType: null,
      dotTime: null,
      dotBarsAgo: null,
      dotVolRatio20: null,
      dotAccuracyScore: null,
      opposingObPrice: null,
      summary: `${timeframe} Order Block evaluation disabled.`,
    };
  }

  const minBars = timeframe === '1W' ? 14 : 25;
  if (!bars || bars.length < minBars) {
    return {
      timeframe,
      dataAvailable: false,
      hasAlignedOb: false,
      obType: null,
      obHigh: null,
      obLow: null,
      obTime: null,
      mitigated: false,
      displacementPct: 0,
      distanceToZonePct: null,
      inOrNearZone: false,
      hasRoystonVolumeDot: false,
      dotType: null,
      dotTime: null,
      dotBarsAgo: null,
      dotVolRatio20: null,
      dotAccuracyScore: null,
      opposingObPrice: null,
      summary: `${timeframe} DATA UNAVAILABLE`,
    };
  }

  // Strictly invoke exact Royston1.0 Pine Script Order Flow engine (never substitute formula)
  const rsiSeries = calculateRSI(bars, 14);
  const ema50Series = calculateEMA(
    bars.map((b) => b.close),
    Math.min(50, Math.max(10, bars.length - 2))
  );
  const royston = runRoystonOrderFlow(bars, rsiSeries, ema50Series);
  const lastBar = bars[bars.length - 1];
  const ltp = lastBar.close;
  const wantBullish = targetDirection !== 'PE';
  const targetDotType: 'GREEN_DOT' | 'RED_DOT' = wantBullish ? 'GREEN_DOT' : 'RED_DOT';

  // Filter active OBs by age & mitigation
  const validObs = royston.activeOrderBlocks.filter((ob) => {
    const age = bars.length - 1 - ob.startIndex;
    if (age > obCfg.maxZoneAgeBars) return false;
    if (obCfg.mitigationRule === 'CLOSE_THROUGH' && ob.mitigated) return false;
    return true;
  });

  // Pick nearest aligned OB
  const alignedObs = validObs.filter((ob) => ob.isBullish === wantBullish);
  const opposingObs = validObs.filter((ob) => ob.isBullish !== wantBullish);

  let chosenOb: RoystonOrderBlock | null = null;
  let minDistancePct = Infinity;
  for (const ob of alignedObs) {
    const mid = (ob.high + ob.low) / 2;
    const dist =
      ltp >= ob.low && ltp <= ob.high
        ? 0
        : (Math.min(Math.abs(ltp - ob.high), Math.abs(ltp - ob.low)) / Math.max(1, mid)) * 100;
    if (dist < minDistancePct) {
      minDistancePct = dist;
      chosenOb = ob;
    }
  }

  // Nearest opposing OB ahead of price (for Target/SL opposing-OB check)
  let opposingObPrice: number | null = null;
  if (wantBullish) {
    const aboveOpposing = opposingObs
      .filter((ob) => ob.low > ltp * 1.002)
      .sort((a, b) => a.low - b.low);
    if (aboveOpposing.length > 0) opposingObPrice = round2(aboveOpposing[0].low);
  } else {
    const belowOpposing = opposingObs
      .filter((ob) => ob.high < ltp * 0.998)
      .sort((a, b) => b.high - a.high);
    if (belowOpposing.length > 0) opposingObPrice = round2(belowOpposing[0].high);
  }

  // Check exact Royston Green Dot / Red Dot within configured lookback
  const dotLookback =
    timeframe === '1W'
      ? volCfg.weeklyLookbackBars
      : timeframe === '1D'
        ? volCfg.dailyLookbackBars
        : 12;

  const recentDots = royston.allDots.filter(
    (d) =>
      d.type === targetDotType &&
      d.barsAgo <= dotLookback &&
      d.volRatio20 >= Math.max(0.5, volCfg.minVolRatio20)
  );
  const bestDot: ManipulationDot | null =
    recentDots.length > 0 ? recentDots[recentDots.length - 1] : null;

  // If a recent Royston dot exists, its associated OB range is authoritative even if freshly swept
  const hasObFromDot = bestDot !== null;
  const obHigh = chosenOb ? round2(chosenOb.high) : bestDot ? round2(bestDot.obHigh) : null;
  const obLow = chosenOb ? round2(chosenOb.low) : bestDot ? round2(bestDot.obLow) : null;
  const obTime = chosenOb ? chosenOb.time : bestDot ? bestDot.time : null;
  const hasAlignedOb = chosenOb !== null || hasObFromDot;

  let distanceToZonePct: number | null = null;
  if (obHigh !== null && obLow !== null) {
    if (ltp >= obLow && ltp <= obHigh) {
      distanceToZonePct = 0;
    } else {
      const dist = Math.min(Math.abs(ltp - obHigh), Math.abs(ltp - obLow));
      distanceToZonePct = round2((dist / Math.max(1, ltp)) * 100);
    }
  }

  const inOrNearZone =
    distanceToZonePct !== null && distanceToZonePct <= Math.max(0.5, obCfg.zoneProximityPct);

  let displacementPct = 0;
  if (chosenOb && chosenOb.breakIndex < bars.length) {
    const breakClose = bars[chosenOb.breakIndex].close;
    const ref = chosenOb.isBullish ? chosenOb.high : chosenOb.low;
    displacementPct = round2((Math.abs(breakClose - ref) / Math.max(1, ref)) * 100);
  }

  const obType: 'BULLISH' | 'BEARISH' | null = hasAlignedOb
    ? wantBullish
      ? 'BULLISH'
      : 'BEARISH'
    : null;

  const summary = !hasAlignedOb
    ? `${timeframe}: No active ${wantBullish ? 'Bullish' : 'Bearish'} Order Block`
    : bestDot
      ? `${timeframe} ${obType} OB (₹${obLow}–₹${obHigh}) + Royston ${bestDot.type === 'GREEN_DOT' ? 'Green Dot' : 'Red Dot'} (${bestDot.barsAgo}b ago, ${bestDot.volRatio20.toFixed(2)}x Vol)`
      : `${timeframe} ${obType} OB (₹${obLow}–₹${obHigh}, ${distanceToZonePct !== null ? `${distanceToZonePct}% away` : 'active'})`;

  return {
    timeframe,
    dataAvailable: true,
    hasAlignedOb,
    obType,
    obHigh,
    obLow,
    obTime,
    mitigated: chosenOb?.mitigated ?? false,
    displacementPct,
    distanceToZonePct,
    inOrNearZone,
    hasRoystonVolumeDot: bestDot !== null,
    dotType: bestDot?.type ?? null,
    dotTime: bestDot?.time ?? null,
    dotBarsAgo: bestDot?.barsAgo ?? null,
    dotVolRatio20: bestDot?.volRatio20 ?? null,
    dotAccuracyScore: bestDot?.accuracyScore ?? null,
    opposingObPrice,
    summary,
  };
}

/**
 * Modules 4 & 5 — Multi-Timeframe Order Block Detection Engine + Royston Volume Confirmation Engine.
 * Preserves the exact Royston1.0 green-dot / red-dot logic across Weekly, Daily, and Hourly charts.
 * Hierarchy:
 *   1. Weekly OB + Volume Dot
 *   2. Weekly OB without Volume Dot
 *   3. Daily OB + Volume Dot
 *   4. Daily OB without Volume Dot
 *   5. Hourly OB confirmation
 */
export function evaluateOrderBlocksAndVolume(params: {
  dailyBars: OhlcBar[];
  weeklyBars?: OhlcBar[];
  hourlyBars?: OhlcBar[];
  targetDirection: 'CE' | 'PE' | 'NONE';
  obCfg: OrderBlockEngineConfig;
  volCfg: VolumeConfirmationConfig;
}): {
  orderBlocks: MultiTfOrderBlockResult;
  volumeConfirmation: VolumeConfirmationResult;
} {
  const { dailyBars, weeklyBars, hourlyBars, targetDirection, obCfg, volCfg } = params;
  const resolvedWeekly = weeklyBars ?? aggregateDailyToWeekly(dailyBars);

  const weekly = evaluateSingleTimeframeOrderBlock({
    bars: resolvedWeekly,
    timeframe: '1W',
    enabled: obCfg.enabledWeekly,
    targetDirection,
    obCfg,
    volCfg,
  });

  const daily = evaluateSingleTimeframeOrderBlock({
    bars: dailyBars,
    timeframe: '1D',
    enabled: obCfg.enabledDaily,
    targetDirection,
    obCfg,
    volCfg,
  });

  const hourly = evaluateSingleTimeframeOrderBlock({
    bars: hourlyBars,
    timeframe: '1H',
    enabled: obCfg.enabledHourly,
    targetDirection,
    obCfg,
    volCfg,
  });

  // 5-tier institutional OB hierarchy
  let hierarchyTier: 1 | 2 | 3 | 4 | 5 | 0 = 0;
  let hierarchyLabel = 'No Aligned Order Block';

  if (weekly.hasAlignedOb && weekly.hasRoystonVolumeDot) {
    hierarchyTier = 1;
    hierarchyLabel = 'Tier 1: Weekly OB + Royston Volume Dot';
  } else if (weekly.hasAlignedOb) {
    hierarchyTier = 2;
    hierarchyLabel = 'Tier 2: Weekly Order Block';
  } else if (daily.hasAlignedOb && daily.hasRoystonVolumeDot) {
    hierarchyTier = 3;
    hierarchyLabel = 'Tier 3: Daily OB + Royston Volume Dot';
  } else if (daily.hasAlignedOb) {
    hierarchyTier = 4;
    hierarchyLabel = 'Tier 4: Daily Order Block';
  } else if (hourly.dataAvailable && hourly.hasAlignedOb) {
    hierarchyTier = 5;
    hierarchyLabel = 'Tier 5: Hourly OB Confirmation';
  }

  // Weekly OB scoreRatio (never awards points if data unavailable)
  let weeklyScoreRatio = 0;
  if (weekly.dataAvailable && weekly.hasAlignedOb) {
    if (weekly.hasRoystonVolumeDot && weekly.inOrNearZone) weeklyScoreRatio = 1.0;
    else if (weekly.hasRoystonVolumeDot) weeklyScoreRatio = 0.9;
    else if (weekly.inOrNearZone) weeklyScoreRatio = 0.78;
    else weeklyScoreRatio = 0.55;
  }

  // Daily OB scoreRatio
  let dailyScoreRatio = 0;
  if (daily.dataAvailable && daily.hasAlignedOb) {
    if (daily.hasRoystonVolumeDot && daily.inOrNearZone) dailyScoreRatio = 1.0;
    else if (daily.hasRoystonVolumeDot) dailyScoreRatio = 0.9;
    else if (daily.inOrNearZone) dailyScoreRatio = 0.78;
    else dailyScoreRatio = 0.55;
  }

  // Module 5 — Strict Royston Volume Confirmation tied to Order Block
  let volumeConfirmation: VolumeConfirmationResult;
  if (weekly.hasRoystonVolumeDot && weekly.dotType) {
    const vr = weekly.dotVolRatio20 ?? 1;
    volumeConfirmation = {
      confirmed: true,
      signalType: weekly.dotType,
      timeframe: '1W',
      date: weekly.dotTime,
      barsAgo: weekly.dotBarsAgo,
      volumeStrengthLabel: vr >= 1.8 ? 'INSTITUTIONAL' : vr >= 1.3 ? 'STRONG' : 'MODERATE',
      volRatio20: vr,
      associatedObRange:
        weekly.obLow !== null && weekly.obHigh !== null
          ? `1W OB ₹${weekly.obLow}–₹${weekly.obHigh}`
          : null,
      scoreRatio: 1.0,
      reason: `Weekly Royston ${weekly.dotType === 'GREEN_DOT' ? 'Green Dot' : 'Red Dot'} on ${weekly.dotTime} (${vr.toFixed(2)}x 20-bar Vol) at Weekly OB.`,
    };
  } else if (daily.hasRoystonVolumeDot && daily.dotType) {
    const vr = daily.dotVolRatio20 ?? 1;
    volumeConfirmation = {
      confirmed: true,
      signalType: daily.dotType,
      timeframe: '1D',
      date: daily.dotTime,
      barsAgo: daily.dotBarsAgo,
      volumeStrengthLabel: vr >= 1.8 ? 'INSTITUTIONAL' : vr >= 1.3 ? 'STRONG' : 'MODERATE',
      volRatio20: vr,
      associatedObRange:
        daily.obLow !== null && daily.obHigh !== null
          ? `1D OB ₹${daily.obLow}–₹${daily.obHigh}`
          : null,
      scoreRatio: volCfg.weeklyWeightBoost ? 0.82 : 0.95,
      reason: `Daily Royston ${daily.dotType === 'GREEN_DOT' ? 'Green Dot' : 'Red Dot'} on ${daily.dotTime} (${vr.toFixed(2)}x 20-bar Vol) at Daily OB.`,
    };
  } else {
    // Strictly never treats ordinary high volume as institutional OB volume without Royston Dot
    volumeConfirmation = {
      confirmed: false,
      signalType: 'NONE',
      timeframe: 'NONE',
      date: null,
      barsAgo: null,
      volumeStrengthLabel: 'NONE',
      volRatio20: 0,
      associatedObRange: null,
      scoreRatio: 0,
      reason:
        'No confirmed Royston Green/Red Dot volume raid at Weekly or Daily Order Block (ordinary high volume alone does not qualify).',
    };
  }

  return {
    orderBlocks: {
      weekly,
      daily,
      hourly,
      hierarchyTier,
      hierarchyLabel,
      weeklyScoreRatio,
      dailyScoreRatio,
    },
    volumeConfirmation,
  };
}
