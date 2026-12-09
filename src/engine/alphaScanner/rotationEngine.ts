import { round2 } from '../indicators';
import { SECTOR_BENCHMARK_SYMBOLS } from '../nseUniverse';
import { OhlcBar, RotationQuadrant, SectorName } from '../types';
import { getWeightedSectorConstituents } from './sectorWeights';
import {
  SectorRotationConfig,
  SectorRotationRrgResult,
  StockRotationConfig,
  StockRotationRrgResult,
  TrajectoryDirection,
} from './types';

interface RrgSeriesPoint {
  time: string;
  rsRatio: number;
  rsMomentum: number;
  quadrant: RotationQuadrant;
}

function classifyQuadrant(rsRatio: number, rsMomentum: number): RotationQuadrant {
  if (rsRatio >= 100 && rsMomentum >= 100) return 'LEADING';
  if (rsRatio >= 100 && rsMomentum < 100) return 'WEAKENING';
  if (rsRatio < 100 && rsMomentum < 100) return 'LAGGING';
  return 'IMPROVING';
}

/**
 * Consistent JdK-style Relative Rotation Graph (RRG) series generator.
 * Computes RS-Ratio & RS-Momentum across every bar so we can track exact
 * quadrant entry dates and rotation trajectories without lookahead bias.
 */
export function computeRrgHistory(
  assetBars: OhlcBar[],
  benchmarkBars: OhlcBar[],
  lookback = 30,
  momentumPeriod = 10
): RrgSeriesPoint[] {
  const n = Math.min(assetBars.length, benchmarkBars.length);
  const longWin = Math.max(12, Math.min(60, Math.round(lookback === 20 ? 30 : lookback)));
  const shortWin = Math.max(4, Math.min(15, Math.round(longWin / 3)));
  const momWin = Math.max(4, Math.min(30, Math.round(momentumPeriod)));
  if (n < longWin + momWin + 2) return [];

  const aSlice = assetBars.slice(assetBars.length - n);
  const bSlice = benchmarkBars.slice(benchmarkBars.length - n);

  const rs: number[] = new Array(n);
  for (let i = 0; i < n; i++) {
    rs[i] = (aSlice[i].close / Math.max(0.01, bSlice[i].close)) * 100;
  }

  const smaAt = (arr: (number | null)[], endIdx: number, win: number): number | null => {
    if (endIdx < win - 1) return null;
    let sum = 0;
    for (let j = endIdx - win + 1; j <= endIdx; j++) {
      const v = arr[j];
      if (v === null || !Number.isFinite(v)) return null;
      sum += v;
    }
    return sum / win;
  };

  // Exact JdK / StockMojo SMA-Ratio: RS-Ratio = 100 * SMA(RS, 10) / SMA(RS, 30)
  const rsRatioSeries: (number | null)[] = new Array(n).fill(null);
  for (let i = longWin - 1; i < n; i++) {
    const fast = smaAt(rs, i, shortWin);
    const slow = smaAt(rs, i, longWin);
    if (fast !== null && slow !== null && slow > 0) {
      rsRatioSeries[i] = (fast / slow) * 100;
    }
  }

  // Exact JdK / StockMojo Momentum: RS-Momentum = 100 * RS-Ratio / SMA(RS-Ratio, 10)
  const points: RrgSeriesPoint[] = [];
  const startIdx = longWin - 1 + momWin - 1;
  for (let i = startIdx; i < n; i++) {
    const curRatio = rsRatioSeries[i];
    const meanRatio = smaAt(rsRatioSeries, i, momWin);
    if (curRatio === null || meanRatio === null || meanRatio <= 0) continue;

    const rsRatio = round2(curRatio);
    const rsMomentum = round2((curRatio / meanRatio) * 100);
    points.push({
      time: aSlice[i].time,
      rsRatio,
      rsMomentum,
      quadrant: classifyQuadrant(rsRatio, rsMomentum),
    });
  }

  return points;
}

function deriveTrajectory(
  curr: RrgSeriesPoint,
  prev: RrgSeriesPoint | undefined
): TrajectoryDirection {
  if (!prev) return 'FLAT';
  const dRatio = curr.rsRatio - prev.rsRatio;
  const dMom = curr.rsMomentum - prev.rsMomentum;

  if (dRatio >= 0.05 && dMom >= 0.05) return 'STRENGTHENING';
  if (dMom >= 0.08 && dRatio > -0.3) return 'TURNING_UP';
  if (dRatio >= -0.05 && dMom <= -0.08) return 'ROLLING_OVER';
  if (dRatio <= -0.05 && dMom <= -0.05) return 'WEAKENING';
  return 'FLAT';
}

function summarizeQuadrantEntry(history: RrgSeriesPoint[], freshEntryLookback: number) {
  const latest = history[history.length - 1];
  const prevIdx = Math.max(0, history.length - 4);
  const prev = history[prevIdx];

  let entryIdx = history.length - 1;
  while (entryIdx > 0 && history[entryIdx - 1].quadrant === latest.quadrant) {
    entryIdx--;
  }

  const previousQuadrant = entryIdx > 0 ? history[entryIdx - 1].quadrant : latest.quadrant;
  const barsInQuadrant = history.length - entryIdx;
  const quadrantEntryDate = history[entryIdx].time;
  const justEnteredImproving =
    latest.quadrant === 'IMPROVING' && barsInQuadrant <= Math.max(1, freshEntryLookback);

  return {
    latest,
    prev,
    previousQuadrant,
    barsInQuadrant,
    quadrantEntryDate,
    justEnteredImproving,
    trajectory: deriveTrajectory(latest, prev),
  };
}

function scoreRrgQuadrant(params: {
  quadrant: RotationQuadrant;
  justEnteredImproving: boolean;
  trajectory: TrajectoryDirection;
  eligibleSide: 'CE' | 'PE' | 'NONE';
  allowFreshImproving: boolean;
  allowImproving: boolean;
  allowLeading: boolean;
  allowWeakening: boolean;
  allowLagging: boolean;
}): { qualifies: boolean; scoreRatio: number; reason: string } {
  const {
    quadrant,
    justEnteredImproving,
    trajectory,
    eligibleSide,
    allowFreshImproving,
    allowImproving,
    allowLeading,
    allowWeakening,
    allowLagging,
  } = params;

  // For Bearish (PE) markets, inverse relative weakness (WEAKENING / fresh LAGGING) or user-selected quadrants qualify
  if (eligibleSide === 'PE') {
    if (quadrant === 'WEAKENING') {
      const freshBonus = trajectory === 'ROLLING_OVER' || trajectory === 'WEAKENING' ? 1.0 : 0.85;
      return {
        qualifies: true,
        scoreRatio: freshBonus,
        reason: `PE Mode: Rotating into WEAKENING (${trajectory}) — ideal bearish relative weakness.`,
      };
    }
    if (quadrant === 'LAGGING') {
      return {
        qualifies: true,
        scoreRatio: trajectory === 'WEAKENING' ? 0.82 : 0.65,
        reason: `PE Mode: Sustained LAGGING relative strength (${trajectory}).`,
      };
    }
    return {
      qualifies: false,
      scoreRatio: 0.15,
      reason: `PE Mode: ${quadrant} sector/stock has bullish RS — avoided for PE trades.`,
    };
  }

  // Bullish (CE) or Neutral default RRG priority hierarchy:
  // #1 Just entered IMPROVING -> #2 Already in IMPROVING -> Optional LEADING -> Avoid WEAKENING/LAGGING
  if (justEnteredImproving && allowFreshImproving) {
    return {
      qualifies: true,
      scoreRatio: 1.0,
      reason: `Priority #1: Freshly entered IMPROVING quadrant (${trajectory}).`,
    };
  }
  if (quadrant === 'IMPROVING' && allowImproving) {
    const boost = trajectory === 'STRENGTHENING' || trajectory === 'TURNING_UP' ? 0.92 : 0.84;
    return {
      qualifies: true,
      scoreRatio: boost,
      reason: `Priority #2: Active in IMPROVING quadrant (${trajectory}).`,
    };
  }
  if (quadrant === 'LEADING' && allowLeading) {
    const ratio = trajectory === 'STRENGTHENING' ? 0.8 : 0.7;
    return {
      qualifies: true,
      scoreRatio: ratio,
      reason: `Optional Qualified: LEADING quadrant (${trajectory}).`,
    };
  }
  if (quadrant === 'WEAKENING' && allowWeakening) {
    return {
      qualifies: true,
      scoreRatio: 0.45,
      reason: `Allowed via custom config: WEAKENING quadrant (${trajectory}).`,
    };
  }
  if (quadrant === 'LAGGING' && allowLagging) {
    return {
      qualifies: true,
      scoreRatio: 0.35,
      reason: `Allowed via custom config: LAGGING quadrant (${trajectory}).`,
    };
  }

  return {
    qualifies: false,
    scoreRatio: 0,
    reason: `Excluded quadrant: ${quadrant} (${trajectory}) not enabled in rotation settings.`,
  };
}

function pctMove(bars: OhlcBar[], offset: number): number {
  if (bars.length <= offset) return 0;
  const cur = bars[bars.length - 1].close;
  const prev = bars[bars.length - 1 - offset].close;
  if (prev <= 0) return 0;
  return round2(((cur - prev) / prev) * 100);
}

/**
 * Module 2 — Sector Rotation Engine (RRG + Trajectory + Entry Date).
 */
export function evaluateSectorRotationEngine(
  sectorBenchmarks: Record<string, OhlcBar[]>,
  niftyBars: OhlcBar[],
  cfg: SectorRotationConfig,
  eligibleSide: 'CE' | 'PE' | 'NONE'
): SectorRotationRrgResult[] {
  const sectors = Object.keys(SECTOR_BENCHMARK_SYMBOLS) as SectorName[];
  const results: SectorRotationRrgResult[] = [];

  for (const sector of sectors) {
    const benchmarkSymbol = SECTOR_BENCHMARK_SYMBOLS[sector] ?? '^NSEI';
    const bars = sectorBenchmarks[sector];

    if (!bars || bars.length < 35 || !niftyBars || niftyBars.length < 35) {
      results.push({
        sector,
        benchmarkSymbol,
        dataAvailable: false,
        rsRatio: 100,
        rsMomentum: 100,
        prevRsRatio: 100,
        prevRsMomentum: 100,
        quadrant: 'LAGGING',
        previousQuadrant: 'LAGGING',
        quadrantEntryDate: 'DATA UNAVAILABLE',
        barsInQuadrant: 0,
        justEnteredImproving: false,
        trajectory: 'FLAT',
        change1D: 0,
        change1W: 0,
        change1M: 0,
        qualifies: false,
        rank: 99,
        scoreRatio: 0,
        reason: 'DATA UNAVAILABLE — sector benchmark series missing.',
      });
      continue;
    }

    const history = computeRrgHistory(bars, niftyBars, cfg.rrgLookback, cfg.rrgPeriod);
    if (history.length < 2) {
      results.push({
        sector,
        benchmarkSymbol,
        dataAvailable: false,
        rsRatio: 100,
        rsMomentum: 100,
        prevRsRatio: 100,
        prevRsMomentum: 100,
        quadrant: 'LAGGING',
        previousQuadrant: 'LAGGING',
        quadrantEntryDate: 'DATA UNAVAILABLE',
        barsInQuadrant: 0,
        justEnteredImproving: false,
        trajectory: 'FLAT',
        change1D: pctMove(bars, 1),
        change1W: pctMove(bars, 5),
        change1M: pctMove(bars, 21),
        qualifies: false,
        rank: 99,
        scoreRatio: 0,
        reason: 'Insufficient aligned bars for RRG calculation.',
      });
      continue;
    }

    const summary = summarizeQuadrantEntry(history, cfg.freshEntryLookback);
    const evalRes = scoreRrgQuadrant({
      quadrant: summary.latest.quadrant,
      justEnteredImproving: summary.justEnteredImproving,
      trajectory: summary.trajectory,
      eligibleSide,
      allowFreshImproving: cfg.allowFreshImproving,
      allowImproving: cfg.allowImproving,
      allowLeading: cfg.allowLeading,
      allowWeakening: cfg.allowWeakening,
      allowLagging: cfg.allowLagging,
    });

    results.push({
      sector,
      benchmarkSymbol,
      dataAvailable: true,
      rsRatio: summary.latest.rsRatio,
      rsMomentum: summary.latest.rsMomentum,
      prevRsRatio: summary.prev.rsRatio,
      prevRsMomentum: summary.prev.rsMomentum,
      quadrant: summary.latest.quadrant,
      previousQuadrant: summary.previousQuadrant,
      quadrantEntryDate: summary.quadrantEntryDate,
      barsInQuadrant: summary.barsInQuadrant,
      justEnteredImproving: summary.justEnteredImproving,
      trajectory: summary.trajectory,
      change1D: pctMove(bars, 1),
      change1W: pctMove(bars, 5),
      change1M: pctMove(bars, 21),
      qualifies: evalRes.qualifies,
      rank: 0,
      scoreRatio: evalRes.scoreRatio,
      reason: evalRes.reason,
    });
  }

  // Rank sectors: Qualifying first, then higher scoreRatio, then higher RS-Momentum + RS-Ratio
  results.sort((a, b) => {
    if (a.qualifies !== b.qualifies) return a.qualifies ? -1 : 1;
    if (Math.abs(b.scoreRatio - a.scoreRatio) > 0.001) return b.scoreRatio - a.scoreRatio;
    return b.rsMomentum + b.rsRatio - (a.rsMomentum + a.rsRatio);
  });

  return results.map((r, idx) => ({ ...r, rank: idx + 1 }));
}

/**
 * Module 3 — Individual Stock Rotation Engine using authentic NSE Sector Index Weights.
 */
export function evaluateStockRotationForSector(params: {
  symbol: string;
  sector: SectorName;
  stockBars: OhlcBar[] | undefined;
  niftyBars: OhlcBar[];
  sectorBars: OhlcBar[] | undefined;
  cfg: StockRotationConfig;
  eligibleSide: 'CE' | 'PE' | 'NONE';
  isDynamicNseMember?: boolean;
}): StockRotationRrgResult {
  const {
    symbol,
    sector,
    stockBars,
    niftyBars,
    sectorBars,
    cfg,
    eligibleSide,
    isDynamicNseMember = false,
  } = params;

  const sectorMembers = getWeightedSectorConstituents(sector);
  const memberInfo = sectorMembers.find((m) => m.meta.symbol === symbol);
  const sectorIndexWeightPct = memberInfo?.sectorIndexWeightPct ?? (isDynamicNseMember ? 2.5 : 0);
  const rankInSectorByWeight = memberInfo?.rankInSector ?? (isDynamicNseMember ? 1 : 99);
  const isTopWeightedConstituent =
    isDynamicNseMember || rankInSectorByWeight <= Math.max(1, Math.round(cfg.topStocksPerSector));

  const benchmarkBars =
    cfg.benchmark === 'SECTOR' && sectorBars && sectorBars.length >= 35 ? sectorBars : niftyBars;

  if (!stockBars || stockBars.length < 35 || !benchmarkBars || benchmarkBars.length < 35) {
    return {
      symbol,
      sector,
      sectorIndexWeightPct,
      rankInSectorByWeight,
      isTopWeightedConstituent,
      dataAvailable: false,
      rsRatio: 100,
      rsMomentum: 100,
      quadrant: 'LAGGING',
      quadrantEntryDate: 'DATA UNAVAILABLE',
      barsInQuadrant: 0,
      justEnteredImproving: false,
      trajectory: 'FLAT',
      qualifies: false,
      scoreRatio: 0,
      reason: 'DATA UNAVAILABLE — insufficient stock/benchmark bars for RRG.',
    };
  }

  const history = computeRrgHistory(stockBars, benchmarkBars, cfg.rrgLookback, cfg.rrgPeriod);
  if (history.length < 2) {
    return {
      symbol,
      sector,
      sectorIndexWeightPct,
      rankInSectorByWeight,
      isTopWeightedConstituent,
      dataAvailable: false,
      rsRatio: 100,
      rsMomentum: 100,
      quadrant: 'LAGGING',
      quadrantEntryDate: 'DATA UNAVAILABLE',
      barsInQuadrant: 0,
      justEnteredImproving: false,
      trajectory: 'FLAT',
      qualifies: false,
      scoreRatio: 0,
      reason: 'Insufficient aligned history for stock RRG.',
    };
  }

  const summary = summarizeQuadrantEntry(history, cfg.freshEntryLookback);
  const evalRes = scoreRrgQuadrant({
    quadrant: summary.latest.quadrant,
    justEnteredImproving: summary.justEnteredImproving,
    trajectory: summary.trajectory,
    eligibleSide,
    allowFreshImproving: cfg.allowFreshImproving,
    allowImproving: cfg.allowImproving,
    allowLeading: cfg.allowLeading,
    allowWeakening: cfg.allowWeakening,
    allowLagging: cfg.allowLagging,
  });

  if (!isTopWeightedConstituent) {
    return {
      symbol,
      sector,
      sectorIndexWeightPct,
      rankInSectorByWeight,
      isTopWeightedConstituent: false,
      dataAvailable: true,
      rsRatio: summary.latest.rsRatio,
      rsMomentum: summary.latest.rsMomentum,
      quadrant: summary.latest.quadrant,
      quadrantEntryDate: summary.quadrantEntryDate,
      barsInQuadrant: summary.barsInQuadrant,
      justEnteredImproving: summary.justEnteredImproving,
      trajectory: summary.trajectory,
      qualifies: false,
      scoreRatio: 0,
      reason: `Outside Top ${cfg.topStocksPerSector} NSE sector index weightage (#${rankInSectorByWeight}, ${sectorIndexWeightPct.toFixed(2)}% weight).`,
    };
  }

  return {
    symbol,
    sector,
    sectorIndexWeightPct,
    rankInSectorByWeight,
    isTopWeightedConstituent: true,
    dataAvailable: true,
    rsRatio: summary.latest.rsRatio,
    rsMomentum: summary.latest.rsMomentum,
    quadrant: summary.latest.quadrant,
    quadrantEntryDate: summary.quadrantEntryDate,
    barsInQuadrant: summary.barsInQuadrant,
    justEnteredImproving: summary.justEnteredImproving,
    trajectory: summary.trajectory,
    qualifies: evalRes.qualifies,
    scoreRatio: evalRes.scoreRatio,
    reason: `Top-#${rankInSectorByWeight} sector weight (${sectorIndexWeightPct.toFixed(1)}%) · ${evalRes.reason}`,
  };
}
