import { LiveQuoteTick } from './liveStream';
import { NseFullUniversePayload, NseUniverseSecurity } from './nseFullUniverse';
import { getAllActiveInstrumentMetas } from './nseUniverse';
import {
  InstrumentMeta,
  MarketOverviewPayload,
  OhlcBar,
  RotationQuadrant,
  SectorName,
  SectorRotationMetric,
  SignalAction,
  TradeSignal,
} from './types';

export type MoodTone = 'BULLISH' | 'NEUTRAL' | 'BEARISH';

export type VixRegime = 'CALM' | 'NORMAL' | 'ELEVATED' | 'HIGH_FEAR';

export type OrderFlowTag =
  | 'ACCUMULATION'
  | 'DISTRIBUTION'
  | 'SHORT_COVERING'
  | 'LONG_UNWINDING';

export interface IndexExpectedRange {
  symbol: 'NIFTY' | 'BANKNIFTY';
  label: string;
  spot: number;
  changePct: number;
  strikeStep: number;
  expectedMovePts: number;
  expectedMovePct: number;
  expectedLow: number;
  expectedHigh: number;
  putWallStrike: number;
  callWallStrike: number;
  spotPositionPct: number;
  biasLabel: string;
}

export interface VixNervousnessProfile {
  vix: number;
  regime: VixRegime;
  regimeLabel: string;
  impliedDailyMovePct: number;
  impliedWeeklyMovePct: number;
  realizedVol20DPct: number;
  ivVsRvLabel: 'OPTIONS RICH' | 'FAIR VALUE' | 'OPTIONS CHEAP';
  percentile1Y: number;
  sparkline30D: number[];
}

export interface SectorMoneyFlowRow {
  sector: SectorName;
  quadrant: RotationQuadrant;
  rsRatio: number;
  rsMomentum: number;
  avgChangePct: number;
  advances: number;
  declines: number;
  constituentCount: number;
  inflowCr: number;
  outflowCr: number;
  netFlowCr: number;
  totalTradedCr: number;
  flowSharePct: number;
  topLeader: string;
  topLeaderPct: number;
  topLaggard: string;
  topLaggardPct: number;
}

export interface FoOrderFlowRow {
  symbol: string;
  name: string;
  sector: SectorName;
  ltp: number;
  changePct: number;
  rsVsNiftyPct: number;
  volumeRatio: number;
  tradedValueCr: number;
  netFlowCr: number;
  buyPressurePct: number;
  rsi14: number;
  action: SignalAction;
  confidence: number;
  roystonDot: 'GREEN_DOT' | 'RED_DOT' | 'NONE';
  obState: 'BULL_OB' | 'BEAR_OB' | 'NONE';
  flowTag: OrderFlowTag;
}

export interface MarketPulseSnapshot {
  asOf: string;
  moodScore: number; // 0 - 100
  moodLabel: string;
  moodTone: MoodTone;
  headlineNarrative: string;
  subNarrative: string;
  niftyRange: IndexExpectedRange;
  bankNiftyRange: IndexExpectedRange;
  vixProfile: VixNervousnessProfile;
  breadth: {
    advances: number;
    declines: number;
    unchanged: number;
    total: number;
    advancePct: number;
    adRatio: number;
  };
  moneyFlow: {
    inflowCr: number;
    outflowCr: number;
    netFlowCr: number;
    totalTradedCr: number;
    buyDominancePct: number;
  };
  sectorFlows: SectorMoneyFlowRow[];
  orderFlowRows: FoOrderFlowRow[];
  topInflows: FoOrderFlowRow[];
  topOutflows: FoOrderFlowRow[];
  greenDotCount: number;
  bullishObCount: number;
  fullNseBreadth?: {
    totalCount: number;
    pricedCount: number;
    advances: number;
    declines: number;
    unchanged: number;
    advancePct: number;
    bhavcopyDate: string | null;
    highDeliveryCount: number;
    topGainers: NseUniverseSecurity[];
    topLosers: NseUniverseSecurity[];
    topTurnover: NseUniverseSecurity[];
    highDeliveryLeaders: NseUniverseSecurity[];
  };
}

export interface MarketPulseInput {
  marketData: MarketOverviewPayload;
  signals: TradeSignal[];
  sectors: SectorRotationMetric[];
  liveQuotes?: Record<string, LiveQuoteTick>;
  extraMetas?: InstrumentMeta[];
  fullUniverse?: NseFullUniversePayload | null;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function roundToStep(value: number, step: number): number {
  if (step <= 0) return Math.round(value);
  return Math.round(value / step) * step;
}

function computeRealizedVol20D(bars: OhlcBar[] | undefined): number {
  if (!bars || bars.length < 22) return 13.5;
  const slice = bars.slice(-21);
  const returns: number[] = [];
  for (let i = 1; i < slice.length; i++) {
    const prev = slice[i - 1].close;
    const curr = slice[i].close;
    if (prev > 0 && curr > 0) {
      returns.push(Math.log(curr / prev));
    }
  }
  if (returns.length < 5) return 13.5;
  const mean = returns.reduce((s, r) => s + r, 0) / returns.length;
  const variance =
    returns.reduce((s, r) => s + (r - mean) * (r - mean), 0) / Math.max(1, returns.length - 1);
  return Number(clamp(Math.sqrt(variance) * Math.sqrt(252) * 100, 6, 45).toFixed(2));
}

function buildVixSparkline(bars: OhlcBar[] | undefined, currentVix: number): number[] {
  const safeVix = clamp(Number.isFinite(currentVix) && currentVix > 0 ? currentVix : 14, 8, 45);
  if (!bars || bars.length < 36) {
    const pts: number[] = [];
    for (let i = 29; i >= 0; i--) {
      const wave = Math.sin(i * 0.42) * 0.65 + Math.cos(i * 0.19) * 0.35;
      pts.push(Number(clamp(safeVix + wave * (i / 29), 9, 42).toFixed(2)));
    }
    pts[pts.length - 1] = Number(safeVix.toFixed(2));
    return pts;
  }

  const windowBars = bars.slice(-40);
  const raw: number[] = [];
  for (let i = 10; i < windowBars.length; i++) {
    let sumSq = 0;
    let cnt = 0;
    for (let j = i - 9; j <= i; j++) {
      const prev = windowBars[j - 1]?.close ?? 0;
      const curr = windowBars[j]?.close ?? 0;
      if (prev > 0 && curr > 0) {
        const lr = Math.log(curr / prev);
        sumSq += lr * lr;
        cnt++;
      }
    }
    const localVol = cnt > 0 ? Math.sqrt(sumSq / cnt) * Math.sqrt(252) * 100 : safeVix;
    raw.push(localVol);
  }
  const latestRaw = raw[raw.length - 1] || safeVix;
  const offset = safeVix - latestRaw;
  const anchored = raw.slice(-30).map((val) => Number(clamp(val + offset, 8.5, 45).toFixed(2)));
  if (anchored.length > 0) {
    anchored[anchored.length - 1] = Number(safeVix.toFixed(2));
  }
  return anchored;
}

function buildIndexExpectedRange(
  symbol: 'NIFTY' | 'BANKNIFTY',
  label: string,
  spot: number,
  changePct: number,
  vix: number,
  strikeStep: number,
  signal: TradeSignal | undefined
): IndexExpectedRange {
  const safeSpot = Math.max(100, spot);
  const safeVix = clamp(vix, 8, 45);
  // Weekly expiry horizon ~ 5 calendar days (sqrt(5/365) ~ 0.117)
  const expectedMovePct = Number((safeVix * Math.sqrt(5 / 365)).toFixed(2));
  const expectedMovePts = Math.max(
    strikeStep,
    Math.round((safeSpot * expectedMovePct) / 100)
  );

  const expectedLow = Number((safeSpot - expectedMovePts).toFixed(2));
  const expectedHigh = Number((safeSpot + expectedMovePts).toFixed(2));

  // Put Support Wall & Call Resistance Wall anchored to weekly option-implied move (+ nearby structural VP if within 1.4x move)
  const maxWallDist = expectedMovePts * 1.4;
  const valNear =
    signal?.volumeProfile?.val &&
    signal.volumeProfile.val < safeSpot &&
    safeSpot - signal.volumeProfile.val <= maxWallDist
      ? signal.volumeProfile.val
      : null;
  const vahNear =
    signal?.volumeProfile?.vah &&
    signal.volumeProfile.vah > safeSpot &&
    signal.volumeProfile.vah - safeSpot <= maxWallDist
      ? signal.volumeProfile.vah
      : null;

  const structuralSupport = valNear
    ? Math.min(expectedLow, (expectedLow + valNear) / 2)
    : expectedLow - strikeStep * 1.5;
  const structuralResist = vahNear
    ? Math.max(expectedHigh, (expectedHigh + vahNear) / 2)
    : expectedHigh + strikeStep * 1.5;

  let putWallStrike = roundToStep(structuralSupport, strikeStep);
  let callWallStrike = roundToStep(structuralResist, strikeStep);
  if (putWallStrike >= safeSpot) {
    putWallStrike = roundToStep(safeSpot - strikeStep * 2, strikeStep);
  }
  if (callWallStrike <= safeSpot) {
    callWallStrike = roundToStep(safeSpot + strikeStep * 2, strikeStep);
  }
  if (putWallStrike > expectedLow) {
    putWallStrike = Math.floor(expectedLow / strikeStep) * strikeStep;
  }
  if (callWallStrike < expectedHigh) {
    callWallStrike = Math.ceil(expectedHigh / strikeStep) * strikeStep;
  }

  const span = Math.max(strikeStep, callWallStrike - putWallStrike);
  const spotPositionPct = Number(
    clamp(((safeSpot - putWallStrike) / span) * 100, 4, 96).toFixed(1)
  );

  let biasLabel = 'Range-Bound Equilibrium';
  if (spotPositionPct >= 62 && changePct >= 0) {
    biasLabel = 'Testing Upper Call Wall';
  } else if (spotPositionPct <= 38 && changePct <= 0) {
    biasLabel = 'Pressing Put Support Wall';
  } else if (changePct >= 0.45) {
    biasLabel = 'Bullish Drift Inside Band';
  } else if (changePct <= -0.45) {
    biasLabel = 'Bearish Drift Inside Band';
  }

  return {
    symbol,
    label,
    spot: Number(safeSpot.toFixed(2)),
    changePct: Number(changePct.toFixed(2)),
    strikeStep,
    expectedMovePts,
    expectedMovePct,
    expectedLow,
    expectedHigh,
    putWallStrike,
    callWallStrike,
    spotPositionPct,
    biasLabel,
  };
}

export function buildMarketPulseSnapshot(input: MarketPulseInput): MarketPulseSnapshot {
  const { marketData, signals, sectors, liveQuotes = {}, extraMetas, fullUniverse } = input;

  const niftyTick = liveQuotes['NIFTY'];
  const bankTick = liveQuotes['BANKNIFTY'];
  const vixTick = liveQuotes['INDIAVIX'];

  const niftySpot = niftyTick?.price ?? marketData.niftyPrice;
  const niftyChangePct = niftyTick?.changePct ?? marketData.niftyChangePct;
  const bankSpot = bankTick?.price ?? marketData.bankNiftyPrice;
  const bankChangePct = bankTick?.changePct ?? marketData.bankNiftyChangePct;
  const vix = Number(clamp(vixTick?.price ?? marketData.indiaVix ?? 14, 8, 50).toFixed(2));

  const signalBySymbol = new Map<string, TradeSignal>();
  for (const s of signals) signalBySymbol.set(s.symbol, s);

  const sectorMetricMap = new Map<SectorName, SectorRotationMetric>();
  for (const m of sectors) sectorMetricMap.set(m.sector, m);

  // Build per-stock Order Flow & Money Flow rows (51 F&O + all dynamically loaded NSE stocks)
  const orderFlowRows: FoOrderFlowRow[] = [];
  let advances = 0;
  let declines = 0;
  let unchanged = 0;
  let totalInflowCr = 0;
  let totalOutflowCr = 0;
  let greenDotCount = 0;
  let bullishObCount = 0;

  const sectorAgg = new Map<
    SectorName,
    {
      advances: number;
      declines: number;
      changeSum: number;
      count: number;
      inflowCr: number;
      outflowCr: number;
      totalTradedCr: number;
      topLeader: string;
      topLeaderPct: number;
      topLaggard: string;
      topLaggardPct: number;
    }
  >();

  const activeMetas = getAllActiveInstrumentMetas(extraMetas);
  for (const meta of activeMetas) {
    if (meta.sector === 'Index') continue;
    const bars = marketData.instruments[meta.symbol];
    if (!bars || bars.length < 2) continue;

    const last = bars[bars.length - 1];
    const prev = bars[bars.length - 2];
    const tick = liveQuotes[meta.symbol];
    const sig = signalBySymbol.get(meta.symbol);

    const ltp = Number((tick?.price ?? last.close).toFixed(2));
    const prevClose = tick?.prevClose && tick.prevClose > 0 ? tick.prevClose : prev.close;
    const changePct =
      tick?.changePct !== undefined
        ? Number(tick.changePct.toFixed(2))
        : prevClose > 0
          ? Number((((ltp - prevClose) / prevClose) * 100).toFixed(2))
          : 0;

    if (changePct > 0.03) advances++;
    else if (changePct < -0.03) declines++;
    else unchanged++;

    const high = Math.max(last.high, ltp, tick?.dayHigh ?? last.high);
    const low = Math.min(last.low, ltp, tick?.dayLow ?? last.low);
    const range = Math.max(0.01, high - low);
    const closeLoc = clamp((ltp - low) / range, 0, 1);

    // Combine close location + daily return into realistic 0-100 buy pressure percentage
    const directionalBias = clamp(0.5 + changePct * 0.08, 0.1, 0.9);
    const buyPressurePct = Number(
      clamp((closeLoc * 0.55 + directionalBias * 0.45) * 100, 8, 92).toFixed(1)
    );

    const rawVol = tick?.dayVolume && tick.dayVolume > 0 ? tick.dayVolume : last.volume;
    const effectiveVol = rawVol > 0 ? rawVol : Math.round(500_000 / Math.max(50, ltp) * 1000);
    // Value in INR Crores (1 Crore = 10,000,000)
    const tradedValueCr = Number(Math.max(12, (ltp * effectiveVol) / 1e7).toFixed(1));

    const buyShare = buyPressurePct / 100;
    const stockInflowCr = tradedValueCr * buyShare;
    const stockOutflowCr = tradedValueCr * (1 - buyShare);
    const netFlowCr = Number((stockInflowCr - stockOutflowCr).toFixed(1));

    totalInflowCr += stockInflowCr;
    totalOutflowCr += stockOutflowCr;

    const rsVsNiftyPct = Number((changePct - niftyChangePct).toFixed(2));
    const volumeRatio = Number((sig?.volumeRatio ?? 1).toFixed(2));
    const rsi14 = Number((sig?.rsi14 ?? 50).toFixed(1));
    const action: SignalAction = sig?.action ?? 'WATCH';
    const confidence = sig?.confidence ?? 50;

    let roystonDot: FoOrderFlowRow['roystonDot'] = 'NONE';
    if (sig?.royston.hasDailyGreenDotToday || sig?.royston.hasRecentGreenDot5D) {
      roystonDot = 'GREEN_DOT';
      greenDotCount++;
    } else if (sig?.royston.latestRedDot && sig.royston.latestRedDot.barsAgo <= 4) {
      roystonDot = 'RED_DOT';
    }

    let obState: FoOrderFlowRow['obState'] = 'NONE';
    if (sig?.activeOrderBlock) {
      obState = sig.activeOrderBlock.type === 'BULLISH' ? 'BULL_OB' : 'BEAR_OB';
      if (obState === 'BULL_OB') bullishObCount++;
    }

    let flowTag: OrderFlowTag = 'ACCUMULATION';
    if (changePct >= 0 && volumeRatio >= 1.05 && buyPressurePct >= 52) {
      flowTag = 'ACCUMULATION';
    } else if (changePct >= 0) {
      flowTag = 'SHORT_COVERING';
    } else if (volumeRatio >= 1.05 && buyPressurePct <= 48) {
      flowTag = 'DISTRIBUTION';
    } else {
      flowTag = 'LONG_UNWINDING';
    }

    orderFlowRows.push({
      symbol: meta.symbol,
      name: meta.name,
      sector: meta.sector,
      ltp,
      changePct,
      rsVsNiftyPct,
      volumeRatio,
      tradedValueCr,
      netFlowCr,
      buyPressurePct,
      rsi14,
      action,
      confidence,
      roystonDot,
      obState,
      flowTag,
    });

    const agg = sectorAgg.get(meta.sector) ?? {
      advances: 0,
      declines: 0,
      changeSum: 0,
      count: 0,
      inflowCr: 0,
      outflowCr: 0,
      totalTradedCr: 0,
      topLeader: meta.symbol,
      topLeaderPct: -Infinity,
      topLaggard: meta.symbol,
      topLaggardPct: Infinity,
    };
    if (changePct >= 0) agg.advances++;
    else agg.declines++;
    agg.changeSum += changePct;
    agg.count++;
    agg.inflowCr += stockInflowCr;
    agg.outflowCr += stockOutflowCr;
    agg.totalTradedCr += tradedValueCr;
    if (changePct > agg.topLeaderPct) {
      agg.topLeader = meta.symbol;
      agg.topLeaderPct = changePct;
    }
    if (changePct < agg.topLaggardPct) {
      agg.topLaggard = meta.symbol;
      agg.topLaggardPct = changePct;
    }
    sectorAgg.set(meta.sector, agg);
  }

  const totalStocks = Math.max(1, advances + declines + unchanged);
  const advancePct = Number(((advances / totalStocks) * 100).toFixed(1));
  const adRatio = Number((advances / Math.max(1, declines)).toFixed(2));

  const inflowCr = Number(totalInflowCr.toFixed(1));
  const outflowCr = Number(totalOutflowCr.toFixed(1));
  const netFlowCr = Number((inflowCr - outflowCr).toFixed(1));
  const totalTradedCr = Number((inflowCr + outflowCr).toFixed(1));
  const buyDominancePct = Number(
    clamp((inflowCr / Math.max(1, totalTradedCr)) * 100, 0, 100).toFixed(1)
  );

  // Build Sector Money Flow list sorted by netFlowCr descending
  const sectorFlows: SectorMoneyFlowRow[] = [];
  for (const [sector, agg] of sectorAgg.entries()) {
    const metric = sectorMetricMap.get(sector);
    const secNet = Number((agg.inflowCr - agg.outflowCr).toFixed(1));
    sectorFlows.push({
      sector,
      quadrant: metric?.quadrant ?? 'IMPROVING',
      rsRatio: metric?.rsRatio ?? 100,
      rsMomentum: metric?.rsMomentum ?? 100,
      avgChangePct: Number((agg.changeSum / Math.max(1, agg.count)).toFixed(2)),
      advances: agg.advances,
      declines: agg.declines,
      constituentCount: agg.count,
      inflowCr: Number(agg.inflowCr.toFixed(1)),
      outflowCr: Number(agg.outflowCr.toFixed(1)),
      netFlowCr: secNet,
      totalTradedCr: Number(agg.totalTradedCr.toFixed(1)),
      flowSharePct: Number(
        ((agg.totalTradedCr / Math.max(1, totalTradedCr)) * 100).toFixed(1)
      ),
      topLeader: agg.topLeader,
      topLeaderPct: Number((Number.isFinite(agg.topLeaderPct) ? agg.topLeaderPct : 0).toFixed(2)),
      topLaggard: agg.topLaggard,
      topLaggardPct: Number(
        (Number.isFinite(agg.topLaggardPct) ? agg.topLaggardPct : 0).toFixed(2)
      ),
    });
  }
  sectorFlows.sort((a, b) => b.netFlowCr - a.netFlowCr);

  // VIX Nervousness Profile
  const niftyBars = marketData.instruments['NIFTY'];
  const realizedVol20DPct = computeRealizedVol20D(niftyBars);
  const impliedDailyMovePct = Number((vix / Math.sqrt(252)).toFixed(2));
  const impliedWeeklyMovePct = Number((vix / Math.sqrt(52)).toFixed(2));
  const percentile1Y = Math.round(clamp(((vix - 10) / 16) * 100, 4, 98));

  let regime: VixRegime = 'NORMAL';
  let regimeLabel = 'Normal Volatility';
  if (vix < 13) {
    regime = 'CALM';
    regimeLabel = 'Calm / Low Fear';
  } else if (vix < 17) {
    regime = 'NORMAL';
    regimeLabel = 'Normal Volatility';
  } else if (vix < 22) {
    regime = 'ELEVATED';
    regimeLabel = 'Elevated Caution';
  } else {
    regime = 'HIGH_FEAR';
    regimeLabel = 'High Fear / Hedging Spike';
  }

  const ivSpread = vix - realizedVol20DPct;
  const ivVsRvLabel: VixNervousnessProfile['ivVsRvLabel'] =
    ivSpread >= 2.2 ? 'OPTIONS RICH' : ivSpread <= -1.8 ? 'OPTIONS CHEAP' : 'FAIR VALUE';

  const vixProfile: VixNervousnessProfile = {
    vix,
    regime,
    regimeLabel,
    impliedDailyMovePct,
    impliedWeeklyMovePct,
    realizedVol20DPct,
    ivVsRvLabel,
    percentile1Y,
    sparkline30D: buildVixSparkline(niftyBars, vix),
  };

  // Composite Market Mood Score (0-100)
  // 35% Breadth + 30% Net Money Flow dominance + 20% NIFTY + BANKNIFTY momentum + 15% VIX calm factor
  const breadthComponent = advancePct; // 0..100
  const flowComponent = clamp(50 + (buyDominancePct - 50) * 2.4, 0, 100);
  const indexAvgPct = (niftyChangePct + bankChangePct) / 2;
  const indexComponent = clamp(50 + indexAvgPct * 24, 0, 100);
  const vixComponent = clamp(100 - ((vix - 11) / 14) * 100, 5, 100);

  const moodScore = Math.round(
    clamp(
      breadthComponent * 0.35 +
        flowComponent * 0.3 +
        indexComponent * 0.2 +
        vixComponent * 0.15,
      1,
      99
    )
  );

  let moodLabel = 'Balanced';
  let moodTone: MoodTone = 'NEUTRAL';
  if (moodScore >= 72) {
    moodLabel = 'Strong Risk-On';
    moodTone = 'BULLISH';
  } else if (moodScore >= 58) {
    moodLabel = 'Constructive Bullish';
    moodTone = 'BULLISH';
  } else if (moodScore >= 43) {
    moodLabel = 'Balanced / Two-Way';
    moodTone = 'NEUTRAL';
  } else if (moodScore >= 29) {
    moodLabel = 'Cautious / Defensive';
    moodTone = 'BEARISH';
  } else {
    moodLabel = 'Risk-Off Pressure';
    moodTone = 'BEARISH';
  }

  const topSec = sectorFlows[0];
  const weakSec = sectorFlows[sectorFlows.length - 1];

  const netFlowSign = netFlowCr >= 0 ? '+' : '-';
  const headlineNarrative =
    moodTone === 'BULLISH' && advances < declines
      ? `Heavyweight inflows (${netFlowSign}₹${Math.abs(netFlowCr).toLocaleString('en-IN')} Cr${topSec ? `, led by ${topSec.sector}` : ''}) lift indices despite narrow breadth (${advances}↑ vs ${declines}↓).`
      : moodTone === 'BULLISH'
        ? `Buyers hold broad control across NSE F&O with ${advances} advancing vs ${declines} declining (${advancePct}% breadth)${topSec ? `, led by ${topSec.sector}` : ''}.`
        : moodTone === 'BEARISH' && advances > declines
          ? `Heavyweight outflows (${netFlowSign}₹${Math.abs(netFlowCr).toLocaleString('en-IN')} Cr${weakSec ? `, dragged by ${weakSec.sector}` : ''}) weigh on indices despite positive stock breadth (${advances}↑ vs ${declines}↓).`
          : moodTone === 'BEARISH'
            ? `Sellers pressure F&O tape with ${declines} declining vs ${advances} advancing (${(100 - advancePct).toFixed(0)}% down)${weakSec ? `, dragged by ${weakSec.sector}` : ''}.`
            : `Two-way selective rotation in NSE F&O (${advances}↑ / ${declines}↓) — favor stock-specific setups over index chasing.`;

  const subNarrative = `Net F&O money flow ${netFlowSign}₹${Math.abs(netFlowCr).toLocaleString('en-IN')} Cr · India VIX ${vix.toFixed(2)} (±${impliedDailyMovePct}% daily implied move) · ${greenDotCount} Royston Green Dot setups active.`;

  const niftyRange = buildIndexExpectedRange(
    'NIFTY',
    'NIFTY 50',
    niftySpot,
    niftyChangePct,
    vix,
    50,
    signalBySymbol.get('NIFTY')
  );
  const bankNiftyRange = buildIndexExpectedRange(
    'BANKNIFTY',
    'BANK NIFTY',
    bankSpot,
    bankChangePct,
    vix * 1.12,
    100,
    signalBySymbol.get('BANKNIFTY')
  );

  const sortedByNetFlow = [...orderFlowRows].sort((a, b) => b.netFlowCr - a.netFlowCr);
  const topInflows = sortedByNetFlow.slice(0, 5);
  const topOutflows = [...sortedByNetFlow].reverse().slice(0, 5);

  let fullNseBreadth: MarketPulseSnapshot['fullNseBreadth'];
  if (fullUniverse && fullUniverse.securities.length > 0) {
    const liquidPriced = fullUniverse.securities.filter(
      (s) => s.securityType !== 'INDEX' && s.ltp !== null && s.changePct !== null && (s.turnoverLakhs ?? 0) >= 200
    );
    const topGainers = [...liquidPriced]
      .filter((s) => (s.changePct ?? 0) > 0)
      .sort((a, b) => (b.changePct ?? 0) - (a.changePct ?? 0))
      .slice(0, 8);
    const topLosers = [...liquidPriced]
      .filter((s) => (s.changePct ?? 0) < 0)
      .sort((a, b) => (a.changePct ?? 0) - (b.changePct ?? 0))
      .slice(0, 8);
    const topTurnover = [...fullUniverse.securities]
      .filter((s) => s.securityType !== 'INDEX' && (s.turnoverLakhs ?? 0) > 0)
      .sort((a, b) => (b.turnoverLakhs ?? 0) - (a.turnoverLakhs ?? 0))
      .slice(0, 8);
    const highDeliv = liquidPriced.filter((s) => (s.deliveryPct ?? 0) >= 55);
    const highDeliveryLeaders = [...highDeliv]
      .sort((a, b) => (b.turnoverLakhs ?? 0) - (a.turnoverLakhs ?? 0))
      .slice(0, 8);

    const denom = Math.max(1, fullUniverse.advances + fullUniverse.declines);
    fullNseBreadth = {
      totalCount: fullUniverse.totalCount,
      pricedCount: fullUniverse.pricedCount,
      advances: fullUniverse.advances,
      declines: fullUniverse.declines,
      unchanged: fullUniverse.unchanged,
      advancePct: Number(((fullUniverse.advances / denom) * 100).toFixed(1)),
      bhavcopyDate: fullUniverse.bhavcopyDate,
      highDeliveryCount: fullUniverse.securities.filter((s) => (s.deliveryPct ?? 0) >= 55).length,
      topGainers,
      topLosers,
      topTurnover,
      highDeliveryLeaders,
    };
  }

  return {
    asOf: marketData.asOf,
    moodScore,
    moodLabel,
    moodTone,
    headlineNarrative,
    subNarrative,
    niftyRange,
    bankNiftyRange,
    vixProfile,
    breadth: {
      advances,
      declines,
      unchanged,
      total: totalStocks,
      advancePct,
      adRatio,
    },
    moneyFlow: {
      inflowCr,
      outflowCr,
      netFlowCr,
      totalTradedCr,
      buyDominancePct,
    },
    sectorFlows,
    orderFlowRows: sortedByNetFlow,
    topInflows,
    topOutflows,
    greenDotCount,
    bullishObCount,
    fullNseBreadth,
  };
}
