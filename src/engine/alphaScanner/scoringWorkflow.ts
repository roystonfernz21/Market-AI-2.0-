import { CustomStrategyRuleSet } from '../customStrategy';
import { calculateATR, round2 } from '../indicators';
import { ALLOWED_SYMBOLS, getAllActiveInstrumentMetas } from '../nseUniverse';
import {
  DEFAULT_TRADING_AI_MODULES,
  aggregateDailyToWeekly,
  evaluateInverseRsiSafetyNet,
  selectAndValidateOptionContract,
} from '../tradingAiModules';
import { RotationQuadrant, TradeSignal } from '../types';
import { evaluateNiftyMarketDirection } from './marketDirection';
import { evaluateOrderBlocksAndVolume } from './orderBlockVolumeEngine';
import { evaluateSectorRotationEngine, evaluateStockRotationForSector } from './rotationEngine';
import { evaluateMultiTfRsiDivergence, evaluateStructuralTradePlan } from './rsiAndLevelsEngine';
import {
  AlphaOptionRecommendation,
  AlphaScanOutput,
  AlphaScannerConfig,
  AlphaScannerUniverseInput,
  AlphaStockScanResult,
  AlphaVerdict,
  ConditionEvaluationTrace,
  ConditionId,
  ConditionRuleConfig,
  DEFAULT_ALPHA_SCANNER_CONFIG,
  SetupTier,
} from './types';

export const ALPHA_SCANNER_STRATEGY_ID = '__NSE_ALPHA_SCANNER_18STEP__';

/**
 * Sorts all 9 conditions dynamically according to the user's configured Priority (1..9).
 */
export function sortConditionsByPriority(
  conditions: ConditionRuleConfig[]
): ConditionRuleConfig[] {
  return [...conditions].sort((a, b) => a.priority - b.priority);
}

/**
 * Computes normalized scoring weights summing to exactly 100.0 across enabled scoring modules.
 * Disabled modules and zero-weight mandatory gates receive 0 weight; remaining enabled weights
 * scale proportionally so the score model always stays calibrated on a 0..100 scale.
 */
export function computeNormalizedWeights(
  conditions: ConditionRuleConfig[]
): Record<ConditionId, number> {
  const result: Record<ConditionId, number> = {
    NIFTY_MARKET_DIRECTION: 0,
    SECTOR_ROTATION: 0,
    STOCK_ROTATION: 0,
    WEEKLY_ORDER_BLOCK: 0,
    DAILY_ORDER_BLOCK: 0,
    VOLUME_CONFIRMATION: 0,
    RSI_DIVERGENCE: 0,
    TARGET_SL_VALIDATION: 0,
    OPTIONS_CONTRACT_SELECTION: 0,
  };

  const enabledScorers = conditions.filter(
    (c) => c.enabled && !c.isMandatoryGate && c.weight > 0
  );
  const totalRaw = enabledScorers.reduce((sum, c) => sum + c.weight, 0);
  if (totalRaw <= 0) return result;

  let runningSum = 0;
  enabledScorers.forEach((cond, idx) => {
    if (idx === enabledScorers.length - 1) {
      result[cond.id] = round2(Math.max(0, 100 - runningSum));
    } else {
      const normalized = round2((cond.weight / totalRaw) * 100);
      result[cond.id] = normalized;
      runningSum = round2(runningSum + normalized);
    }
  });

  return result;
}

export function classifySetupTier(score: number): SetupTier {
  if (score >= 85) return 'STRONG SETUP';
  if (score >= 70) return 'GOOD SETUP';
  if (score >= 55) return 'WATCHLIST';
  return 'REJECT';
}

/**
 * Executes the complete 18-Step NSE Alpha Scanner workflow dynamically honoring
 * user-defined Condition Priorities (1..9), normalized weights, mandatory gates,
 * zero fabricated data, and recommendations-only guardrails.
 */
export function runAlphaScannerPipeline(
  input: AlphaScannerUniverseInput,
  config: AlphaScannerConfig = DEFAULT_ALPHA_SCANNER_CONFIG
): AlphaScanOutput {
  const orderedConditions = sortConditionsByPriority(config.conditions);
  const executionOrder = orderedConditions.map((c) => c.id);
  const normalizedWeights = computeNormalizedWeights(config.conditions);

  const niftyBars = input.instruments['NIFTY'] ?? [];
  const niftyWeeklyBars = aggregateDailyToWeekly(niftyBars);

  // Module 1 — NIFTY Market Direction
  const marketDirection = evaluateNiftyMarketDirection(
    niftyBars,
    config.marketDirection,
    niftyWeeklyBars
  );

  const marketRule = config.conditions.find((c) => c.id === 'NIFTY_MARKET_DIRECTION');
  const marketFilterEnabled = marketRule?.enabled ?? true;

  let eligibleSide: 'CE' | 'PE' | 'NONE' = 'NONE';
  if (!marketFilterEnabled) {
    // If user explicitly disables NIFTY direction filter, infer broad bias from Daily close vs EMA20
    eligibleSide = marketDirection.daily.trend === 'BEARISH' ? 'PE' : 'CE';
  } else if (
    marketDirection.eligibleOptionSide === 'CE_ONLY' ||
    marketDirection.eligibleOptionSide === 'CE_REDUCED'
  ) {
    eligibleSide = 'CE';
  } else if (
    marketDirection.eligibleOptionSide === 'PE_ONLY' ||
    marketDirection.eligibleOptionSide === 'PE_REDUCED'
  ) {
    eligibleSide = 'PE';
  }

  // Module 2 — Sector Rotation Engine
  const sectorRankings = evaluateSectorRotationEngine(
    input.sectorBenchmarks,
    niftyBars,
    config.sectorRotation,
    eligibleSide
  );
  const sectorMap = new Map(sectorRankings.map((s) => [s.sector, s]));
  const qualifyingSectors = sectorRankings.filter((s) => s.qualifies).map((s) => s.sector);

  const scannedStocks: AlphaStockScanResult[] = [];
  const stockMetas = getAllActiveInstrumentMetas(input.extraMetas).filter(
    (m) => m.sector !== 'Index'
  );

  for (const meta of stockMetas) {
    const dailyBars = input.instruments[meta.symbol];
    if (!dailyBars || dailyBars.length < 30) continue;

    const weeklyBars = aggregateDailyToWeekly(dailyBars);
    const hourlyBars = input.hourlyInstruments?.[meta.symbol];
    const lastBar = dailyBars[dailyBars.length - 1];
    const prevBar = dailyBars[dailyBars.length - 2];
    const ltp = round2(lastBar.close);
    const changePct =
      prevBar && prevBar.close > 0
        ? round2(((ltp - prevBar.close) / prevBar.close) * 100)
        : 0;

    const sectorRes = sectorMap.get(meta.sector) ?? {
      sector: meta.sector,
      benchmarkSymbol: '^NSEI',
      dataAvailable: false,
      rsRatio: 100,
      rsMomentum: 100,
      prevRsRatio: 100,
      prevRsMomentum: 100,
      quadrant: 'LAGGING' as const,
      previousQuadrant: 'LAGGING' as const,
      quadrantEntryDate: 'DATA UNAVAILABLE',
      barsInQuadrant: 0,
      justEnteredImproving: false,
      trajectory: 'FLAT' as const,
      change1D: 0,
      change1W: 0,
      change1M: 0,
      qualifies: false,
      rank: 99,
      scoreRatio: 0,
      reason: 'Sector benchmark unavailable.',
    };

    // Module 3 — Individual Stock Rotation (using real NSE Sectoral Index Weights + dynamic NSE members)
    const stockRot = evaluateStockRotationForSector({
      symbol: meta.symbol,
      sector: meta.sector,
      stockBars: dailyBars,
      niftyBars,
      sectorBars: input.sectorBenchmarks[meta.sector],
      cfg: config.stockRotation,
      eligibleSide,
      isDynamicNseMember: !ALLOWED_SYMBOLS.has(meta.symbol),
    });

    // Modules 4 & 5 — Multi-TF Order Blocks + Royston Volume Confirmation
    const evalDirection: 'CE' | 'PE' | 'NONE' =
      eligibleSide !== 'NONE'
        ? eligibleSide
        : marketDirection.daily.trend === 'BEARISH'
          ? 'PE'
          : 'CE';

    const { orderBlocks, volumeConfirmation } = evaluateOrderBlocksAndVolume({
      dailyBars,
      weeklyBars,
      hourlyBars,
      targetDirection: evalDirection,
      obCfg: config.orderBlock,
      volCfg: config.volumeConfirmation,
    });

    // Module 6 — Multi-TF RSI(6,5,5,60/40) Divergence
    const rsiDivergence = evaluateMultiTfRsiDivergence({
      dailyBars,
      weeklyBars,
      targetDirection: evalDirection,
      cfg: config.rsiDivergence,
    });

    // Module 7 — Structural Entry, SL & Target Gate
    const tradePlan = evaluateStructuralTradePlan({
      dailyBars,
      weeklyBars,
      hourlyBars,
      direction: evalDirection,
      obResult: orderBlocks,
      cfg: config.targetSl,
    });

    // Modules 9 & 10 — Options Strike Selection (50% Expected Move) & 10-Point Contract Validation
    const atrSeries = calculateATR(dailyBars, 14);
    const atr = atrSeries[atrSeries.length - 1] ?? ltp * 0.018;
    const avgDailyVol =
      dailyBars.slice(-20).reduce((s, b) => s + b.volume, 0) / Math.min(20, dailyBars.length);

    let optionRecommendation: AlphaOptionRecommendation | null = null;
    if (config.options.enabled && tradePlan.target1 > 0) {
      const validation = selectAndValidateOptionContract({
        symbol: meta.symbol,
        currentPrice: ltp,
        targetPrice: tradePlan.target1,
        optionType: evalDirection,
        strikeStep: meta.strikeStep,
        atr,
        lotSize: meta.lotSize,
        avgDailyStockVolume: avgDailyVol,
        config: {
          enabled: config.options.enabled,
          strikeOffsetPct: config.options.strikeOffsetPct,
          validateLiquidity: config.options.validateLiquidity,
          minVolume: config.options.minVolume,
          minOpenInterest: config.options.minOpenInterest,
          maxBidAskSpreadPct: config.options.maxBidAskSpreadPct,
        },
      });

      const absDelta = Math.abs(validation.delta);
      const deltaInBounds =
        absDelta >= config.options.minDeltaAbs && absDelta <= config.options.maxDeltaAbs;
      const ivAcceptable = validation.impliedVolatilityPct <= config.options.maxIvPct;
      const contractValid =
        (!config.options.validateLiquidity || validation.isLiquid) &&
        deltaInBounds &&
        ivAcceptable;

      const rejectionParts: string[] = [];
      if (config.options.validateLiquidity && !validation.isLiquid) {
        rejectionParts.push(
          `Illiquid contract (Vol ${validation.tradingVolume}, OI ${validation.openInterest}, Spread ${validation.bidAskSpreadPct}%)`
        );
      }
      if (!deltaInBounds) {
        rejectionParts.push(
          `Delta ${validation.delta} outside [${config.options.minDeltaAbs}..${config.options.maxDeltaAbs}]`
        );
      }
      if (!ivAcceptable) {
        rejectionParts.push(`IV ${validation.impliedVolatilityPct}% > max ${config.options.maxIvPct}%`);
      }

      const estimatedPremium = validation.estimatedPremium;
      const totalLotValue = round2(estimatedPremium * meta.lotSize);
      const expectedOptGain = round2(
        Math.max(estimatedPremium * 0.25, tradePlan.rewardAmount1 * Math.max(0.25, absDelta))
      );
      const expectedOptRisk = round2(
        Math.min(
          estimatedPremium * 0.45,
          Math.max(estimatedPremium * 0.18, tradePlan.riskAmount * Math.max(0.25, absDelta))
        )
      );

      optionRecommendation = {
        valid: contractValid,
        symbol: meta.symbol,
        optionType: evalDirection,
        contractLabel: `${meta.symbol} ${validation.selectedStrike} ${evalDirection}`,
        calculatedStrike: validation.calculatedStrike,
        selectedStrike: validation.selectedStrike,
        expiryLabel: validation.expiryLabel,
        expiryDate: validation.expiryDate,
        daysToExpiry: validation.daysToExpiry,
        estimatedPremium,
        lotSize: meta.lotSize,
        totalLotValue,
        optionTargetPremium: round2(estimatedPremium + expectedOptGain),
        optionStopLossPremium: round2(Math.max(1, estimatedPremium - expectedOptRisk)),
        validation,
        rejectionReason: rejectionParts.length > 0 ? rejectionParts.join('; ') : null,
      };
    }

    // Module 11 — Inverse RSI Safety Net preview (also catches opposite divergence before entry)
    const safetyNetPreview = evaluateInverseRsiSafetyNet({
      positionSide: evalDirection,
      dailyBars,
      weeklyBars,
      config: {
        ...DEFAULT_TRADING_AI_MODULES,
        rsiDivergence: {
          period: config.rsiDivergence.period,
          lookback: config.rsiDivergence.lookback,
          minLength: config.rsiDivergence.minLength,
          source: 'close',
          type: 'REGULAR',
          uRef: config.rsiDivergence.uRef,
          lRef: config.rsiDivergence.lRef,
          channelFill: config.rsiDivergence.channelFill,
        },
        rsiSafetyNet: {
          enabled: config.safetyNet.enabled,
          dailyExitEnabled: config.safetyNet.dailyExitEnabled,
          weeklyExitEnabled: config.safetyNet.weeklyExitEnabled,
          exitLogic: 'DAILY_OR_WEEKLY',
          autoExecuteOrders: false,
        },
      },
      recencyDailyBars: config.safetyNet.recencyDailyBars,
      recencyWeeklyBars: config.safetyNet.recencyWeeklyBars,
    });

    // Evaluate all conditions STRICTLY IN USER-CONFIGURED PRIORITY ORDER (1..9)
    const executionTrace: ConditionEvaluationTrace[] = [];
    const passedConditions: string[] = [];
    const failedConditions: string[] = [];
    const missingConfirmations: string[] = [];
    const rejectionReasons: string[] = [];
    const selectionReasons: string[] = [];

    let rawScore = 0;
    let mandatoryFailed = false;

    for (const cond of orderedConditions) {
      const normWeight = normalizedWeights[cond.id] ?? 0;

      if (!cond.enabled) {
        executionTrace.push({
          conditionId: cond.id,
          label: cond.label,
          priority: cond.priority,
          enabled: false,
          mandatory: cond.mandatory,
          dataAvailable: true,
          passed: true,
          normalizedWeight: 0,
          earnedPoints: 0,
          detail: 'Disabled in strategy settings (excluded & remaining weights normalized to 100%).',
        });
        continue;
      }

      let dataAvailable = true;
      let passed = false;
      let ratio = 0;
      let detail = '';

      switch (cond.id) {
        case 'NIFTY_MARKET_DIRECTION': {
          dataAvailable = marketDirection.overallDirection !== 'DATA_UNAVAILABLE';
          passed = eligibleSide !== 'NONE';
          ratio = dataAvailable ? marketDirection.scoreRatio : 0;
          detail = marketDirection.explanation;
          break;
        }
        case 'SECTOR_ROTATION': {
          dataAvailable = sectorRes.dataAvailable;
          passed = sectorRes.dataAvailable && sectorRes.qualifies;
          ratio = dataAvailable ? sectorRes.scoreRatio : 0;
          detail = `${sectorRes.sector}: ${sectorRes.quadrant} (${sectorRes.trajectory}, entered ${sectorRes.quadrantEntryDate}) — ${sectorRes.reason}`;
          break;
        }
        case 'STOCK_ROTATION': {
          dataAvailable = stockRot.dataAvailable;
          passed = stockRot.dataAvailable && stockRot.isTopWeightedConstituent && stockRot.qualifies;
          ratio = dataAvailable ? stockRot.scoreRatio : 0;
          detail = stockRot.reason;
          break;
        }
        case 'WEEKLY_ORDER_BLOCK': {
          dataAvailable = orderBlocks.weekly.dataAvailable;
          passed = orderBlocks.weekly.dataAvailable && orderBlocks.weekly.hasAlignedOb;
          ratio = dataAvailable ? orderBlocks.weeklyScoreRatio : 0;
          detail = orderBlocks.weekly.summary;
          break;
        }
        case 'DAILY_ORDER_BLOCK': {
          dataAvailable = orderBlocks.daily.dataAvailable;
          passed = orderBlocks.daily.dataAvailable && orderBlocks.daily.hasAlignedOb;
          ratio = dataAvailable ? orderBlocks.dailyScoreRatio : 0;
          detail = orderBlocks.daily.summary;
          break;
        }
        case 'VOLUME_CONFIRMATION': {
          dataAvailable = orderBlocks.daily.dataAvailable || orderBlocks.weekly.dataAvailable;
          passed = volumeConfirmation.confirmed;
          ratio = dataAvailable ? volumeConfirmation.scoreRatio : 0;
          detail = volumeConfirmation.reason;
          break;
        }
        case 'RSI_DIVERGENCE': {
          dataAvailable = rsiDivergence.daily.dataAvailable || rsiDivergence.weekly.dataAvailable;
          passed =
            !rsiDivergence.hasOppositeWarning &&
            (rsiDivergence.weekly.hasConfirmedAligned || rsiDivergence.daily.hasConfirmedAligned);
          ratio = dataAvailable ? rsiDivergence.scoreRatio : 0;
          detail = rsiDivergence.headline;
          break;
        }
        case 'TARGET_SL_VALIDATION': {
          dataAvailable = dailyBars.length >= 15;
          passed = tradePlan.valid;
          ratio = 0; // Mandatory approval gate — never inflates score
          detail = tradePlan.valid
            ? `Approved: Entry ₹${tradePlan.entryPrice} · SL ₹${tradePlan.stopLoss} (${tradePlan.stopLossSource}) · T1 ₹${tradePlan.target1} (${tradePlan.riskReward1}:1 R:R)`
            : tradePlan.rejectionReasons.join(' | ');
          break;
        }
        case 'OPTIONS_CONTRACT_SELECTION': {
          dataAvailable = optionRecommendation !== null;
          passed = optionRecommendation !== null && optionRecommendation.valid;
          ratio = 0; // Mandatory execution-readiness gate
          detail = optionRecommendation
            ? optionRecommendation.valid
              ? `${optionRecommendation.contractLabel} (${optionRecommendation.expiryDate}) · Prem ₹${optionRecommendation.estimatedPremium} · Lot ₹${optionRecommendation.totalLotValue.toLocaleString('en-IN')}`
              : optionRecommendation.rejectionReason ?? 'Option validation failed.'
            : 'No option contract generated (missing structural target or direction).';
          break;
        }
      }

      // Never award points for missing/unavailable data
      const earnedPoints = dataAvailable && !cond.isMandatoryGate ? round2(normWeight * ratio) : 0;
      rawScore = round2(rawScore + earnedPoints);

      executionTrace.push({
        conditionId: cond.id,
        label: cond.label,
        priority: cond.priority,
        enabled: true,
        mandatory: cond.mandatory,
        dataAvailable,
        passed,
        normalizedWeight: normWeight,
        earnedPoints,
        detail,
      });

      if (passed) {
        passedConditions.push(cond.label);
        if (cond.id !== 'NIFTY_MARKET_DIRECTION') {
          selectionReasons.push(`${cond.label}: ${detail}`);
        }
      } else {
        if (cond.mandatory || cond.isMandatoryGate) {
          mandatoryFailed = true;
          failedConditions.push(cond.label);
          rejectionReasons.push(`${cond.label}: ${detail}`);
        } else {
          missingConfirmations.push(`${cond.label}: ${detail}`);
        }
      }
    }

    // Apply market conflict reduced-confidence multiplier if applicable
    const mult = marketFilterEnabled ? marketDirection.confidenceMultiplier : 1.0;
    const finalScore = Math.max(0, Math.min(100, Math.round(rawScore * (mult > 0 ? mult : 1))));

    // Inverse RSI Safety Net overrides entry score if an immediate opposite divergence is active
    const blockedBySafetyNet = Boolean(safetyNetPreview?.enabled && safetyNetPreview.shouldExit);
    if (blockedBySafetyNet && safetyNetPreview) {
      mandatoryFailed = true;
      failedConditions.push('Inverse RSI(6) Safety Net');
      rejectionReasons.push(safetyNetPreview.headline);
    }

    const tier: SetupTier = mandatoryFailed ? 'REJECT' : classifySetupTier(finalScore);

    let verdict: AlphaVerdict = 'NO TRADE';
    if (!mandatoryFailed && eligibleSide !== 'NONE') {
      if (finalScore >= 70) {
        verdict = eligibleSide === 'CE' ? 'BUY CE' : 'BUY PE';
      } else if (finalScore >= 55) {
        verdict = 'WATCHLIST';
      } else {
        verdict = 'NO TRADE';
        rejectionReasons.push(`Composite score ${finalScore}/100 is below 55 Watchlist minimum.`);
      }
    } else if (
      eligibleSide !== 'NONE' &&
      !blockedBySafetyNet &&
      finalScore >= 55 &&
      !tradePlan.valid &&
      stockRot.isTopWeightedConstituent &&
      sectorRes.qualifies
    ) {
      // High-scoring top-weighted leader whose R:R isn't ready yet stays visible as REJECTED with exact R:R reason
      verdict = 'NO TRADE';
    }

    scannedStocks.push({
      symbol: meta.symbol,
      name: meta.name,
      sector: meta.sector,
      ltp,
      changePct,
      lotSize: meta.lotSize,
      strikeStep: meta.strikeStep,
      verdict,
      tier,
      eligibleOptionSide: eligibleSide,
      rawScore: round2(rawScore),
      finalScore,
      sectorRotation: sectorRes,
      stockRotation: stockRot,
      orderBlocks,
      volumeConfirmation,
      rsiDivergence,
      tradePlan,
      optionRecommendation,
      safetyNetPreview,
      executionTrace,
      passedConditions,
      failedConditions,
      missingConfirmations,
      rejectionReasons,
      selectionReasons,
    });
  }

  // Sort scanned stocks: BUY CE / BUY PE first -> WATCHLIST -> NO TRADE, then score descending
  const verdictOrder: Record<AlphaVerdict, number> = {
    'BUY CE': 0,
    'BUY PE': 0,
    WATCHLIST: 1,
    HOLD: 2,
    'EXIT WARNING': 3,
    'EXIT POSITION': 4,
    'NO TRADE': 5,
  };

  scannedStocks.sort((a, b) => {
    const vo = verdictOrder[a.verdict] - verdictOrder[b.verdict];
    if (vo !== 0) return vo;
    if (b.finalScore !== a.finalScore) return b.finalScore - a.finalScore;
    return b.stockRotation.sectorIndexWeightPct - a.stockRotation.sectorIndexWeightPct;
  });

  const recommendations = scannedStocks.filter(
    (s) => s.verdict === 'BUY CE' || s.verdict === 'BUY PE'
  );
  const watchlistStocks = scannedStocks.filter((s) => s.verdict === 'WATCHLIST');
  const rejectedStocks = scannedStocks.filter((s) => s.verdict === 'NO TRADE');

  return {
    asOf: input.asOf ?? new Date().toISOString(),
    dataFeedMode: input.dataFeedMode ?? 'DELAYED_POLL',
    configSnapshot: config,
    executionOrder,
    normalizedWeights,
    marketDirection,
    sectorRankings,
    qualifyingSectors,
    scannedStocks,
    recommendations,
    watchlistStocks,
    rejectedStocks,
  };
}

/**
 * Adapter that lets the main "Signals & Chart" tab run the active NSE Alpha Scanner
 * configuration directly as a selectable Scanner Strategy across the 51-stock universe.
 */
export function applyAlphaScanToTradeSignals(
  baseSignals: TradeSignal[],
  scanOutput: AlphaScanOutput
): TradeSignal[] {
  const alphaMap = new Map(scanOutput.scannedStocks.map((s) => [s.symbol, s]));

  const updated = baseSignals.map((sig) => {
    const alpha = alphaMap.get(sig.symbol);
    if (!alpha) {
      return {
        ...sig,
        action: 'WATCH' as const,
        confidence: Math.round(scanOutput.marketDirection.scoreRatio * 50),
        reasons: [
          `NSE Alpha Scanner Benchmark · ${scanOutput.marketDirection.explanation}`,
          ...sig.reasons.slice(0, 2),
        ],
      };
    }

    const action: 'BUY' | 'SELL' | 'WATCH' =
      alpha.verdict === 'BUY CE'
        ? 'BUY'
        : alpha.verdict === 'BUY PE'
          ? 'SELL'
          : 'WATCH';

    const opt = alpha.optionRecommendation;
    const optionIdea = opt
      ? {
          instrument: sig.symbol,
          contractLabel: opt.contractLabel,
          optionType: opt.optionType,
          strike: opt.selectedStrike,
          estimatedPremium: opt.estimatedPremium,
          delta: opt.validation.delta,
          lotSize: opt.lotSize,
          capitalPerLot: opt.totalLotValue,
          breakeven:
            opt.optionType === 'CE'
              ? round2(opt.selectedStrike + opt.estimatedPremium)
              : round2(opt.selectedStrike - opt.estimatedPremium),
          maxLossPerLot: opt.totalLotValue,
          rationale: `NSE Alpha 50% Move Strike (${opt.expiryDate}) · ${opt.validation.usedFallback ? opt.validation.fallbackReason : 'Liquid primary strike'}`,
          strikeOffsetPct: opt.validation.strikeOffsetPct,
          validation: opt.validation,
        }
      : sig.optionIdea;

    const reasons = [
      `Alpha Verdict: ${alpha.verdict} (${alpha.finalScore}/100 · ${alpha.tier})`,
      `Sector ${alpha.sectorRotation.quadrant} (${alpha.sectorRotation.trajectory}) · Top-#${alpha.stockRotation.rankInSectorByWeight} (${alpha.stockRotation.sectorIndexWeightPct.toFixed(1)}% idx wt)`,
      alpha.orderBlocks.hierarchyLabel,
      alpha.volumeConfirmation.confirmed
        ? alpha.volumeConfirmation.reason
        : alpha.rsiDivergence.headline,
      ...(alpha.rejectionReasons.length > 0
        ? [`Gate Note: ${alpha.rejectionReasons[0]}`]
        : [
            `Structural Plan: SL ₹${alpha.tradePlan.stopLoss} -> T1 ₹${alpha.tradePlan.target1} (${alpha.tradePlan.riskReward1}:1 R:R)`,
          ]),
    ];

    return {
      ...sig,
      action,
      confidence: alpha.finalScore,
      rankScore: alpha.finalScore,
      entryPrice: alpha.tradePlan.entryPrice || sig.entryPrice,
      stopLoss: alpha.tradePlan.stopLoss || sig.stopLoss,
      stopLossSource: alpha.tradePlan.stopLossSource || sig.stopLossSource,
      target1: alpha.tradePlan.target1 || sig.target1,
      target1Source: alpha.tradePlan.target1Source || sig.target1Source,
      target2: alpha.tradePlan.target2 || sig.target2,
      target2Source: alpha.tradePlan.target2Source || sig.target2Source,
      riskReward: alpha.tradePlan.riskReward1 || sig.riskReward,
      sectorQuadrant: alpha.sectorRotation.quadrant,
      optionIdea,
      reasons,
    };
  });

  // Sort strictly by Alpha verdict priority then score
  const actionRank = { BUY: 0, SELL: 0, WATCH: 1 };
  updated.sort((a, b) => {
    const ar = actionRank[a.action] - actionRank[b.action];
    if (ar !== 0) return ar;
    return b.confidence - a.confidence;
  });

  return updated.map((s, idx) => ({ ...s, rank: idx + 1 }));
}

export const ALPHA_PRESET_STRATEGY_PREFIX = 'alpha-preset:';

/**
 * Converts any saved Alpha Scanner configuration preset into a Backtest-Lab-compatible
 * CustomStrategyRuleSet (preserving RRG sector filters, Order Blocks, Royston Volume Dot,
 * structural R:R, 50% Expected Move Strike Offset, and Daily/Weekly Inverse RSI(6) Safety Net).
 */
export function alphaConfigToCustomStrategy(
  alphaCfg: AlphaScannerConfig
): CustomStrategyRuleSet {
  const getCond = (id: ConditionId) => alphaCfg.conditions.find((c) => c.id === id);
  const volCond = getCond('VOLUME_CONFIRMATION');
  const rsiCond = getCond('RSI_DIVERGENCE');
  const wObCond = getCond('WEEKLY_ORDER_BLOCK');
  const dObCond = getCond('DAILY_ORDER_BLOCK');
  const secCond = getCond('SECTOR_ROTATION');

  const buyQuadrants: RotationQuadrant[] = [];
  if (alphaCfg.sectorRotation.allowImproving || alphaCfg.sectorRotation.allowFreshImproving) {
    buyQuadrants.push('IMPROVING');
  }
  if (alphaCfg.sectorRotation.allowLeading) buyQuadrants.push('LEADING');
  if (alphaCfg.sectorRotation.allowWeakening) buyQuadrants.push('WEAKENING');
  if (alphaCfg.sectorRotation.allowLagging) buyQuadrants.push('LAGGING');
  if (buyQuadrants.length === 0) buyQuadrants.push('IMPROVING', 'LEADING');

  const obEnabled = Boolean(wObCond?.enabled || dObCond?.enabled);
  const obMandatory = Boolean(
    (wObCond?.enabled && wObCond.mandatory) || (dObCond?.enabled && dObCond.mandatory)
  );

  const derivedAtrMult = Math.max(
    1.5,
    Math.min(3.5, round2(alphaCfg.targetSl.maxStopLossPct / 2.2))
  );

  return {
    id: `${ALPHA_PRESET_STRATEGY_PREFIX}${alphaCfg.id}`,
    name: `Alpha Scanner: ${alphaCfg.name}`,
    description: alphaCfg.description,
    createdAt: alphaCfg.updatedAt,
    updatedAt: alphaCfg.updatedAt,
    createdBy: 'USER',
    sourceType: 'ALPHA_SCANNER',
    defaultMinScore: 60,
    alphaConfig: alphaCfg,
    buySell: {
      allowBuy: true,
      allowSell: true,
      // Alpha Scanner governs entries via weighted composite score (>= Min Score) + mandatory gates
      minConditionsToTrigger: 1,
      // Market direction EMA applies to NIFTY regime, not blocking stock pullbacks below stock EMA20
      requirePriceAboveEma20ForBuy: false,
      requirePriceBelowEma20ForSell: false,
      requireUptrendEma100ForBuy: false,
      emaInteractionMode: 'ANY',
      exitOnReverseTrigger: true,
    },
    volumeDot: {
      mode: !volCond?.enabled ? 'IGNORE' : volCond.mandatory ? 'REQUIRED' : 'PREFERRED',
      maxBarsAgo: Math.max(1, Math.min(5, alphaCfg.volumeConfirmation.dailyLookbackBars)),
      minGrade: 'B',
      minVolumeRatio: Math.max(0.8, Math.min(3.0, alphaCfg.volumeConfirmation.minVolRatio20)),
    },
    rsiDivergence: {
      mode: !rsiCond?.enabled
        ? 'IGNORE'
        : rsiCond.mandatory
          ? 'REQUIRED'
          : 'DIRECTIONAL_VETO',
      buyRsiMin: 22,
      buyRsiMax: 74,
      sellRsiMin: 26,
      sellRsiMax: 78,
      useRsi2Pullback: true,
    },
    orderBlock: {
      mode: !obEnabled ? 'IGNORE' : obMandatory ? 'REQUIRED' : 'PREFERRED',
      maxDistancePct: Math.max(1, Math.min(12, alphaCfg.orderBlock.zoneProximityPct)),
      requireUnmitigated: alphaCfg.orderBlock.mitigationRule === 'CLOSE_THROUGH',
    },
    sectorRotation: {
      enforceStrictFilter: Boolean(secCond?.enabled && secCond.mandatory),
      buyAllowedQuadrants: buyQuadrants,
      sellAllowedQuadrants: ['WEAKENING', 'LAGGING'],
    },
    slTarget: {
      slMethod: 'STRUCTURAL_OB_ATR',
      atrStopMult: derivedAtrMult,
      fixedSlPct: Math.max(1, Math.min(12, alphaCfg.targetSl.maxStopLossPct)),
      targetMethod: 'STRUCTURAL_PIVOT_RR',
      rewardRiskRatio: Math.max(1.2, Math.min(5.0, alphaCfg.targetSl.minRiskReward)),
      fixedTargetPct: Math.max(2, Math.min(25, alphaCfg.targetSl.minRiskReward * 3)),
      partialBookAtT1: true,
      moveSlToBreakevenAfterT1: true,
      maxHoldingBars: 18,
    },
    tradingAiModules: {
      rsiDivergence: {
        period: alphaCfg.rsiDivergence.period,
        lookback: alphaCfg.rsiDivergence.lookback,
        minLength: alphaCfg.rsiDivergence.minLength,
        source: 'close',
        type: 'REGULAR',
        uRef: alphaCfg.rsiDivergence.uRef,
        lRef: alphaCfg.rsiDivergence.lRef,
        channelFill: alphaCfg.rsiDivergence.channelFill,
      },
      rsiSafetyNet: {
        enabled: alphaCfg.safetyNet.enabled,
        dailyExitEnabled: alphaCfg.safetyNet.dailyExitEnabled,
        weeklyExitEnabled: alphaCfg.safetyNet.weeklyExitEnabled,
        exitLogic: 'DAILY_OR_WEEKLY',
        autoExecuteOrders: false,
      },
      optionsStrike: {
        enabled: alphaCfg.options.enabled,
        strikeOffsetPct: alphaCfg.options.strikeOffsetPct,
        validateLiquidity: alphaCfg.options.validateLiquidity,
        minVolume: alphaCfg.options.minVolume,
        minOpenInterest: alphaCfg.options.minOpenInterest,
        maxBidAskSpreadPct: alphaCfg.options.maxBidAskSpreadPct,
      },
    },
  };
}


