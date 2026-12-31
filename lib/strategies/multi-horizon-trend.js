import { atr, highest, lowest, sma } from "../indicators.js";

// Second search, frozen before evaluation; shared rules for every asset.
const rules = [
  { family: "dual_momentum_7_30", type: "momentum", fast: 7, slow: 30 },
  { family: "dual_momentum_30_90", type: "momentum", fast: 30, slow: 90 },
  { family: "ema_8_32", type: "ema", fast: 8, slow: 32 },
  { family: "ema_16_64", type: "ema", fast: 16, slow: 64 },
  { family: "channel_20_10", type: "channel", fast: 10, slow: 20 },
  { family: "channel_55_20", type: "channel", fast: 20, slow: 55 }
];
export const MULTI_HORIZON_CANDIDATES = Object.freeze(rules.flatMap((rule) =>
  ["BOTH", "LONG", "SHORT"].map((side) => Object.freeze({ ...rule, side, id: `daily_${rule.family}_${side.toLowerCase()}_v1` }))));

export const MULTI_HORIZON_EXECUTION = Object.freeze({
  holdDays: 7, minDailyQuoteVolume: 50_000_000, stopAtr: 3,
  minStop: 0.03, maxStop: 0.2, rewardRisk: 3, roundTripCost: 0.0024
});

export function trendContext(candles) {
  const closes = candles.map((c) => c.close);
  const ema = {};
  for (const period of [8, 16, 32, 64]) {
    ema[period] = closes.map(() => null);
    if (closes.length < period) continue;
    ema[period][period - 1] = sma(closes, period, period - 1);
    for (let i = period; i < closes.length; i++) {
      ema[period][i] = closes[i] * (2 / (period + 1)) + ema[period][i - 1] * (1 - 2 / (period + 1));
    }
  }
  return { closes, highs: candles.map((c) => c.high), lows: candles.map((c) => c.low), ema };
}

export function trendDirection(rule, candles, i, context) {
  if (i < 100) return null;
  const { closes, highs, lows, ema } = context;
  const c = candles[i];
  if (c.quoteVolume < MULTI_HORIZON_EXECUTION.minDailyQuoteVolume) return null;
  if (rule.type === "momentum") {
    if (c.close > closes[i - rule.fast] && c.close > closes[i - rule.slow]) return "LONG";
    if (c.close < closes[i - rule.fast] && c.close < closes[i - rule.slow]) return "SHORT";
  } else if (rule.type === "ema") {
    if (ema[rule.fast][i] > ema[rule.slow][i] && ema[rule.slow][i] > ema[rule.slow][i - 3]) return "LONG";
    if (ema[rule.fast][i] < ema[rule.slow][i] && ema[rule.slow][i] < ema[rule.slow][i - 3]) return "SHORT";
  } else {
    if (c.close > highest(highs, rule.slow, i)) return "LONG";
    if (c.close < lowest(lows, rule.slow, i)) return "SHORT";
  }
  return null;
}

export function trendSignal(rule, candles, i, context = trendContext(candles)) {
  const direction = trendDirection(rule, candles, i, context);
  if (!direction || (rule.side !== "BOTH" && rule.side !== direction)) return null;
  const stopPct = Math.max(MULTI_HORIZON_EXECUTION.minStop,
    MULTI_HORIZON_EXECUTION.stopAtr * atr(candles, 14, i) / candles[i].close);
  if (!Number.isFinite(stopPct) || stopPct > MULTI_HORIZON_EXECUTION.maxStop) return null;
  return { strategyId: rule.id, direction, stopPct };
}
