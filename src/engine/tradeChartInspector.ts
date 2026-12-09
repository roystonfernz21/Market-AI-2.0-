import {
  calculateATR,
  calculateEMA,
  calculateRSI,
  calculateVolumeProfile,
  detectCausalOrderBlocks,
  detectEmaInteractionAt,
  detectRsiDivergences,
  round2,
} from './indicators';
import { getInstrumentMeta } from './nseUniverse';
import { PortfolioTrade } from './portfolioBacktest';
import { runRoystonOrderFlow } from './roystonOrderFlow';
import {
  ConfirmedRsiDivergence,
  DEFAULT_TRADING_AI_MODULES,
  detectConfirmedRsiDivergences,
} from './tradingAiModules';
import {
  EmaSignalDetail,
  OhlcBar,
  RotationQuadrant,
  RoystonAnalysisResult,
  RsiDivergence,
  SectorName,
  VolumeProfileResult,
  YearlyPivots,
} from './types';

export type SectorMovementDirection = 'RISING' | 'FALLING' | 'SIDEWAYS';

export interface OptionCandleBar {
  time: string;
  open: number;
  high: number;
  low: number;
  close: number;
  spotClose: number;
  estDelta: number;
}

export interface OptionChartAnalysis {
  contractLabel: string;
  isSimulatedReference: boolean;
  optionAction: 'BUY' | 'SELL';
  optionType: 'CE' | 'PE';
  strike: number;
  entryPremium: number;
  exitPremium: number;
  stopLossPremium: number;
  targetPremium: number;
  peakPremium: number;
  troughPremium: number;
  premiumChangePct: number;
  estimatedDelta: number;
  dailyThetaPct: number;
  bars: OptionCandleBar[];
}

export interface SectorMovementPoint {
  date: string;
  sectorPct: number;
  niftyPct: number;
}

export interface SectorMovementAnalysis {
  sector: SectorName;
  quadrant: RotationQuadrant;
  direction: SectorMovementDirection;
  directionLabel: string;
  move5DPct: number;
  move20DPct: number;
  moveDuringTradePct: number;
  rsVsNifty20DPct: number;
  sectorAligned: boolean;
  series: SectorMovementPoint[];
}

export interface SystemIndicatorSnapshotRow {
  name: string;
  category: 'TREND' | 'ORDER_FLOW' | 'MOMENTUM' | 'LEVELS' | 'MACRO';
  usedForEntry: boolean;
  usedForExit: boolean;
  entryReading: string;
  exitReading: string;
  status: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
}

export interface PortfolioTradeChartData {
  trade: PortfolioTrade;
  windowOffset: number;
  candles: OhlcBar[];
  entryLocalIdx: number;
  exitLocalIdx: number;
  holdingBars: number;
  ema20: (number | null)[];
  ema50: (number | null)[];
  ema100: (number | null)[];
  atr14: (number | null)[];
  rsi14: (number | null)[];
  rsi6: (number | null)[];
  rsi2: (number | null)[];
  volumeProfile: VolumeProfileResult;
  royston: RoystonAnalysisResult;
  yearlyPivots: YearlyPivots;
  rsi14Divergences: RsiDivergence[];
  rsi6Divergences: ConfirmedRsiDivergence[];
  causalOrderBlocks: Array<{
    type: 'BULLISH' | 'BEARISH';
    startIdx: number;
    top: number;
    bottom: number;
  }>;
  entryEmaSignal: EmaSignalDetail;
  exitEmaSignal: EmaSignalDetail;
  optionChart: OptionChartAnalysis;
  sectorMovement: SectorMovementAnalysis;
  systemIndicators: SystemIndicatorSnapshotRow[];
}

function findDateIndex(bars: OhlcBar[], isoDate: string): number {
  const target = isoDate.slice(0, 10);
  const exact = bars.findIndex((b) => b.time.slice(0, 10) === target);
  if (exact >= 0) return exact;
  let best = bars.length - 1;
  for (let i = 0; i < bars.length; i++) {
    if (bars[i].time.slice(0, 10) >= target) {
      best = i;
      break;
    }
  }
  return Math.max(0, Math.min(bars.length - 1, best));
}

function estimateOptionPremiumForSpot(args: {
  spot: number;
  refSpot: number;
  entryPrem: number;
  strike: number;
  optionType: 'CE' | 'PE';
  optionAction: 'BUY' | 'SELL';
  barsFromEntry: number;
  atr: number;
}): { prem: number; delta: number } {
  const { spot, refSpot, entryPrem, strike, optionType, optionAction, barsFromEntry, atr } = args;
  const isCall = optionType === 'CE';
  const isSell = optionAction === 'SELL';
  const spotMove = isCall ? spot - refSpot : refSpot - spot;
  const moneyness = isCall ? (spot - strike) / Math.max(1, strike) : (strike - spot) / Math.max(1, strike);
  const baseDelta = isSell ? 0.30 : 0.55;
  const delta = Math.max(0.10, Math.min(0.85, baseDelta + moneyness * 2.4 + (spotMove / Math.max(1, refSpot)) * 1.6));
  const gammaBoost = 0.35 * (spotMove * spotMove) / Math.max(1, refSpot * Math.max(1, atr));
  const intrinsic = isCall ? Math.max(0, spot - strike) : Math.max(0, strike - spot);
  const dailyThetaRate = isSell ? 0.022 : 0.015;
  const thetaShift =
    barsFromEntry >= 0
      ? -entryPrem * dailyThetaRate * barsFromEntry
      : entryPrem * dailyThetaRate * Math.min(10, Math.abs(barsFromEntry)) * 0.45;
  const raw = entryPrem + spotMove * delta + (spotMove > 0 ? gammaBoost : 0) + thetaShift;
  const floor = Math.max(0.5, intrinsic * 0.96, entryPrem * 0.06);
  return {
    prem: round2(Math.max(floor, raw)),
    delta: round2(isCall ? delta : -delta),
  };
}

export function buildPortfolioTradeChartData(args: {
  trade: PortfolioTrade;
  symbolBars: OhlcBar[];
  sectorBars?: OhlcBar[];
  niftyBars?: OhlcBar[];
}): PortfolioTradeChartData {
  const { trade, symbolBars, sectorBars = [], niftyBars = [] } = args;
  const safeBars: OhlcBar[] = symbolBars.length > 0 ? symbolBars : [
    {
      time: trade.entryDate,
      timestamp: Date.parse(trade.entryDate) || Date.now(),
      open: trade.entryPrice,
      high: Math.max(trade.entryPrice, trade.exitPrice),
      low: Math.min(trade.entryPrice, trade.exitPrice),
      close: trade.exitPrice,
      volume: 100_000,
    },
  ];

  const entryFullIdx = findDateIndex(safeBars, trade.entryDate);
  const exitFullIdx = Math.max(entryFullIdx, findDateIndex(safeBars, trade.exitDate));
  const holdingBars = Math.max(1, exitFullIdx - entryFullIdx);

  // Compute full-series system indicators before slicing so EMAs, RSIs, Order Blocks, and Pivots are accurate
  const closes = safeBars.map((b) => b.close);
  const fullEma20 = calculateEMA(closes, 20);
  const fullEma50 = calculateEMA(closes, 50);
  const fullEma100 = calculateEMA(closes, 100);
  const fullAtr14 = calculateATR(safeBars, 14);
  const fullRsi14 = calculateRSI(safeBars, 14);
  const fullRsi6 = calculateRSI(safeBars, 6);
  const fullRsi2 = calculateRSI(safeBars, 2);

  const fullRoyston = runRoystonOrderFlow(
    safeBars,
    fullRsi14,
    fullEma50,
    trade.sectorQuadrant,
    3,
    3,
    Math.min(260, safeBars.length)
  );
  const fullRsi14Divs = detectRsiDivergences(safeBars, fullRsi14, 3);
  const fullRsi6Divs = detectConfirmedRsiDivergences(
    safeBars,
    DEFAULT_TRADING_AI_MODULES.rsiDivergence,
    '1D'
  );
  const fullCausalObs = detectCausalOrderBlocks(safeBars, fullAtr14);

  const entryEmaSignal = detectEmaInteractionAt(safeBars, fullEma20, fullEma50, entryFullIdx);
  const exitEmaSignal = detectEmaInteractionAt(safeBars, fullEma20, fullEma50, exitFullIdx);

  // Center visible window around the trade execution with ample pre-entry and post-exit context
  const preContext = 42;
  const postContext = 24;
  const maxWindow = 105;
  let winStart = Math.max(0, entryFullIdx - preContext);
  let winEnd = Math.min(safeBars.length, exitFullIdx + postContext + 1);
  if (winEnd - winStart > maxWindow) {
    const tradeMid = Math.floor((entryFullIdx + exitFullIdx) / 2);
    winStart = Math.max(0, Math.min(entryFullIdx - 12, tradeMid - Math.floor(maxWindow / 2)));
    winEnd = Math.min(safeBars.length, winStart + maxWindow);
  }
  const candles = safeBars.slice(winStart, winEnd);
  const entryLocalIdx = Math.max(0, Math.min(candles.length - 1, entryFullIdx - winStart));
  const exitLocalIdx = Math.max(entryLocalIdx, Math.min(candles.length - 1, exitFullIdx - winStart));

  const ema20 = fullEma20.slice(winStart, winEnd);
  const ema50 = fullEma50.slice(winStart, winEnd);
  const ema100 = fullEma100.slice(winStart, winEnd);
  const atr14 = fullAtr14.slice(winStart, winEnd);
  const rsi14 = fullRsi14.slice(winStart, winEnd);
  const rsi6 = fullRsi6.slice(winStart, winEnd);
  const rsi2 = fullRsi2.slice(winStart, winEnd);
  const volumeProfile = calculateVolumeProfile(candles, 22);

  // Filter causal OBs visible in the window
  const causalOrderBlocks = fullCausalObs
    .filter((ob) => ob.index >= winStart - 25 && ob.index < winEnd)
    .slice(-6)
    .map((ob) => ({
      type: ob.type,
      startIdx: Math.max(0, ob.index - winStart),
      top: ob.top,
      bottom: ob.bottom,
    }));

  // Build Option Contract Premium Chart over the same visible window
  const meta = getInstrumentMeta(trade.symbol);
  const strikeStep = meta?.strikeStep ?? Math.max(10, Math.round(trade.entryPrice * 0.02));
  const optionAction: 'BUY' | 'SELL' = trade.optionAction ?? 'BUY';
  const optionType: 'CE' | 'PE' =
    trade.optionType ??
    (optionAction === 'SELL'
      ? trade.direction === 'LONG'
        ? 'PE'
        : 'CE'
      : trade.direction === 'LONG'
        ? 'CE'
        : 'PE');
  const strike =
    trade.optionStrike ??
    Math.round(trade.entryPrice / strikeStep) * strikeStep;
  const entryAtr = fullAtr14[entryFullIdx] ?? trade.entryPrice * 0.02;
  const entryPrem =
    trade.entryOptionPremium ??
    round2(Math.max(12, entryAtr * 1.45 + trade.entryPrice * 0.015));

  const rawOptionBars: OptionCandleBar[] = candles.map((bar, localIdx) => {
    const barsFromEntry = localIdx - entryLocalIdx;
    const oEst = estimateOptionPremiumForSpot({
      spot: bar.open,
      refSpot: trade.entryPrice,
      entryPrem,
      strike,
      optionType,
      optionAction,
      barsFromEntry,
      atr: entryAtr,
    });
    const cEst = estimateOptionPremiumForSpot({
      spot: bar.close,
      refSpot: trade.entryPrice,
      entryPrem,
      strike,
      optionType,
      optionAction,
      barsFromEntry,
      atr: entryAtr,
    });
    const favSpot = optionType === 'CE' ? bar.high : bar.low;
    const advSpot = optionType === 'CE' ? bar.low : bar.high;
    const hEst = estimateOptionPremiumForSpot({
      spot: favSpot,
      refSpot: trade.entryPrice,
      entryPrem,
      strike,
      optionType,
      optionAction,
      barsFromEntry,
      atr: entryAtr,
    });
    const lEst = estimateOptionPremiumForSpot({
      spot: advSpot,
      refSpot: trade.entryPrice,
      entryPrem,
      strike,
      optionType,
      optionAction,
      barsFromEntry,
      atr: entryAtr,
    });

    const high = round2(Math.max(oEst.prem, cEst.prem, hEst.prem, lEst.prem));
    const low = round2(Math.min(oEst.prem, cEst.prem, hEst.prem, lEst.prem));
    return {
      time: bar.time,
      open: oEst.prem,
      high,
      low,
      close: cEst.prem,
      spotClose: bar.close,
      estDelta: cEst.delta,
    };
  });

  // Anchor entry & exit bars to exact recorded option premiums when available
  if (rawOptionBars[entryLocalIdx]) {
    rawOptionBars[entryLocalIdx] = {
      ...rawOptionBars[entryLocalIdx],
      open: entryPrem,
      high: Math.max(rawOptionBars[entryLocalIdx].high, entryPrem),
      low: Math.min(rawOptionBars[entryLocalIdx].low, entryPrem),
    };
  }
  const exitPrem =
    trade.exitOptionPremium ??
    rawOptionBars[exitLocalIdx]?.close ??
    entryPrem;
  if (rawOptionBars[exitLocalIdx]) {
    rawOptionBars[exitLocalIdx] = {
      ...rawOptionBars[exitLocalIdx],
      close: exitPrem,
      high: Math.max(rawOptionBars[exitLocalIdx].high, exitPrem),
      low: Math.min(rawOptionBars[exitLocalIdx].low, exitPrem),
    };
  }

  const slPremEst = estimateOptionPremiumForSpot({
    spot: trade.stopLoss,
    refSpot: trade.entryPrice,
    entryPrem,
    strike,
    optionType,
    optionAction,
    barsFromEntry: Math.min(5, holdingBars),
    atr: entryAtr,
  }).prem;
  const tgtPremEst = estimateOptionPremiumForSpot({
    spot: trade.target,
    refSpot: trade.entryPrice,
    entryPrem,
    strike,
    optionType,
    optionAction,
    barsFromEntry: Math.min(5, holdingBars),
    atr: entryAtr,
  }).prem;

  const heldOptSlice = rawOptionBars.slice(entryLocalIdx, exitLocalIdx + 1);
  const peakPremium =
    heldOptSlice.length > 0 ? Math.max(...heldOptSlice.map((b) => b.high)) : entryPrem;
  const troughPremium =
    heldOptSlice.length > 0 ? Math.min(...heldOptSlice.map((b) => b.low)) : entryPrem;
  const premiumChangePct =
    entryPrem > 0
      ? round2(
          optionAction === 'SELL'
            ? ((entryPrem - exitPrem) / entryPrem) * 100
            : ((exitPrem - entryPrem) / entryPrem) * 100
        )
      : 0;

  const optionChart: OptionChartAnalysis = {
    contractLabel:
      trade.optionContract ??
      `${optionAction} ${trade.symbol} ${strike} ${optionType} (ATM Ref)`,
    isSimulatedReference: trade.tradeMode !== 'OPTION' || !trade.optionContract,
    optionAction,
    optionType,
    strike,
    entryPremium: entryPrem,
    exitPremium: exitPrem,
    stopLossPremium: optionAction === 'SELL' ? round2(entryPrem * 2.1) : slPremEst,
    targetPremium: optionAction === 'SELL' ? round2(entryPrem * 0.45) : tgtPremEst,
    peakPremium: round2(peakPremium),
    troughPremium: round2(troughPremium),
    premiumChangePct,
    estimatedDelta: rawOptionBars[entryLocalIdx]?.estDelta ?? (optionType === 'CE' ? 0.55 : -0.55),
    dailyThetaPct: optionAction === 'SELL' ? 2.2 : -1.5,
    bars: rawOptionBars,
  };

  // Compute Sector Movement & Direction around the trade window
  const sectorMap = new Map<string, OhlcBar>();
  sectorBars.forEach((b) => sectorMap.set(b.time.slice(0, 10), b));
  const niftyMap = new Map<string, OhlcBar>();
  niftyBars.forEach((b) => niftyMap.set(b.time.slice(0, 10), b));

  const secEntryIdx = sectorBars.length > 0 ? findDateIndex(sectorBars, trade.entryDate) : -1;
  const secExitIdx = sectorBars.length > 0 ? findDateIndex(sectorBars, trade.exitDate) : -1;
  const niftyEntryIdx = niftyBars.length > 0 ? findDateIndex(niftyBars, trade.entryDate) : -1;

  let move5DPct = 0;
  let move20DPct = 0;
  let moveDuringTradePct = 0;
  let rsVsNifty20DPct = 0;

  if (secEntryIdx >= 0 && sectorBars[secEntryIdx]) {
    const cEntry = sectorBars[secEntryIdx].close;
    const c5 = sectorBars[Math.max(0, secEntryIdx - 5)].close;
    const c20 = sectorBars[Math.max(0, secEntryIdx - 20)].close;
    const cExit = sectorBars[Math.max(secEntryIdx, secExitIdx)]?.close ?? cEntry;
    move5DPct = c5 > 0 ? round2(((cEntry - c5) / c5) * 100) : 0;
    move20DPct = c20 > 0 ? round2(((cEntry - c20) / c20) * 100) : 0;
    moveDuringTradePct = cEntry > 0 ? round2(((cExit - cEntry) / cEntry) * 100) : 0;

    if (niftyEntryIdx >= 0 && niftyBars[niftyEntryIdx]) {
      const nEntry = niftyBars[niftyEntryIdx].close;
      const n20 = niftyBars[Math.max(0, niftyEntryIdx - 20)].close;
      const nifty20 = n20 > 0 ? ((nEntry - n20) / n20) * 100 : 0;
      rsVsNifty20DPct = round2(move20DPct - nifty20);
    }
  } else {
    // Fallback derived from quadrant when sector benchmark bars aren't present
    move20DPct =
      trade.sectorQuadrant === 'LEADING'
        ? 4.2
        : trade.sectorQuadrant === 'IMPROVING'
          ? 1.6
          : trade.sectorQuadrant === 'WEAKENING'
            ? -1.1
            : -3.4;
    move5DPct = round2(move20DPct * 0.35);
    moveDuringTradePct = round2(((trade.exitPrice - trade.entryPrice) / Math.max(1, trade.entryPrice)) * 60);
    rsVsNifty20DPct = round2(move20DPct * 0.6);
  }

  let secDirection: SectorMovementDirection = 'SIDEWAYS';
  if (move20DPct >= 1.0 || (move5DPct >= 0.7 && move20DPct >= 0)) {
    secDirection = 'RISING';
  } else if (move20DPct <= -1.0 || (move5DPct <= -0.7 && move20DPct <= 0)) {
    secDirection = 'FALLING';
  }
  const directionLabel =
    secDirection === 'RISING'
      ? 'Uptrend / Rising'
      : secDirection === 'FALLING'
        ? 'Downtrend / Falling'
        : 'Sideways / Consolidating';

  const baseSecClose =
    sectorMap.get(candles[0]?.time.slice(0, 10) ?? '')?.close ??
    sectorBars[Math.max(0, secEntryIdx - entryLocalIdx)]?.close ??
    100;
  const baseNiftyClose =
    niftyMap.get(candles[0]?.time.slice(0, 10) ?? '')?.close ??
    niftyBars[Math.max(0, niftyEntryIdx - entryLocalIdx)]?.close ??
    100;

  let lastSecVal = baseSecClose;
  let lastNiftyVal = baseNiftyClose;
  const sectorSeries: SectorMovementPoint[] = candles.map((bar) => {
    const d = bar.time.slice(0, 10);
    const sBar = sectorMap.get(d);
    const nBar = niftyMap.get(d);
    if (sBar) lastSecVal = sBar.close;
    if (nBar) lastNiftyVal = nBar.close;
    return {
      date: d,
      sectorPct: baseSecClose > 0 ? round2(((lastSecVal - baseSecClose) / baseSecClose) * 100) : 0,
      niftyPct: baseNiftyClose > 0 ? round2(((lastNiftyVal - baseNiftyClose) / baseNiftyClose) * 100) : 0,
    };
  });

  const sectorMovement: SectorMovementAnalysis = {
    sector: trade.sector,
    quadrant: trade.sectorQuadrant,
    direction: secDirection,
    directionLabel,
    move5DPct,
    move20DPct,
    moveDuringTradePct,
    rsVsNifty20DPct,
    sectorAligned: trade.sectorAligned,
    series: sectorSeries,
  };

  // Build comprehensive System Indicators snapshot (all indicators available in the platform)
  const e20Entry = fullEma20[entryFullIdx];
  const e50Entry = fullEma50[entryFullIdx];
  const e100Entry = fullEma100[entryFullIdx];
  const e20Exit = fullEma20[exitFullIdx];
  const e50Exit = fullEma50[exitFullIdx];
  const e100Exit = fullEma100[exitFullIdx];
  const rsi14Entry = fullRsi14[entryFullIdx];
  const rsi14Exit = fullRsi14[exitFullIdx];
  const rsi6Entry = fullRsi6[entryFullIdx];
  const rsi6Exit = fullRsi6[exitFullIdx];
  const rsi2Entry = fullRsi2[entryFullIdx];
  const rsi2Exit = fullRsi2[exitFullIdx];
  const atrExit = fullAtr14[exitFullIdx] ?? entryAtr;

  const nearEntryDot = fullRoyston.allDots.find(
    (d) => d.barIndex >= entryFullIdx - 5 && d.barIndex <= entryFullIdx + 1
  );
  const nearExitDot = fullRoyston.allDots.find(
    (d) => d.barIndex >= exitFullIdx - 3 && d.barIndex <= exitFullIdx + 1
  );
  const nearEntryBos = fullRoyston.structureBreaks
    .filter((s) => s.endIndex <= entryFullIdx)
    .slice(-1)[0];
  const nearExitBos = fullRoyston.structureBreaks
    .filter((s) => s.endIndex <= exitFullIdx)
    .slice(-1)[0];
  const entryDiv14 = fullRsi14Divs.find(
    (d) => d.endIndex >= entryFullIdx - 10 && d.endIndex <= entryFullIdx
  );
  const exitDiv14 = fullRsi14Divs.find(
    (d) => d.endIndex >= exitFullIdx - 5 && d.endIndex <= exitFullIdx
  );
  const entryDiv6 = fullRsi6Divs.find(
    (d) => d.confirmIndex >= entryFullIdx - 10 && d.confirmIndex <= entryFullIdx
  );
  const exitDiv6 = fullRsi6Divs.find(
    (d) => d.confirmIndex >= exitFullIdx - 4 && d.confirmIndex <= exitFullIdx
  );
  const entryOb = fullCausalObs
    .filter((ob) => ob.index <= entryFullIdx)
    .slice(-1)[0];

  const yp = fullRoyston.yearlyPivots;
  const pivotZone = (p: number) =>
    p >= yp.r2
      ? `Above Y(R2) ₹${yp.r2}`
      : p >= yp.r1
        ? `Y(R1)–Y(R2) (PP ₹${yp.pp})`
        : p >= yp.pp
          ? `Above Y(P) ₹${yp.pp}`
          : p >= yp.s1
            ? `Y(S1)–Y(P) (PP ₹${yp.pp})`
            : `Below Y(S1) ₹${yp.s1}`;

  const vpZone = (p: number) =>
    p > volumeProfile.vah
      ? `Above VAH (POC ₹${volumeProfile.poc})`
      : p < volumeProfile.val
        ? `Below VAL (POC ₹${volumeProfile.poc})`
        : `Inside Value Area (POC ₹${volumeProfile.poc})`;

  const used = new Set(trade.indicatorsUsed);
  const exitLower = trade.exitDetail.toLowerCase();

  const systemIndicators: SystemIndicatorSnapshotRow[] = [
    {
      name: 'Sector Rotation & Direction',
      category: 'MACRO',
      usedForEntry: trade.sectorAligned,
      usedForExit: false,
      entryReading: `${trade.sector} · ${trade.sectorQuadrant} · ${directionLabel} (${move20DPct >= 0 ? '+' : ''}${move20DPct}% 20D)`,
      exitReading: `Trade Window Move ${moveDuringTradePct >= 0 ? '+' : ''}${moveDuringTradePct}% · RS vs Nifty ${rsVsNifty20DPct >= 0 ? '+' : ''}${rsVsNifty20DPct}%`,
      status: secDirection === 'RISING' ? 'BULLISH' : secDirection === 'FALLING' ? 'BEARISH' : 'NEUTRAL',
    },
    {
      name: 'NIFTY 50 Market Regime',
      category: 'MACRO',
      usedForEntry: trade.niftyAligned,
      usedForExit: false,
      entryReading: `${trade.niftyRegime} (${trade.niftyAligned ? 'Aligned with trade' : 'Counter-trend'})`,
      exitReading: `${trade.niftyRegime} regime`,
      status: trade.niftyRegime === 'BULLISH' ? 'BULLISH' : 'BEARISH',
    },
    {
      name: 'Royston 1.0 Volume Dot',
      category: 'ORDER_FLOW',
      usedForEntry: used.has('1D Royston Dot'),
      usedForExit: exitLower.includes('dot'),
      entryReading: nearEntryDot
        ? `${nearEntryDot.type === 'GREEN_DOT' ? 'GREEN DOT' : 'RED DOT'} (Grade ${nearEntryDot.accuracyGrade} · ${nearEntryDot.accuracyScore}/100)`
        : 'No dot in 5D entry window',
      exitReading: nearExitDot
        ? `${nearExitDot.type === 'GREEN_DOT' ? 'GREEN DOT' : 'RED DOT'} (${nearExitDot.accuracyScore}/100)`
        : 'No opposing dot at exit',
      status: nearEntryDot ? (nearEntryDot.type === 'GREEN_DOT' ? 'BULLISH' : 'BEARISH') : 'NEUTRAL',
    },
    {
      name: 'Order Block (SMC Zone)',
      category: 'ORDER_FLOW',
      usedForEntry: used.has('1D Order Block'),
      usedForExit: exitLower.includes('ob') || exitLower.includes('structural'),
      entryReading: entryOb
        ? `${entryOb.type} OB ₹${entryOb.bottom}–₹${entryOb.top}`
        : 'No active causal OB nearby',
      exitReading: `SL ₹${trade.stopLoss} · T1 ₹${trade.target}${trade.target2 ? ` · T2 ₹${trade.target2}` : ''}`,
      status: entryOb ? (entryOb.type === 'BULLISH' ? 'BULLISH' : 'BEARISH') : 'NEUTRAL',
    },
    {
      name: 'BOS / CHoCH Market Structure',
      category: 'ORDER_FLOW',
      usedForEntry: Boolean(nearEntryBos),
      usedForExit: false,
      entryReading: nearEntryBos
        ? `${nearEntryBos.isBullish ? 'BULLISH' : 'BEARISH'} ${nearEntryBos.type} @ ₹${nearEntryBos.level}`
        : 'Neutral swing structure',
      exitReading: nearExitBos
        ? `${nearExitBos.isBullish ? 'BULLISH' : 'BEARISH'} ${nearExitBos.type} @ ₹${nearExitBos.level}`
        : 'Structure intact',
      status: nearEntryBos ? (nearEntryBos.isBullish ? 'BULLISH' : 'BEARISH') : 'NEUTRAL',
    },
    {
      name: 'EMA Stack (20 / 50 / 100) & Touch',
      category: 'TREND',
      usedForEntry: used.has('1D EMA Reversal') || used.has('1D EMA Breakout'),
      usedForExit: false,
      entryReading: `EMA20 ${e20Entry?.toFixed(1) ?? '—'} · EMA50 ${e50Entry?.toFixed(1) ?? '—'} · EMA100 ${e100Entry?.toFixed(1) ?? '—'}${entryEmaSignal.type !== 'NONE' ? ` (${entryEmaSignal.label})` : ''}`,
      exitReading: `EMA20 ${e20Exit?.toFixed(1) ?? '—'} · EMA50 ${e50Exit?.toFixed(1) ?? '—'} · Close ₹${trade.exitPrice}`,
      status:
        e20Entry && e50Entry && trade.entryPrice >= e20Entry && e20Entry >= e50Entry
          ? 'BULLISH'
          : e20Entry && e50Entry && trade.entryPrice < e20Entry && e20Entry < e50Entry
            ? 'BEARISH'
            : 'NEUTRAL',
    },
    {
      name: 'RSI(14) & Classic Divergence',
      category: 'MOMENTUM',
      usedForEntry: used.has('1D RSI Divergence'),
      usedForExit: exitLower.includes('rsi div') || exitLower.includes('reverse exit'),
      entryReading: `RSI(14) ${rsi14Entry?.toFixed(1) ?? '—'}${entryDiv14 ? ` · ${entryDiv14.type.replace('_', ' ')}` : ''}`,
      exitReading: `RSI(14) ${rsi14Exit?.toFixed(1) ?? '—'}${exitDiv14 ? ` · ${exitDiv14.type.replace('_', ' ')}` : ''}`,
      status: entryDiv14
        ? entryDiv14.type.includes('BULLISH')
          ? 'BULLISH'
          : 'BEARISH'
        : (rsi14Entry ?? 50) >= 52
          ? 'BULLISH'
          : (rsi14Entry ?? 50) <= 45
            ? 'BEARISH'
            : 'NEUTRAL',
    },
    {
      name: 'RSI(6) Safety Net (Non-Repainting)',
      category: 'MOMENTUM',
      usedForEntry: Boolean(entryDiv6),
      usedForExit: exitLower.includes('safety net') || exitLower.includes('rsi(6)'),
      entryReading: `RSI(6) ${rsi6Entry?.toFixed(1) ?? '—'}${entryDiv6 ? ` · Confirmed ${entryDiv6.direction} Div` : ' · Clear'}`,
      exitReading: `RSI(6) ${rsi6Exit?.toFixed(1) ?? '—'}${exitDiv6 ? ` · Confirmed ${exitDiv6.direction} Div` : ' · Clear'}`,
      status: exitDiv6
        ? exitDiv6.direction === 'BULLISH'
          ? 'BULLISH'
          : 'BEARISH'
        : entryDiv6
          ? entryDiv6.direction === 'BULLISH'
            ? 'BULLISH'
            : 'BEARISH'
          : 'NEUTRAL',
    },
    {
      name: 'RSI(2) Pullback & Snap-Back Exit',
      category: 'MOMENTUM',
      usedForEntry: (rsi2Entry ?? 50) <= 22 || (rsi2Entry ?? 50) >= 78,
      usedForExit: exitLower.includes('rsi2') || exitLower.includes('momentum'),
      entryReading: `RSI(2) ${rsi2Entry?.toFixed(1) ?? '—'}`,
      exitReading: `RSI(2) ${rsi2Exit?.toFixed(1) ?? '—'}`,
      status: (rsi2Entry ?? 50) <= 25 ? 'BULLISH' : (rsi2Entry ?? 50) >= 75 ? 'BEARISH' : 'NEUTRAL',
    },
    {
      name: 'Yearly Pivots (Traditional S2–R2)',
      category: 'LEVELS',
      usedForEntry: false,
      usedForExit: exitLower.includes('pivot') || exitLower.includes('target'),
      entryReading: pivotZone(trade.entryPrice),
      exitReading: pivotZone(trade.exitPrice),
      status: trade.entryPrice >= yp.pp ? 'BULLISH' : 'BEARISH',
    },
    {
      name: 'Volume Profile (POC / VAH / VAL)',
      category: 'LEVELS',
      usedForEntry: false,
      usedForExit: false,
      entryReading: vpZone(trade.entryPrice),
      exitReading: `VAL ₹${volumeProfile.val} · POC ₹${volumeProfile.poc} · VAH ₹${volumeProfile.vah}`,
      status: trade.entryPrice >= volumeProfile.poc ? 'BULLISH' : 'BEARISH',
    },
    {
      name: 'ATR(14) Volatility & Risk Buffer',
      category: 'LEVELS',
      usedForEntry: true,
      usedForExit: exitLower.includes('atr') || exitLower.includes('sl') || exitLower.includes('breakeven'),
      entryReading: `ATR ₹${entryAtr.toFixed(1)} (${((entryAtr / Math.max(1, trade.entryPrice)) * 100).toFixed(2)}% of spot)`,
      exitReading: `ATR ₹${atrExit.toFixed(1)} · Held ${holdingBars} session${holdingBars === 1 ? '' : 's'}`,
      status: 'NEUTRAL',
    },
  ];

  return {
    trade,
    windowOffset: winStart,
    candles,
    entryLocalIdx,
    exitLocalIdx,
    holdingBars,
    ema20,
    ema50,
    ema100,
    atr14,
    rsi14,
    rsi6,
    rsi2,
    volumeProfile,
    royston: fullRoyston,
    yearlyPivots: yp,
    rsi14Divergences: fullRsi14Divs,
    rsi6Divergences: fullRsi6Divs,
    causalOrderBlocks,
    entryEmaSignal,
    exitEmaSignal,
    optionChart,
    sectorMovement,
    systemIndicators,
  };
}
