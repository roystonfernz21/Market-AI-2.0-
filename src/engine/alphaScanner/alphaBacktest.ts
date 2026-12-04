import { calculateATR, round2 } from '../indicators';
import { NSE_FO_UNIVERSE } from '../nseUniverse';
import {
  DEFAULT_TRADING_AI_MODULES,
  aggregateDailyToWeekly,
  evaluateInverseRsiSafetyNet,
  selectAndValidateOptionContract,
} from '../tradingAiModules';
import { OhlcBar, SectorName } from '../types';
import { evaluateNiftyMarketDirection } from './marketDirection';
import { evaluateOrderBlocksAndVolume } from './orderBlockVolumeEngine';
import { evaluateSectorRotationEngine, evaluateStockRotationForSector } from './rotationEngine';
import { evaluateMultiTfRsiDivergence, evaluateStructuralTradePlan } from './rsiAndLevelsEngine';
import { computeNormalizedWeights, sortConditionsByPriority } from './scoringWorkflow';
import {
  AlphaBacktestBreakdownRow,
  AlphaBacktestConfig,
  AlphaBacktestResult,
  AlphaBacktestTrade,
  AlphaScannerConfig,
  AlphaScannerUniverseInput,
  ConditionId,
} from './types';

export const DEFAULT_ALPHA_BACKTEST_CONFIG: AlphaBacktestConfig = {
  mode: 'COMBINED',
  initialCapital: 1_000_000,
  riskPerTradePct: 2.0,
  maxOpenPositions: 4,
  maxHoldingBars: 18,
  brokeragePerOrder: 20,
  sttPctOnSellPremium: 0.1,
  exchangeTxnPct: 0.035,
  gstPctOnBrokerageAndTxn: 18,
  stampDutyPctOnBuy: 0.003,
  slippageBps: 12,
  bidAskSpreadPct: 0.8,
  dailyThetaDecayPct: 1.6,
  minScoreThreshold: 65,
};

function buildBreakdownRows(
  groups: Map<string, AlphaBacktestTrade[]>
): AlphaBacktestBreakdownRow[] {
  const rows: AlphaBacktestBreakdownRow[] = [];
  for (const [label, trades] of groups.entries()) {
    if (trades.length === 0) continue;
    const wins = trades.filter((t) => t.netPnlInr > 0);
    const losses = trades.filter((t) => t.netPnlInr <= 0);
    const grossWin = wins.reduce((s, t) => s + t.netPnlInr, 0);
    const grossLoss = Math.abs(losses.reduce((s, t) => s + t.netPnlInr, 0));
    const netPnlInr = round2(trades.reduce((s, t) => s + t.netPnlInr, 0));
    const profitFactor =
      grossLoss > 0 ? round2(grossWin / grossLoss) : grossWin > 0 ? 9.99 : 0;

    rows.push({
      label,
      trades: trades.length,
      winRatePct: round2((wins.length / trades.length) * 100),
      netPnlInr,
      avgPnlInr: round2(netPnlInr / trades.length),
      profitFactor,
    });
  }
  return rows.sort((a, b) => b.netPnlInr - a.netPnlInr);
}

interface ActiveBtPosition {
  symbol: string;
  sector: SectorName;
  optionType: 'CE' | 'PE';
  strike: number;
  deltaAbs: number;
  lotSize: number;
  lots: number;
  entryBarIdx: number;
  entryDate: string;
  underlyingEntry: number;
  underlyingSl: number;
  underlyingTarget: number;
  optionEntryPremium: number;
  marketRegime: 'BULLISH' | 'BEARISH' | 'CONFLICT';
  scoreAtEntry: number;
  matchedConditions: ConditionId[];
}

/**
 * Section 19 — Zero-Lookahead NSE Alpha Scanner Backtesting & Validation Engine.
 * Evaluates either the combined multi-module strategy OR any individual condition in isolation,
 * using realistic Indian NSE option charges (Brokerage, STT, Exchange Txn, 18% GST, Stamp Duty,
 * Slippage, Bid-Ask spread, and Theta decay) and causal Inverse RSI(6) Safety Net exits.
 */
export function runAlphaScannerBacktest(
  universe: AlphaScannerUniverseInput,
  scannerConfig: AlphaScannerConfig,
  btConfig: AlphaBacktestConfig = DEFAULT_ALPHA_BACKTEST_CONFIG
): AlphaBacktestResult {
  const niftyBars = universe.instruments['NIFTY'] ?? [];
  const totalBars = niftyBars.length;
  const startIdx = Math.min(Math.max(55, Math.floor(totalBars * 0.4)), Math.max(55, totalBars - 25));

  const emptyResult: AlphaBacktestResult = {
    config: btConfig,
    scannerConfigName: scannerConfig.name,
    totalTrades: 0,
    winRatePct: 0,
    avgProfitInr: 0,
    avgLossInr: 0,
    profitFactor: 0,
    maxDrawdownPct: 0,
    expectancyInr: 0,
    avgHoldingBars: 0,
    totalNetPnlInr: 0,
    totalReturnPct: 0,
    totalCostsInr: 0,
    costBreakdown: {
      brokerage: 0,
      stt: 0,
      exchangeGstStamp: 0,
      slippageSpread: 0,
      thetaDrag: 0,
    },
    bySector: [],
    byRegime: [],
    byDirection: [],
    byCondition: [],
    trades: [],
    equityCurve: [],
  };

  if (totalBars < 70) return emptyResult;

  const normalizedWeights = computeNormalizedWeights(scannerConfig.conditions);
  const orderedConds = sortConditionsByPriority(scannerConfig.conditions);

  // Use top 3 index-weighted stocks per sector (max ~24 stocks) for crisp, authentic walk-forward speed
  const candidateStocks = NSE_FO_UNIVERSE.filter((m) => {
    if (m.sector === 'Index') return false;
    const b = universe.instruments[m.symbol];
    return Boolean(b && b.length >= totalBars - 5);
  });

  let equity = btConfig.initialCapital;
  let peakEquity = equity;
  let maxDrawdownPct = 0;

  const openPositions: ActiveBtPosition[] = [];
  const closedTrades: AlphaBacktestTrade[] = [];
  const equityCurve: Array<{ date: string; equity: number; drawdownPct: number }> = [];

  const closePosition = (
    pos: ActiveBtPosition,
    barIdx: number,
    exitUnderlying: number,
    exitDate: string,
    exitReason: AlphaBacktestTrade['exitReason']
  ) => {
    const holdingBars = Math.max(1, barIdx - pos.entryBarIdx);
    const underlyingMove =
      pos.optionType === 'CE'
        ? exitUnderlying - pos.underlyingEntry
        : pos.underlyingEntry - exitUnderlying;

    // Realistic option premium evolution with convexity & daily theta drag
    const deltaGain = underlyingMove * pos.deltaAbs;
    const rawThetaDragPerUnit =
      pos.optionEntryPremium * (btConfig.dailyThetaDecayPct / 100) * holdingBars * 0.65;
    const rawExitPremium = Math.max(
      0.5,
      pos.optionEntryPremium + deltaGain - rawThetaDragPerUnit
    );

    const qty = pos.lots * pos.lotSize;
    const buyTurnover = pos.optionEntryPremium * qty;
    const sellTurnover = rawExitPremium * qty;

    // Full NSE F&O Options statutory + execution cost model
    const brokerageInr = round2(btConfig.brokeragePerOrder * 2); // Buy + Sell order
    const sttInr = round2(sellTurnover * (btConfig.sttPctOnSellPremium / 100));
    const exchangeTxn = (buyTurnover + sellTurnover) * (btConfig.exchangeTxnPct / 100);
    const gst = (brokerageInr + exchangeTxn) * (btConfig.gstPctOnBrokerageAndTxn / 100);
    const stampDuty = buyTurnover * (btConfig.stampDutyPctOnBuy / 100);
    const exchangeGstStampInr = round2(exchangeTxn + gst + stampDuty);

    const slippage = (buyTurnover + sellTurnover) * (btConfig.slippageBps / 10_000);
    const spreadImpact = (buyTurnover + sellTurnover) * (btConfig.bidAskSpreadPct / 100) * 0.5;
    const slippageSpreadInr = round2(slippage + spreadImpact);

    const thetaDragInr = round2(rawThetaDragPerUnit * qty);
    const totalCostsInr = round2(
      brokerageInr + sttInr + exchangeGstStampInr + slippageSpreadInr
    );

    const grossPnlInr = round2((rawExitPremium - pos.optionEntryPremium) * qty);
    const netPnlInr = round2(grossPnlInr - totalCostsInr);

    equity = round2(equity + netPnlInr);
    if (equity > peakEquity) peakEquity = equity;
    const dd = peakEquity > 0 ? round2(((peakEquity - equity) / peakEquity) * 100) : 0;
    if (dd > maxDrawdownPct) maxDrawdownPct = dd;

    closedTrades.push({
      id: `ABT-${closedTrades.length + 1}`,
      symbol: pos.symbol,
      sector: pos.sector,
      optionType: pos.optionType,
      strike: pos.strike,
      marketRegime: pos.marketRegime,
      entryDate: pos.entryDate,
      exitDate,
      holdingBars,
      underlyingEntry: pos.underlyingEntry,
      underlyingExit: round2(exitUnderlying),
      optionEntryPremium: pos.optionEntryPremium,
      optionExitPremium: round2(rawExitPremium),
      lots: pos.lots,
      lotSize: pos.lotSize,
      grossPnlInr,
      brokerageInr,
      sttInr,
      exchangeGstStampInr,
      slippageSpreadInr,
      thetaDragInr,
      totalCostsInr,
      netPnlInr,
      exitReason,
      scoreAtEntry: pos.scoreAtEntry,
      matchedConditions: pos.matchedConditions,
    });
  };

  // Walk forward strictly bar-by-bar with zero look-ahead
  for (let t = startIdx; t < totalBars; t++) {
    const currentDate = niftyBars[t].time;

    // 1. Manage existing open positions first (Stop Loss, Target, Inverse RSI Safety Net, Time Expiry)
    for (let pIdx = openPositions.length - 1; pIdx >= 0; pIdx--) {
      const pos = openPositions[pIdx];
      const symBars = universe.instruments[pos.symbol];
      if (!symBars || t >= symBars.length) continue;

      const bar = symBars[t];
      const isCe = pos.optionType === 'CE';

      // Check intraday SL first (conservative execution assumption)
      const slHit = isCe ? bar.low <= pos.underlyingSl : bar.high >= pos.underlyingSl;
      if (slHit) {
        closePosition(pos, t, pos.underlyingSl, bar.time, 'STOP_LOSS_HIT');
        openPositions.splice(pIdx, 1);
        continue;
      }

      const tgtHit = isCe ? bar.high >= pos.underlyingTarget : bar.low <= pos.underlyingTarget;
      if (tgtHit) {
        closePosition(pos, t, pos.underlyingTarget, bar.time, 'TARGET_HIT');
        openPositions.splice(pIdx, 1);
        continue;
      }

      // Causal Inverse RSI(6) Safety Net check on bars[0..t]
      if (scannerConfig.safetyNet.enabled && t - pos.entryBarIdx >= 2) {
        const sliceToNow = symBars.slice(0, t + 1);
        const safety = evaluateInverseRsiSafetyNet({
          positionSide: pos.optionType,
          dailyBars: sliceToNow,
          config: {
            ...DEFAULT_TRADING_AI_MODULES,
            rsiDivergence: {
              period: scannerConfig.rsiDivergence.period,
              lookback: scannerConfig.rsiDivergence.lookback,
              minLength: scannerConfig.rsiDivergence.minLength,
              source: 'close',
              type: 'REGULAR',
              uRef: scannerConfig.rsiDivergence.uRef,
              lRef: scannerConfig.rsiDivergence.lRef,
              channelFill: scannerConfig.rsiDivergence.channelFill,
            },
            rsiSafetyNet: {
              enabled: scannerConfig.safetyNet.enabled,
              dailyExitEnabled: scannerConfig.safetyNet.dailyExitEnabled,
              weeklyExitEnabled: scannerConfig.safetyNet.weeklyExitEnabled,
              exitLogic: 'DAILY_OR_WEEKLY',
              autoExecuteOrders: false,
            },
          },
          recencyDailyBars: 2,
          recencyWeeklyBars: 1,
        });
        if (safety.shouldExit) {
          const reason = safety.weeklySignal ? 'RSI_SAFETY_NET_WEEKLY' : 'RSI_SAFETY_NET_DAILY';
          closePosition(pos, t, bar.close, bar.time, reason);
          openPositions.splice(pIdx, 1);
          continue;
        }
      }

      if (t - pos.entryBarIdx >= btConfig.maxHoldingBars) {
        closePosition(pos, t, bar.close, bar.time, 'TIME_EXPIRY');
        openPositions.splice(pIdx, 1);
      }
    }

    // 2. Scan for new entries every 2 trading days to stay responsive while avoiding over-churn
    if (
      t < totalBars - 2 &&
      openPositions.length < btConfig.maxOpenPositions &&
      (t - startIdx) % 2 === 0
    ) {
      const niftySlice = niftyBars.slice(0, t + 1);
      const marketDir = evaluateNiftyMarketDirection(
        niftySlice,
        scannerConfig.marketDirection
      );

      const regime: 'BULLISH' | 'BEARISH' | 'CONFLICT' =
        marketDir.overallDirection === 'BULLISH'
          ? 'BULLISH'
          : marketDir.overallDirection === 'BEARISH'
            ? 'BEARISH'
            : 'CONFLICT';

      let side: 'CE' | 'PE' | 'NONE' = 'NONE';
      if (btConfig.mode !== 'COMBINED' && btConfig.mode !== 'NIFTY_MARKET_DIRECTION') {
        // When isolating a single non-NIFTY condition, infer direction from Daily trend so the condition can be tested
        side = marketDir.daily.trend === 'BEARISH' ? 'PE' : 'CE';
      } else if (
        marketDir.eligibleOptionSide === 'CE_ONLY' ||
        marketDir.eligibleOptionSide === 'CE_REDUCED'
      ) {
        side = 'CE';
      } else if (
        marketDir.eligibleOptionSide === 'PE_ONLY' ||
        marketDir.eligibleOptionSide === 'PE_REDUCED'
      ) {
        side = 'PE';
      }

      if (side !== 'NONE') {
        // Build causal sector slices up to bar `t`
        const sectorSliceMap: Record<string, OhlcBar[]> = {};
        for (const [sec, bars] of Object.entries(universe.sectorBenchmarks)) {
          sectorSliceMap[sec] = bars.slice(0, Math.min(bars.length, t + 1));
        }

        const secRankings = evaluateSectorRotationEngine(
          sectorSliceMap,
          niftySlice,
          scannerConfig.sectorRotation,
          side
        );
        const secByName = new Map(secRankings.map((s) => [s.sector, s]));

        const rankedEntries: Array<{
          meta: (typeof candidateStocks)[number];
          score: number;
          matched: ConditionId[];
          entryPrice: number;
          sl: number;
          target: number;
          strike: number;
          premium: number;
          deltaAbs: number;
        }> = [];

        for (const meta of candidateStocks) {
          if (openPositions.some((p) => p.symbol === meta.symbol)) continue;
          const fullBars = universe.instruments[meta.symbol];
          if (!fullBars || t >= fullBars.length) continue;
          const stockSlice = fullBars.slice(0, t + 1);
          const weeklySlice = aggregateDailyToWeekly(stockSlice);
          const secRes = secByName.get(meta.sector);

          const stockRot = evaluateStockRotationForSector({
            symbol: meta.symbol,
            sector: meta.sector,
            stockBars: stockSlice,
            niftyBars: niftySlice,
            sectorBars: sectorSliceMap[meta.sector],
            cfg: scannerConfig.stockRotation,
            eligibleSide: side,
          });

          if (btConfig.mode === 'COMBINED' && !stockRot.isTopWeightedConstituent) {
            continue;
          }

          const { orderBlocks, volumeConfirmation } = evaluateOrderBlocksAndVolume({
            dailyBars: stockSlice,
            weeklyBars: weeklySlice,
            targetDirection: side,
            obCfg: scannerConfig.orderBlock,
            volCfg: scannerConfig.volumeConfirmation,
          });

          const rsiDiv = evaluateMultiTfRsiDivergence({
            dailyBars: stockSlice,
            weeklyBars: weeklySlice,
            targetDirection: side,
            cfg: scannerConfig.rsiDivergence,
          });

          const plan = evaluateStructuralTradePlan({
            dailyBars: stockSlice,
            weeklyBars: weeklySlice,
            direction: side,
            obResult: orderBlocks,
            cfg: scannerConfig.targetSl,
          });

          const matched: ConditionId[] = [];
          if (marketDir.scoreRatio >= 0.5) matched.push('NIFTY_MARKET_DIRECTION');
          if (secRes?.qualifies) matched.push('SECTOR_ROTATION');
          if (stockRot.qualifies) matched.push('STOCK_ROTATION');
          if (orderBlocks.weekly.hasAlignedOb) matched.push('WEEKLY_ORDER_BLOCK');
          if (orderBlocks.daily.hasAlignedOb) matched.push('DAILY_ORDER_BLOCK');
          if (volumeConfirmation.confirmed) matched.push('VOLUME_CONFIRMATION');
          if (rsiDiv.weekly.hasConfirmedAligned || rsiDiv.daily.hasConfirmedAligned) {
            matched.push('RSI_DIVERGENCE');
          }
          if (plan.valid) matched.push('TARGET_SL_VALIDATION');

          // Compute normalized score or isolated single-condition trigger
          let qualifiesForEntry = false;
          let score = 0;

          if (btConfig.mode === 'COMBINED') {
            for (const c of orderedConds) {
              if (!c.enabled || c.isMandatoryGate) continue;
              const w = normalizedWeights[c.id] ?? 0;
              let ratio = 0;
              if (c.id === 'NIFTY_MARKET_DIRECTION') ratio = marketDir.scoreRatio;
              else if (c.id === 'SECTOR_ROTATION') ratio = secRes?.scoreRatio ?? 0;
              else if (c.id === 'STOCK_ROTATION') ratio = stockRot.scoreRatio;
              else if (c.id === 'WEEKLY_ORDER_BLOCK') ratio = orderBlocks.weeklyScoreRatio;
              else if (c.id === 'DAILY_ORDER_BLOCK') ratio = orderBlocks.dailyScoreRatio;
              else if (c.id === 'VOLUME_CONFIRMATION') ratio = volumeConfirmation.scoreRatio;
              else if (c.id === 'RSI_DIVERGENCE') ratio = rsiDiv.scoreRatio;
              score += w * ratio;
            }
            score = Math.round(score * (marketDir.confidenceMultiplier || 1));

            const secMand = orderedConds.find((c) => c.id === 'SECTOR_ROTATION')?.mandatory;
            const stockMand = orderedConds.find((c) => c.id === 'STOCK_ROTATION')?.mandatory;
            const gateMand = orderedConds.find((c) => c.id === 'TARGET_SL_VALIDATION')?.enabled;

            qualifiesForEntry =
              score >= btConfig.minScoreThreshold &&
              (!secMand || Boolean(secRes?.qualifies)) &&
              (!stockMand || stockRot.qualifies) &&
              (!gateMand || plan.valid) &&
              !rsiDiv.hasOppositeWarning;
          } else {
            // Single-condition isolation test
            qualifiesForEntry = matched.includes(btConfig.mode);
            score = qualifiesForEntry ? 80 : 0;
          }

          if (!qualifiesForEntry) continue;

          // Build structural or ATR fallback stop/target for isolated single-condition tests
          const entryPrice = stockSlice[stockSlice.length - 1].close;
          const atrArr = calculateATR(stockSlice, 14);
          const atr = atrArr[atrArr.length - 1] ?? entryPrice * 0.018;
          const sl =
            plan.valid && plan.stopLoss > 0
              ? plan.stopLoss
              : round2(side === 'CE' ? entryPrice - atr * 1.6 : entryPrice + atr * 1.6);
          const target =
            plan.valid && plan.target1 > 0
              ? plan.target1
              : round2(
                  side === 'CE'
                    ? entryPrice + Math.abs(entryPrice - sl) * scannerConfig.targetSl.minRiskReward
                    : entryPrice - Math.abs(entryPrice - sl) * scannerConfig.targetSl.minRiskReward
                );

          const opt = selectAndValidateOptionContract({
            symbol: meta.symbol,
            currentPrice: entryPrice,
            targetPrice: target,
            optionType: side,
            strikeStep: meta.strikeStep,
            atr,
            lotSize: meta.lotSize,
            config: {
              enabled: true,
              strikeOffsetPct: scannerConfig.options.strikeOffsetPct,
              validateLiquidity: scannerConfig.options.validateLiquidity,
              minVolume: scannerConfig.options.minVolume,
              minOpenInterest: scannerConfig.options.minOpenInterest,
              maxBidAskSpreadPct: scannerConfig.options.maxBidAskSpreadPct,
            },
          });

          if (btConfig.mode === 'COMBINED' && scannerConfig.options.validateLiquidity && !opt.isLiquid) {
            continue;
          }

          if (opt.isLiquid) matched.push('OPTIONS_CONTRACT_SELECTION');

          rankedEntries.push({
            meta,
            score,
            matched,
            entryPrice,
            sl,
            target,
            strike: opt.selectedStrike,
            premium: opt.estimatedPremium,
            deltaAbs: Math.max(0.25, Math.abs(opt.delta)),
          });
        }

        rankedEntries.sort((a, b) => b.score - a.score);
        const availableSlots = btConfig.maxOpenPositions - openPositions.length;

        for (const cand of rankedEntries.slice(0, availableSlots)) {
          const riskBudget = Math.max(2500, equity * (btConfig.riskPerTradePct / 100));
          const maxLossPerLot = Math.max(1000, cand.premium * 0.4 * cand.meta.lotSize);
          const lots = Math.max(1, Math.min(4, Math.floor(riskBudget / maxLossPerLot)));

          openPositions.push({
            symbol: cand.meta.symbol,
            sector: cand.meta.sector,
            optionType: side,
            strike: cand.strike,
            deltaAbs: cand.deltaAbs,
            lotSize: cand.meta.lotSize,
            lots,
            entryBarIdx: t,
            entryDate: currentDate,
            underlyingEntry: cand.entryPrice,
            underlyingSl: cand.sl,
            underlyingTarget: cand.target,
            optionEntryPremium: cand.premium,
            marketRegime: regime,
            scoreAtEntry: cand.score,
            matchedConditions: cand.matched,
          });
        }
      }
    }

    const ddNow = peakEquity > 0 ? round2(((peakEquity - equity) / peakEquity) * 100) : 0;
    equityCurve.push({ date: currentDate, equity, drawdownPct: ddNow });
  }

  // Close any remaining positions on the final historical bar
  const finalIdx = totalBars - 1;
  for (const pos of openPositions) {
    const bars = universe.instruments[pos.symbol];
    if (bars && bars.length > 0) {
      const last = bars[bars.length - 1];
      closePosition(pos, finalIdx, last.close, last.time, 'TIME_EXPIRY');
    }
  }

  const totalTrades = closedTrades.length;
  if (totalTrades === 0) {
    return { ...emptyResult, equityCurve };
  }

  const wins = closedTrades.filter((t) => t.netPnlInr > 0);
  const losses = closedTrades.filter((t) => t.netPnlInr <= 0);
  const grossWin = wins.reduce((s, t) => s + t.netPnlInr, 0);
  const grossLoss = Math.abs(losses.reduce((s, t) => s + t.netPnlInr, 0));

  const winRatePct = round2((wins.length / totalTrades) * 100);
  const avgProfitInr = wins.length > 0 ? round2(grossWin / wins.length) : 0;
  const avgLossInr = losses.length > 0 ? round2(-(grossLoss / losses.length)) : 0;
  const profitFactor =
    grossLoss > 0 ? round2(grossWin / grossLoss) : grossWin > 0 ? 9.99 : 0;
  const totalNetPnlInr = round2(closedTrades.reduce((s, t) => s + t.netPnlInr, 0));
  const expectancyInr = round2(totalNetPnlInr / totalTrades);
  const avgHoldingBars = round2(
    closedTrades.reduce((s, t) => s + t.holdingBars, 0) / totalTrades
  );
  const totalReturnPct = round2((totalNetPnlInr / btConfig.initialCapital) * 100);

  const costBreakdown = {
    brokerage: round2(closedTrades.reduce((s, t) => s + t.brokerageInr, 0)),
    stt: round2(closedTrades.reduce((s, t) => s + t.sttInr, 0)),
    exchangeGstStamp: round2(closedTrades.reduce((s, t) => s + t.exchangeGstStampInr, 0)),
    slippageSpread: round2(closedTrades.reduce((s, t) => s + t.slippageSpreadInr, 0)),
    thetaDrag: round2(closedTrades.reduce((s, t) => s + t.thetaDragInr, 0)),
  };
  const totalCostsInr = round2(
    costBreakdown.brokerage +
      costBreakdown.stt +
      costBreakdown.exchangeGstStamp +
      costBreakdown.slippageSpread
  );

  // Breakdowns: Sector, Market Regime, CE vs PE, and Individual Conditions
  const sectorMap = new Map<string, AlphaBacktestTrade[]>();
  const regimeMap = new Map<string, AlphaBacktestTrade[]>();
  const dirMap = new Map<string, AlphaBacktestTrade[]>();
  const condMap = new Map<string, AlphaBacktestTrade[]>();

  const condLabelMap = new Map(scannerConfig.conditions.map((c) => [c.id, c.label]));

  for (const tr of closedTrades) {
    sectorMap.set(tr.sector, [...(sectorMap.get(tr.sector) ?? []), tr]);
    regimeMap.set(tr.marketRegime, [...(regimeMap.get(tr.marketRegime) ?? []), tr]);
    dirMap.set(tr.optionType, [...(dirMap.get(tr.optionType) ?? []), tr]);
    for (const cid of tr.matchedConditions) {
      const label = condLabelMap.get(cid) ?? cid;
      condMap.set(label, [...(condMap.get(label) ?? []), tr]);
    }
  }

  return {
    config: btConfig,
    scannerConfigName: scannerConfig.name,
    totalTrades,
    winRatePct,
    avgProfitInr,
    avgLossInr,
    profitFactor,
    maxDrawdownPct,
    expectancyInr,
    avgHoldingBars,
    totalNetPnlInr,
    totalReturnPct,
    totalCostsInr,
    costBreakdown,
    bySector: buildBreakdownRows(sectorMap),
    byRegime: buildBreakdownRows(regimeMap),
    byDirection: buildBreakdownRows(dirMap),
    byCondition: buildBreakdownRows(condMap),
    trades: closedTrades.reverse(),
    equityCurve,
  };
}
