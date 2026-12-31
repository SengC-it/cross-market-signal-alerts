import { MULTI_HORIZON_EXECUTION as RULES, trendDirection } from "../strategies/multi-horizon-trend.js";
import { highest, lowest } from "../indicators.js";
import { HOUR } from "./independent-candidates.js";

export const DAY = 24 * HOUR;
export function isVerifiedInactiveMarket(coverage, closure, windowStart) {
  return Boolean(closure?.source?.startsWith("https://www.binance.com/"))
    && Date.parse(closure.closedAt) < windowStart
    && coverage.currentStatus === "ABSENT_FROM_CURRENT_EXCHANGE"
    && coverage.hours === 0 && coverage.fundingEvents === 0;
}

export function resampleDays(prices) {
  const days = [];
  for (let i = 0; i < prices.length; i++) {
    if (prices[i].openTime % DAY) continue;
    const bars = prices.slice(i, i + 24);
    if (bars.length !== 24 || bars.some((p, j) => p.openTime !== bars[0].openTime + j * HOUR)) continue;
    days.push({ openTime: bars[0].openTime, open: bars[0].open, close: bars[23].close,
      high: Math.max(...bars.map((p) => p.high)), low: Math.min(...bars.map((p) => p.low)),
      quoteVolume: bars.reduce((sum, p) => sum + p.quoteVolume, 0) });
  }
  return days;
}

export function lowerBound(rows, time, key) {
  let lo = 0;
  let hi = rows.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (rows[mid][key] < time) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export function simulateDailyTrend({ rule, signal, daily, dailyIndex, context, prices, funding, symbol }) {
  const entryTime = daily[dailyIndex].openTime + DAY;
  const priceIndex = lowerBound(prices, entryTime, "openTime");
  const maxHours = RULES.holdDays * 24;
  const bars = prices.slice(priceIndex, priceIndex + maxHours);
  if (bars.length !== maxHours || bars.some((p, i) => p.openTime !== entryTime + i * HOUR)) return null;
  const firstFunding = Math.max(0, lowerBound(funding, entryTime, "fundingTime") - 1);
  const lastFunding = lowerBound(funding, entryTime + maxHours * HOUR, "fundingTime");
  if (!funding.length || funding[firstFunding]?.fundingTime > entryTime
    || !funding[lastFunding]) return null;
  for (let i = firstFunding + 1; i <= lastFunding; i++) {
    if (funding[i].fundingTime - funding[i - 1].fundingTime > 12 * HOUR) return null;
  }
  const side = signal.direction === "LONG" ? 1 : -1;
  const entryPrice = bars[0].open;
  const stop = entryPrice * (1 - side * signal.stopPct);
  const target = entryPrice * (1 + side * signal.stopPct * RULES.rewardRisk);
  let exitPrice = bars.at(-1).close;
  let exitTime = entryTime + maxHours * HOUR;
  let exitReason = "time";
  for (let i = 0; i < bars.length; i++) {
    const p = bars[i];
    if (i && i % 24 === 0) {
      const d = dailyIndex + i / 24;
      if (daily[d]?.openTime + DAY !== p.openTime) return null;
      const opposite = rule.type === "channel"
        ? (side === 1 ? daily[d].close < lowest(context.lows, rule.fast, d)
          : daily[d].close > highest(context.highs, rule.fast, d))
        : trendDirection(rule, daily, d, context) === (side === 1 ? "SHORT" : "LONG");
      if (opposite) { exitPrice = p.open; exitTime = p.openTime; exitReason = "trend_exit"; break; }
    }
    const stopped = side === 1 ? p.low <= stop : p.high >= stop;
    const targeted = side === 1 ? p.high >= target : p.low <= target;
    if (stopped || targeted) {
      exitPrice = stopped ? (side === 1 ? Math.min(stop, p.open) : Math.max(stop, p.open)) : target;
      exitTime = p.openTime + HOUR;
      exitReason = stopped ? "stop" : "target";
      break;
    }
  }
  let fundingReturn = 0;
  for (let i = firstFunding; i <= lastFunding; i++) {
    const f = funding[i];
    if (f.fundingTime <= entryTime || f.fundingTime > exitTime || side * f.fundingRate <= 0) continue;
    const p = bars[Math.min(bars.length - 1, Math.floor((f.fundingTime - entryTime) / HOUR))];
    // Discard all favourable receipts. A price buffer penalizes missing historical mark prices.
    const notionalRatio = f.markPrice > 0 ? f.markPrice / entryPrice : Math.max(1, p.high / entryPrice) * 1.1;
    fundingReturn -= side * f.fundingRate * notionalRatio;
  }
  const grossReturn = side * (exitPrice / entryPrice - 1);
  return { symbol, ...signal, entryTime, entryPrice, exitTime, exitPrice, exitReason,
    grossReturn, fundingReturn, netReturn: grossReturn + fundingReturn - RULES.roundTripCost };
}

export function dailyHistoricalGate(candidate) {
  return [candidate.train, candidate.validation, candidate.test].every((m) => m.netReturn > 0)
    && [candidate.validation, candidate.test].every((m) => m.trades >= 30
      && m.withoutBestThree > 0 && m.maxRealizedDrawdown <= 0.15)
    && candidate.validationStress.netReturn > 0 && candidate.testStress.netReturn > 0;
}
