import { CONFIG } from "./config.js";
import { atr, rsi, sma } from "./indicators.js";

const HOUR = 3_600_000;

function closedCandles(candles, decisionTime, hours) {
  return candles.filter((candle) => candle.openTime + hours * HOUR <= decisionTime);
}

function average(values) {
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function emaSeries(values, period) {
  if (values.length < period) return [];
  const multiplier = 2 / (period + 1);
  const result = Array(period - 1).fill(null);
  result.push(average(values.slice(0, period)));
  for (let index = period; index < values.length; index += 1) {
    result.push(values[index] * multiplier + result[index - 1] * (1 - multiplier));
  }
  return result;
}

function executionPlan(candles, direction) {
  const latest = candles.at(-1);
  const currentAtr = atr(candles, 14);
  const stopPct = currentAtr == null
    ? CONFIG.futuresFallbackStopPct
    : Math.max(CONFIG.futuresMinStopPct, currentAtr * CONFIG.futuresStopAtrMultiplier / latest.close);
  const sign = direction === "LONG" ? 1 : -1;
  return {
    entryReference: latest.close,
    stopLoss: latest.close * (1 - sign * stopPct),
    takeProfit: latest.close * (1 + sign * stopPct * CONFIG.futuresRewardRiskRatio),
    stopPct,
    rewardRiskRatio: CONFIG.futuresRewardRiskRatio
  };
}

function result(context, strategyId, direction, candles, rawFeatures, rejectionReasons) {
  const triggerTime = candles.at(-1)?.openTime;
  return {
    passed: rejectionReasons.length === 0,
    candidateKey: `${context.symbol}:${strategyId}:${direction}:${triggerTime}`,
    symbol: context.symbol,
    strategyId,
    direction,
    segment: context.segment,
    triggerTime,
    rawFeatures,
    executionPlan: candles.length ? executionPlan(candles, direction) : null,
    rejectionReasons
  };
}

export function evaluateContinuationCandidate(context, params) {
  const strategyId = "ranked_relative_strength_continuation";
  const direction = params.direction;
  const candles = closedCandles(context.candles1h, context.decisionTime, 1);
  const rejectionReasons = [];
  if (candles.length < 25) return result(context, strategyId, direction, candles, {}, ["insufficient_history"]);

  const latest = candles.at(-1);
  const reference = candles.at(-25);
  const prior = candles.slice(-21, -1);
  const momentum24h = latest.close / reference.close - 1;
  const relativeMomentum = momentum24h - context.benchmarkMomentum24h;
  const volumeMultiple = latest.volume / average(prior.map((candle) => candle.volume));
  const priorHigh = Math.max(...prior.map((candle) => candle.high));
  const priorLow = Math.min(...prior.map((candle) => candle.low));
  const rawFeatures = { momentum24h, relativeMomentum, volumeMultiple, priorHigh, priorLow };

  if (momentum24h < params.momentumMin || momentum24h > params.momentumMax) rejectionReasons.push("momentum_out_of_range");
  if (direction === "LONG" && relativeMomentum < params.relativeMin) rejectionReasons.push("insufficient_relative_strength");
  if (direction === "SHORT" && relativeMomentum > params.relativeMax) rejectionReasons.push("insufficient_relative_weakness");
  if (volumeMultiple < params.volumeMin || volumeMultiple > params.volumeMax) rejectionReasons.push("volume_out_of_range");
  if (direction === "LONG" && latest.close < priorHigh * (1 - params.proximityPct)) rejectionReasons.push("not_near_breakout");
  if (direction === "SHORT" && latest.close > priorLow * (1 + params.proximityPct)) rejectionReasons.push("not_near_breakdown");
  return result(context, strategyId, direction, candles, rawFeatures, rejectionReasons);
}

export function evaluatePullbackCandidate(context, params) {
  const strategyId = "ranked_trend_pullback";
  const direction = params.direction;
  const candles = closedCandles(context.candles1h, context.decisionTime, 1);
  const candles4h = closedCandles(context.candles4h, context.decisionTime, 4);
  if (candles.length < 21 || candles4h.length < params.emaPeriod + 1) {
    return result(context, strategyId, direction, candles, {}, ["insufficient_history"]);
  }
  const latest = candles.at(-1);
  const previous = candles.at(-2);
  const ema = emaSeries(candles4h.map((candle) => candle.close), params.emaPeriod);
  const trendEma = ema.at(-1);
  const previousEma = ema.at(-2);
  const currentAtr = atr(candles, 14);
  const volumeMultiple = latest.volume / average(candles.slice(-21, -1).map((candle) => candle.volume));
  const trend = direction === "LONG"
    ? candles4h.at(-1).close > trendEma && trendEma > previousEma
    : candles4h.at(-1).close < trendEma && trendEma < previousEma;
  const distanceToEma = trendEma < latest.low
    ? latest.low - trendEma
    : trendEma > latest.high ? trendEma - latest.high : 0;
  const distanceAtr = currentAtr ? distanceToEma / currentAtr : Infinity;
  const confirmation = direction === "LONG"
    ? latest.close > latest.open && latest.close > previous.close
    : latest.close < latest.open && latest.close < previous.close;
  const rejectionReasons = [];
  if (!trend) rejectionReasons.push("missing_4h_trend");
  if (distanceAtr > params.maxDistanceAtr) rejectionReasons.push("too_far_from_trend_support");
  if (!confirmation) rejectionReasons.push("missing_recovery_confirmation");
  if (volumeMultiple < params.confirmationVolumeMin) rejectionReasons.push("insufficient_confirmation_volume");
  return result(context, strategyId, direction, candles, { trendEma, previousEma, distanceAtr, volumeMultiple }, rejectionReasons);
}

export function evaluateReversalCandidate(context, params) {
  const strategyId = "ranked_extreme_reversal";
  const direction = params.direction;
  const candles = closedCandles(context.candles1h, context.decisionTime, 1);
  if (candles.length < 21) return result(context, strategyId, direction, candles, {}, ["insufficient_history"]);
  const latest = candles.at(-1);
  const previous = candles.at(-2);
  const priorCloses = candles.slice(0, -1).map((candle) => candle.close);
  const extremeRsi = rsi(priorCloses, 14);
  const currentAtr = atr(candles.slice(0, -1), 14);
  const priorMean = sma(priorCloses, 20);
  const atrDeviation = currentAtr ? Math.abs(previous.close - priorMean) / currentAtr : 0;
  const confirmationMoveAtr = currentAtr ? (latest.close - previous.close) / currentAtr : 0;
  const rejectionReasons = [];
  const isExtreme = direction === "LONG" ? extremeRsi <= params.rsiExtreme : extremeRsi >= params.rsiExtreme;
  const confirmed = direction === "LONG"
    ? confirmationMoveAtr >= params.confirmationAtr
    : confirmationMoveAtr <= -params.confirmationAtr;
  if (!isExtreme || atrDeviation < params.atrDeviationMin) rejectionReasons.push("missing_extreme_state");
  if (!confirmed) rejectionReasons.push("missing_reversal_confirmation");
  if (direction === "LONG" && context.btcMomentumAcceleration <= -0.02) rejectionReasons.push("btc_downside_accelerating");
  if (direction === "SHORT" && context.btcMomentumAcceleration >= 0.02) rejectionReasons.push("btc_upside_accelerating");
  return result(context, strategyId, direction, candles, { extremeRsi, atrDeviation, confirmationMoveAtr }, rejectionReasons);
}
