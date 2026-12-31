export const DEFAULT_SCORE_WEIGHTS = Object.freeze({
  strategyEdge: 30,
  marketRegime: 20,
  entryConfirmation: 15,
  liquidityCost: 15,
  completedTradeStability: 10,
  riskReward: 5,
  diversification: 5
});

export function deriveCandidateScoreContext(candidate, evidence) {
  const features = candidate.rawFeatures || {};
  let strategyEdge;
  let entryConfirmation;
  if (candidate.strategyId === "ranked_relative_strength_continuation") {
    strategyEdge = clamp01(Math.abs(features.relativeMomentum) / 0.15);
    entryConfirmation = clamp01((features.volumeMultiple - 1) / 2);
  } else if (candidate.strategyId === "ranked_trend_pullback") {
    const trendSlope = Math.abs((features.trendEma - features.previousEma) / features.trendEma);
    strategyEdge = clamp01(trendSlope / 0.02);
    entryConfirmation = 0.5 * clamp01(1 - features.distanceAtr) +
      0.5 * clamp01(features.volumeMultiple / 2);
  } else {
    const rsiExtremeness = Math.abs(50 - features.extremeRsi) / 30;
    strategyEdge = 0.5 * clamp01(features.atrDeviation / 3) + 0.5 * clamp01(rsiExtremeness);
    entryConfirmation = clamp01(Math.abs(features.confirmationMoveAtr));
  }
  return {
    ...evidence,
    strategyEdge,
    entryConfirmation
  };
}

export function scoreCandidate(candidate, context, weights = DEFAULT_SCORE_WEIGHTS) {
  const rejectionReasons = [...(candidate.rejectionReasons || [])];
  const hasLiquidity = Number.isFinite(context.quoteVolume30d);
  const hasCost = Number.isFinite(context.estimatedRoundTripCost);
  if (!hasLiquidity) rejectionReasons.push("missing_liquidity");
  if (!hasCost) rejectionReasons.push("missing_cost_estimate");
  if (context.fundingComplete !== true) rejectionReasons.push("funding_incomplete");

  const knownTrades = (context.completedTrades || []).filter((trade) =>
    Number.isFinite(trade.closedAt) && trade.closedAt <= context.decisionTime && Number.isFinite(trade.netReturn)
  );
  const stability = knownTrades.length ? completedTradeStability(knownTrades) : 0.5;
  const liquidityCost = hasLiquidity && hasCost && context.fundingComplete === true
    ? 0.6 * clamp01(Math.log10(Math.max(1, context.quoteVolume30d)) / 9) +
      0.4 * clamp01(1 - context.estimatedRoundTripCost / 0.004)
    : 0;
  const rr = Number(candidate.executionPlan?.rewardRiskRatio);
  const components = {
    strategyEdge: weights.strategyEdge * clamp01(context.strategyEdge),
    marketRegime: weights.marketRegime * clamp01(context.marketRegimeFit),
    entryConfirmation: weights.entryConfirmation * clamp01(context.entryConfirmation),
    liquidityCost: weights.liquidityCost * liquidityCost,
    completedTradeStability: weights.completedTradeStability * stability,
    riskReward: weights.riskReward * clamp01(rr / 2),
    diversification: weights.diversification * clamp01(context.diversificationFit)
  };
  return {
    total: Object.values(components).reduce((sum, value) => sum + value, 0),
    components,
    rawFeatures: candidate.rawFeatures,
    rejectionReasons
  };
}

function completedTradeStability(trades) {
  const wins = trades.filter((trade) => trade.netReturn > 0).length / trades.length;
  const averageReturn = trades.reduce((sum, trade) => sum + trade.netReturn, 0) / trades.length;
  return 0.5 * wins + 0.5 * clamp01(0.5 + averageReturn / 0.04);
}

function clamp01(value) {
  return Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0));
}
