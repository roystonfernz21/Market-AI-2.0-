import { resolveStructuralLevels, round2 } from './indicators';
import { getAllActiveInstrumentMetas, getInstrumentMeta } from './nseUniverse';
import {
  DEFAULT_TRADING_AI_MODULES,
  TradingAiModuleConfig,
  evaluateInverseRsiSafetyNet,
  selectAndValidateOptionContract,
} from './tradingAiModules';
import {
  InstrumentMeta,
  RotationQuadrant,
  SectorRotationMetric,
  SignalAction,
  TradeSignal,
} from './types';

export type RuleRequirementMode = 'REQUIRED' | 'PREFERRED' | 'IGNORE';
export type RsiDivRuleMode = 'REQUIRED' | 'DIRECTIONAL_VETO' | 'PREFERRED' | 'IGNORE';
export type EmaFilterMode = 'ANY' | 'REVERSAL_ONLY' | 'BREAKOUT_ONLY' | 'OFF';
export type DotGradeMin = 'A+' | 'A' | 'B' | 'C';
export type SlMethod = 'STRUCTURAL_OB_ATR' | 'ATR_MULTIPLE' | 'SWING_LOW_HIGH' | 'FIXED_PCT';
export type TargetMethod = 'STRUCTURAL_PIVOT_RR' | 'RR_MULTIPLE' | 'FIXED_PCT';

export interface CustomStrategyRuleSet {
  id: string;
  name: string;
  description: string;
  createdAt: string;
  updatedAt: string;
  createdBy: 'SYSTEM' | 'USER' | 'GEMINI_TAUGHT';
  teachingPrompt?: string;
  coachSummary?: string;
  buySell: {
    allowBuy: boolean;
    allowSell: boolean;
    minConditionsToTrigger: number; // 1..5
    requirePriceAboveEma20ForBuy: boolean;
    requirePriceBelowEma20ForSell: boolean;
    requireUptrendEma100ForBuy: boolean;
    emaInteractionMode: EmaFilterMode;
    exitOnReverseTrigger: boolean;
  };
  volumeDot: {
    mode: RuleRequirementMode;
    maxBarsAgo: number; // 0..5
    minGrade: DotGradeMin;
    minVolumeRatio: number; // 0.8..3.0
  };
  rsiDivergence: {
    mode: RsiDivRuleMode;
    buyRsiMin: number;
    buyRsiMax: number;
    sellRsiMin: number;
    sellRsiMax: number;
    useRsi2Pullback: boolean;
  };
  orderBlock: {
    mode: RuleRequirementMode;
    maxDistancePct: number; // 1..12
    requireUnmitigated: boolean;
  };
  sectorRotation: {
    enforceStrictFilter: boolean;
    buyAllowedQuadrants: RotationQuadrant[];
    sellAllowedQuadrants: RotationQuadrant[];
  };
  slTarget: {
    slMethod: SlMethod;
    atrStopMult: number; // 1.0..4.0
    fixedSlPct: number; // 1.0..12.0
    targetMethod: TargetMethod;
    rewardRiskRatio: number; // 1.2..5.0
    fixedTargetPct: number; // 2.0..25.0
    partialBookAtT1: boolean;
    moveSlToBreakevenAfterT1: boolean;
    maxHoldingBars: number; // 3..30
  };
  tradingAiModules?: TradingAiModuleConfig;
  sourceType?: 'STRATEGY_STUDIO' | 'ALPHA_SCANNER';
  defaultMinScore?: number;
  alphaConfig?: import('./alphaScanner/types').AlphaScannerConfig;
}

export type ChartDrawingTool =
  | 'CURSOR'
  | 'TRENDLINE'
  | 'HLINE'
  | 'VLINE'
  | 'RECTANGLE'
  | 'FIB'
  | 'LONG_POSITION'
  | 'SHORT_POSITION'
  | 'FREEHAND'
  | 'TEXT';

export type ChartDrawingStyleProps = {
  color: string;
  lineStyle?: 'solid' | 'dashed';
  lineWidth?: number;
  locked?: boolean;
};

export type ChartDrawing =
  | ({
      id: string;
      type: 'TRENDLINE';
      x1Time: string;
      y1Price: number;
      x2Time: string;
      y2Price: number;
      label?: string;
    } & ChartDrawingStyleProps)
  | ({
      id: string;
      type: 'HLINE';
      yPrice: number;
      label?: string;
    } & ChartDrawingStyleProps)
  | ({
      id: string;
      type: 'VLINE';
      xTime: string;
      label?: string;
    } & ChartDrawingStyleProps)
  | ({
      id: string;
      type: 'RECTANGLE';
      x1Time: string;
      y1Price: number;
      x2Time: string;
      y2Price: number;
      label?: string;
    } & ChartDrawingStyleProps)
  | ({
      id: string;
      type: 'FIB';
      x1Time: string;
      y1Price: number;
      x2Time: string;
      y2Price: number;
    } & ChartDrawingStyleProps)
  | ({
      id: string;
      type: 'LONG_POSITION' | 'SHORT_POSITION';
      x1Time: string;
      x2Time: string;
      entryPrice: number;
      stopPrice: number;
      targetPrice: number;
    } & ChartDrawingStyleProps)
  | ({
      id: string;
      type: 'TEXT';
      xTime: string;
      yPrice: number;
      text: string;
    } & ChartDrawingStyleProps)
  | ({
      id: 'string' extends never ? never : string;
      type: 'FREEHAND';
      points: Array<{ time: string; price: number }>;
    } & ChartDrawingStyleProps);

export interface MarketSearchResult {
  id: string;
  kind: 'STOCK' | 'OPTION';
  symbol: string;
  title: string;
  subtitle: string;
  price: number;
  changePct: number;
  action?: SignalAction;
  rank?: number;
  optionType?: 'CE' | 'PE';
  strike?: number;
  estimatedPremium?: number;
}

const GRADE_RANK: Record<DotGradeMin, number> = {
  'A+': 4,
  A: 3,
  B: 2,
  C: 1,
};

const VALID_QUADRANTS: RotationQuadrant[] = ['LEADING', 'IMPROVING', 'WEAKENING', 'LAGGING'];

export const DEFAULT_STRATEGY_TEMPLATE: CustomStrategyRuleSet = {
  id: 'preset-royston-sector-swing',
  name: 'Royston 1D Dot + Sector Leader',
  description:
    'Picks NSE swing setups with a recent Daily Royston Volume Dot, Leading/Improving sector rotation, Directional RSI Divergence veto, and 2.2x ATR structural SL.',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  createdBy: 'SYSTEM',
  teachingPrompt:
    'Buy stocks in Leading or Improving sectors with a Daily Green Dot in the last 3 days (Grade B or better), no negative RSI divergence, holding an unmitigated Bullish Order Block, SL at 2.2x ATR structural floor, Target 2.0R with reverse exit enabled.',
  buySell: {
    allowBuy: true,
    allowSell: true,
    minConditionsToTrigger: 2,
    requirePriceAboveEma20ForBuy: false,
    requirePriceBelowEma20ForSell: false,
    requireUptrendEma100ForBuy: false,
    emaInteractionMode: 'ANY',
    exitOnReverseTrigger: true,
  },
  volumeDot: {
    mode: 'PREFERRED',
    maxBarsAgo: 3,
    minGrade: 'B',
    minVolumeRatio: 1.0,
  },
  rsiDivergence: {
    mode: 'DIRECTIONAL_VETO',
    buyRsiMin: 35,
    buyRsiMax: 72,
    sellRsiMin: 28,
    sellRsiMax: 65,
    useRsi2Pullback: true,
  },
  orderBlock: {
    mode: 'PREFERRED',
    maxDistancePct: 6.0,
    requireUnmitigated: true,
  },
  sectorRotation: {
    enforceStrictFilter: true,
    buyAllowedQuadrants: ['LEADING', 'IMPROVING'],
    sellAllowedQuadrants: ['LAGGING', 'WEAKENING'],
  },
  slTarget: {
    slMethod: 'STRUCTURAL_OB_ATR',
    atrStopMult: 2.2,
    fixedSlPct: 3.5,
    targetMethod: 'STRUCTURAL_PIVOT_RR',
    rewardRiskRatio: 2.0,
    fixedTargetPct: 7.0,
    partialBookAtT1: true,
    moveSlToBreakevenAfterT1: true,
    maxHoldingBars: 16,
  },
  tradingAiModules: {
    ...DEFAULT_TRADING_AI_MODULES,
    rsiSafetyNet: { ...DEFAULT_TRADING_AI_MODULES.rsiSafetyNet, enabled: true },
    optionsStrike: { ...DEFAULT_TRADING_AI_MODULES.optionsStrike, enabled: false },
  },
  sourceType: 'STRATEGY_STUDIO',
  defaultMinScore: 55,
};

export const TRADING_AI_1_0_STRATEGY: CustomStrategyRuleSet = {
  id: 'preset-trading-ai-1-0',
  name: 'Trading AI 1.0 (RSI6 Safety Net + 50% Strike)',
  description:
    'Trading AI 1.0 Final Configuration: Daily & Weekly Regular RSI(6,5,5,60/40) Divergence, Mandatory Inverse RSI Safety Net (Daily OR Weekly exit, recommendations only), 50% Expected Move Strike Offset, and full Option Contract Liquidity Validation.',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  createdBy: 'SYSTEM',
  teachingPrompt:
    'Trading AI 1.0: Apply Regular RSI(6) Divergence (Lookback 5, MinLen 5, URef 60, LRef 40, Channel Fill ON) independently on Daily & Weekly charts. Enable Mandatory Inverse RSI Divergence Safety Net (CE exits on Daily OR Weekly bearish div; PE exits on Daily OR Weekly bullish div; recommendations only). Select Options strikes at 50% of Expected Move with full liquidity validation (Expiry, Volume, OI, ΔOI, Bid-Ask, IV, Delta, Theta).',
  buySell: {
    allowBuy: true,
    allowSell: true,
    minConditionsToTrigger: 2,
    requirePriceAboveEma20ForBuy: false,
    requirePriceBelowEma20ForSell: false,
    requireUptrendEma100ForBuy: false,
    emaInteractionMode: 'ANY',
    exitOnReverseTrigger: true,
  },
  volumeDot: {
    mode: 'PREFERRED',
    maxBarsAgo: 4,
    minGrade: 'B',
    minVolumeRatio: 1.0,
  },
  rsiDivergence: {
    mode: 'DIRECTIONAL_VETO',
    buyRsiMin: 30,
    buyRsiMax: 70,
    sellRsiMin: 30,
    sellRsiMax: 70,
    useRsi2Pullback: true,
  },
  orderBlock: {
    mode: 'PREFERRED',
    maxDistancePct: 6.5,
    requireUnmitigated: true,
  },
  sectorRotation: {
    enforceStrictFilter: false,
    buyAllowedQuadrants: ['LEADING', 'IMPROVING'],
    sellAllowedQuadrants: ['LAGGING', 'WEAKENING'],
  },
  slTarget: {
    slMethod: 'STRUCTURAL_OB_ATR',
    atrStopMult: 2.2,
    fixedSlPct: 3.5,
    targetMethod: 'STRUCTURAL_PIVOT_RR',
    rewardRiskRatio: 2.2,
    fixedTargetPct: 7.5,
    partialBookAtT1: true,
    moveSlToBreakevenAfterT1: true,
    maxHoldingBars: 18,
  },
  tradingAiModules: {
    rsiDivergence: { ...DEFAULT_TRADING_AI_MODULES.rsiDivergence },
    rsiSafetyNet: { ...DEFAULT_TRADING_AI_MODULES.rsiSafetyNet },
    optionsStrike: { ...DEFAULT_TRADING_AI_MODULES.optionsStrike },
  },
};

export const BUILTIN_CUSTOM_STRATEGIES: CustomStrategyRuleSet[] = [
  TRADING_AI_1_0_STRATEGY,
  DEFAULT_STRATEGY_TEMPLATE,
  {
    id: 'preset-rsi-div-ob-sniper',
    name: 'RSI Divergence + Order Block Reversal',
    description:
      'High-conviction reversal scanner requiring Daily RSI Divergence aligned with an unmitigated Order Block and tight 1.8x ATR stops.',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    createdBy: 'SYSTEM',
    teachingPrompt:
      'Trigger Buy on Positive Daily RSI Divergence near a Bullish Order Block (within 5%), Sell on Negative RSI Divergence near a Bearish Order Block, SL at 1.8x ATR, Target 2.2R, exit immediately if opposite divergence prints.',
    buySell: {
      allowBuy: true,
      allowSell: true,
      minConditionsToTrigger: 2,
      requirePriceAboveEma20ForBuy: false,
      requirePriceBelowEma20ForSell: false,
      requireUptrendEma100ForBuy: false,
      emaInteractionMode: 'REVERSAL_ONLY',
      exitOnReverseTrigger: true,
    },
    volumeDot: {
      mode: 'PREFERRED',
      maxBarsAgo: 5,
      minGrade: 'B',
      minVolumeRatio: 1.0,
    },
    rsiDivergence: {
      mode: 'REQUIRED',
      buyRsiMin: 25,
      buyRsiMax: 65,
      sellRsiMin: 35,
      sellRsiMax: 78,
      useRsi2Pullback: false,
    },
    orderBlock: {
      mode: 'REQUIRED',
      maxDistancePct: 5.5,
      requireUnmitigated: true,
    },
    sectorRotation: {
      enforceStrictFilter: false,
      buyAllowedQuadrants: ['LEADING', 'IMPROVING', 'WEAKENING'],
      sellAllowedQuadrants: ['LAGGING', 'WEAKENING', 'IMPROVING'],
    },
    slTarget: {
      slMethod: 'STRUCTURAL_OB_ATR',
      atrStopMult: 1.8,
      fixedSlPct: 3.0,
      targetMethod: 'RR_MULTIPLE',
      rewardRiskRatio: 2.2,
      fixedTargetPct: 6.5,
      partialBookAtT1: true,
      moveSlToBreakevenAfterT1: true,
      maxHoldingBars: 14,
    },
    tradingAiModules: {
      ...DEFAULT_TRADING_AI_MODULES,
      optionsStrike: { ...DEFAULT_TRADING_AI_MODULES.optionsStrike, enabled: false },
    },
  },
];

function clampNum(v: unknown, min: number, max: number, fallback: number): number {
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function pickEnum<T extends string>(v: unknown, allowed: readonly T[], fallback: T): T {
  return typeof v === 'string' && (allowed as readonly string[]).includes(v)
    ? (v as T)
    : fallback;
}

function sanitizeQuadrants(v: unknown, fallback: RotationQuadrant[]): RotationQuadrant[] {
  if (!Array.isArray(v)) return fallback;
  const filtered = v.filter((q): q is RotationQuadrant =>
    VALID_QUADRANTS.includes(q as RotationQuadrant)
  );
  return filtered.length > 0 ? Array.from(new Set(filtered)) : fallback;
}

/**
 * Validates and clamps a partial or AI-generated strategy rule set into a safe,
 * executable CustomStrategyRuleSet.
 */
export function sanitizeCustomStrategy(
  raw: unknown,
  base: CustomStrategyRuleSet = DEFAULT_STRATEGY_TEMPLATE
): CustomStrategyRuleSet {
  const obj = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const bs = (obj.buySell && typeof obj.buySell === 'object' ? obj.buySell : {}) as Record<
    string,
    unknown
  >;
  const vd = (obj.volumeDot && typeof obj.volumeDot === 'object' ? obj.volumeDot : {}) as Record<
    string,
    unknown
  >;
  const rd = (
    obj.rsiDivergence && typeof obj.rsiDivergence === 'object' ? obj.rsiDivergence : {}
  ) as Record<string, unknown>;
  const ob = (
    obj.orderBlock && typeof obj.orderBlock === 'object' ? obj.orderBlock : {}
  ) as Record<string, unknown>;
  const sr = (
    obj.sectorRotation && typeof obj.sectorRotation === 'object' ? obj.sectorRotation : {}
  ) as Record<string, unknown>;
  const st = (obj.slTarget && typeof obj.slTarget === 'object' ? obj.slTarget : {}) as Record<
    string,
    unknown
  >;

  const nowIso = new Date().toISOString();
  const buyRsiMin = clampNum(rd.buyRsiMin, 10, 75, base.rsiDivergence.buyRsiMin);
  const buyRsiMax = Math.max(
    buyRsiMin + 5,
    clampNum(rd.buyRsiMax, 25, 95, base.rsiDivergence.buyRsiMax)
  );
  const sellRsiMin = clampNum(rd.sellRsiMin, 5, 70, base.rsiDivergence.sellRsiMin);
  const sellRsiMax = Math.max(
    sellRsiMin + 5,
    clampNum(rd.sellRsiMax, 20, 90, base.rsiDivergence.sellRsiMax)
  );

  return {
    id:
      typeof obj.id === 'string' && obj.id.trim().length > 0
        ? obj.id.trim().slice(0, 64)
        : `strat-${Date.now()}`,
    name:
      typeof obj.name === 'string' && obj.name.trim().length > 0
        ? obj.name.trim().slice(0, 72)
        : base.name,
    description:
      typeof obj.description === 'string' && obj.description.trim().length > 0
        ? obj.description.trim().slice(0, 260)
        : base.description,
    createdAt: typeof obj.createdAt === 'string' ? obj.createdAt : base.createdAt || nowIso,
    updatedAt: nowIso,
    createdBy: pickEnum(obj.createdBy, ['SYSTEM', 'USER', 'GEMINI_TAUGHT'] as const, base.createdBy),
    teachingPrompt:
      typeof obj.teachingPrompt === 'string' ? obj.teachingPrompt.slice(0, 1200) : base.teachingPrompt,
    coachSummary:
      typeof obj.coachSummary === 'string' ? obj.coachSummary.slice(0, 600) : base.coachSummary,
    buySell: {
      allowBuy: typeof bs.allowBuy === 'boolean' ? bs.allowBuy : base.buySell.allowBuy,
      allowSell: typeof bs.allowSell === 'boolean' ? bs.allowSell : base.buySell.allowSell,
      minConditionsToTrigger: Math.round(
        clampNum(bs.minConditionsToTrigger, 1, 5, base.buySell.minConditionsToTrigger)
      ),
      requirePriceAboveEma20ForBuy:
        typeof bs.requirePriceAboveEma20ForBuy === 'boolean'
          ? bs.requirePriceAboveEma20ForBuy
          : base.buySell.requirePriceAboveEma20ForBuy,
      requirePriceBelowEma20ForSell:
        typeof bs.requirePriceBelowEma20ForSell === 'boolean'
          ? bs.requirePriceBelowEma20ForSell
          : base.buySell.requirePriceBelowEma20ForSell,
      requireUptrendEma100ForBuy:
        typeof bs.requireUptrendEma100ForBuy === 'boolean'
          ? bs.requireUptrendEma100ForBuy
          : base.buySell.requireUptrendEma100ForBuy,
      emaInteractionMode: pickEnum(
        bs.emaInteractionMode,
        ['ANY', 'REVERSAL_ONLY', 'BREAKOUT_ONLY', 'OFF'] as const,
        base.buySell.emaInteractionMode
      ),
      exitOnReverseTrigger:
        typeof bs.exitOnReverseTrigger === 'boolean'
          ? bs.exitOnReverseTrigger
          : base.buySell.exitOnReverseTrigger,
    },
    volumeDot: {
      mode: pickEnum(vd.mode, ['REQUIRED', 'PREFERRED', 'IGNORE'] as const, base.volumeDot.mode),
      maxBarsAgo: Math.round(clampNum(vd.maxBarsAgo, 0, 5, base.volumeDot.maxBarsAgo)),
      minGrade: pickEnum(vd.minGrade, ['A+', 'A', 'B', 'C'] as const, base.volumeDot.minGrade),
      minVolumeRatio: round2(clampNum(vd.minVolumeRatio, 0.8, 3.0, base.volumeDot.minVolumeRatio)),
    },
    rsiDivergence: {
      mode: pickEnum(
        rd.mode,
        ['REQUIRED', 'DIRECTIONAL_VETO', 'PREFERRED', 'IGNORE'] as const,
        base.rsiDivergence.mode
      ),
      buyRsiMin: Math.round(buyRsiMin),
      buyRsiMax: Math.round(buyRsiMax),
      sellRsiMin: Math.round(sellRsiMin),
      sellRsiMax: Math.round(sellRsiMax),
      useRsi2Pullback:
        typeof rd.useRsi2Pullback === 'boolean'
          ? rd.useRsi2Pullback
          : base.rsiDivergence.useRsi2Pullback,
    },
    orderBlock: {
      mode: pickEnum(ob.mode, ['REQUIRED', 'PREFERRED', 'IGNORE'] as const, base.orderBlock.mode),
      maxDistancePct: round2(clampNum(ob.maxDistancePct, 1, 12, base.orderBlock.maxDistancePct)),
      requireUnmitigated:
        typeof ob.requireUnmitigated === 'boolean'
          ? ob.requireUnmitigated
          : base.orderBlock.requireUnmitigated,
    },
    sectorRotation: {
      enforceStrictFilter:
        typeof sr.enforceStrictFilter === 'boolean'
          ? sr.enforceStrictFilter
          : base.sectorRotation.enforceStrictFilter,
      buyAllowedQuadrants: sanitizeQuadrants(
        sr.buyAllowedQuadrants,
        base.sectorRotation.buyAllowedQuadrants
      ),
      sellAllowedQuadrants: sanitizeQuadrants(
        sr.sellAllowedQuadrants,
        base.sectorRotation.sellAllowedQuadrants
      ),
    },
    slTarget: {
      slMethod: pickEnum(
        st.slMethod,
        ['STRUCTURAL_OB_ATR', 'ATR_MULTIPLE', 'SWING_LOW_HIGH', 'FIXED_PCT'] as const,
        base.slTarget.slMethod
      ),
      atrStopMult: round2(clampNum(st.atrStopMult, 1.0, 4.0, base.slTarget.atrStopMult)),
      fixedSlPct: round2(clampNum(st.fixedSlPct, 1.0, 12.0, base.slTarget.fixedSlPct)),
      targetMethod: pickEnum(
        st.targetMethod,
        ['STRUCTURAL_PIVOT_RR', 'RR_MULTIPLE', 'FIXED_PCT'] as const,
        base.slTarget.targetMethod
      ),
      rewardRiskRatio: round2(clampNum(st.rewardRiskRatio, 1.2, 5.0, base.slTarget.rewardRiskRatio)),
      fixedTargetPct: round2(clampNum(st.fixedTargetPct, 2.0, 25.0, base.slTarget.fixedTargetPct)),
      partialBookAtT1:
        typeof st.partialBookAtT1 === 'boolean'
          ? st.partialBookAtT1
          : base.slTarget.partialBookAtT1,
      moveSlToBreakevenAfterT1:
        typeof st.moveSlToBreakevenAfterT1 === 'boolean'
          ? st.moveSlToBreakevenAfterT1
          : base.slTarget.moveSlToBreakevenAfterT1,
      maxHoldingBars: Math.round(clampNum(st.maxHoldingBars, 3, 30, base.slTarget.maxHoldingBars)),
    },
    tradingAiModules: sanitizeTradingAiModules(
      obj.tradingAiModules,
      base.tradingAiModules ?? DEFAULT_TRADING_AI_MODULES
    ),
    sourceType:
      obj.sourceType === 'ALPHA_SCANNER' || obj.sourceType === 'STRATEGY_STUDIO'
        ? obj.sourceType
        : base.sourceType ?? 'STRATEGY_STUDIO',
    defaultMinScore: Math.round(
      clampNum(obj.defaultMinScore, 20, 95, base.defaultMinScore ?? 55)
    ),
    alphaConfig:
      obj.alphaConfig && typeof obj.alphaConfig === 'object'
        ? (obj.alphaConfig as import('./alphaScanner/types').AlphaScannerConfig)
        : base.alphaConfig,
  };
}

function sanitizeTradingAiModules(
  raw: unknown,
  base: TradingAiModuleConfig = DEFAULT_TRADING_AI_MODULES
): TradingAiModuleConfig {
  const obj = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const r = (obj.rsiDivergence && typeof obj.rsiDivergence === 'object' ? obj.rsiDivergence : {}) as Record<string, unknown>;
  const s = (obj.rsiSafetyNet && typeof obj.rsiSafetyNet === 'object' ? obj.rsiSafetyNet : {}) as Record<string, unknown>;
  const o = (obj.optionsStrike && typeof obj.optionsStrike === 'object' ? obj.optionsStrike : {}) as Record<string, unknown>;

  return {
    rsiDivergence: {
      period: Math.round(clampNum(r.period, 2, 28, base.rsiDivergence.period)),
      lookback: Math.round(clampNum(r.lookback, 2, 12, base.rsiDivergence.lookback)),
      minLength: Math.round(clampNum(r.minLength, 2, 20, base.rsiDivergence.minLength)),
      source: 'close',
      type: 'REGULAR',
      uRef: Math.round(clampNum(r.uRef, 50, 85, base.rsiDivergence.uRef)),
      lRef: Math.round(clampNum(r.lRef, 15, 50, base.rsiDivergence.lRef)),
      channelFill:
        typeof r.channelFill === 'boolean' ? r.channelFill : base.rsiDivergence.channelFill,
    },
    rsiSafetyNet: {
      enabled: typeof s.enabled === 'boolean' ? s.enabled : base.rsiSafetyNet.enabled,
      dailyExitEnabled:
        typeof s.dailyExitEnabled === 'boolean'
          ? s.dailyExitEnabled
          : base.rsiSafetyNet.dailyExitEnabled,
      weeklyExitEnabled:
        typeof s.weeklyExitEnabled === 'boolean'
          ? s.weeklyExitEnabled
          : base.rsiSafetyNet.weeklyExitEnabled,
      exitLogic: 'DAILY_OR_WEEKLY',
      autoExecuteOrders: false,
    },
    optionsStrike: {
      enabled: typeof o.enabled === 'boolean' ? o.enabled : base.optionsStrike.enabled,
      strikeOffsetPct: round2(clampNum(o.strikeOffsetPct, 10, 90, base.optionsStrike.strikeOffsetPct)),
      validateLiquidity:
        typeof o.validateLiquidity === 'boolean'
          ? o.validateLiquidity
          : base.optionsStrike.validateLiquidity,
      minVolume: Math.round(clampNum(o.minVolume, 100, 100_000, base.optionsStrike.minVolume)),
      minOpenInterest: Math.round(
        clampNum(o.minOpenInterest, 500, 500_000, base.optionsStrike.minOpenInterest)
      ),
      maxBidAskSpreadPct: round2(
        clampNum(o.maxBidAskSpreadPct, 0.5, 10, base.optionsStrike.maxBidAskSpreadPct)
      ),
    },
  };
}

export function resolveCustomSlTarget(params: {
  direction: 'LONG' | 'SHORT';
  entryPrice: number;
  atr: number;
  candles: TradeSignal['candles'];
  hourlyCandles?: TradeSignal['candles'];
  yearlyPivots: TradeSignal['royston']['yearlyPivots'];
  dailyRaidPrice?: number | null;
  strategy: CustomStrategyRuleSet;
}): {
  stopLoss: number;
  stopLossSource: string;
  target1: number;
  target1Source: string;
  target2: number;
  target2Source: string;
  riskReward: number;
} {
  const { direction, entryPrice, atr, candles, hourlyCandles, yearlyPivots, dailyRaidPrice, strategy } =
    params;
  const isLong = direction === 'LONG';
  const cfg = strategy.slTarget;
  const recentWindow = candles.slice(-14);
  const swingLow = Math.min(...recentWindow.map((c) => c.low));
  const swingHigh = Math.max(...recentWindow.map((c) => c.high));

  let stopLoss = entryPrice;
  let stopLossSource = '';

  if (cfg.slMethod === 'FIXED_PCT') {
    const dist = entryPrice * (cfg.fixedSlPct / 100);
    stopLoss = round2(isLong ? entryPrice - dist : entryPrice + dist);
    stopLossSource = `Custom Fixed ${cfg.fixedSlPct}% SL`;
  } else if (cfg.slMethod === 'ATR_MULTIPLE') {
    const dist = Math.max(entryPrice * 0.008, atr * cfg.atrStopMult);
    stopLoss = round2(isLong ? entryPrice - dist : entryPrice + dist);
    stopLossSource = `Custom ${cfg.atrStopMult}x ATR Stop`;
  } else if (cfg.slMethod === 'SWING_LOW_HIGH') {
    const raw = isLong ? swingLow - atr * 0.25 : swingHigh + atr * 0.25;
    const minDist = entryPrice * 0.01;
    stopLoss = round2(
      isLong ? Math.min(raw, entryPrice - minDist) : Math.max(raw, entryPrice + minDist)
    );
    stopLossSource = isLong ? 'Custom 14D Swing Low SL' : 'Custom 14D Swing High SL';
  } else {
    const structural = resolveStructuralLevels({
      direction,
      entryPrice,
      atr,
      dailyCandles: candles,
      hourlyCandles,
      yearlyPivots,
      dailyRaidPrice,
      atrStopMult: cfg.atrStopMult,
      rewardRiskTarget: cfg.rewardRiskRatio,
    });
    stopLoss = structural.stopLoss;
    stopLossSource = `${structural.stopLossSource} (${cfg.atrStopMult}x ATR)`;
  }

  const riskDist = Math.max(entryPrice * 0.006, Math.abs(entryPrice - stopLoss));
  let target1 = entryPrice;
  let target1Source = '';
  let target2 = entryPrice;
  let target2Source = '';

  if (cfg.targetMethod === 'FIXED_PCT') {
    const dist = entryPrice * (cfg.fixedTargetPct / 100);
    target1 = round2(isLong ? entryPrice + dist * 0.65 : entryPrice - dist * 0.65);
    target2 = round2(isLong ? entryPrice + dist : entryPrice - dist);
    target1Source = `Custom ${(cfg.fixedTargetPct * 0.65).toFixed(1)}% T1`;
    target2Source = `Custom ${cfg.fixedTargetPct}% T2`;
  } else if (cfg.targetMethod === 'RR_MULTIPLE') {
    const rr1 = Math.max(1.0, round2(cfg.rewardRiskRatio * 0.65));
    target1 = round2(isLong ? entryPrice + riskDist * rr1 : entryPrice - riskDist * rr1);
    target2 = round2(
      isLong ? entryPrice + riskDist * cfg.rewardRiskRatio : entryPrice - riskDist * cfg.rewardRiskRatio
    );
    target1Source = `Custom ${rr1}R Partial Target`;
    target2Source = `Custom ${cfg.rewardRiskRatio}R Target`;
  } else {
    const structural = resolveStructuralLevels({
      direction,
      entryPrice,
      atr,
      dailyCandles: candles,
      hourlyCandles,
      yearlyPivots,
      dailyRaidPrice,
      atrStopMult: cfg.atrStopMult,
      rewardRiskTarget: cfg.rewardRiskRatio,
    });
    target1 = structural.target1;
    target1Source = structural.target1Source;
    target2 = structural.target2;
    target2Source = structural.target2Source;
  }

  const riskReward = round2(Math.abs(target2 - entryPrice) / Math.max(0.01, riskDist));

  return {
    stopLoss,
    stopLossSource,
    target1,
    target1Source,
    target2,
    target2Source,
    riskReward,
  };
}

/**
 * Evaluates a pre-analyzed NSE TradeSignal against a saved CustomStrategyRuleSet.
 * Recomputes BUY/SELL/WATCH verdict, reasons, confidence, rankScore, and custom SL/Target.
 */
export function evaluateSignalWithStrategy(
  base: TradeSignal,
  strategy: CustomStrategyRuleSet,
  sectorMetric?: SectorRotationMetric,
  hourlyCandles?: TradeSignal['candles']
): TradeSignal {
  const quadrant = sectorMetric?.quadrant ?? base.sectorQuadrant;
  const ltp = base.ltp;

  const evalDirection = (dir: 'BUY' | 'SELL') => {
    const isBuy = dir === 'BUY';
    if (isBuy && !strategy.buySell.allowBuy) {
      return { eligible: false, score: 0, triggers: 0, reasons: ['Buy disabled in strategy'] };
    }
    if (!isBuy && !strategy.buySell.allowSell) {
      return { eligible: false, score: 0, triggers: 0, reasons: ['Sell disabled in strategy'] };
    }

    let score = 0;
    let triggers = 0;
    const reasons: string[] = [];

    // 1. Sector Rotation Condition
    const allowedQuads = isBuy
      ? strategy.sectorRotation.buyAllowedQuadrants
      : strategy.sectorRotation.sellAllowedQuadrants;
    const sectorOk = allowedQuads.includes(quadrant);
    if (strategy.sectorRotation.enforceStrictFilter && !sectorOk) {
      return {
        eligible: false,
        score: 0,
        triggers: 0,
        reasons: [`Sector ${base.sector} (${quadrant}) excluded by strategy`],
      };
    }
    if (sectorOk) {
      score += 14;
      reasons.push(`Sector Rotation matched: ${base.sector} (${quadrant})`);
    }

    // 2. Price / EMA structural filters
    if (isBuy && strategy.buySell.requirePriceAboveEma20ForBuy && ltp < base.ema20) {
      return { eligible: false, score: 0, triggers: 0, reasons: ['LTP below EMA20'] };
    }
    if (!isBuy && strategy.buySell.requirePriceBelowEma20ForSell && ltp > base.ema20) {
      return { eligible: false, score: 0, triggers: 0, reasons: ['LTP above EMA20'] };
    }
    if (isBuy && strategy.buySell.requireUptrendEma100ForBuy && ltp < base.ema50) {
      return { eligible: false, score: 0, triggers: 0, reasons: ['Below uptrend EMA structure'] };
    }

    // 3. Volume Dot Condition
    const dot = isBuy ? base.royston.latestGreenDot : base.royston.latestRedDot;
    const dotMatched =
      dot !== null &&
      dot.barsAgo <= strategy.volumeDot.maxBarsAgo &&
      GRADE_RANK[dot.accuracyGrade] >= GRADE_RANK[strategy.volumeDot.minGrade] &&
      dot.volRatio20 >= strategy.volumeDot.minVolumeRatio;

    if (strategy.volumeDot.mode === 'REQUIRED' && !dotMatched) {
      return { eligible: false, score: 0, triggers: 0, reasons: ['Required 1D Volume Dot missing'] };
    }
    if (strategy.volumeDot.mode !== 'IGNORE' && dotMatched && dot) {
      triggers++;
      score += dot.barsAgo === 0 ? 30 : 24;
      reasons.push(
        `${isBuy ? 'Green' : 'Red'} Dot ${dot.barsAgo === 0 ? 'TODAY' : `${dot.barsAgo}D ago`} (Grade ${dot.accuracyGrade}, ${dot.volRatio20.toFixed(1)}x Vol)`
      );
    }

    // 4. RSI & RSI Divergence Condition
    const rsiMin = isBuy ? strategy.rsiDivergence.buyRsiMin : strategy.rsiDivergence.sellRsiMin;
    const rsiMax = isBuy ? strategy.rsiDivergence.buyRsiMax : strategy.rsiDivergence.sellRsiMax;
    const rsiInRange = base.rsi14 >= rsiMin && base.rsi14 <= rsiMax;
    const wantsDiv = isBuy ? 'POSITIVE' : 'NEGATIVE';
    const oppositeDiv = isBuy ? 'NEGATIVE' : 'POSITIVE';
    const hasAlignedDiv = base.dailyDivBias === wantsDiv;
    const hasOppositeDiv = base.dailyDivBias === oppositeDiv;

    if (strategy.rsiDivergence.mode === 'DIRECTIONAL_VETO' && hasOppositeDiv) {
      return {
        eligible: false,
        score: 0,
        triggers: 0,
        reasons: [`Vetoed by opposite 1D ${oppositeDiv} RSI Divergence`],
      };
    }
    if (strategy.rsiDivergence.mode === 'REQUIRED' && !hasAlignedDiv) {
      return {
        eligible: false,
        score: 0,
        triggers: 0,
        reasons: [`Required 1D ${wantsDiv} RSI Divergence missing`],
      };
    }
    if (strategy.rsiDivergence.mode !== 'IGNORE' && hasAlignedDiv) {
      triggers++;
      score += 26;
      reasons.push(`1D ${wantsDiv} RSI Divergence confirmed (RSI ${base.rsi14})`);
    } else if (rsiInRange) {
      score += 10;
      if (strategy.rsiDivergence.useRsi2Pullback && isBuy && base.rsi14 <= 46) {
        triggers++;
        score += 12;
        reasons.push(`RSI pullback zone matched (RSI ${base.rsi14} in ${rsiMin}–${rsiMax})`);
      } else {
        reasons.push(`RSI(14) at ${base.rsi14} inside ${rsiMin}–${rsiMax}`);
      }
    }

    // 5. Order Block Condition
    const maxDistFrac = strategy.orderBlock.maxDistancePct / 100;
    const matchingRoystonOb = base.royston.activeOrderBlocks.find((b) => {
      if (b.isBullish !== isBuy) return false;
      if (strategy.orderBlock.requireUnmitigated && b.mitigated) return false;
      const refPrice = isBuy ? b.low : b.high;
      return Math.abs(ltp - refPrice) / Math.max(1, ltp) <= maxDistFrac;
    });
    const matchingDispOb = base.orderBlocks.find((b) => {
      if ((b.type === 'BULLISH') !== isBuy) return false;
      if (strategy.orderBlock.requireUnmitigated && b.mitigated) return false;
      return Math.abs(ltp - b.midpoint) / Math.max(1, ltp) <= maxDistFrac;
    });
    const obMatched = Boolean(matchingRoystonOb || matchingDispOb);

    if (strategy.orderBlock.mode === 'REQUIRED' && !obMatched) {
      return {
        eligible: false,
        score: 0,
        triggers: 0,
        reasons: [`Required ${isBuy ? 'Bullish' : 'Bearish'} Order Block within ${strategy.orderBlock.maxDistancePct}% missing`],
      };
    }
    if (strategy.orderBlock.mode !== 'IGNORE' && obMatched) {
      triggers++;
      score += 22;
      reasons.push(
        matchingRoystonOb
          ? `Active ${isBuy ? 'Bullish' : 'Bearish'} Royston OB ₹${matchingRoystonOb.low}–₹${matchingRoystonOb.high}`
          : `Active ${isBuy ? 'Bullish' : 'Bearish'} Order Block ₹${matchingDispOb!.bottom}–₹${matchingDispOb!.top}`
      );
    }

    // 6. EMA Reversal / Breakout Interaction Condition
    if (strategy.buySell.emaInteractionMode !== 'OFF') {
      const emaT = base.emaSignal.type;
      const revMatch = isBuy ? emaT === 'BULLISH_REVERSAL' : emaT === 'BEARISH_REVERSAL';
      const brkMatch = isBuy ? emaT === 'BULLISH_BREAKOUT' : emaT === 'BEARISH_BREAKOUT';
      const emaOk =
        strategy.buySell.emaInteractionMode === 'REVERSAL_ONLY'
          ? revMatch
          : strategy.buySell.emaInteractionMode === 'BREAKOUT_ONLY'
            ? brkMatch
            : revMatch || brkMatch;

      if (emaOk) {
        triggers++;
        score += 18;
        reasons.push(`EMA Trigger: ${base.emaSignal.label}`);
      }
    }

    const eligible = triggers >= strategy.buySell.minConditionsToTrigger;
    return { eligible, score: Math.min(98, score), triggers, reasons };
  };

  const buyEval = evalDirection('BUY');
  const sellEval = evalDirection('SELL');

  let action: SignalAction = 'WATCH';
  let confidence = 35;
  let reasons: string[] = [];

  if (buyEval.eligible && (!sellEval.eligible || buyEval.score >= sellEval.score)) {
    action = 'BUY';
    confidence = Math.max(58, buyEval.score);
    reasons = buyEval.reasons;
  } else if (sellEval.eligible) {
    action = 'SELL';
    confidence = Math.max(58, sellEval.score);
    reasons = sellEval.reasons;
  } else {
    action = 'WATCH';
    confidence = Math.min(54, Math.max(25, Math.max(buyEval.score, sellEval.score)));
    const fallbackNote = `Strategy "${strategy.name}": awaiting ${strategy.buySell.minConditionsToTrigger}+ matched conditions`;
    reasons = [fallbackNote, ...(buyEval.score >= sellEval.score ? buyEval.reasons : sellEval.reasons)].slice(0, 4);
  }

  const direction: 'LONG' | 'SHORT' = action === 'SELL' ? 'SHORT' : 'LONG';
  const modules = strategy.tradingAiModules ?? DEFAULT_TRADING_AI_MODULES;

  // Trading AI 1.0 Module 2: Inverse RSI(6) Divergence Safety Net overrides entry score if opposite Daily/Weekly confirmed divergence exists
  const safetyStatus = evaluateInverseRsiSafetyNet({
    positionSide: direction === 'LONG' ? 'CE' : 'PE',
    dailyBars: base.candles,
    config: modules,
  });

  if (modules.rsiSafetyNet.enabled && safetyStatus.shouldExit && action !== 'WATCH') {
    action = 'WATCH';
    confidence = Math.min(48, confidence);
    const primaryAlert = safetyStatus.alerts[0];
    reasons = [
      `Safety Net Override (${primaryAlert.timeframe} ${primaryAlert.severity}): ${primaryAlert.message}`,
      ...reasons,
    ].slice(0, 4);
  }

  const dailyRaidPrice =
    direction === 'LONG'
      ? base.royston.latestGreenDot && base.royston.latestGreenDot.barsAgo <= strategy.volumeDot.maxBarsAgo
        ? base.royston.latestGreenDot.price
        : null
      : base.royston.latestRedDot && base.royston.latestRedDot.barsAgo <= strategy.volumeDot.maxBarsAgo
        ? base.royston.latestRedDot.price
        : null;

  const levels = resolveCustomSlTarget({
    direction,
    entryPrice: ltp,
    atr: base.atr14,
    candles: base.candles,
    hourlyCandles,
    yearlyPivots: base.royston.yearlyPivots,
    dailyRaidPrice,
    strategy,
  });

  // Trading AI 1.0 Modules 3 & 4: Options Strike Selection (50% Expected Move Offset) + Contract Validation
  let optionIdea = base.optionIdea;
  if (modules.optionsStrike.enabled) {
    const meta = getInstrumentMeta(base.symbol);
    const strikeStep = meta?.strikeStep ?? 50;
    const optionType: 'CE' | 'PE' = direction === 'LONG' ? 'CE' : 'PE';
    const avgVol =
      base.candles.length > 0
        ? base.candles.slice(-20).reduce((s, c) => s + c.volume, 0) /
          Math.min(20, base.candles.length)
        : 2_000_000;

    const validation = selectAndValidateOptionContract({
      symbol: base.symbol,
      currentPrice: ltp,
      targetPrice: levels.target2,
      optionType,
      strikeStep,
      atr: base.atr14,
      lotSize: base.lotSize,
      avgDailyStockVolume: avgVol,
      config: modules.optionsStrike,
    });

    const capitalPerLot = round2(validation.estimatedPremium * base.lotSize);
    const breakeven =
      optionType === 'CE'
        ? round2(validation.selectedStrike + validation.estimatedPremium)
        : round2(validation.selectedStrike - validation.estimatedPremium);

    optionIdea = {
      instrument: base.symbol,
      contractLabel: `${base.symbol} ${validation.selectedStrike} ${optionType} (${validation.expiryDate})`,
      optionType,
      strike: validation.selectedStrike,
      estimatedPremium: validation.estimatedPremium,
      delta: validation.delta,
      lotSize: base.lotSize,
      capitalPerLot,
      breakeven,
      maxLossPerLot: round2(capitalPerLot * 0.35),
      strikeOffsetPct: validation.strikeOffsetPct,
      validation,
      rationale: validation.usedFallback && validation.fallbackReason
        ? validation.fallbackReason
        : `Trading AI 1.0 ${validation.strikeOffsetPct}% Offset: Move ₹${validation.expectedMove} × ${validation.strikeOffsetPct}% = ₹${validation.strikeOffset} → ${validation.selectedStrike} ${optionType} (Liquid: Vol ${validation.tradingVolume.toLocaleString('en-IN')}, OI ${validation.openInterest.toLocaleString('en-IN')}, Spread ${validation.bidAskSpreadPct}%, IV ${validation.impliedVolatilityPct}%, Δ ${validation.delta}, Θ ₹${validation.theta}/d).`,
    };
  }

  const rankScore =
    action === 'WATCH'
      ? Math.min(52, Math.round(confidence * 0.78))
      : Math.min(100, Math.round(confidence));

  const safetyRuleTag = modules.rsiSafetyNet.enabled
    ? `Inverse RSI(${modules.rsiDivergence.period}) Safety Net (${[
        modules.rsiSafetyNet.dailyExitEnabled ? '1D' : null,
        modules.rsiSafetyNet.weeklyExitEnabled ? '1W' : null,
      ]
        .filter(Boolean)
        .join(' OR ')} Exit, Rec Only) · `
    : '';

  const reverseExitRule = strategy.buySell.exitOnReverseTrigger
    ? `Strategy "${strategy.name}": ${safetyRuleTag}${strategy.slTarget.partialBookAtT1 ? '50% T1 + BE Lock · ' : ''}Exit immediately if reverse trigger fires or after ${strategy.slTarget.maxHoldingBars} bars.`
    : `Strategy "${strategy.name}": ${safetyRuleTag}${levels.stopLossSource} SL / ${levels.target2Source} target (${strategy.slTarget.maxHoldingBars}-bar max hold).`;

  return {
    ...base,
    action,
    confidence,
    rankScore,
    stopLoss: levels.stopLoss,
    stopLossSource: levels.stopLossSource,
    target1: levels.target1,
    target1Source: levels.target1Source,
    target2: levels.target2,
    target2Source: levels.target2Source,
    riskReward: levels.riskReward,
    optionIdea,
    reasons,
    reverseExitRule,
    rankBreakdown: {
      ...base.rankBreakdown,
      totalScore: rankScore,
    },
  };
}

/**
 * Searches all NSE F&O stocks AND dynamically generated CE/PE option strikes
 * matching a query string (symbol, company name, sector, strike number, or CE/PE).
 */
export function searchStocksAndOptions(
  query: string,
  signals: TradeSignal[],
  livePrices: Record<string, { price: number; changePct: number }> = {},
  limit = 14
): MarketSearchResult[] {
  const q = query.trim().toLowerCase();
  const signalMap = new Map(signals.map((s) => [s.symbol, s]));
  const tokens = q.split(/\s+/).filter(Boolean);

  const wantsCe = tokens.some((t) => t === 'ce' || t === 'call' || t === 'calls');
  const wantsPe = tokens.some((t) => t === 'pe' || t === 'put' || t === 'puts');
  const numericToken = tokens.find((t) => /^\d{3,6}$/.test(t));
  const targetStrikeNum = numericToken ? Number(numericToken) : null;
  const textTokens = tokens.filter(
    (t) => t !== 'ce' && t !== 'pe' && t !== 'call' && t !== 'calls' && t !== 'put' && t !== 'puts' && !/^\d{3,6}$/.test(t)
  );

  const stockMatches: MarketSearchResult[] = [];
  const optionMatches: MarketSearchResult[] = [];

  const getMetaList = (): InstrumentMeta[] => getAllActiveInstrumentMetas();

  for (const meta of getMetaList()) {
    const sig = signalMap.get(meta.symbol);
    const live = livePrices[meta.symbol];
    const price = live?.price ?? sig?.ltp ?? meta.basePrice;
    const changePct = live?.changePct ?? sig?.changePct ?? 0;

    const hay = `${meta.symbol} ${meta.name} ${meta.sector}`.toLowerCase();
    const matchesText = textTokens.length === 0 || textTokens.every((t) => hay.includes(t));

    // Stock matches (skip if user specifically typed only a strike number like "25700")
    if (matchesText && !wantsCe && !wantsPe && targetStrikeNum === null) {
      stockMatches.push({
        id: `STK-${meta.symbol}`,
        kind: 'STOCK',
        symbol: meta.symbol,
        title: meta.symbol,
        subtitle: `${meta.name} · ${meta.sector} · Lot ${meta.lotSize}`,
        price,
        changePct,
        action: sig?.action,
        rank: sig?.rank,
      });
    }

    // Option strike matches
    if (matchesText) {
      const atmStrike = Math.round(price / meta.strikeStep) * meta.strikeStep;
      const candidateStrikes = new Set<number>([
        Math.max(meta.strikeStep, atmStrike - meta.strikeStep),
        Math.max(meta.strikeStep, atmStrike),
        Math.max(meta.strikeStep, atmStrike + meta.strikeStep),
      ]);
      if (sig?.optionIdea.strike) candidateStrikes.add(sig.optionIdea.strike);

      for (const strike of Array.from(candidateStrikes).sort((a, b) => a - b)) {
        if (targetStrikeNum !== null && !String(strike).includes(String(targetStrikeNum))) {
          continue;
        }
        const types: Array<'CE' | 'PE'> =
          wantsCe && !wantsPe ? ['CE'] : wantsPe && !wantsCe ? ['PE'] : ['CE', 'PE'];

        for (const optType of types) {
          const intrinsic =
            optType === 'CE' ? Math.max(0, price - strike) : Math.max(0, strike - price);
          const timeVal = Math.max(price * 0.012, (sig?.atr14 ?? price * 0.015) * 0.95);
          const estPrem = round2(intrinsic + timeVal);
          const expiryTag = meta.symbol === 'NIFTY' ? 'Weekly Thu' : 'Monthly Exp';
          optionMatches.push({
            id: `OPT-${meta.symbol}-${strike}-${optType}`,
            kind: 'OPTION',
            symbol: meta.symbol,
            title: `${meta.symbol} ${strike} ${optType}`,
            subtitle: `${expiryTag} · Lot ${meta.lotSize} · Est Prem ₹${estPrem}`,
            price,
            changePct,
            action: sig?.action,
            optionType: optType,
            strike,
            estimatedPremium: estPrem,
          });
        }
      }
    }
  }

  // Sort stocks by exact symbol prefix match, then rank
  stockMatches.sort((a, b) => {
    const aStarts = q && a.symbol.toLowerCase().startsWith(q) ? 0 : 1;
    const bStarts = q && b.symbol.toLowerCase().startsWith(q) ? 0 : 1;
    if (aStarts !== bStarts) return aStarts - bStarts;
    return (a.rank ?? 999) - (b.rank ?? 999);
  });

  if (!q) {
    // Empty query: show top ranked stocks + NIFTY/BANKNIFTY ATM options
    const topStocks = stockMatches.slice(0, 6);
    const indexOpts = optionMatches
      .filter((o) => o.symbol === 'NIFTY' || o.symbol === 'BANKNIFTY')
      .slice(0, 4);
    return [...topStocks, ...indexOpts];
  }

  if (wantsCe || wantsPe || targetStrikeNum !== null) {
    return optionMatches.slice(0, limit);
  }

  return [...stockMatches.slice(0, Math.ceil(limit * 0.6)), ...optionMatches.slice(0, Math.floor(limit * 0.4))].slice(
    0,
    limit
  );
}
