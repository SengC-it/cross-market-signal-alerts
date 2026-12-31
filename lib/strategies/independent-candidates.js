// Frozen cross-asset research rules; these IDs are not production-authorized.
import { atr, highest, lowest, sma, stdev } from "../indicators.js";

export const INDEPENDENT_CANDIDATES = Object.freeze([
  { id: "volatility_compression_breakout_v1", name: "波动收缩突破" },
  { id: "trend_pullback_reclaim_v1", name: "趋势回踩收复" },
  { id: "failed_channel_break_reversal_v1", name: "通道假突破反转" }
]);

export const CANDIDATE_EXECUTION = Object.freeze({
  interval: "4h", holdHours: 24, stopAtr: 2, minStop: 0.012,
  maxStop: 0.06, rewardRisk: 1.5, roundTripCost: 0.0024,
  minDailyQuoteVolume: 50_000_000, riskPerTrade: 0.0025,
  maxPositions: 2, maxGrossExposure: 1
});

export function candidateContext(candles) {
  return {
    closes: candles.map((c) => c.close),
    highs: candles.map((c) => c.high), lows: candles.map((c) => c.low)
  };
}

export function evaluateIndependentCandidates(candles, index, context = candidateContext(candles)) {
  if (index < 200) return [];
  const { closes, highs, lows } = context;
  const c = candles[index];
  const prev = candles[index - 1];
  const ma20 = sma(closes, 20, index);
  const ma50 = sma(closes, 50, index);
  const ma200 = sma(closes, 200, index);
  const old50 = sma(closes, 50, index - 6);
  const high = highest(highs, 20, index);
  const low = lowest(lows, 20, index);
  const volatility = atr(candles, 14, index);
  const stopPct = Math.max(CANDIDATE_EXECUTION.minStop, CANDIDATE_EXECUTION.stopAtr * volatility / c.close);
  const dailyQuoteVolume = candles.slice(index - 5, index + 1)
    .reduce((sum, bar) => sum + bar.quoteVolume, 0);
  if (!Number.isFinite(stopPct) || stopPct > CANDIDATE_EXECUTION.maxStop
    || !Number.isFinite(dailyQuoteVolume)
    || dailyQuoteVolume < CANDIDATE_EXECUTION.minDailyQuoteVolume) return [];
  const signals = [];
  const add = (id, direction) => signals.push({ strategyId: id, direction, stopPct });
  const previousWidth = stdev(closes, 20, index - 1) / sma(closes, 20, index - 1);
  const olderWidth = stdev(closes, 60, index - 1) / sma(closes, 60, index - 1);
  if (previousWidth < olderWidth * 0.5) {
    if (c.close > high && c.close > ma200) add(INDEPENDENT_CANDIDATES[0].id, "LONG");
    if (c.close < low && c.close < ma200) add(INDEPENDENT_CANDIDATES[0].id, "SHORT");
  }
  if (ma50 > ma200 && ma50 > old50 && prev.close <= sma(closes, 20, index - 1)
    && c.close > ma20 && c.close > prev.high) add(INDEPENDENT_CANDIDATES[1].id, "LONG");
  if (ma50 < ma200 && ma50 < old50 && prev.close >= sma(closes, 20, index - 1)
    && c.close < ma20 && c.close < prev.low) add(INDEPENDENT_CANDIDATES[1].id, "SHORT");
  if (c.low < low && c.close > low && c.close > c.open
    && (c.close - c.low) / (c.high - c.low) > 0.75) add(INDEPENDENT_CANDIDATES[2].id, "LONG");
  if (c.high > high && c.close < high && c.close < c.open
    && (c.high - c.close) / (c.high - c.low) > 0.75) add(INDEPENDENT_CANDIDATES[2].id, "SHORT");
  return signals;
}
