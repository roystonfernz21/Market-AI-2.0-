export type SectorName =
  | 'Index'
  | 'Banking'
  | 'IT'
  | 'Auto'
  | 'Pharma'
  | 'Energy'
  | 'FMCG'
  | 'Metals'
  | 'Infra & Telecom'
  | 'Financials';

export interface OhlcBar {
  time: string; // YYYY-MM-DD
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface InstrumentMeta {
  symbol: string;
  yahooSymbol: string;
  name: string;
  sector: SectorName;
  lotSize: number;
  strikeStep: number;
  weightInPortfolio: number;
  basePrice: number;
}

export interface OrderBlock {
  type: 'BULLISH' | 'BEARISH';
  index: number;
  time: string;
  top: number;
  bottom: number;
  midpoint: number;
  impulsePct: number;
  mitigated: boolean;
  strength: number;
}

export interface StructureBreakEvent {
  type: 'BOS' | 'CHoCH';
  isBullish: boolean;
  startIndex: number;
  endIndex: number;
  level: number;
  deltaPct: number;
}

export interface RoystonOrderBlock {
  id: string;
  startIndex: number;
  breakIndex: number;
  time: string;
  high: number;
  low: number;
  open: number;
  close: number;
  volume: number;
  isBullish: boolean;
  mitigated: boolean;
  rowWeights: number[]; // 8 rows matching Royston1.0 Pine Script
  pocRowIndex: number;
}

export interface ManipulationDot {
  type: 'GREEN_DOT' | 'RED_DOT'; // raidLow = GREEN_DOT, raidHigh = RED_DOT
  barIndex: number;
  barsAgo: number; // 0 = latest daily candle
  time: string;
  price: number; // low for GREEN_DOT, high for RED_DOT
  closePrice: number;
  obHigh: number;
  obLow: number;
  volume: number;
  formattedVolume: string;
  volScale: number; // volume / highest(volume, 200)
  volRatio20: number; // volume / avg20Vol
  wickRejectionPct: number; // lower wick % of bar range for GREEN_DOT
  closeStrengthPct: number; // (close - low) / (high - low)
  nearYearlyPivot: string | null; // e.g. "Y(S1)", "Y(P)"
  accuracyScore: number; // 0-100 multi-filter quality score
  accuracyGrade: 'A+' | 'A' | 'B' | 'C';
  accuracyReasons: string[];
}

export interface YearlyPivots {
  pp: number;
  r1: number;
  s1: number;
  r2: number;
  s2: number;
}

export interface RoystonAnalysisResult {
  trend: number; // 1 bullish, -1 bearish, 0 neutral
  structureBreaks: StructureBreakEvent[];
  activeOrderBlocks: RoystonOrderBlock[];
  allDots: ManipulationDot[];
  latestGreenDot: ManipulationDot | null;
  latestRedDot: ManipulationDot | null;
  hasDailyGreenDotToday: boolean;
  hasRecentGreenDot5D: boolean;
  yearlyPivots: YearlyPivots;
}

export type DivergenceType =
  | 'REGULAR_BULLISH'
  | 'REGULAR_BEARISH'
  | 'HIDDEN_BULLISH'
  | 'HIDDEN_BEARISH';

export interface RsiDivergence {
  type: DivergenceType;
  startIndex: number;
  endIndex: number;
  startTime: string;
  endTime: string;
  startPrice: number;
  endPrice: number;
  startRsi: number;
  endRsi: number;
  strength: number;
}

export interface VolumeProfileBin {
  priceLow: number;
  priceHigh: number;
  priceMid: number;
  volume: number;
  buyVolume: number;
  sellVolume: number;
  pctOfMax: number;
  inValueArea: boolean;
}

export interface VolumeProfileResult {
  poc: number;
  vah: number;
  val: number;
  totalVolume: number;
  bins: VolumeProfileBin[];
  pricePosition: 'ABOVE_VAH' | 'INSIDE_VA_UPPER' | 'INSIDE_VA_LOWER' | 'BELOW_VAL';
}

export type RotationQuadrant = 'LEADING' | 'WEAKENING' | 'LAGGING' | 'IMPROVING';

export interface SectorRotationMetric {
  sector: SectorName;
  benchmarkSymbol: string;
  change1D: number;
  change1W: number;
  change1M: number;
  rsRatio: number;
  rsMomentum: number;
  quadrant: RotationQuadrant;
  topLeader: string;
  constituentCount: number;
}

export interface OptionSuggestion {
  instrument: string;
  contractLabel: string;
  optionType: 'CE' | 'PE';
  strike: number;
  estimatedPremium: number;
  delta: number;
  lotSize: number;
  capitalPerLot: number;
  breakeven: number;
  maxLossPerLot: number;
  rationale: string;
  strikeOffsetPct?: number;
  validation?: import('./tradingAiModules').OptionContractValidation;
}

export type SignalAction = 'BUY' | 'SELL' | 'WATCH';

export type EmaInteractionType =
  | 'BULLISH_REVERSAL'
  | 'BEARISH_REVERSAL'
  | 'BULLISH_BREAKOUT'
  | 'BEARISH_BREAKOUT'
  | 'NONE';

export interface EmaSignalDetail {
  type: EmaInteractionType;
  emaName: 'EMA20' | 'EMA50' | null;
  emaPrice: number | null;
  label: string;
}

export interface SwingRankBreakdown {
  totalScore: number; // 0-100 composite rank score
  dayDotScore: number; // 0-25
  dayRsiScore: number; // 0-22
  dayEmaReversalScore: number; // 0-18
  dayEmaBreakoutScore: number; // 0-17
  dayOrderBlockScore: number; // 0-18
  summaryTags: string[];
}

export interface TradeSignal {
  symbol: string;
  name: string;
  sector: SectorName;
  action: SignalAction;
  confidence: number;
  ltp: number;
  changePct: number;
  volumeRatio: number;
  rsi14: number;
  atr14: number;
  ema20: number;
  ema50: number;
  entryPrice: number;
  stopLoss: number;
  stopLossSource: string;
  target1: number;
  target1Source: string;
  target2: number;
  target2Source: string;
  riskReward: number;
  lotSize: number;
  sectorQuadrant: RotationQuadrant;
  activeOrderBlock: OrderBlock | null;
  latestDivergence: RsiDivergence | null;
  dailyDivBias: 'POSITIVE' | 'NEGATIVE' | null;
  emaSignal: EmaSignalDetail;
  rank: number;
  rankScore: number;
  rankBreakdown: SwingRankBreakdown;
  reverseExitRule: string;
  hourlyLevelsApplied: boolean;
  volumeProfile: VolumeProfileResult;
  royston: RoystonAnalysisResult;
  reasons: string[];
  optionIdea: OptionSuggestion;
  candles: OhlcBar[];
  rsiSeries: (number | null)[];
  ema20Series: (number | null)[];
  ema50Series: (number | null)[];
  orderBlocks: OrderBlock[];
  divergences: RsiDivergence[];
}

export type TimeframeKey = '1W' | '1D' | '1H' | '30M' | '15M' | '5M' | '1M';

export type TradeMode = 'STOCK' | 'OPTION';

export type OptionExecutionMode = 'BUY' | 'SELL' | 'BOTH';

export interface BacktestConfig {
  symbol: string;
  strategyMode?: 'CONFLUENCE_4_PILLAR' | 'ROYSTON_GREEN_DOT' | 'CUSTOM_STRATEGY';
  customStrategy?: import('./customStrategy').CustomStrategyRuleSet | null;
  tradeMode?: TradeMode;
  optionExecutionMode?: OptionExecutionMode;
  lotSize?: number;
  strikeStep?: number;
  initialCapital: number;
  riskPerTradePct: number;
  slippageBps: number;
  brokeragePerOrder: number;
  sttAndChargesBps: number;
  atrStopMultiplier: number;
  rewardRiskTarget: number;
  minConfluenceScore: number;
  maxHoldingBars: number;
}

export interface BacktestTrade {
  id: string;
  entryIndex: number;
  exitIndex: number;
  entryDate: string;
  exitDate: string;
  direction: 'LONG' | 'SHORT';
  tradeMode: TradeMode;
  entryPrice: number; // Underlying stock entry price
  exitPrice: number; // Underlying stock exit price
  stopLoss: number; // Underlying stock stop-loss price
  stopLossSource?: string;
  target: number; // Underlying stock target price
  targetSource?: string;
  quantity: number;
  lots?: number;
  optionAction?: 'BUY' | 'SELL';
  optionContract?: string;
  optionStrike?: number;
  optionType?: 'CE' | 'PE';
  optionEntryPremium?: number;
  optionExitPremium?: number;
  grossPnl: number;
  costs: number;
  netPnl: number;
  rMultiple: number;
  exitReason: 'TARGET' | 'STOP_LOSS' | 'TIME_EXIT' | 'SIGNAL_FLIP';
  exitDetail?: string;
  triggerFactors: string[];
}

export interface EquityPoint {
  date: string;
  equity: number;
  benchmarkEquity: number;
  drawdownPct: number;
}

export interface BacktestResult {
  config: BacktestConfig;
  totalReturnPct: number;
  benchmarkReturnPct: number;
  cagrPct: number;
  sharpeRatio: number;
  sortinoRatio: number;
  maxDrawdownPct: number;
  winRatePct: number;
  profitFactor: number;
  expectancyInr: number;
  avgRMultiple: number;
  totalTrades: number;
  totalCostsInr: number;
  equityCurve: EquityPoint[];
  trades: BacktestTrade[];
}

export interface RiskProfile {
  accountCapital: number;
  riskPerTradePct: number;
  maxDailyLossPct: number;
  maxOpenHeatPct: number;
  maxSectorExposurePct: number;
  minRiskReward: number;
  sizingMethod: 'FIXED_FRACTIONAL' | 'HALF_KELLY';
}

export interface PaperPosition {
  id: string;
  symbol: string;
  sector: SectorName;
  direction: 'LONG' | 'SHORT';
  instrumentType: 'STOCK' | 'FUTURES' | 'OPTION';
  contractLabel: string;
  lots: number;
  lotSize: number;
  quantity: number;
  entryPrice: number;
  currentPrice: number;
  stopLoss: number;
  target: number;
  underlyingEntryPrice?: number;
  underlyingStopLoss?: number;
  underlyingTarget?: number;
  optionType?: 'CE' | 'PE';
  strike?: number;
  optionValidation?: import('./tradingAiModules').OptionContractValidation;
  riskInr: number;
  unrealizedPnl: number;
  openedAt: string;
}

export interface RiskCheckResult {
  approved: boolean;
  recommendedLots: number;
  quantity: number;
  notionalValue: number;
  estimatedRiskInr: number;
  riskPctOfCapital: number;
  projectedPortfolioHeatPct: number;
  projectedSectorExposurePct: number;
  warnings: string[];
  blockers: string[];
}

export type LogLevel = 'INFO' | 'SIGNAL' | 'RISK_PASS' | 'RISK_BLOCK' | 'ORDER_FILL' | 'SYSTEM';

export interface ExecutionLogEntry {
  id: string;
  timestamp: string;
  level: LogLevel;
  module: 'SCANNER' | 'RISK_ENGINE' | 'EXECUTION' | 'BACKTEST' | 'DATA_FEED';
  symbol: string;
  message: string;
  metadata: Record<string, string | number | boolean>;
}

export type MarketDataSource =
  | 'NSE_FYERS_LIVE'
  | 'NSE_UPSTOX_LIVE'
  | 'NSE_ANGEL_LIVE'
  | 'NSE_DHAN_LIVE'
  | 'NSE_YAHOO_LIVE'
  | 'NSE_GROWW_LIVE'
  | 'CACHED_FALLBACK';

export function isLiveMarketSource(source: string | null | undefined): boolean {
  return Boolean(source && source !== 'CACHED_FALLBACK');
}

export interface MarketOverviewPayload {
  source: MarketDataSource;
  activeBroker?: string;
  asOf: string;
  niftyPrice: number;
  niftyChangePct: number;
  bankNiftyPrice: number;
  bankNiftyChangePct: number;
  indiaVix: number;
  advances: number;
  declines: number;
  instruments: Record<string, OhlcBar[]>;
  sectorBenchmarks: Record<string, OhlcBar[]>;
}
