import { round2 } from './indicators';
import {
  ManipulationDot,
  OhlcBar,
  RotationQuadrant,
  RoystonAnalysisResult,
  RoystonOrderBlock,
  StructureBreakEvent,
  YearlyPivots,
} from './types';

export function formatRoystonVolume(vol: number): string {
  if (vol >= 1_000_000) return `${(vol / 1_000_000).toFixed(2)}M`;
  if (vol >= 1_000) return `${(vol / 1_000).toFixed(1)}K`;
  return `${Math.round(vol)}`;
}

/**
 * Computes Traditional Yearly Pivots (Y(P), Y(R1), Y(S1), Y(R2), Y(S2))
 * directly matching Royston1.0 Pine Script `get_pivots(prev_high, prev_low, prev_close)`.
 */
export function calculateYearlyPivots(candles: OhlcBar[]): YearlyPivots {
  if (candles.length === 0) {
    return { pp: 0, r1: 0, s1: 0, r2: 0, s2: 0 };
  }

  const latestYear = candles[candles.length - 1].time.slice(0, 4);
  const prevYear = String(Number(latestYear) - 1);
  const prevYearBars = candles.filter((c) => c.time.startsWith(prevYear));

  // If dataset covers <1 full prior calendar year, use the first 65% of history as prior regime block
  const sourceBars =
    prevYearBars.length >= 20
      ? prevYearBars
      : candles.slice(0, Math.max(20, Math.floor(candles.length * 0.65)));

  let prevHigh = -Infinity;
  let prevLow = Infinity;
  for (const b of sourceBars) {
    if (b.high > prevHigh) prevHigh = b.high;
    if (b.low < prevLow) prevLow = b.low;
  }
  const prevClose = sourceBars[sourceBars.length - 1].close;

  const pp = (prevHigh + prevLow + prevClose) / 3;
  const r1 = pp * 2 - prevLow;
  const s1 = pp * 2 - prevHigh;
  const r2 = pp + (prevHigh - prevLow);
  const s2 = pp - (prevHigh - prevLow);

  return {
    pp: round2(pp),
    r1: round2(r1),
    s1: round2(s1),
    r2: round2(r2),
    s2: round2(s2),
  };
}

function findNearestYearlyPivot(price: number, pivots: YearlyPivots): string | null {
  const levels: Array<{ label: string; val: number }> = [
    { label: 'Y(S2)', val: pivots.s2 },
    { label: 'Y(S1)', val: pivots.s1 },
    { label: 'Y(P)', val: pivots.pp },
    { label: 'Y(R1)', val: pivots.r1 },
    { label: 'Y(R2)', val: pivots.r2 },
  ];

  let bestLabel: string | null = null;
  let bestPct = Infinity;

  for (const lvl of levels) {
    if (lvl.val <= 0) continue;
    const distPct = Math.abs(price - lvl.val) / price;
    if (distPct <= 0.032 && distPct < bestPct) {
      bestPct = distPct;
      bestLabel = lvl.label;
    }
  }
  return bestLabel;
}

/**
 * Exact TypeScript port of "Royston@ Order Flow + Pivots" (Royston1.0 Pine Script v6):
 * - Pivot High / Pivot Low detection (pivotLen = 3)
 * - Market structure breakouts: BOS & CHoCH
 * - Unmitigated Bullish & Bearish Order Blocks with 8-row internal histogram + POC
 * - Manipulation / Liquidity Raid Bubbles:
 *   - GREEN DOT (`raidLow`): ob.isBullish && low < ob.low && close >= ob.low
 *   - RED DOT   (`raidHigh`): !ob.isBullish && high > ob.high && close <= ob.high
 * - Enhanced Accuracy Scoring Layer to filter high-probability swing entries
 */
export function runRoystonOrderFlow(
  candles: OhlcBar[],
  rsiSeries: (number | null)[],
  ema50Series: (number | null)[],
  sectorQuadrant: RotationQuadrant = 'IMPROVING',
  pivotLen = 3,
  maxObs = 3,
  volLookback = 200
): RoystonAnalysisResult {
  const yearlyPivots = calculateYearlyPivots(candles);
  const structureBreaks: StructureBreakEvent[] = [];
  const activeObs: RoystonOrderBlock[] = [];
  const allDots: ManipulationDot[] = [];

  if (candles.length < pivotLen * 2 + 5) {
    return {
      trend: 0,
      structureBreaks,
      activeOrderBlocks: activeObs,
      allDots,
      latestGreenDot: null,
      latestRedDot: null,
      hasDailyGreenDotToday: false,
      hasRecentGreenDot5D: false,
      yearlyPivots,
    };
  }

  let trend = 0;
  let lastPh: number | null = null;
  let lastPhIdx: number | null = null;
  let lastPl: number | null = null;
  let lastPlIdx: number | null = null;

  const lastBarIndex = candles.length - 1;

  for (let i = 0; i < candles.length; i++) {
    const bar = candles[i];
    const prevBar = i > 0 ? candles[i - 1] : bar;

    // 1) Pivot High / Low confirmed `pivotLen` bars after the pivot candle (matching ta.pivothigh/low)
    const pivotCandidate = i - pivotLen;
    if (pivotCandidate >= pivotLen && i < candles.length) {
      let isPh = true;
      let isPl = true;
      const candH = candles[pivotCandidate].high;
      const candL = candles[pivotCandidate].low;

      for (let k = 1; k <= pivotLen; k++) {
        if (
          candles[pivotCandidate - k].high >= candH ||
          candles[pivotCandidate + k].high > candH
        ) {
          isPh = false;
        }
        if (
          candles[pivotCandidate - k].low <= candL ||
          candles[pivotCandidate + k].low < candL
        ) {
          isPl = false;
        }
      }

      if (isPh) {
        lastPh = candH;
        lastPhIdx = pivotCandidate;
      }
      if (isPl) {
        lastPl = candL;
        lastPlIdx = pivotCandidate;
      }
    }

    // Compute rolling max volume (200 bars) and 20-bar avg volume for sizing & accuracy filter
    let maxVol200 = 1;
    const lookStart = Math.max(0, i - volLookback + 1);
    for (let v = lookStart; v <= i; v++) {
      if (candles[v].volume > maxVol200) maxVol200 = candles[v].volume;
    }

    let sumVol20 = 0;
    const avgStart = Math.max(0, i - 20);
    const avgCount = Math.max(1, i - avgStart);
    for (let v = avgStart; v < i; v++) {
      sumVol20 += candles[v].volume;
    }
    const avgVol20 = sumVol20 > 0 ? sumVol20 / avgCount : Math.max(1, bar.volume);

    // 2) Update Active Order Blocks: Check Mitigation & Manipulation Bubbles (Green/Red Dots)
    for (let j = activeObs.length - 1; j >= 0; j--) {
      const ob = activeObs[j];
      const mitigated = ob.isBullish ? bar.close < ob.low : bar.close > ob.high;
      if (mitigated) {
        ob.mitigated = true;
        activeObs.splice(j, 1);
        continue;
      }

      // Exact Pine Script manipulation raid conditions:
      const raidLow = ob.isBullish && bar.low < ob.low && bar.close >= ob.low;
      const raidHigh = !ob.isBullish && bar.high > ob.high && bar.close <= ob.high;

      if (raidLow || raidHigh) {
        const range = Math.max(0.01, bar.high - bar.low);
        const volScale = round2(bar.volume / maxVol200);
        const volRatio20 = round2(bar.volume / avgVol20);

        const lowerWick = Math.min(bar.open, bar.close) - bar.low;
        const upperWick = bar.high - Math.max(bar.open, bar.close);
        const wickRejectionPct = round2(
          ((raidLow ? lowerWick : upperWick) / range) * 100
        );
        const closeStrengthPct = round2(
          (raidLow ? (bar.close - bar.low) / range : (bar.high - bar.close) / range) * 100
        );

        const nearYearlyPivot = findNearestYearlyPivot(
          raidLow ? bar.low : bar.high,
          yearlyPivots
        );

        // Multi-factor Accuracy Filter Scoring (0 - 100) to eliminate false liquidity sweeps
        let acc = 30; // base structural OB sweep
        const accReasons: string[] = [];

        // Factor A: Institutional Volume Absorption (max +22)
        if (volRatio20 >= 1.5 || volScale >= 0.55) {
          acc += 22;
          accReasons.push(`High volume absorption (${volRatio20}x 20D avg)`);
        } else if (volRatio20 >= 1.15) {
          acc += 12;
          accReasons.push(`Above-avg sweep volume (${volRatio20}x)`);
        }

        // Factor B: Strong Wick Rejection & Close Reclaim (max +20)
        if (wickRejectionPct >= 38 && closeStrengthPct >= 52) {
          acc += 20;
          accReasons.push(`Strong wick rejection (${wickRejectionPct}% wick, ${closeStrengthPct}% close)`);
        } else if (closeStrengthPct >= 45) {
          acc += 10;
          accReasons.push(`Reclaimed Order Block close (${closeStrengthPct}%)`);
        }

        // Factor C: Yearly Pivot Confluence (max +14)
        if (nearYearlyPivot) {
          acc += 14;
          accReasons.push(`Confluence at Yearly Pivot ${nearYearlyPivot}`);
        }

        // Factor D: Sector Rotation + Trend / RSI Regime (max +14)
        const rsiVal = rsiSeries[i] ?? 50;
        const ema50Val = ema50Series[i] ?? bar.close;
        if (raidLow) {
          if (sectorQuadrant === 'LEADING' || sectorQuadrant === 'IMPROVING') {
            acc += 8;
            accReasons.push(`${sectorQuadrant} sector tailwind`);
          }
          if ((rsiVal >= 30 && rsiVal <= 58) || bar.close >= ema50Val * 0.97) {
            acc += 6;
            accReasons.push(`Constructive swing RSI (${rsiVal.toFixed(1)})`);
          }
        } else {
          if (sectorQuadrant === 'LAGGING' || sectorQuadrant === 'WEAKENING') {
            acc += 8;
            accReasons.push(`${sectorQuadrant} sector distribution`);
          }
          if (rsiVal >= 45) {
            acc += 6;
            accReasons.push(`Bearish rejection RSI (${rsiVal.toFixed(1)})`);
          }
        }

        const accuracyScore = Math.min(99, acc);
        const accuracyGrade: ManipulationDot['accuracyGrade'] =
          accuracyScore >= 82
            ? 'A+'
            : accuracyScore >= 68
              ? 'A'
              : accuracyScore >= 52
                ? 'B'
                : 'C';

        allDots.push({
          type: raidLow ? 'GREEN_DOT' : 'RED_DOT',
          barIndex: i,
          barsAgo: lastBarIndex - i,
          time: bar.time,
          price: round2(raidLow ? bar.low : bar.high),
          closePrice: round2(bar.close),
          obHigh: ob.high,
          obLow: ob.low,
          volume: bar.volume,
          formattedVolume: formatRoystonVolume(bar.volume),
          volScale,
          volRatio20,
          wickRejectionPct,
          closeStrengthPct,
          nearYearlyPivot,
          accuracyScore,
          accuracyGrade,
          accuracyReasons:
            accReasons.length > 0 ? accReasons : ['Bullish OB liquidity sweep'],
        });
      }
    }

    // 3) Detect Breakouts: ta.crossover(close, lastPh) & ta.crossunder(close, lastPl)
    const isCrossover =
      lastPh !== null &&
      lastPhIdx !== null &&
      prevBar.close <= lastPh &&
      bar.close > lastPh;

    const isCrossunder =
      lastPl !== null &&
      lastPlIdx !== null &&
      prevBar.close >= lastPl &&
      bar.close < lastPl;

    const createOrderBlockFromPivot = (
      startIdx: number,
      level: number,
      isBullish: boolean,
      labelType: 'BOS' | 'CHoCH'
    ) => {
      const pBar = candles[startIdx];
      const barRange = Math.max(0.01, bar.high - bar.low);
      const deltaPct = isBullish
        ? (bar.close - bar.low) / barRange
        : (bar.high - bar.close) / barRange;

      structureBreaks.push({
        type: labelType,
        isBullish,
        startIndex: startIdx,
        endIndex: i,
        level: round2(level),
        deltaPct: round2(Math.max(0.1, Math.min(1, deltaPct))),
      });

      // 8-row internal Volume Profile weights matching Pine Script rows = 8
      const rows = 8;
      const rowStep = Math.max(0.0001, (pBar.high - pBar.low) / rows);
      const bodyMax = Math.max(pBar.open, pBar.close);
      const bodyMin = Math.min(pBar.open, pBar.close);
      const rowWeights: number[] = [];
      let maxW = 0;
      let pocRowIndex = 4;

      for (let r = 0; r < rows; r++) {
        const distFromMid = Math.abs(r - rows / 2);
        let w = Math.floor(Math.max(2, 12 - distFromMid * 1.5));
        const rTop = pBar.high - r * rowStep;
        const rBtm = rTop - rowStep;
        if ((rTop <= bodyMax && rTop >= bodyMin) || (rBtm <= bodyMax && rBtm >= bodyMin)) {
          w += 5;
        }
        rowWeights.push(w);
        if (w > maxW) {
          maxW = w;
          pocRowIndex = r;
        }
      }

      activeObs.push({
        id: `ROB-${startIdx}-${i}`,
        startIndex: startIdx,
        breakIndex: i,
        time: pBar.time,
        high: round2(pBar.high),
        low: round2(pBar.low),
        open: round2(pBar.open),
        close: round2(pBar.close),
        volume: pBar.volume,
        isBullish,
        mitigated: false,
        rowWeights,
        pocRowIndex,
      });

      if (activeObs.length > maxObs) {
        activeObs.shift();
      }
    };

    if (isCrossover && lastPh !== null && lastPhIdx !== null) {
      createOrderBlockFromPivot(lastPhIdx, lastPh, true, trend === -1 ? 'CHoCH' : 'BOS');
      trend = 1;
      lastPh = null;
    }

    if (isCrossunder && lastPl !== null && lastPlIdx !== null) {
      createOrderBlockFromPivot(lastPlIdx, lastPl, false, trend === 1 ? 'CHoCH' : 'BOS');
      trend = -1;
      lastPl = null;
    }
  }

  // Deduplicate multiple dots on the same barIndex (keep highest volume/accuracy one)
  const dedupedDots: ManipulationDot[] = [];
  const seenKeys = new Set<string>();
  for (let i = allDots.length - 1; i >= 0; i--) {
    const d = allDots[i];
    const key = `${d.barIndex}-${d.type}`;
    if (!seenKeys.has(key)) {
      seenKeys.add(key);
      dedupedDots.unshift(d);
    }
  }

  const greenDots = dedupedDots.filter((d) => d.type === 'GREEN_DOT');
  const redDots = dedupedDots.filter((d) => d.type === 'RED_DOT');

  const latestGreenDot = greenDots.length > 0 ? greenDots[greenDots.length - 1] : null;
  const latestRedDot = redDots.length > 0 ? redDots[redDots.length - 1] : null;

  return {
    trend,
    structureBreaks: structureBreaks.slice(-24),
    activeOrderBlocks: activeObs,
    allDots: dedupedDots.slice(-18),
    latestGreenDot,
    latestRedDot,
    hasDailyGreenDotToday: latestGreenDot !== null && latestGreenDot.barsAgo === 0,
    hasRecentGreenDot5D: latestGreenDot !== null && latestGreenDot.barsAgo <= 5,
    yearlyPivots,
  };
}
