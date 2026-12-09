import { OptionContractValidation, RsiSafetyNetStatus, TradingAiRsiDivConfig } from '../tradingAiModules';
import { InstrumentMeta, OhlcBar, RotationQuadrant, SectorName } from '../types';

export type AlphaVerdict =
  | 'BUY CE'
  | 'BUY PE'
  | 'WATCHLIST'
  | 'HOLD'
  | 'EXIT WARNING'
  | 'EXIT POSITION'
  | 'NO TRADE';

export type SetupTier = 'STRONG SETUP' | 'GOOD SETUP' | 'WATCHLIST' | 'REJECT';

export type ConditionId =
  | 'NIFTY_MARKET_DIRECTION'
  | 'SECTOR_ROTATION'
  | 'STOCK_ROTATION'
  | 'WEEKLY_ORDER_BLOCK'
  | 'DAILY_ORDER_BLOCK'
  | 'VOLUME_CONFIRMATION'
  | 'RSI_DIVERGENCE'
  | 'TARGET_SL_VALIDATION'
  | 'OPTIONS_CONTRACT_SELECTION';

export type ConditionTimeframe = '1W' | '1D' | '1H' | '1W+1D' | '1W+1D+1H' | 'CHAIN';

export interface ConditionRuleConfig {
  id: ConditionId;
  label: string;
  enabled: boolean;
  priority: number; // 1..9 — determines execution/evaluation order
  weight: number; // Contributes to 100-point normalized score (0 for mandatory gates like T/SL)
  isMandatoryGate: boolean; // If true, failure rejects setup regardless of score
  mandatory: boolean; // User toggle for Mandatory vs Optional
  timeframe: ConditionTimeframe;
}

export interface MarketDirectionConfig {
  emaLength1: number; // Default 20
  emaLength2: number; // Default 50
  dailyEnabled: boolean;
  weeklyEnabled: boolean;
  requirePriceVsEma: boolean;
  requireEmaSlope: boolean;
  conflictHandling: 'NO_TRADE' | 'COUNTERTREND_REDUCED';
}

export interface SectorRotationConfig {
  benchmark: 'NIFTY';
  rrgLookback: number; // Default 20
  rrgPeriod: number; // Default 10
  allowFreshImproving: boolean; // Priority #1
  allowImproving: boolean; // Priority #2
  allowLeading: boolean; // Optional
  allowWeakening: boolean; // Default false
  allowLagging: boolean; // Default false
  freshEntryLookback: number; // Default 5 trading bars
}

export interface StockRotationConfig {
  topStocksPerSector: number; // Default 5 (configurable)
  benchmark: 'NIFTY' | 'SECTOR';
  rrgLookback: number;
  rrgPeriod: number;
  allowFreshImproving: boolean;
  allowImproving: boolean;
  allowLeading: boolean;
  allowWeakening: boolean;
  allowLagging: boolean;
  freshEntryLookback: number;
}

export interface OrderBlockEngineConfig {
  enabledWeekly: boolean;
  enabledDaily: boolean;
  enabledHourly: boolean;
  detectionMethod: 'ROYSTON_SMC_PIVOT';
  mitigationRule: 'WICK_TOUCH' | 'CLOSE_THROUGH';
  minVolumeRatio: number; // Default 1.15x 20-bar avg
  maxZoneAgeBars: number; // Default 60
  zoneProximityPct: number; // Default 3.5% distance from active OB zone
}

export interface VolumeConfirmationConfig {
  requireRoystonDot: boolean; // Strictly Royston green/red dot tied to OB
  weeklyLookbackBars: number; // Default 4 weekly bars
  dailyLookbackBars: number; // Default 10 daily bars
  minVolRatio20: number; // Default 1.1
  weeklyWeightBoost: boolean;
}

export interface AlphaRsiDivergenceConfig extends TradingAiRsiDivConfig {
  applyDaily: boolean;
  applyWeekly: boolean;
  veryFreshMaxBars: number; // 0..5 default
  recentMaxBars: number; // 6..10 default
  olderMaxBars: number; // 11..20 default
  ignoreOlderThanBars: number; // >20 default
  confluenceBonusEnabled: boolean;
}

export interface TargetSlConfig {
  minRiskReward: number; // Default 2.0 (1:2)
  preferredRiskReward: number; // Default 3.0 (1:3)
  stopLossBufferPct: number; // Default 0.35%
  maxStopLossPct: number; // Reject if SL > 8% wide
  rejectIfOpposingObBlocks: boolean;
  useWeeklyLevels: boolean;
  useDailyLevels: boolean;
  useHourlyLevels: boolean;
}

export interface AlphaOptionsConfig {
  enabled: boolean;
  strikeOffsetPct: number; // Default 50%
  validateLiquidity: boolean;
  minVolume: number; // Default 1500
  minOpenInterest: number; // Default 8000
  maxBidAskSpreadPct: number; // Default 2.5%
  minDeltaAbs: number; // Default 0.2
  maxDeltaAbs: number; // Default 0.85
  maxIvPct: number; // Default 60%
}

export interface AlphaSafetyNetConfig {
  enabled: boolean; // MANDATORY DEFAULT: true
  dailyExitEnabled: boolean; // Default true
  weeklyExitEnabled: boolean; // Default true
  exitLogic: 'DAILY_OR_WEEKLY';
  recencyDailyBars: number; // Default 8
  recencyWeeklyBars: number; // Default 3
  autoExecuteOrders: false; // Strictly recommendations only
}

export interface AlphaScannerConfig {
  id: string;
  name: string;
  description: string;
  updatedAt: string;
  conditions: ConditionRuleConfig[];
  marketDirection: MarketDirectionConfig;
  sectorRotation: SectorRotationConfig;
  stockRotation: StockRotationConfig;
  orderBlock: OrderBlockEngineConfig;
  volumeConfirmation: VolumeConfirmationConfig;
  rsiDivergence: AlphaRsiDivergenceConfig;
  targetSl: TargetSlConfig;
  options: AlphaOptionsConfig;
  safetyNet: AlphaSafetyNetConfig;
}

export const DEFAULT_ALPHA_CONDITIONS: ConditionRuleConfig[] = [
  {
    id: 'NIFTY_MARKET_DIRECTION',
    label: 'NIFTY Market Direction',
    enabled: true,
    priority: 1,
    weight: 20,
    isMandatoryGate: false,
    mandatory: true,
    timeframe: '1W+1D',
  },
  {
    id: 'SECTOR_ROTATION',
    label: 'Sector Rotation (RRG)',
    enabled: true,
    priority: 2,
    weight: 20,
    isMandatoryGate: false,
    mandatory: true,
    timeframe: '1D',
  },
  {
    id: 'STOCK_ROTATION',
    label: 'Individual Stock Rotation',
    enabled: true,
    priority: 3,
    weight: 15,
    isMandatoryGate: false,
    mandatory: true,
    timeframe: '1D',
  },
  {
    id: 'WEEKLY_ORDER_BLOCK',
    label: 'Weekly Order Block',
    enabled: true,
    priority: 4,
    weight: 15,
    isMandatoryGate: false,
    mandatory: false,
    timeframe: '1W',
  },
  {
    id: 'DAILY_ORDER_BLOCK',
    label: 'Daily Order Block',
    enabled: true,
    priority: 5,
    weight: 10,
    isMandatoryGate: false,
    mandatory: false,
    timeframe: '1D',
  },
  {
    id: 'VOLUME_CONFIRMATION',
    label: 'Volume Confirmation (Green/Red Dot)',
    enabled: true,
    priority: 6,
    weight: 10,
    isMandatoryGate: false,
    mandatory: false,
    timeframe: '1W+1D',
  },
  {
    id: 'RSI_DIVERGENCE',
    label: 'RSI(6) Divergence',
    enabled: true,
    priority: 7,
    weight: 10,
    isMandatoryGate: false,
    mandatory: false,
    timeframe: '1W+1D',
  },
  {
    id: 'TARGET_SL_VALIDATION',
    label: 'Target & Stop Loss Validation (Gate)',
    enabled: true,
    priority: 8,
    weight: 0,
    isMandatoryGate: true,
    mandatory: true,
    timeframe: '1W+1D+1H',
  },
  {
    id: 'OPTIONS_CONTRACT_SELECTION',
    label: 'Options Strike & Liquidity Validation',
    enabled: true,
    priority: 9,
    weight: 0,
    isMandatoryGate: true,
    mandatory: true,
    timeframe: 'CHAIN',
  },
];

export const DEFAULT_ALPHA_SCANNER_CONFIG: AlphaScannerConfig = {
  id: 'alpha-nse-default-v1',
  name: 'NSE Alpha 18-Step Default',
  description:
    'Institutional NSE F&O scanner: NIFTY EMA filter -> RRG Sector & Top-5 Index-Weighted Stock Rotation -> Weekly/Daily Royston OB + Green Dot -> RSI(6) Divergence -> Structural 1:2+ R:R -> 50% Expected-Move Option Validation -> Inverse RSI Safety Net.',
  updatedAt: new Date().toISOString(),
  conditions: DEFAULT_ALPHA_CONDITIONS.map((c) => ({ ...c })),
  marketDirection: {
    emaLength1: 20,
    emaLength2: 50,
    dailyEnabled: true,
    weeklyEnabled: true,
    requirePriceVsEma: true,
    requireEmaSlope: true,
    conflictHandling: 'NO_TRADE',
  },
  sectorRotation: {
    benchmark: 'NIFTY',
    rrgLookback: 20,
    rrgPeriod: 10,
    allowFreshImproving: true,
    allowImproving: true,
    allowLeading: true,
    allowWeakening: false,
    allowLagging: false,
    freshEntryLookback: 5,
  },
  stockRotation: {
    topStocksPerSector: 5,
    benchmark: 'NIFTY',
    rrgLookback: 20,
    rrgPeriod: 10,
    allowFreshImproving: true,
    allowImproving: true,
    allowLeading: true,
    allowWeakening: false,
    allowLagging: false,
    freshEntryLookback: 5,
  },
  orderBlock: {
    enabledWeekly: true,
    enabledDaily: true,
    enabledHourly: true,
    detectionMethod: 'ROYSTON_SMC_PIVOT',
    mitigationRule: 'CLOSE_THROUGH',
    minVolumeRatio: 1.1,
    maxZoneAgeBars: 60,
    zoneProximityPct: 4.0,
  },
  volumeConfirmation: {
    requireRoystonDot: true,
    weeklyLookbackBars: 4,
    dailyLookbackBars: 10,
    minVolRatio20: 1.1,
    weeklyWeightBoost: true,
  },
  rsiDivergence: {
    period: 6,
    lookback: 5,
    minLength: 5,
    source: 'close',
    type: 'REGULAR',
    uRef: 60,
    lRef: 40,
    channelFill: true,
    applyDaily: true,
    applyWeekly: true,
    veryFreshMaxBars: 5,
    recentMaxBars: 10,
    olderMaxBars: 20,
    ignoreOlderThanBars: 20,
    confluenceBonusEnabled: true,
  },
  targetSl: {
    minRiskReward: 2.0,
    preferredRiskReward: 3.0,
    stopLossBufferPct: 0.35,
    maxStopLossPct: 8.5,
    rejectIfOpposingObBlocks: true,
    useWeeklyLevels: true,
    useDailyLevels: true,
    useHourlyLevels: true,
  },
  options: {
    enabled: true,
    strikeOffsetPct: 50,
    validateLiquidity: true,
    minVolume: 1500,
    minOpenInterest: 8000,
    maxBidAskSpreadPct: 2.5,
    minDeltaAbs: 0.2,
    maxDeltaAbs: 0.85,
    maxIvPct: 60,
  },
  safetyNet: {
    enabled: true,
    dailyExitEnabled: true,
    weeklyExitEnabled: true,
    exitLogic: 'DAILY_OR_WEEKLY',
    recencyDailyBars: 8,
    recencyWeeklyBars: 3,
    autoExecuteOrders: false,
  },
};

export interface TimeframeTrendDetail {
  timeframe: '1D' | '1W';
  enabled: boolean;
  dataAvailable: boolean;
  price: number;
  ema1: number;
  ema2: number;
  ema1Slope: 'RISING' | 'FALLING' | 'FLAT';
  ema2Slope: 'RISING' | 'FALLING' | 'FLAT';
  priceAboveEmas: boolean;
  priceBelowEmas: boolean;
  trend: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  summary: string;
}

export interface MarketDirectionResult {
  overallDirection: 'BULLISH' | 'BEARISH' | 'CONFLICT' | 'NEUTRAL' | 'DATA_UNAVAILABLE';
  eligibleOptionSide: 'CE_ONLY' | 'PE_ONLY' | 'CE_REDUCED' | 'PE_REDUCED' | 'NONE';
  conflictDetected: boolean;
  confidenceMultiplier: number; // 1.0 aligned, 0.75 countertrend reduced, 0 conflict no-trade
  scoreRatio: number; // 0..1 contribution to NIFTY_MARKET_DIRECTION weight
  daily: TimeframeTrendDetail;
  weekly: TimeframeTrendDetail;
  lastBarDate: string;
  explanation: string;
}

export type TrajectoryDirection =
  | 'TURNING_UP'
  | 'STRENGTHENING'
  | 'ROLLING_OVER'
  | 'WEAKENING'
  | 'FLAT';

export interface SectorRotationRrgResult {
  sector: SectorName;
  benchmarkSymbol: string;
  dataAvailable: boolean;
  rsRatio: number;
  rsMomentum: number;
  prevRsRatio: number;
  prevRsMomentum: number;
  quadrant: RotationQuadrant;
  previousQuadrant: RotationQuadrant;
  quadrantEntryDate: string;
  barsInQuadrant: number;
  justEnteredImproving: boolean;
  trajectory: TrajectoryDirection;
  change1D: number;
  change1W: number;
  change1M: number;
  qualifies: boolean;
  rank: number;
  scoreRatio: number; // 0..1
  reason: string;
}

export interface StockRotationRrgResult {
  symbol: string;
  sector: SectorName;
  sectorIndexWeightPct: number;
  rankInSectorByWeight: number;
  isTopWeightedConstituent: boolean;
  dataAvailable: boolean;
  rsRatio: number;
  rsMomentum: number;
  quadrant: RotationQuadrant;
  quadrantEntryDate: string;
  barsInQuadrant: number;
  justEnteredImproving: boolean;
  trajectory: TrajectoryDirection;
  qualifies: boolean;
  scoreRatio: number; // 0..1
  reason: string;
}

export interface TimeframeOrderBlockStatus {
  timeframe: '1W' | '1D' | '1H';
  dataAvailable: boolean;
  hasAlignedOb: boolean;
  obType: 'BULLISH' | 'BEARISH' | null;
  obHigh: number | null;
  obLow: number | null;
  obTime: string | null;
  mitigated: boolean;
  displacementPct: number;
  distanceToZonePct: number | null;
  inOrNearZone: boolean;
  hasRoystonVolumeDot: boolean;
  dotType: 'GREEN_DOT' | 'RED_DOT' | null;
  dotTime: string | null;
  dotBarsAgo: number | null;
  dotVolRatio20: number | null;
  dotAccuracyScore: number | null;
  opposingObPrice: number | null;
  summary: string;
}

export interface MultiTfOrderBlockResult {
  weekly: TimeframeOrderBlockStatus;
  daily: TimeframeOrderBlockStatus;
  hourly: TimeframeOrderBlockStatus;
  hierarchyTier: 1 | 2 | 3 | 4 | 5 | 0; // 1 = Weekly OB+Vol ... 5 = Hourly OB, 0 = None
  hierarchyLabel: string;
  weeklyScoreRatio: number; // 0..1
  dailyScoreRatio: number; // 0..1
}

export interface VolumeConfirmationResult {
  confirmed: boolean;
  signalType: 'GREEN_DOT' | 'RED_DOT' | 'NONE';
  timeframe: '1W' | '1D' | 'NONE';
  date: string | null;
  barsAgo: number | null;
  volumeStrengthLabel: 'INSTITUTIONAL' | 'STRONG' | 'MODERATE' | 'NONE';
  volRatio20: number;
  associatedObRange: string | null;
  scoreRatio: number; // 0..1
  reason: string;
}

export type RsiFreshnessBucket = 'VERY_FRESH' | 'RECENT' | 'OLDER' | 'STALE' | 'NONE';

export interface TimeframeRsiDivStatus {
  timeframe: '1W' | '1D';
  dataAvailable: boolean;
  hasConfirmedAligned: boolean;
  hasConfirmedOpposite: boolean;
  alignedDirection: 'BULLISH' | 'BEARISH' | null;
  confirmTime: string | null;
  pivotTime: string | null;
  barsAgo: number | null;
  freshness: RsiFreshnessBucket;
  startRsi: number | null;
  endRsi: number | null;
  summary: string;
}

export interface MultiTfRsiDivResult {
  weekly: TimeframeRsiDivStatus;
  daily: TimeframeRsiDivStatus;
  hasConfluence: boolean;
  hasOppositeWarning: boolean;
  scoreRatio: number; // 0..1
  headline: string;
}

export interface StructuralTradePlan {
  valid: boolean;
  direction: 'CE' | 'PE' | 'NONE';
  entryPrice: number;
  stopLoss: number;
  stopLossSource: string;
  target1: number;
  target1Source: string;
  target2: number;
  target2Source: string;
  riskAmount: number;
  riskPct: number;
  rewardAmount1: number;
  rewardAmount2: number;
  riskReward1: number;
  riskReward2: number;
  opposingObBlocking: boolean;
  structuralSourcesUsed: string[];
  rejectionReasons: string[];
}

export interface AlphaOptionRecommendation {
  valid: boolean;
  symbol: string;
  optionType: 'CE' | 'PE';
  contractLabel: string;
  calculatedStrike: number;
  selectedStrike: number;
  expiryLabel: string;
  expiryDate: string;
  daysToExpiry: number;
  estimatedPremium: number;
  lotSize: number;
  totalLotValue: number;
  optionTargetPremium: number;
  optionStopLossPremium: number;
  validation: OptionContractValidation;
  rejectionReason: string | null;
}

export interface ConditionEvaluationTrace {
  conditionId: ConditionId;
  label: string;
  priority: number;
  enabled: boolean;
  mandatory: boolean;
  dataAvailable: boolean;
  passed: boolean;
  normalizedWeight: number;
  earnedPoints: number;
  detail: string;
}

export interface AlphaStockScanResult {
  symbol: string;
  name: string;
  sector: SectorName;
  ltp: number;
  changePct: number;
  lotSize: number;
  strikeStep: number;
  verdict: AlphaVerdict;
  tier: SetupTier;
  eligibleOptionSide: 'CE' | 'PE' | 'NONE';
  rawScore: number;
  finalScore: number; // 0..100 normalized
  sectorRotation: SectorRotationRrgResult;
  stockRotation: StockRotationRrgResult;
  orderBlocks: MultiTfOrderBlockResult;
  volumeConfirmation: VolumeConfirmationResult;
  rsiDivergence: MultiTfRsiDivResult;
  tradePlan: StructuralTradePlan;
  optionRecommendation: AlphaOptionRecommendation | null;
  safetyNetPreview: RsiSafetyNetStatus | null;
  executionTrace: ConditionEvaluationTrace[];
  passedConditions: string[];
  failedConditions: string[];
  missingConfirmations: string[];
  rejectionReasons: string[];
  selectionReasons: string[];
}

export interface AlphaScanOutput {
  asOf: string;
  dataFeedMode: 'LIVE_REALTIME' | 'DELAYED_POLL' | 'CACHED_FALLBACK';
  configSnapshot: AlphaScannerConfig;
  executionOrder: ConditionId[];
  normalizedWeights: Record<ConditionId, number>;
  marketDirection: MarketDirectionResult;
  sectorRankings: SectorRotationRrgResult[];
  qualifyingSectors: SectorName[];
  scannedStocks: AlphaStockScanResult[];
  recommendations: AlphaStockScanResult[]; // BUY CE / BUY PE
  watchlistStocks: AlphaStockScanResult[]; // WATCHLIST
  rejectedStocks: AlphaStockScanResult[]; // NO TRADE / REJECT
}

export interface AlphaTradeHistoryRecord {
  id: string;
  symbol: string;
  sector: SectorName;
  direction: 'LONG' | 'SHORT';
  optionType: 'CE' | 'PE';
  contractLabel: string;
  strike: number;
  expiryDate: string;
  lots: number;
  lotSize: number;
  underlyingEntry: number;
  underlyingExit: number;
  optionEntryPremium: number;
  optionExitPremium: number;
  realizedPnlInr: number;
  openedAt: string;
  closedAt: string;
  openReason: string;
  closeReason: string;
  closedBySafetyNet: boolean;
}

export interface AlphaBacktestConfig {
  mode: 'COMBINED' | ConditionId;
  initialCapital: number;
  riskPerTradePct: number;
  maxOpenPositions: number;
  maxHoldingBars: number;
  brokeragePerOrder: number; // ₹20/order NSE discount broker
  sttPctOnSellPremium: number; // 0.1% on NSE option sell premium (recent NSE revision)
  exchangeTxnPct: number; // 0.035% NSE options txn charges
  gstPctOnBrokerageAndTxn: number; // 18%
  stampDutyPctOnBuy: number; // 0.003%
  slippageBps: number; // 12 bps
  bidAskSpreadPct: number; // 0.8% half-spread impact
  dailyThetaDecayPct: number; // Realistic daily option theta drag
  minScoreThreshold: number; // Default 70 (GOOD/STRONG)
}

export interface AlphaBacktestTrade {
  id: string;
  symbol: string;
  sector: SectorName;
  optionType: 'CE' | 'PE';
  strike: number;
  marketRegime: 'BULLISH' | 'BEARISH' | 'CONFLICT';
  entryDate: string;
  exitDate: string;
  holdingBars: number;
  underlyingEntry: number;
  underlyingExit: number;
  optionEntryPremium: number;
  optionExitPremium: number;
  lots: number;
  lotSize: number;
  grossPnlInr: number;
  brokerageInr: number;
  sttInr: number;
  exchangeGstStampInr: number;
  slippageSpreadInr: number;
  thetaDragInr: number;
  totalCostsInr: number;
  netPnlInr: number;
  exitReason:
    | 'TARGET_HIT'
    | 'STOP_LOSS_HIT'
    | 'RSI_SAFETY_NET_WEEKLY'
    | 'RSI_SAFETY_NET_DAILY'
    | 'TIME_EXPIRY';
  scoreAtEntry: number;
  matchedConditions: ConditionId[];
}

export interface AlphaBacktestBreakdownRow {
  label: string;
  trades: number;
  winRatePct: number;
  netPnlInr: number;
  avgPnlInr: number;
  profitFactor: number;
}

export interface AlphaBacktestResult {
  config: AlphaBacktestConfig;
  scannerConfigName: string;
  totalTrades: number;
  winRatePct: number;
  avgProfitInr: number;
  avgLossInr: number;
  profitFactor: number;
  maxDrawdownPct: number;
  expectancyInr: number;
  avgHoldingBars: number;
  totalNetPnlInr: number;
  totalReturnPct: number;
  totalCostsInr: number;
  costBreakdown: {
    brokerage: number;
    stt: number;
    exchangeGstStamp: number;
    slippageSpread: number;
    thetaDrag: number;
  };
  bySector: AlphaBacktestBreakdownRow[];
  byRegime: AlphaBacktestBreakdownRow[];
  byDirection: AlphaBacktestBreakdownRow[];
  byCondition: AlphaBacktestBreakdownRow[];
  trades: AlphaBacktestTrade[];
  equityCurve: Array<{ date: string; equity: number; drawdownPct: number }>;
}

export interface AlphaScannerUniverseInput {
  instruments: Record<string, OhlcBar[]>;
  sectorBenchmarks: Record<string, OhlcBar[]>;
  hourlyInstruments?: Record<string, OhlcBar[]>;
  extraMetas?: InstrumentMeta[];
  asOf?: string;
  dataFeedMode?: 'LIVE_REALTIME' | 'DELAYED_POLL' | 'CACHED_FALLBACK';
}
