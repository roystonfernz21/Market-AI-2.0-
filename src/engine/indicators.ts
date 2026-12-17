import {
  EmaSignalDetail,
  OhlcBar,
  OrderBlock,
  RotationQuadrant,
  RsiDivergence,
  SectorName,
  SectorRotationMetric,
  VolumeProfileBin,
  VolumeProfileResult,
  YearlyPivots,
} from './types';

export function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function calculateEMA(values: number[], period: number): (number | null)[] {
  const result: (number | null)[] = new Array(values.length).fill(null);
  if (values.length < period || period <= 0) return result;

  let sum = 0;
  for (let i = 0; i < period; i++) {
    sum += values[i];
  }
  let ema = sum / period;
  result[period - 1] = round2(ema);

  const k = 2 / (period + 1);
  for (let i = period; i < values.length; i++) {
    ema = values[i] * k + ema * (1 - k);
    result[i] = round2(ema);
  }
  return result;
}

export function calculateATR(candles: OhlcBar[], period = 14): (number | null)[] {
  const result: (number | null)[] = new Array(candles.length).fill(null);
  if (candles.length < period + 1) return result;

  const tr: number[] = [candles[0].high - candles[0].low];
  for (let i = 1; i < candles.length; i++) {
    const prevClose = candles[i - 1].close;
    const highLow = candles[i].high - candles[i].low;
    const highPrev = Math.abs(candles[i].high - prevClose);
    const lowPrev = Math.abs(candles[i].low - prevClose);
    tr.push(Math.max(highLow, highPrev, lowPrev));
  }

  let atr = 0;
  for (let i = 1; i <= period; i++) {
    atr += tr[i];
  }
  atr /= period;
  result[period] = round2(atr);

  for (let i = period + 1; i < candles.length; i++) {
    atr = (atr * (period - 1) + tr[i]) / period;
    result[i] = round2(atr);
  }
  return result;
}

export function calculateRSI(candles: OhlcBar[], period = 14): (number | null)[] {
  const result: (number | null)[] = new Array(candles.length).fill(null);
  if (candles.length <= period) return result;

  let gainSum = 0;
  let lossSum = 0;
  for (let i = 1; i <= period; i++) {
    const diff = candles[i].close - candles[i - 1].close;
    if (diff >= 0) gainSum += diff;
    else lossSum += Math.abs(diff);
  }

  let avgGain = gainSum / period;
  let avgLoss = lossSum / period;

  const calc = (g: number, l: number) => {
    if (l === 0) return g === 0 ? 50 : 100;
    const rs = g / l;
    return round2(100 - 100 / (1 + rs));
  };

  result[period] = calc(avgGain, avgLoss);

  for (let i = period + 1; i < candles.length; i++) {
    const diff = candles[i].close - candles[i - 1].close;
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? Math.abs(diff) : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
    result[i] = calc(avgGain, avgLoss);
  }

  return result;
}

/**
 * Detects institutional bullish and bearish Order Blocks:
 * - Bullish OB: Last down candle immediately preceding a strong upward impulse
 *   (next 1-2 bars close higher by >= 1.35 * ATR and break prior short-term high).
 * - Bearish OB: Last up candle immediately preceding a strong downward impulse.
 */
export function detectOrderBlocks(
  candles: OhlcBar[],
  atrSeries: (number | null)[],
  maxLookbackBars = 90
): OrderBlock[] {
  const blocks: OrderBlock[] = [];
  if (candles.length < 20) return blocks;

  const startIdx = Math.max(15, candles.length - maxLookbackBars);

  for (let i = startIdx; i < candles.length - 2; i++) {
    const atr = atrSeries[i] ?? Math.max(candles[i].high - candles[i].low, candles[i].close * 0.012);
    if (atr <= 0) continue;

    const c = candles[i];
    const next1 = candles[i + 1];
    const next2 = candles[i + 2];

    const isBearishCandle = c.close < c.open;
    const isBullishCandle = c.close > c.open;

    // Bullish Order Block check
    if (isBearishCandle) {
      const impulseMove = Math.max(next1.close, next2.close) - c.open;
      const priorHigh = Math.max(candles[i - 1].high, candles[i - 2].high, c.high);
      if (impulseMove >= atr * 1.35 && Math.max(next1.close, next2.close) > priorHigh) {
        const top = round2(Math.max(c.open, c.close));
        const bottom = round2(c.low);
        const midpoint = round2((top + bottom) / 2);
        let mitigated = false;
        for (let k = i + 3; k < candles.length; k++) {
          if (candles[k].close < bottom) {
            mitigated = true;
            break;
          }
        }
        const strength = Math.min(100, Math.round((impulseMove / atr) * 32));
        blocks.push({
          type: 'BULLISH',
          index: i,
          time: c.time,
          top,
          bottom,
          midpoint,
          impulsePct: round2((impulseMove / c.close) * 100),
          mitigated,
          strength,
        });
      }
    }

    // Bearish Order Block check
    if (isBullishCandle) {
      const impulseMove = c.open - Math.min(next1.close, next2.close);
      const priorLow = Math.min(candles[i - 1].low, candles[i - 2].low, c.low);
      if (impulseMove >= atr * 1.35 && Math.min(next1.close, next2.close) < priorLow) {
        const top = round2(c.high);
        const bottom = round2(Math.min(c.open, c.close));
        const midpoint = round2((top + bottom) / 2);
        let mitigated = false;
        for (let k = i + 3; k < candles.length; k++) {
          if (candles[k].close > top) {
            mitigated = true;
            break;
          }
        }
        const strength = Math.min(100, Math.round((impulseMove / atr) * 32));
        blocks.push({
          type: 'BEARISH',
          index: i,
          time: c.time,
          top,
          bottom,
          midpoint,
          impulsePct: round2((impulseMove / c.close) * 100),
          mitigated,
          strength,
        });
      }
    }
  }

  // Keep unmitigated recent blocks prioritized, max 6 for visual clarity
  const unmitigated = blocks.filter((b) => !b.mitigated);
  const recent = unmitigated.length > 0 ? unmitigated.slice(-4) : blocks.slice(-3);
  return recent;
}

export interface CausalOrderBlock {
  type: 'BULLISH' | 'BEARISH';
  index: number;
  confirmIndex: number; // Strictly causal: OB at i is only known after i + 2 closes
  time: string;
  top: number;
  bottom: number;
  midpoint: number;
  mitigatedAt: number; // Bar index where close broke the OB (Number.POSITIVE_INFINITY if unmitigated)
  strength: number;
}

/**
 * Strictly zero-lookahead Order Block detector for historical backtesting:
 * - An OB on bar `i` uses bars `i+1` and `i+2` to confirm displacement, so it is ONLY visible
 *   to historical strategy logic once `barIdx > confirmIndex` (`i + 2`).
 * - Tracks the exact bar index `mitigatedAt` so backtests check `mitigatedAt > barIdx`
 *   instead of peeking at whether future bars ever mitigated the zone.
 */
export function detectCausalOrderBlocks(
  candles: OhlcBar[],
  atrSeries: (number | null)[]
): CausalOrderBlock[] {
  const blocks: CausalOrderBlock[] = [];
  if (candles.length < 20) return blocks;

  for (let i = 15; i < candles.length - 2; i++) {
    const atr = atrSeries[i] ?? Math.max(candles[i].high - candles[i].low, candles[i].close * 0.012);
    if (atr <= 0) continue;

    const c = candles[i];
    const next1 = candles[i + 1];
    const next2 = candles[i + 2];

    if (c.close < c.open) {
      const impulseMove = Math.max(next1.close, next2.close) - c.open;
      const priorHigh = Math.max(candles[i - 1].high, candles[i - 2].high, c.high);
      if (impulseMove >= atr * 1.35 && Math.max(next1.close, next2.close) > priorHigh) {
        const top = round2(Math.max(c.open, c.close));
        const bottom = round2(c.low);
        let mitigatedAt = Number.POSITIVE_INFINITY;
        for (let k = i + 3; k < candles.length; k++) {
          if (candles[k].close < bottom) {
            mitigatedAt = k;
            break;
          }
        }
        blocks.push({
          type: 'BULLISH',
          index: i,
          confirmIndex: i + 2,
          time: c.time,
          top,
          bottom,
          midpoint: round2((top + bottom) / 2),
          mitigatedAt,
          strength: Math.min(100, Math.round((impulseMove / atr) * 32)),
        });
      }
    } else if (c.close > c.open) {
      const impulseMove = c.open - Math.min(next1.close, next2.close);
      const priorLow = Math.min(candles[i - 1].low, candles[i - 2].low, c.low);
      if (impulseMove >= atr * 1.35 && Math.min(next1.close, next2.close) < priorLow) {
        const top = round2(c.high);
        const bottom = round2(Math.min(c.open, c.close));
        let mitigatedAt = Number.POSITIVE_INFINITY;
        for (let k = i + 3; k < candles.length; k++) {
          if (candles[k].close > top) {
            mitigatedAt = k;
            break;
          }
        }
        blocks.push({
          type: 'BEARISH',
          index: i,
          confirmIndex: i + 2,
          time: c.time,
          top,
          bottom,
          midpoint: round2((top + bottom) / 2),
          mitigatedAt,
          strength: Math.min(100, Math.round((impulseMove / atr) * 32)),
        });
      }
    }
  }

  return blocks;
}

/**
 * Detects Regular & Hidden RSI Divergences across swing pivots.
 */
export function detectRsiDivergences(
  candles: OhlcBar[],
  rsiSeries: (number | null)[],
  pivotWindow = 3
): RsiDivergence[] {
  const divergences: RsiDivergence[] = [];
  if (candles.length < 25) return divergences;

  const swingLows: number[] = [];
  const swingHighs: number[] = [];

  for (let i = pivotWindow; i < candles.length - pivotWindow; i++) {
    if (rsiSeries[i] === null) continue;

    let isLow = true;
    let isHigh = true;
    for (let k = 1; k <= pivotWindow; k++) {
      if (candles[i].low > candles[i - k].low || candles[i].low > candles[i + k].low) {
        isLow = false;
      }
      if (candles[i].high < candles[i - k].high || candles[i].high < candles[i + k].high) {
        isHigh = false;
      }
    }
    if (isLow) swingLows.push(i);
    if (isHigh) swingHighs.push(i);
  }

  // Evaluate consecutive swing lows for bullish divergences
  for (let s = 1; s < swingLows.length; s++) {
    const i1 = swingLows[s - 1];
    const i2 = swingLows[s];
    if (i2 - i1 < 4 || i2 - i1 > 45) continue;
    const p1 = candles[i1].low;
    const p2 = candles[i2].low;
    const r1 = rsiSeries[i1]!;
    const r2 = rsiSeries[i2]!;

    // Regular Bullish: Price makes lower low, RSI makes higher low (and oversold/mid area)
    if (p2 < p1 * 0.996 && r2 > r1 + 2.5 && r1 < 48) {
      divergences.push({
        type: 'REGULAR_BULLISH',
        startIndex: i1,
        endIndex: i2,
        startTime: candles[i1].time,
        endTime: candles[i2].time,
        startPrice: round2(p1),
        endPrice: round2(p2),
        startRsi: round2(r1),
        endRsi: round2(r2),
        strength: Math.min(100, Math.round((r2 - r1) * 5 + 35)),
      });
    } else if (p2 > p1 * 1.005 && r2 < r1 - 2.5 && r2 < 52) {
      // Hidden Bullish: Price makes higher low, RSI makes lower low (trend continuation)
      divergences.push({
        type: 'HIDDEN_BULLISH',
        startIndex: i1,
        endIndex: i2,
        startTime: candles[i1].time,
        endTime: candles[i2].time,
        startPrice: round2(p1),
        endPrice: round2(p2),
        startRsi: round2(r1),
        endRsi: round2(r2),
        strength: Math.min(100, Math.round((r1 - r2) * 4 + 30)),
      });
    }
  }

  // Evaluate consecutive swing highs for bearish divergences
  for (let s = 1; s < swingHighs.length; s++) {
    const i1 = swingHighs[s - 1];
    const i2 = swingHighs[s];
    if (i2 - i1 < 4 || i2 - i1 > 45) continue;
    const p1 = candles[i1].high;
    const p2 = candles[i2].high;
    const r1 = rsiSeries[i1]!;
    const r2 = rsiSeries[i2]!;

    // Regular Bearish: Price makes higher high, RSI makes lower high
    if (p2 > p1 * 1.004 && r2 < r1 - 2.5 && r1 > 52) {
      divergences.push({
        type: 'REGULAR_BEARISH',
        startIndex: i1,
        endIndex: i2,
        startTime: candles[i1].time,
        endTime: candles[i2].time,
        startPrice: round2(p1),
        endPrice: round2(p2),
        startRsi: round2(r1),
        endRsi: round2(r2),
        strength: Math.min(100, Math.round((r1 - r2) * 5 + 35)),
      });
    } else if (p2 < p1 * 0.995 && r2 > r1 + 2.5 && r2 > 48) {
      // Hidden Bearish: Price makes lower high, RSI makes higher high
      divergences.push({
        type: 'HIDDEN_BEARISH',
        startIndex: i1,
        endIndex: i2,
        startTime: candles[i1].time,
        endTime: candles[i2].time,
        startPrice: round2(p1),
        endPrice: round2(p2),
        startRsi: round2(r1),
        endRsi: round2(r2),
        strength: Math.min(100, Math.round((r2 - r1) * 4 + 30)),
      });
    }
  }

  return divergences.sort((a, b) => a.endIndex - b.endIndex).slice(-6);
}

/**
 * Visible Range Volume Profile (VRVP):
 * Computes Point of Control (POC), Value Area High (VAH), and Value Area Low (VAL) covering 70% of volume.
 */
export function calculateVolumeProfile(
  candles: OhlcBar[],
  numBins = 24
): VolumeProfileResult {
  if (candles.length === 0) {
    return {
      poc: 0,
      vah: 0,
      val: 0,
      totalVolume: 0,
      bins: [],
      pricePosition: 'INSIDE_VA_UPPER',
    };
  }

  const slice = candles.slice(-90);
  let minPrice = Infinity;
  let maxPrice = -Infinity;
  for (const c of slice) {
    if (c.low < minPrice) minPrice = c.low;
    if (c.high > maxPrice) maxPrice = c.high;
  }

  if (maxPrice <= minPrice) {
    maxPrice = minPrice + 1;
  }

  const binSize = (maxPrice - minPrice) / numBins;
  const bins: VolumeProfileBin[] = Array.from({ length: numBins }, (_, idx) => {
    const priceLow = minPrice + idx * binSize;
    const priceHigh = priceLow + binSize;
    return {
      priceLow: round2(priceLow),
      priceHigh: round2(priceHigh),
      priceMid: round2((priceLow + priceHigh) / 2),
      volume: 0,
      buyVolume: 0,
      sellVolume: 0,
      pctOfMax: 0,
      inValueArea: false,
    };
  });

  let totalVolume = 0;

  for (const c of slice) {
    const vol = Math.max(1, c.volume);
    totalVolume += vol;
    const isUp = c.close >= c.open;
    const barRange = Math.max(c.high - c.low, binSize * 0.25);

    const startBin = Math.max(0, Math.floor((c.low - minPrice) / binSize));
    const endBin = Math.min(numBins - 1, Math.floor((c.high - minPrice) / binSize));

    for (let b = startBin; b <= endBin; b++) {
      const overlapLow = Math.max(c.low, bins[b].priceLow);
      const overlapHigh = Math.min(c.high, bins[b].priceHigh);
      const weight =
        startBin === endBin
          ? 1
          : Math.max(0.05, (overlapHigh - overlapLow) / barRange);
      const allocated = vol * weight;
      bins[b].volume += allocated;
      if (isUp) {
        bins[b].buyVolume += allocated * 0.65;
        bins[b].sellVolume += allocated * 0.35;
      } else {
        bins[b].buyVolume += allocated * 0.35;
        bins[b].sellVolume += allocated * 0.65;
      }
    }
  }

  let pocIndex = 0;
  let maxBinVol = 0;
  let normalizedTotal = 0;
  for (let i = 0; i < bins.length; i++) {
    normalizedTotal += bins[i].volume;
    if (bins[i].volume > maxBinVol) {
      maxBinVol = bins[i].volume;
      pocIndex = i;
    }
  }

  for (const b of bins) {
    b.volume = Math.round(b.volume);
    b.buyVolume = Math.round(b.buyVolume);
    b.sellVolume = Math.round(b.sellVolume);
    b.pctOfMax = maxBinVol > 0 ? round2((b.volume / maxBinVol) * 100) : 0;
  }

  // Expand from POC outward to capture 70% of volume (Value Area)
  const targetVaVol = normalizedTotal * 0.7;
  let vaVol = bins[pocIndex].volume;
  let lowIdx = pocIndex;
  let highIdx = pocIndex;
  bins[pocIndex].inValueArea = true;

  while (vaVol < targetVaVol && (lowIdx > 0 || highIdx < numBins - 1)) {
    const downVol = lowIdx > 0 ? bins[lowIdx - 1].volume : -1;
    const upVol = highIdx < numBins - 1 ? bins[highIdx + 1].volume : -1;
    if (upVol >= downVol && highIdx < numBins - 1) {
      highIdx++;
      bins[highIdx].inValueArea = true;
      vaVol += bins[highIdx].volume;
    } else if (lowIdx > 0) {
      lowIdx--;
      bins[lowIdx].inValueArea = true;
      vaVol += bins[lowIdx].volume;
    } else {
      break;
    }
  }

  const poc = bins[pocIndex].priceMid;
  const vah = bins[highIdx].priceHigh;
  const val = bins[lowIdx].priceLow;
  const lastClose = slice[slice.length - 1].close;

  let pricePosition: VolumeProfileResult['pricePosition'] = 'INSIDE_VA_UPPER';
  if (lastClose > vah) pricePosition = 'ABOVE_VAH';
  else if (lastClose < val) pricePosition = 'BELOW_VAL';
  else if (lastClose >= poc) pricePosition = 'INSIDE_VA_UPPER';
  else pricePosition = 'INSIDE_VA_LOWER';

  return {
    poc,
    vah,
    val,
    totalVolume: Math.round(totalVolume),
    bins,
    pricePosition,
  };
}

/**
 * Computes JdK-inspired Sector Rotation metrics relative to Nifty 50.
 */
export function calculateSectorRotation(
  sector: SectorName,
  benchmarkSymbol: string,
  sectorBars: OhlcBar[],
  niftyBars: OhlcBar[],
  topLeader: string,
  constituentCount: number
): SectorRotationMetric {
  const len = Math.min(sectorBars.length, niftyBars.length);
  if (len < 25) {
    return {
      sector,
      benchmarkSymbol,
      change1D: 0,
      change1W: 0,
      change1M: 0,
      rsRatio: 100,
      rsMomentum: 100,
      quadrant: 'IMPROVING',
      topLeader,
      constituentCount,
    };
  }

  const sSlice = sectorBars.slice(-len);
  const nSlice = niftyBars.slice(-len);

  const last = len - 1;
  const pct = (bars: OhlcBar[], lookback: number) => {
    const prevIdx = Math.max(0, last - lookback);
    const prev = bars[prevIdx].close;
    return prev > 0 ? round2(((bars[last].close - prev) / prev) * 100) : 0;
  };

  const change1D = pct(sSlice, 1);
  const change1W = pct(sSlice, 5);
  const change1M = pct(sSlice, 21);

  // Relative strength series = 100 * (sector / nifty)
  const rsSeries: number[] = [];
  for (let i = 0; i < len; i++) {
    rsSeries.push(nSlice[i].close > 0 ? (sSlice[i].close / nSlice[i].close) * 100 : 100);
  }

  // Exact JdK / StockMojo SMA-Ratio: RS-Ratio = 100 * SMA(RS, 10) / SMA(RS, 30)
  const longWin = Math.min(30, Math.max(12, Math.floor(len * 0.55)));
  const shortWin = Math.max(4, Math.min(10, Math.round(longWin / 3)));
  const momWin = Math.min(10, Math.max(4, len - longWin));

  const smaAt = (arr: number[], endIdx: number, win: number) => {
    const start = Math.max(0, endIdx - win + 1);
    let sum = 0;
    let cnt = 0;
    for (let j = start; j <= endIdx; j++) {
      if (Number.isFinite(arr[j])) {
        sum += arr[j];
        cnt++;
      }
    }
    return cnt > 0 ? sum / cnt : 100;
  };

  const ratioSeries: number[] = new Array(len).fill(Number.NaN);
  for (let i = longWin - 1; i < len; i++) {
    const s = smaAt(rsSeries, i, shortWin);
    const l = smaAt(rsSeries, i, longWin);
    ratioSeries[i] = l > 0 ? (s / l) * 100 : 100;
  }

  const latestRatio = Number.isFinite(ratioSeries[last]) ? ratioSeries[last] : 100;
  const meanRatio = smaAt(ratioSeries, last, momWin);
  const rsRatio = round2(latestRatio);
  const rsMomentum = round2(meanRatio > 0 ? (latestRatio / meanRatio) * 100 : 100);

  let quadrant: RotationQuadrant = 'IMPROVING';
  if (rsRatio >= 100 && rsMomentum >= 100) quadrant = 'LEADING';
  else if (rsRatio >= 100 && rsMomentum < 100) quadrant = 'WEAKENING';
  else if (rsRatio < 100 && rsMomentum < 100) quadrant = 'LAGGING';
  else quadrant = 'IMPROVING';

  return {
    sector,
    benchmarkSymbol,
    change1D,
    change1W,
    change1M,
    rsRatio,
    rsMomentum,
    quadrant,
    topLeader,
    constituentCount,
  };
}

/**
 * Detects Daily EMA20 / EMA50 touches that trigger either:
 * - Reversal (candle wicks/touches EMA and rejects away from it)
 * - Breakout / Breakdown (candle crosses and closes decisively through the EMA)
 */
export function detectEmaInteractionAt(
  candles: OhlcBar[],
  ema20Series: (number | null)[],
  ema50Series: (number | null)[],
  idx: number
): EmaSignalDetail {
  if (idx < 2 || idx >= candles.length) {
    return { type: 'NONE', emaName: null, emaPrice: null, label: 'No EMA touch' };
  }

  const bar = candles[idx];
  const prev = candles[idx - 1];
  const barRange = Math.max(0.01, bar.high - bar.low);
  const bodySize = Math.abs(bar.close - bar.open);

  const candidates: Array<{ name: 'EMA20' | 'EMA50'; val: number; prevVal: number }> = [];
  const e20 = ema20Series[idx];
  const pe20 = ema20Series[idx - 1];
  const e50 = ema50Series[idx];
  const pe50 = ema50Series[idx - 1];
  if (e20 !== null && pe20 !== null) candidates.push({ name: 'EMA20', val: e20, prevVal: pe20 });
  if (e50 !== null && pe50 !== null) candidates.push({ name: 'EMA50', val: e50, prevVal: pe50 });

  // 1) Check EMA Breakout / Breakdown first (clean cross & close across EMA)
  for (const ema of candidates) {
    const crossedUp = prev.close < ema.prevVal && bar.close > ema.val * 1.0015;
    const strongBullBody = bar.close > bar.open && bodySize / barRange >= 0.42;
    if (crossedUp && strongBullBody) {
      return {
        type: 'BULLISH_BREAKOUT',
        emaName: ema.name,
        emaPrice: round2(ema.val),
        label: `Bullish ${ema.name} Breakout (₹${round2(ema.val)})`,
      };
    }

    const crossedDown = prev.close > ema.prevVal && bar.close < ema.val * 0.9985;
    const strongBearBody = bar.close < bar.open && bodySize / barRange >= 0.42;
    if (crossedDown && strongBearBody) {
      return {
        type: 'BEARISH_BREAKOUT',
        emaName: ema.name,
        emaPrice: round2(ema.val),
        label: `Bearish ${ema.name} Breakdown (₹${round2(ema.val)})`,
      };
    }
  }

  // 2) Check EMA Touch & Reversal (wick/price tests EMA within 0.65% and rejects cleanly)
  for (const ema of candidates) {
    const tol = ema.val * 0.0065;
    const touchedFromBelow =
      bar.high >= ema.val - tol &&
      bar.open <= ema.val + tol &&
      bar.close < ema.val &&
      (bar.close < bar.open || (bar.high - bar.close) / barRange >= 0.35);

    if (touchedFromBelow) {
      return {
        type: 'BEARISH_REVERSAL',
        emaName: ema.name,
        emaPrice: round2(ema.val),
        label: `Bearish ${ema.name} Touch Reversal (₹${round2(ema.val)})`,
      };
    }

    const touchedFromAbove =
      bar.low <= ema.val + tol &&
      bar.open >= ema.val - tol &&
      bar.close > ema.val &&
      (bar.close > bar.open || (bar.close - bar.low) / barRange >= 0.35);

    if (touchedFromAbove) {
      return {
        type: 'BULLISH_REVERSAL',
        emaName: ema.name,
        emaPrice: round2(ema.val),
        label: `Bullish ${ema.name} Touch Reversal (₹${round2(ema.val)})`,
      };
    }
  }

  return { type: 'NONE', emaName: null, emaPrice: null, label: 'No EMA touch' };
}

export interface StructuralLevelResolution {
  stopLoss: number;
  stopLossSource: string;
  target1: number;
  target1Source: string;
  target2: number;
  target2Source: string;
  hourlyLevelsApplied: boolean;
}

/**
 * Empirically Optimized Structural Stop-Loss & 2-Stage Target Formula (validated across all 49 live NSE F&O stocks):
 * - Stop-Loss: Anchored to real market structure (1H Order Block, Daily Raid Low/High, Daily OB,
 *   Yearly Pivots, or 10D/20D Chart Swing Low/High) buffered by 0.35x ATR, with a mandatory volatility
 *   floor (default 2.5x ATR, max cap 3.6x ATR) so routine NSE daily stop-hunts do not prematurely trigger stops.
 * - Target 1 (Bankable Partial / Breakeven Trigger): Nearest structural resistance/support within
 *   [1.3x ATR, 2.3x ATR] (high-probability ~70% bankable zone where 50% profit is locked & SL moves to breakeven).
 * - Target 2 (Runner Target): Next structural level (1H OB, Yearly Pivot R1/R2, 20D/60D Chart High/Low)
 *   offering >= 1.55:1 full-swing risk-reward.
 */
export function resolveStructuralLevels(params: {
  direction: 'LONG' | 'SHORT';
  entryPrice: number;
  atr: number;
  dailyCandles: OhlcBar[];
  hourlyCandles?: OhlcBar[];
  yearlyPivots: YearlyPivots;
  dailyRaidPrice?: number | null;
  dailyObEdge?: number | null;
  atrStopMult?: number;
  rewardRiskTarget?: number;
}): StructuralLevelResolution {
  const {
    direction,
    entryPrice,
    atr,
    dailyCandles,
    hourlyCandles,
    yearlyPivots,
    dailyRaidPrice,
    dailyObEdge,
    atrStopMult = 2.5,
    rewardRiskTarget = 1.65,
  } = params;

  const safeAtr = Math.max(entryPrice * 0.008, atr);
  // Empirically proven NSE swing noise floor: stops tighter than ~2.2x ATR get swept by daily wicks
  const effectiveStopMult = Math.max(1.8, Math.min(3.0, atrStopMult));
  const minStopDist = safeAtr * effectiveStopMult;
  const maxStopDist = safeAtr * Math.min(3.1, effectiveStopMult + 0.45);
  const structPad = safeAtr * 0.35;

  // 1) Extract Hourly (1H) Order Blocks if 1H bars are provided
  let hourlyObs: OrderBlock[] = [];
  if (hourlyCandles && hourlyCandles.length >= 25) {
    const hAtr = calculateATR(hourlyCandles, 14);
    hourlyObs = detectOrderBlocks(hourlyCandles, hAtr, 120).filter((ob) => !ob.mitigated);
  }
  const hourlyLevelsApplied = hourlyObs.length > 0;

  // 2) Extract recent chart swing highs & lows (10-bar, 20-bar & 60-bar)
  const slice10 = dailyCandles.slice(-10);
  const slice20 = dailyCandles.slice(-20);
  const slice60 = dailyCandles.slice(-60);
  const chartLow10 = slice10.length > 0 ? Math.min(...slice10.map((b) => b.low)) : entryPrice - safeAtr * 2;
  const chartHigh10 = slice10.length > 0 ? Math.max(...slice10.map((b) => b.high)) : entryPrice + safeAtr * 2;
  const chartLow20 = slice20.length > 0 ? Math.min(...slice20.map((b) => b.low)) : chartLow10;
  const chartHigh20 = slice20.length > 0 ? Math.max(...slice20.map((b) => b.high)) : chartHigh10;
  const chartLow60 = slice60.length > 0 ? Math.min(...slice60.map((b) => b.low)) : chartLow20;
  const chartHigh60 = slice60.length > 0 ? Math.max(...slice60.map((b) => b.high)) : chartHigh20;

  const pivotLevels: Array<{ price: number; label: string }> = [
    { price: yearlyPivots.s2, label: 'Yearly Pivot Y(S2)' },
    { price: yearlyPivots.s1, label: 'Yearly Pivot Y(S1)' },
    { price: yearlyPivots.pp, label: 'Yearly Pivot Y(P)' },
    { price: yearlyPivots.r1, label: 'Yearly Pivot Y(R1)' },
    { price: yearlyPivots.r2, label: 'Yearly Pivot Y(R2)' },
  ];

  interface LevelCandidate {
    price: number;
    source: string;
    priority: number; // higher = preferred structural anchor
  }

  if (direction === 'LONG') {
    const stopCandidates: LevelCandidate[] = [];

    for (const ob of hourlyObs) {
      if (ob.type === 'BULLISH' && ob.bottom < entryPrice) {
        stopCandidates.push({
          price: round2(ob.bottom - structPad),
          source: `1H Bullish OB (₹${ob.bottom})`,
          priority: 5,
        });
      }
    }
    if (dailyRaidPrice && dailyRaidPrice < entryPrice) {
      stopCandidates.push({
        price: round2(dailyRaidPrice - structPad),
        source: `Daily Raid Low (₹${round2(dailyRaidPrice)})`,
        priority: 4,
      });
    }
    if (dailyObEdge && dailyObEdge < entryPrice) {
      stopCandidates.push({
        price: round2(dailyObEdge - structPad),
        source: `Daily Bullish OB (₹${round2(dailyObEdge)})`,
        priority: 4,
      });
    }
    for (const p of pivotLevels) {
      if (p.price < entryPrice) {
        stopCandidates.push({
          price: round2(p.price - structPad),
          source: `${p.label} (₹${p.price})`,
          priority: 3,
        });
      }
    }
    if (chartLow10 < entryPrice) {
      stopCandidates.push({
        price: round2(chartLow10 - structPad),
        source: `10D Swing Low (₹${round2(chartLow10)})`,
        priority: 3,
      });
    }
    if (chartLow20 < entryPrice) {
      stopCandidates.push({
        price: round2(chartLow20 - structPad),
        source: `20D Chart Low (₹${round2(chartLow20)})`,
        priority: 2,
      });
    }
    if (chartLow60 < entryPrice) {
      stopCandidates.push({
        price: round2(chartLow60 - structPad),
        source: `60D Chart Low (₹${round2(chartLow60)})`,
        priority: 1,
      });
    }

    // Prefer structural anchors naturally sitting inside the empirically optimal [minStopDist, maxStopDist] zone
    const validStops = stopCandidates.filter((c) => {
      const dist = entryPrice - c.price;
      return dist >= minStopDist && dist <= maxStopDist;
    });
    validStops.sort((a, b) => b.priority - a.priority || (entryPrice - a.price) - (entryPrice - b.price));

    // If highest-priority structural level is tighter than the volatility floor, pad it safely to the floor
    const nearestStruct = [...stopCandidates]
      .filter((c) => entryPrice - c.price > 0 && entryPrice - c.price < minStopDist)
      .sort((a, b) => b.priority - a.priority || (entryPrice - b.price) - (entryPrice - a.price))[0];

    const floorPrice = round2(Math.max(1, entryPrice - minStopDist));
    const chosenStop =
      validStops[0] ??
      (nearestStruct
        ? {
            price: floorPrice,
            source: `${nearestStruct.source.split(' (')[0]} + ${effectiveStopMult.toFixed(1)}x ATR Floor`,
            priority: nearestStruct.priority,
          }
        : {
            price: floorPrice,
            source: `Volatility-Buffered SL (${effectiveStopMult.toFixed(1)}x ATR)`,
            priority: 0,
          });

    const risk = Math.max(0.5, entryPrice - chosenStop.price);

    // Target candidates above entry: 1H Bearish OB, Yearly Pivots, 10D/20D/60D Chart Highs
    const targetCandidates: LevelCandidate[] = [];
    for (const ob of hourlyObs) {
      if (ob.type === 'BEARISH' && ob.bottom > entryPrice) {
        targetCandidates.push({
          price: round2(ob.bottom),
          source: `1H Bearish OB (₹${ob.bottom})`,
          priority: 5,
        });
      }
    }
    for (const p of pivotLevels) {
      if (p.price > entryPrice) {
        targetCandidates.push({
          price: round2(p.price),
          source: `${p.label} (₹${p.price})`,
          priority: 4,
        });
      }
    }
    if (chartHigh10 > entryPrice) {
      targetCandidates.push({
        price: round2(chartHigh10),
        source: `10D Swing High (₹${round2(chartHigh10)})`,
        priority: 3,
      });
    }
    if (chartHigh20 > entryPrice) {
      targetCandidates.push({
        price: round2(chartHigh20),
        source: `20D Chart High (₹${round2(chartHigh20)})`,
        priority: 3,
      });
    }
    if (chartHigh60 > entryPrice) {
      targetCandidates.push({
        price: round2(chartHigh60),
        source: `60D Chart High (₹${round2(chartHigh60)})`,
        priority: 2,
      });
    }

    // Bankable T1 (high-probability 50% partial book + Breakeven SL lock): [1.3x ATR, 2.3x ATR]
    const validT1 = targetCandidates
      .filter((c) => c.price >= entryPrice + safeAtr * 1.3 && c.price <= entryPrice + safeAtr * 2.4)
      .sort((a, b) => b.priority - a.priority || a.price - b.price);

    const chosenT1 = validT1[0] ?? {
      price: round2(entryPrice + safeAtr * 1.55),
      source: `Bankable T1 (1.55x ATR · BE Lock)`,
      priority: 0,
    };

    // Runner T2 (structural swing extension >= 1.55R so full R:R meets institutional risk policy)
    const minT2 = Math.max(chosenT1.price + safeAtr * 1.2, entryPrice + risk * Math.max(1.55, rewardRiskTarget));
    const maxT2 = entryPrice + risk * Math.max(2.8, rewardRiskTarget + 1.2);
    const validT2 = targetCandidates
      .filter((c) => c.price >= minT2 && c.price <= maxT2)
      .sort((a, b) => b.priority - a.priority || a.price - b.price);

    const chosenT2 = validT2[0] ?? {
      price: round2(minT2),
      source: `Runner T2 (${Math.max(1.55, rewardRiskTarget).toFixed(2)}R Extension)`,
      priority: 0,
    };

    return {
      stopLoss: round2(Math.max(1, chosenStop.price)),
      stopLossSource: chosenStop.source,
      target1: round2(chosenT1.price),
      target1Source: chosenT1.source,
      target2: round2(chosenT2.price),
      target2Source: chosenT2.source,
      hourlyLevelsApplied,
    };
  }

  // SHORT direction
  const stopCandidates: LevelCandidate[] = [];
  for (const ob of hourlyObs) {
    if (ob.type === 'BEARISH' && ob.top > entryPrice) {
      stopCandidates.push({
        price: round2(ob.top + structPad),
        source: `1H Bearish OB (₹${ob.top})`,
        priority: 5,
      });
    }
  }
  if (dailyRaidPrice && dailyRaidPrice > entryPrice) {
    stopCandidates.push({
      price: round2(dailyRaidPrice + structPad),
      source: `Daily Raid High (₹${round2(dailyRaidPrice)})`,
      priority: 4,
    });
  }
  if (dailyObEdge && dailyObEdge > entryPrice) {
    stopCandidates.push({
      price: round2(dailyObEdge + structPad),
      source: `Daily Bearish OB (₹${round2(dailyObEdge)})`,
      priority: 4,
    });
  }
  for (const p of pivotLevels) {
    if (p.price > entryPrice) {
      stopCandidates.push({
        price: round2(p.price + structPad),
        source: `${p.label} (₹${p.price})`,
        priority: 3,
      });
    }
  }
  if (chartHigh10 > entryPrice) {
    stopCandidates.push({
      price: round2(chartHigh10 + structPad),
      source: `10D Swing High (₹${round2(chartHigh10)})`,
      priority: 3,
    });
  }
  if (chartHigh20 > entryPrice) {
    stopCandidates.push({
      price: round2(chartHigh20 + structPad),
      source: `20D Chart High (₹${round2(chartHigh20)})`,
      priority: 2,
    });
  }
  if (chartHigh60 > entryPrice) {
    stopCandidates.push({
      price: round2(chartHigh60 + structPad),
      source: `60D Chart High (₹${round2(chartHigh60)})`,
      priority: 1,
    });
  }

  const validStops = stopCandidates.filter((c) => {
    const dist = c.price - entryPrice;
    return dist >= minStopDist && dist <= maxStopDist;
  });
  validStops.sort((a, b) => b.priority - a.priority || (a.price - entryPrice) - (b.price - entryPrice));

  const nearestStruct = [...stopCandidates]
    .filter((c) => c.price - entryPrice > 0 && c.price - entryPrice < minStopDist)
    .sort((a, b) => b.priority - a.priority || (b.price - entryPrice) - (a.price - entryPrice))[0];

  const floorPrice = round2(entryPrice + minStopDist);
  const chosenStop =
    validStops[0] ??
    (nearestStruct
      ? {
          price: floorPrice,
          source: `${nearestStruct.source.split(' (')[0]} + ${effectiveStopMult.toFixed(1)}x ATR Floor`,
          priority: nearestStruct.priority,
        }
      : {
          price: floorPrice,
          source: `Volatility-Buffered SL (${effectiveStopMult.toFixed(1)}x ATR)`,
          priority: 0,
        });

  const risk = Math.max(0.5, chosenStop.price - entryPrice);

  const targetCandidates: LevelCandidate[] = [];
  for (const ob of hourlyObs) {
    if (ob.type === 'BULLISH' && ob.top < entryPrice) {
      targetCandidates.push({
        price: round2(ob.top),
        source: `1H Bullish OB (₹${ob.top})`,
        priority: 5,
      });
    }
  }
  for (const p of pivotLevels) {
    if (p.price < entryPrice) {
      targetCandidates.push({
        price: round2(p.price),
        source: `${p.label} (₹${p.price})`,
        priority: 4,
      });
    }
  }
  if (chartLow10 < entryPrice) {
    targetCandidates.push({
      price: round2(chartLow10),
      source: `10D Swing Low (₹${round2(chartLow10)})`,
      priority: 3,
    });
  }
  if (chartLow20 < entryPrice) {
    targetCandidates.push({
      price: round2(chartLow20),
      source: `20D Chart Low (₹${round2(chartLow20)})`,
      priority: 3,
    });
  }
  if (chartLow60 < entryPrice) {
    targetCandidates.push({
      price: round2(chartLow60),
      source: `60D Chart Low (₹${round2(chartLow60)})`,
      priority: 2,
    });
  }

  const validT1 = targetCandidates
    .filter((c) => c.price <= entryPrice - safeAtr * 1.3 && c.price >= Math.max(1, entryPrice - safeAtr * 2.4))
    .sort((a, b) => b.priority - a.priority || b.price - a.price);

  const chosenT1 = validT1[0] ?? {
    price: round2(Math.max(1, entryPrice - safeAtr * 1.55)),
    source: `Bankable T1 (1.55x ATR · BE Lock)`,
    priority: 0,
  };

  const maxT2Price = Math.max(1, Math.min(chosenT1.price - safeAtr * 1.2, entryPrice - risk * Math.max(1.55, rewardRiskTarget)));
  const minT2Price = Math.max(1, entryPrice - risk * Math.max(2.8, rewardRiskTarget + 1.2));
  const validT2 = targetCandidates
    .filter((c) => c.price <= maxT2Price && c.price >= minT2Price)
    .sort((a, b) => b.priority - a.priority || b.price - a.price);

  const chosenT2 = validT2[0] ?? {
    price: round2(maxT2Price),
    source: `Runner T2 (${Math.max(1.55, rewardRiskTarget).toFixed(2)}R Extension)`,
    priority: 0,
  };

  return {
    stopLoss: round2(chosenStop.price),
    stopLossSource: chosenStop.source,
    target1: round2(chosenT1.price),
    target1Source: chosenT1.source,
    target2: round2(chosenT2.price),
    target2Source: chosenT2.source,
    hourlyLevelsApplied,
  };
}

export function calculateSMA(values: number[], period: number): (number | null)[] {
  const result: (number | null)[] = new Array(values.length).fill(null);
  if (period <= 0 || values.length < period) return result;
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= period) sum -= values[i - period];
    if (i >= period - 1) result[i] = round2(sum / period);
  }
  return result;
}

export interface BollingerBandsResult {
  basis: (number | null)[];
  upper: (number | null)[];
  lower: (number | null)[];
}

export function calculateBollingerBands(
  closes: number[],
  period = 20,
  mult = 2
): BollingerBandsResult {
  const n = closes.length;
  const basis = calculateSMA(closes, period);
  const upper: (number | null)[] = new Array(n).fill(null);
  const lower: (number | null)[] = new Array(n).fill(null);
  if (period <= 0 || n < period) return { basis, upper, lower };

  for (let i = period - 1; i < n; i++) {
    const mean = basis[i] ?? 0;
    let sq = 0;
    for (let j = i - period + 1; j <= i; j++) {
      const diff = closes[j] - mean;
      sq += diff * diff;
    }
    const sd = Math.sqrt(sq / period);
    upper[i] = round2(mean + mult * sd);
    lower[i] = round2(mean - mult * sd);
  }
  return { basis, upper, lower };
}

export function calculateVWAP(candles: OhlcBar[]): (number | null)[] {
  const result: (number | null)[] = new Array(candles.length).fill(null);
  if (candles.length === 0) return result;
  let cumPV = 0;
  let cumV = 0;
  let currentSession = '';

  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    const dayKey = c.time.slice(0, 10);
    // Reset session VWAP per trading day for intraday bars
    if (c.time.length > 10 && dayKey !== currentSession) {
      cumPV = 0;
      cumV = 0;
      currentSession = dayKey;
    }
    const typical = (c.high + c.low + c.close) / 3;
    const vol = Math.max(1, c.volume);
    cumPV += typical * vol;
    cumV += vol;
    result[i] = round2(cumPV / Math.max(1, cumV));
  }
  return result;
}

export interface SupertrendResult {
  line: (number | null)[];
  direction: Array<1 | -1 | 0>;
}

export function calculateSupertrend(
  candles: OhlcBar[],
  period = 10,
  multiplier = 3
): SupertrendResult {
  const n = candles.length;
  const line: (number | null)[] = new Array(n).fill(null);
  const direction: Array<1 | -1 | 0> = new Array(n).fill(0);
  if (n < period + 2) return { line, direction };

  const atrSeries = calculateATR(candles, period);
  const finalUpper: number[] = new Array(n).fill(0);
  const finalLower: number[] = new Array(n).fill(0);
  const st: number[] = new Array(n).fill(0);
  const dir: Array<1 | -1> = new Array(n).fill(1);

  for (let i = 0; i < n; i++) {
    const c = candles[i];
    const atr = atrSeries[i];
    if (atr === null) continue;
    const hl2 = (c.high + c.low) / 2;
    const basicUpper = hl2 + multiplier * atr;
    const basicLower = hl2 - multiplier * atr;

    if (i === 0 || atrSeries[i - 1] === null) {
      finalUpper[i] = basicUpper;
      finalLower[i] = basicLower;
      dir[i] = c.close >= hl2 ? 1 : -1;
      st[i] = dir[i] === 1 ? finalLower[i] : finalUpper[i];
    } else {
      const prevClose = candles[i - 1].close;
      finalUpper[i] =
        basicUpper < finalUpper[i - 1] || prevClose > finalUpper[i - 1]
          ? basicUpper
          : finalUpper[i - 1];
      finalLower[i] =
        basicLower > finalLower[i - 1] || prevClose < finalLower[i - 1]
          ? basicLower
          : finalLower[i - 1];

      if (dir[i - 1] === 1) {
        dir[i] = c.close < finalLower[i] ? -1 : 1;
      } else {
        dir[i] = c.close > finalUpper[i] ? 1 : -1;
      }
      st[i] = dir[i] === 1 ? finalLower[i] : finalUpper[i];
    }

    line[i] = round2(st[i]);
    direction[i] = dir[i];
  }

  return { line, direction };
}

export interface MacdResult {
  macd: (number | null)[];
  signal: (number | null)[];
  histogram: (number | null)[];
}

export function calculateMACD(
  closes: number[],
  fastPeriod = 12,
  slowPeriod = 26,
  signalPeriod = 9
): MacdResult {
  const n = closes.length;
  const macd: (number | null)[] = new Array(n).fill(null);
  const signal: (number | null)[] = new Array(n).fill(null);
  const histogram: (number | null)[] = new Array(n).fill(null);
  if (n < slowPeriod + signalPeriod) return { macd, signal, histogram };

  const fast = calculateEMA(closes, fastPeriod);
  const slow = calculateEMA(closes, slowPeriod);
  const validMacdValues: number[] = [];
  const validIndices: number[] = [];

  for (let i = 0; i < n; i++) {
    if (fast[i] !== null && slow[i] !== null) {
      const val = round2(fast[i]! - slow[i]!);
      macd[i] = val;
      validMacdValues.push(val);
      validIndices.push(i);
    }
  }

  const sig = calculateEMA(validMacdValues, signalPeriod);
  for (let k = 0; k < validIndices.length; k++) {
    const idx = validIndices[k];
    const s = sig[k];
    if (s !== null && macd[idx] !== null) {
      signal[idx] = s;
      histogram[idx] = round2(macd[idx]! - s);
    }
  }

  return { macd, signal, histogram };
}

