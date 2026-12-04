import { round2 } from './indicators';
import { PaperPosition, RiskCheckResult, RiskProfile, TradeSignal } from './types';

/**
 * Evaluates pre-trade risk gates and computes position sizing for:
 * - OPTION: Auto-picked CE/PE strike snapped to authentic NSE F&O lot multiples
 * - STOCK: Cash equity swing position sized to exact share counts
 * - FUTURES: NSE Futures snapped to authentic NSE F&O lot multiples
 */
export function evaluatePositionRisk(
  signal: TradeSignal,
  profile: RiskProfile,
  openPositions: PaperPosition[],
  dailyRealizedPnl: number,
  instrumentType: 'STOCK' | 'FUTURES' | 'OPTION' = 'OPTION',
  historicalWinRate = 0.56
): RiskCheckResult {
  const warnings: string[] = [];
  const blockers: string[] = [];

  const capital = Math.max(10000, profile.accountCapital);
  const dailyLossLimitInr = capital * (profile.maxDailyLossPct / 100);

  if (dailyRealizedPnl <= -dailyLossLimitInr) {
    blockers.push(
      `Daily loss circuit breaker tripped (₹${Math.abs(Math.round(dailyRealizedPnl)).toLocaleString('en-IN')} >= ${profile.maxDailyLossPct}% limit).`
    );
  }

  if (signal.riskReward < profile.minRiskReward) {
    blockers.push(
      `Reward-to-Risk (${signal.riskReward}:1) is below minimum policy (${profile.minRiskReward}:1).`
    );
  }

  let effectiveRiskPct = profile.riskPerTradePct;
  if (profile.sizingMethod === 'HALF_KELLY') {
    const b = Math.max(1, signal.riskReward);
    const p = Math.min(0.75, Math.max(0.35, historicalWinRate));
    const fullKelly = p - (1 - p) / b;
    const halfKellyPct = Math.max(0.25, Math.min(profile.riskPerTradePct * 1.5, fullKelly * 50));
    effectiveRiskPct = round2(halfKellyPct);
  }

  const maxTradeRiskInr = capital * (effectiveRiskPct / 100);

  let recommendedLots = 1;
  let quantity = 1;
  let estimatedRiskInr = 0;
  let notionalValue = 0;

  if (instrumentType === 'STOCK') {
    const riskPerShare = Math.max(0.5, Math.abs(signal.entryPrice - signal.stopLoss));
    const riskQty = Math.max(1, Math.floor(maxTradeRiskInr / riskPerShare));
    const maxAffordableQty = Math.max(1, Math.floor(capital / Math.max(1, signal.entryPrice)));
    quantity = Math.min(riskQty, maxAffordableQty);
    recommendedLots = quantity;
    estimatedRiskInr = Math.round(riskPerShare * quantity);
    notionalValue = Math.round(signal.entryPrice * quantity);
  } else {
    const riskPerUnit =
      instrumentType === 'OPTION'
        ? Math.max(1, signal.optionIdea.estimatedPremium * 0.35)
        : Math.max(1, Math.abs(signal.entryPrice - signal.stopLoss));

    const riskPerLot = riskPerUnit * signal.lotSize;
    const rawLots = Math.floor(maxTradeRiskInr / Math.max(1, riskPerLot));
    recommendedLots = Math.max(1, rawLots);
    quantity = recommendedLots * signal.lotSize;
    estimatedRiskInr = Math.round(riskPerLot * recommendedLots);

    const unitNotional =
      instrumentType === 'OPTION' ? signal.optionIdea.estimatedPremium : signal.entryPrice;
    notionalValue = Math.round(unitNotional * quantity);

    if (rawLots < 1) {
      warnings.push(
        `Minimum 1 NSE lot (${signal.lotSize} qty) requires ₹${estimatedRiskInr.toLocaleString('en-IN')} risk (${round2((estimatedRiskInr / capital) * 100)}% of capital), exceeding your ${effectiveRiskPct}% target.`
      );
    }
  }

  const riskPctOfCapital = round2((estimatedRiskInr / capital) * 100);

  const existingHeatInr = openPositions.reduce((sum, p) => sum + p.riskInr, 0);
  const projectedPortfolioHeatPct = round2(((existingHeatInr + estimatedRiskInr) / capital) * 100);

  if (projectedPortfolioHeatPct > profile.maxOpenHeatPct) {
    blockers.push(
      `Projected portfolio heat (${projectedPortfolioHeatPct}%) exceeds max open heat cap (${profile.maxOpenHeatPct}%).`
    );
  }

  const existingSectorExposure = openPositions
    .filter((p) => p.sector === signal.sector)
    .reduce((sum, p) => sum + Math.abs(p.entryPrice * p.quantity), 0);
  const projectedSectorExposurePct = round2(
    ((existingSectorExposure + notionalValue) / capital) * 100
  );

  if (projectedSectorExposurePct > profile.maxSectorExposurePct) {
    warnings.push(
      `${signal.sector} sector notional (${projectedSectorExposurePct}%) exceeds ${profile.maxSectorExposurePct}% guideline.`
    );
  }

  if (openPositions.some((p) => p.symbol === signal.symbol)) {
    warnings.push(`Open position already exists in ${signal.symbol}; verify scaling rules.`);
  }

  return {
    approved: blockers.length === 0,
    recommendedLots,
    quantity,
    notionalValue,
    estimatedRiskInr,
    riskPctOfCapital,
    projectedPortfolioHeatPct,
    projectedSectorExposurePct,
    warnings,
    blockers,
  };
}
