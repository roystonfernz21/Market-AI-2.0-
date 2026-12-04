import { calculateATR, round2 } from '../indicators';
import {
  ConfirmedRsiDivergence,
  aggregateDailyToWeekly,
  detectConfirmedRsiDivergences,
} from '../tradingAiModules';
import { OhlcBar } from '../types';
import {
  AlphaRsiDivergenceConfig,
  MultiTfOrderBlockResult,
  MultiTfRsiDivResult,
  RsiFreshnessBucket,
  StructuralTradePlan,
  TargetSlConfig,
  TimeframeRsiDivStatus,
} from './types';

function classifyFreshness(
  barsAgo: number,
  cfg: AlphaRsiDivergenceConfig
): RsiFreshnessBucket {
  if (barsAgo <= cfg.veryFreshMaxBars) return 'VERY_FRESH';
  if (barsAgo <= cfg.recentMaxBars) return 'RECENT';
  if (barsAgo <= cfg.olderMaxBars) return 'OLDER';
  return 'STALE';
}

function freshnessWeight(bucket: RsiFreshnessBucket): number {
  if (bucket === 'VERY_FRESH') return 1.0;
  if (bucket === 'RECENT') return 0.72;
  if (bucket === 'OLDER') return 0.35;
  return 0;
}

function evaluateSingleTfRsi(
  bars: OhlcBar[],
  timeframe: '1W' | '1D',
  enabled: boolean,
  targetDirection: 'CE' | 'PE' | 'NONE',
  cfg: AlphaRsiDivergenceConfig
): TimeframeRsiDivStatus {
  if (!enabled) {
    return {
      timeframe,
      dataAvailable: bars.length > 0,
      hasConfirmedAligned: false,
      hasConfirmedOpposite: false,
      alignedDirection: null,
      confirmTime: null,
      pivotTime: null,
      barsAgo: null,
      freshness: 'NONE',
      startRsi: null,
      endRsi: null,
      summary: `${timeframe} RSI(${cfg.period}) divergence disabled.`,
    };
  }

  const minBars = cfg.period + cfg.lookback * 2 + cfg.minLength + 2;
  if (bars.length < minBars) {
    return {
      timeframe,
      dataAvailable: false,
      hasConfirmedAligned: false,
      hasConfirmedOpposite: false,
      alignedDirection: null,
      confirmTime: null,
      pivotTime: null,
      barsAgo: null,
      freshness: 'NONE',
      startRsi: null,
      endRsi: null,
      summary: `${timeframe} DATA UNAVAILABLE for confirmed RSI(${cfg.period}) divergence.`,
    };
  }

  // Strictly completed, non-repainting divergences only
  const confirmedDivs = detectConfirmedRsiDivergences(bars, cfg, timeframe);
  const lastIdx = bars.length - 1;
  const wantDir: 'BULLISH' | 'BEARISH' = targetDirection === 'PE' ? 'BEARISH' : 'BULLISH';
  const oppDir: 'BULLISH' | 'BEARISH' = wantDir === 'BULLISH' ? 'BEARISH' : 'BULLISH';

  // Weekly freshness scales proportionally (1 weekly bar ~ 5 trading days, cap at configured max)
  const maxAge =
    timeframe === '1W'
      ? Math.max(4, Math.ceil(cfg.ignoreOlderThanBars / 3))
      : cfg.ignoreOlderThanBars;

  const latestAligned: ConfirmedRsiDivergence | null =
    [...confirmedDivs]
      .reverse()
      .find((d) => d.direction === wantDir && lastIdx - d.confirmIndex <= maxAge) ?? null;

  const latestOpposite: ConfirmedRsiDivergence | null =
    [...confirmedDivs]
      .reverse()
      .find((d) => d.direction === oppDir && lastIdx - d.confirmIndex <= Math.min(8, maxAge)) ??
    null;

  if (!latestAligned) {
    return {
      timeframe,
      dataAvailable: true,
      hasConfirmedAligned: false,
      hasConfirmedOpposite: latestOpposite !== null,
      alignedDirection: null,
      confirmTime: latestOpposite?.confirmTime ?? null,
      pivotTime: latestOpposite?.pivotTime ?? null,
      barsAgo: latestOpposite ? lastIdx - latestOpposite.confirmIndex : null,
      freshness: 'NONE',
      startRsi: latestOpposite?.startRsi ?? null,
      endRsi: latestOpposite?.endRsi ?? null,
      summary: latestOpposite
        ? `${timeframe}: Opposite confirmed ${oppDir} RSI(${cfg.period}) div on ${latestOpposite.confirmTime}`
        : `${timeframe}: No fresh confirmed ${wantDir} RSI(${cfg.period}) divergence`,
    };
  }

  const barsAgo = lastIdx - latestAligned.confirmIndex;
  const freshness =
    timeframe === '1W'
      ? barsAgo <= 2
        ? 'VERY_FRESH'
        : barsAgo <= 4
          ? 'RECENT'
          : 'OLDER'
      : classifyFreshness(barsAgo, cfg);

  return {
    timeframe,
    dataAvailable: true,
    hasConfirmedAligned: freshness !== 'STALE',
    hasConfirmedOpposite: latestOpposite !== null && latestOpposite.confirmIndex > latestAligned.confirmIndex,
    alignedDirection: latestAligned.direction,
    confirmTime: latestAligned.confirmTime,
    pivotTime: latestAligned.pivotTime,
    barsAgo,
    freshness,
    startRsi: latestAligned.startRsi,
    endRsi: latestAligned.endRsi,
    summary: `${timeframe} Confirmed ${latestAligned.direction} RSI(${cfg.period}) Div (${latestAligned.startRsi}->${latestAligned.endRsi}, ${barsAgo}b ago · ${freshness.replace('_', ' ')})`,
  };
}

/**
 * Module 6 — Multi-Timeframe Regular RSI(6,5,5,60/40) Divergence Engine.
 */
export function evaluateMultiTfRsiDivergence(params: {
  dailyBars: OhlcBar[];
  weeklyBars?: OhlcBar[];
  targetDirection: 'CE' | 'PE' | 'NONE';
  cfg: AlphaRsiDivergenceConfig;
}): MultiTfRsiDivResult {
  const { dailyBars, weeklyBars, targetDirection, cfg } = params;
  const resolvedWeekly = weeklyBars ?? aggregateDailyToWeekly(dailyBars);

  const weekly = evaluateSingleTfRsi(resolvedWeekly, '1W', cfg.applyWeekly, targetDirection, cfg);
  const daily = evaluateSingleTfRsi(dailyBars, '1D', cfg.applyDaily, targetDirection, cfg);

  const wWeight = weekly.hasConfirmedAligned ? freshnessWeight(weekly.freshness) : 0;
  const dWeight = daily.hasConfirmedAligned ? freshnessWeight(daily.freshness) : 0;
  const hasConfluence = weekly.hasConfirmedAligned && daily.hasConfirmedAligned;
  const hasOppositeWarning = weekly.hasConfirmedOpposite || daily.hasConfirmedOpposite;

  // Weekly carries higher priority than Daily; confluence awards full 1.0 scoreRatio
  let scoreRatio = 0;
  if (hasConfluence) {
    scoreRatio = cfg.confluenceBonusEnabled ? 1.0 : Math.max(wWeight, dWeight);
  } else if (weekly.hasConfirmedAligned) {
    scoreRatio = Math.min(0.95, wWeight * 0.95);
  } else if (daily.hasConfirmedAligned) {
    scoreRatio = Math.min(0.75, dWeight * 0.75);
  }

  if (hasOppositeWarning) {
    scoreRatio = 0;
  }

  const headline = hasOppositeWarning
    ? `Opposite confirmed RSI(${cfg.period}) divergence active — caution`
    : hasConfluence
      ? `Weekly + Daily Confirmed RSI(${cfg.period}) Divergence Confluence`
      : weekly.hasConfirmedAligned
        ? weekly.summary
        : daily.hasConfirmedAligned
          ? daily.summary
          : `No fresh confirmed Weekly/Daily RSI(${cfg.period}) divergence`;

  return {
    weekly,
    daily,
    hasConfluence,
    hasOppositeWarning,
    scoreRatio: round2(scoreRatio),
    headline,
  };
}

interface CandidateLevel {
  price: number;
  source: string;
  timeframeWeight: number; // 3 = Weekly, 2 = Daily, 1 = Hourly
}

function collectStructuralLevels(
  dailyBars: OhlcBar[],
  weeklyBars: OhlcBar[],
  hourlyBars: OhlcBar[] | undefined,
  obResult: MultiTfOrderBlockResult,
  cfg: TargetSlConfig
): { supports: CandidateLevel[]; resistances: CandidateLevel[]; sourcesUsed: string[] } {
  const supports: CandidateLevel[] = [];
  const resistances: CandidateLevel[] = [];
  const sourcesUsed: string[] = [];

  if (dailyBars.length < 10) return { supports, resistances, sourcesUsed };
  const ltp = dailyBars[dailyBars.length - 1].close;

  const pushLevel = (price: number, source: string, tfWeight: number) => {
    if (!Number.isFinite(price) || price <= 0) return;
    if (price < ltp * 0.996) {
      supports.push({ price: round2(price), source, timeframeWeight: tfWeight });
    } else if (price > ltp * 1.004) {
      resistances.push({ price: round2(price), source, timeframeWeight: tfWeight });
    }
  };

  // 1. Weekly structural levels
  if (cfg.useWeeklyLevels && weeklyBars.length >= 4) {
    sourcesUsed.push('Weekly Structure');
    const prevWeek = weeklyBars[weeklyBars.length - 2];
    const wPivot = (prevWeek.high + prevWeek.low + prevWeek.close) / 3;
    const wR1 = 2 * wPivot - prevWeek.low;
    const wS1 = 2 * wPivot - prevWeek.high;
    const wR2 = wPivot + (prevWeek.high - prevWeek.low);
    const wS2 = wPivot - (prevWeek.high - prevWeek.low);

    pushLevel(prevWeek.low, 'Prev Week Low', 3);
    pushLevel(prevWeek.high, 'Prev Week High', 3);
    pushLevel(wPivot, 'Weekly Pivot (P)', 3);
    pushLevel(wS1, 'Weekly Pivot S1', 3);
    pushLevel(wS2, 'Weekly Pivot S2', 3);
    pushLevel(wR1, 'Weekly Pivot R1', 3);
    pushLevel(wR2, 'Weekly Pivot R2', 3);

    // Major 16-week swing high/low
    const recentWeeks = weeklyBars.slice(-16);
    const majorHigh = Math.max(...recentWeeks.map((b) => b.high));
    const majorLow = Math.min(...recentWeeks.map((b) => b.low));
    pushLevel(majorHigh, 'Weekly Major Swing High', 3);
    pushLevel(majorLow, 'Weekly Major Swing Low', 3);

    if (obResult.weekly.hasAlignedOb && obResult.weekly.obLow && obResult.weekly.obHigh) {
      pushLevel(obResult.weekly.obLow, 'Weekly OB Low', 3);
      pushLevel(obResult.weekly.obHigh, 'Weekly OB High', 3);
    }
    if (obResult.weekly.opposingObPrice) {
      pushLevel(obResult.weekly.opposingObPrice, 'Weekly Opposing OB', 3);
    }
  }

  // 2. Daily structural levels
  if (cfg.useDailyLevels && dailyBars.length >= 10) {
    sourcesUsed.push('Daily Structure');
    const prevDay = dailyBars[dailyBars.length - 2];
    const dPivot = (prevDay.high + prevDay.low + prevDay.close) / 3;
    const dR1 = 2 * dPivot - prevDay.low;
    const dS1 = 2 * dPivot - prevDay.high;
    pushLevel(prevDay.low, 'Prev Day Low', 2);
    pushLevel(prevDay.high, 'Prev Day High', 2);
    pushLevel(dPivot, 'Daily Pivot (P)', 2);
    pushLevel(dS1, 'Daily Pivot S1', 2);
    pushLevel(dR1, 'Daily Pivot R1', 2);

    // Recent 20-day and 55-day swing highs & lows
    for (const win of [20, 55]) {
      if (dailyBars.length >= win) {
        const slice = dailyBars.slice(-win);
        pushLevel(Math.max(...slice.map((b) => b.high)), `${win}D Swing High`, 2);
        pushLevel(Math.min(...slice.map((b) => b.low)), `${win}D Swing Low`, 2);
      }
    }

    if (obResult.daily.hasAlignedOb && obResult.daily.obLow && obResult.daily.obHigh) {
      pushLevel(obResult.daily.obLow, 'Daily OB Low', 2);
      pushLevel(obResult.daily.obHigh, 'Daily OB High', 2);
    }
    if (obResult.daily.opposingObPrice) {
      pushLevel(obResult.daily.opposingObPrice, 'Daily Opposing OB', 2);
    }
  }

  // 3. Hourly structural levels (strictly when real hourly bars are available)
  if (cfg.useHourlyLevels && hourlyBars && hourlyBars.length >= 20) {
    sourcesUsed.push('Hourly Structure');
    const recentH = hourlyBars.slice(-30);
    pushLevel(Math.max(...recentH.map((b) => b.high)), '1H Swing High', 1);
    pushLevel(Math.min(...recentH.map((b) => b.low)), '1H Swing Low', 1);
    if (obResult.hourly.hasAlignedOb && obResult.hourly.obLow && obResult.hourly.obHigh) {
      pushLevel(obResult.hourly.obLow, '1H OB Low', 1);
      pushLevel(obResult.hourly.obHigh, '1H OB High', 1);
    }
  }

  return { supports, resistances, sourcesUsed };
}

/**
 * Module 7 — Trade Entry, Target & Stop Loss Engine (Mandatory Approval Gate).
 * Strictly derives SL and Targets from structural Weekly/Daily/Hourly levels.
 * Never fabricates artificial targets when valid structural levels are unavailable.
 */
export function evaluateStructuralTradePlan(params: {
  dailyBars: OhlcBar[];
  weeklyBars?: OhlcBar[];
  hourlyBars?: OhlcBar[];
  direction: 'CE' | 'PE' | 'NONE';
  obResult: MultiTfOrderBlockResult;
  cfg: TargetSlConfig;
}): StructuralTradePlan {
  const { dailyBars, weeklyBars, hourlyBars, direction, obResult, cfg } = params;

  if (direction === 'NONE' || dailyBars.length < 15) {
    return {
      valid: false,
      direction: 'NONE',
      entryPrice: 0,
      stopLoss: 0,
      stopLossSource: 'N/A',
      target1: 0,
      target1Source: 'N/A',
      target2: 0,
      target2Source: 'N/A',
      riskAmount: 0,
      riskPct: 0,
      rewardAmount1: 0,
      rewardAmount2: 0,
      riskReward1: 0,
      riskReward2: 0,
      opposingObBlocking: false,
      structuralSourcesUsed: [],
      rejectionReasons: ['No eligible market direction or insufficient candle history.'],
    };
  }

  const resolvedWeekly = weeklyBars ?? aggregateDailyToWeekly(dailyBars);
  const entryPrice = round2(dailyBars[dailyBars.length - 1].close);
  const atrSeries = calculateATR(dailyBars, 14);
  const atr = atrSeries[atrSeries.length - 1] ?? entryPrice * 0.015;

  const { supports, resistances, sourcesUsed } = collectStructuralLevels(
    dailyBars,
    resolvedWeekly,
    hourlyBars,
    obResult,
    cfg
  );

  const bufferFrac = Math.max(0.05, Math.min(3, cfg.stopLossBufferPct)) / 100;
  const minStopDist = Math.max(entryPrice * 0.006, atr * 0.5);
  const maxStopDist = entryPrice * (Math.max(2, cfg.maxStopLossPct) / 100);
  const rejectionReasons: string[] = [];

  if (direction === 'CE') {
    // Select closest valid structural support within sensible stop range (prefer OB Low -> Daily/Weekly Support)
    const validSupports = supports
      .filter((s) => entryPrice - s.price >= minStopDist * 0.5)
      .sort((a, b) => {
        const aIsOb = a.source.includes('OB Low') ? 1 : 0;
        const bIsOb = b.source.includes('OB Low') ? 1 : 0;
        if (aIsOb !== bIsOb) return bIsOb - aIsOb;
        return b.price - a.price; // Nearest below entry
      });

    if (validSupports.length === 0) {
      return {
        valid: false,
        direction,
        entryPrice,
        stopLoss: 0,
        stopLossSource: 'UNAVAILABLE',
        target1: 0,
        target1Source: 'UNAVAILABLE',
        target2: 0,
        target2Source: 'UNAVAILABLE',
        riskAmount: 0,
        riskPct: 0,
        rewardAmount1: 0,
        rewardAmount2: 0,
        riskReward1: 0,
        riskReward2: 0,
        opposingObBlocking: false,
        structuralSourcesUsed: sourcesUsed,
        rejectionReasons: ['No valid structural support level below price for Stop Loss.'],
      };
    }

    const chosenSupport = validSupports[0];
    const stopLoss = round2(chosenSupport.price * (1 - bufferFrac));
    const riskAmount = round2(Math.max(0.05, entryPrice - stopLoss));
    const riskPct = round2((riskAmount / entryPrice) * 100);

    if (riskAmount > maxStopDist) {
      rejectionReasons.push(
        `Stop loss too wide (${riskPct.toFixed(2)}% > max ${cfg.maxStopLossPct}% via ${chosenSupport.source}).`
      );
    }

    // Check if opposing OB sits immediately ahead blocking minimum R:R
    const opposingCeiling =
      obResult.weekly.opposingObPrice && obResult.daily.opposingObPrice
        ? Math.min(obResult.weekly.opposingObPrice, obResult.daily.opposingObPrice)
        : obResult.weekly.opposingObPrice ?? obResult.daily.opposingObPrice;

    const minTargetPrice = entryPrice + riskAmount * cfg.minRiskReward;
    const opposingObBlocking =
      cfg.rejectIfOpposingObBlocks &&
      opposingCeiling !== null &&
      opposingCeiling > entryPrice &&
      opposingCeiling < minTargetPrice;

    if (opposingObBlocking && opposingCeiling !== null) {
      rejectionReasons.push(
        `Opposing bearish OB at ₹${opposingCeiling} blocks minimum ${cfg.minRiskReward}:1 target (₹${round2(minTargetPrice)}).`
      );
    }

    // Structural resistances strictly above entry (never invent artificial targets!)
    const sortedRes = resistances
      .filter((r) => r.price > entryPrice + riskAmount * 0.8)
      .sort((a, b) => a.price - b.price);

    // Pick Target 1 as first structural level meeting or exceeding min R:R (or highest real structural level)
    const t1Cand =
      sortedRes.find((r) => r.price >= minTargetPrice) ?? sortedRes[sortedRes.length - 1] ?? null;

    if (!t1Cand) {
      rejectionReasons.push('No valid structural resistance target available above entry.');
      return {
        valid: false,
        direction,
        entryPrice,
        stopLoss,
        stopLossSource: `${chosenSupport.source} (-${cfg.stopLossBufferPct}% buf)`,
        target1: 0,
        target1Source: 'UNAVAILABLE',
        target2: 0,
        target2Source: 'UNAVAILABLE',
        riskAmount,
        riskPct,
        rewardAmount1: 0,
        rewardAmount2: 0,
        riskReward1: 0,
        riskReward2: 0,
        opposingObBlocking,
        structuralSourcesUsed: sourcesUsed,
        rejectionReasons,
      };
    }

    const t2Cand = sortedRes.find((r) => r.price > t1Cand.price * 1.012) ?? t1Cand;
    const rewardAmount1 = round2(t1Cand.price - entryPrice);
    const rewardAmount2 = round2(t2Cand.price - entryPrice);
    const riskReward1 = round2(rewardAmount1 / riskAmount);
    const riskReward2 = round2(rewardAmount2 / riskAmount);

    if (riskReward1 < cfg.minRiskReward) {
      rejectionReasons.push(
        `Structural R:R ${riskReward1}:1 is below mandatory minimum ${cfg.minRiskReward}:1 (Target ₹${t1Cand.price} via ${t1Cand.source}).`
      );
    }

    return {
      valid: rejectionReasons.length === 0,
      direction,
      entryPrice,
      stopLoss,
      stopLossSource: `${chosenSupport.source} (-${cfg.stopLossBufferPct}% buf)`,
      target1: t1Cand.price,
      target1Source: t1Cand.source,
      target2: t2Cand.price,
      target2Source: t2Cand.source,
      riskAmount,
      riskPct,
      rewardAmount1,
      rewardAmount2,
      riskReward1,
      riskReward2,
      opposingObBlocking,
      structuralSourcesUsed: sourcesUsed,
      rejectionReasons,
    };
  }

  // PE (Bearish) Trade Plan
  const validResistances = resistances
    .filter((r) => r.price - entryPrice >= minStopDist * 0.5)
    .sort((a, b) => {
      const aIsOb = a.source.includes('OB High') ? 1 : 0;
      const bIsOb = b.source.includes('OB High') ? 1 : 0;
      if (aIsOb !== bIsOb) return bIsOb - aIsOb;
      return a.price - b.price; // Nearest above entry
    });

  if (validResistances.length === 0) {
    return {
      valid: false,
      direction,
      entryPrice,
      stopLoss: 0,
      stopLossSource: 'UNAVAILABLE',
      target1: 0,
      target1Source: 'UNAVAILABLE',
      target2: 0,
      target2Source: 'UNAVAILABLE',
      riskAmount: 0,
      riskPct: 0,
      rewardAmount1: 0,
      rewardAmount2: 0,
      riskReward1: 0,
      riskReward2: 0,
      opposingObBlocking: false,
      structuralSourcesUsed: sourcesUsed,
      rejectionReasons: ['No valid structural resistance level above price for PE Stop Loss.'],
    };
  }

  const chosenRes = validResistances[0];
  const stopLoss = round2(chosenRes.price * (1 + bufferFrac));
  const riskAmount = round2(Math.max(0.05, stopLoss - entryPrice));
  const riskPct = round2((riskAmount / entryPrice) * 100);

  if (riskAmount > maxStopDist) {
    rejectionReasons.push(
      `Stop loss too wide (${riskPct.toFixed(2)}% > max ${cfg.maxStopLossPct}% via ${chosenRes.source}).`
    );
  }

  const opposingFloor =
    obResult.weekly.opposingObPrice && obResult.daily.opposingObPrice
      ? Math.max(obResult.weekly.opposingObPrice, obResult.daily.opposingObPrice)
      : obResult.weekly.opposingObPrice ?? obResult.daily.opposingObPrice;

  const minTargetPrice = entryPrice - riskAmount * cfg.minRiskReward;
  const opposingObBlocking =
    cfg.rejectIfOpposingObBlocks &&
    opposingFloor !== null &&
    opposingFloor < entryPrice &&
    opposingFloor > minTargetPrice;

  if (opposingObBlocking && opposingFloor !== null) {
    rejectionReasons.push(
      `Opposing bullish OB at ₹${opposingFloor} blocks minimum ${cfg.minRiskReward}:1 PE target (₹${round2(minTargetPrice)}).`
    );
  }

  const sortedSup = supports
    .filter((s) => s.price < entryPrice - riskAmount * 0.8)
    .sort((a, b) => b.price - a.price);

  const t1Cand =
    sortedSup.find((s) => s.price <= minTargetPrice) ?? sortedSup[sortedSup.length - 1] ?? null;

  if (!t1Cand) {
    rejectionReasons.push('No valid structural support target available below entry.');
    return {
      valid: false,
      direction,
      entryPrice,
      stopLoss,
      stopLossSource: `${chosenRes.source} (+${cfg.stopLossBufferPct}% buf)`,
      target1: 0,
      target1Source: 'UNAVAILABLE',
      target2: 0,
      target2Source: 'UNAVAILABLE',
      riskAmount,
      riskPct,
      rewardAmount1: 0,
      rewardAmount2: 0,
      riskReward1: 0,
      riskReward2: 0,
      opposingObBlocking,
      structuralSourcesUsed: sourcesUsed,
      rejectionReasons,
    };
  }

  const t2Cand = sortedSup.find((s) => s.price < t1Cand.price * 0.988) ?? t1Cand;
  const rewardAmount1 = round2(entryPrice - t1Cand.price);
  const rewardAmount2 = round2(entryPrice - t2Cand.price);
  const riskReward1 = round2(rewardAmount1 / riskAmount);
  const riskReward2 = round2(rewardAmount2 / riskAmount);

  if (riskReward1 < cfg.minRiskReward) {
    rejectionReasons.push(
      `Structural R:R ${riskReward1}:1 is below mandatory minimum ${cfg.minRiskReward}:1 (Target ₹${t1Cand.price} via ${t1Cand.source}).`
    );
  }

  return {
    valid: rejectionReasons.length === 0,
    direction,
    entryPrice,
    stopLoss,
    stopLossSource: `${chosenRes.source} (+${cfg.stopLossBufferPct}% buf)`,
    target1: t1Cand.price,
    target1Source: t1Cand.source,
    target2: t2Cand.price,
    target2Source: t2Cand.source,
    riskAmount,
    riskPct,
    rewardAmount1,
    rewardAmount2,
    riskReward1,
    riskReward2,
    opposingObBlocking,
    structuralSourcesUsed: sourcesUsed,
    rejectionReasons,
  };
}
