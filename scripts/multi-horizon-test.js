import assert from "node:assert/strict";
import { MULTI_HORIZON_CANDIDATES, trendContext, trendSignal } from "../lib/strategies/multi-horizon-trend.js";
import { DAY, lowerBound, resampleDays, simulateDailyTrend, dailyHistoricalGate, isVerifiedInactiveMarket } from "../lib/backtest/daily-trend-search.js";
import { HOUR } from "../lib/backtest/independent-candidates.js";

assert.equal(MULTI_HORIZON_CANDIDATES.length, 18);
const closed = { source: "https://www.binance.com/en/support/announcement/example", closedAt: "2025-12-05T09:00:00Z" };
const absent = { currentStatus: "ABSENT_FROM_CURRENT_EXCHANGE", hours: 0, fundingEvents: 0 };
assert(isVerifiedInactiveMarket(absent, closed, Date.parse("2026-07-01T00:00:00Z")));
assert(!isVerifiedInactiveMarket({ ...absent, currentStatus: "TRADING" }, closed, Date.parse("2026-07-01T00:00:00Z")));
assert(!isVerifiedInactiveMarket(absent, null, Date.parse("2026-07-01T00:00:00Z")));
assert(!isVerifiedInactiveMarket({ ...absent, hours: 1 }, closed, Date.parse("2026-07-01T00:00:00Z")));
const days = Array.from({ length: 110 }, (_, i) => ({
  openTime: i * DAY, open: 100 + i, high: 102 + i, low: 99 + i,
  close: 101 + i, quoteVolume: 1e8
}));
const ema = MULTI_HORIZON_CANDIDATES.find((r) => r.id === "daily_ema_16_64_both_v1");
const signal = trendSignal(ema, days, 100);
assert.equal(signal.direction, "LONG");
assert.equal(trendSignal({ ...ema, side: "SHORT" }, days, 100), null);
const future = [...days, { ...days.at(-1), close: 0.001 }];
assert.deepEqual(trendSignal(ema, future, 100), signal, "future prices must not alter a signal");
const illiquid = days.map((d) => ({ ...d, quoteVolume: 1 }));
assert.equal(trendSignal(ema, illiquid, 100), null);
assert.equal(trendSignal(ema, days, 99), null);
const bothMomentum = MULTI_HORIZON_CANDIDATES.find((r) => r.id === "daily_dual_momentum_7_30_both_v1");
assert.equal(trendSignal(bothMomentum, days, 100).direction, "LONG");
const channel = MULTI_HORIZON_CANDIDATES.find((r) => r.id === "daily_channel_20_10_both_v1");
const breakout = days.map((d) => ({ ...d }));
breakout[100].close = 204;
breakout[100].high = 205;
assert.equal(trendSignal(channel, breakout, 100).direction, "LONG", "exclude current high from channel");

const flatDays = days.map((d) => ({ ...d, open: 100, close: 100, high: 101, low: 99 }));
const prices = Array.from({ length: 110 * 24 }, (_, i) => ({
  openTime: i * HOUR, open: 100, high: 101, low: 99, close: 100, quoteVolume: 1e8
}));
const entryTime = 101 * DAY;
const funding = Array.from({ length: 24 }, (_, i) => ({
  fundingTime: entryTime + (i * 8 - 8) * HOUR, fundingRate: -0.001, markPrice: 120
}));
const args = { rule: ema, signal: { strategyId: ema.id, direction: "SHORT", stopPct: 0.03 },
  daily: flatDays, dailyIndex: 100, context: trendContext(flatDays), prices, funding, symbol: "ANYUSDT" };
const trade = simulateDailyTrend(args);
assert.equal(trade.entryTime, entryTime);
assert.equal(trade.exitTime, entryTime + 7 * DAY);
assert(Math.abs(trade.fundingReturn + 21 * 0.0012) < 1e-10, "funding debit uses settlement mark/entry ratio");
assert.equal(simulateDailyTrend({ ...args, funding: funding.map((f) => ({ ...f, fundingRate: 0.001 })) }).fundingReturn, 0,
  "do not rely on favourable funding credits");
assert.equal(simulateDailyTrend({ ...args, funding: [] }), null);
assert.equal(simulateDailyTrend({ ...args, funding: [funding[0], funding.at(-1)] }), null);
assert.equal(simulateDailyTrend({ ...args, prices: prices.filter((p) => p.openTime !== entryTime + HOUR) }), null);
const conflicts = prices.map((p) => ({ ...p }));
conflicts[101 * 24].high = 104;
conflicts[101 * 24].low = 90;
assert.equal(simulateDailyTrend({ ...args, prices: conflicts }).exitPrice, 103, "short stop precedes target in same candle");
const reversalDays = flatDays.map((d) => ({ ...d }));
reversalDays[101].close = 100.5;
const reversal = simulateDailyTrend({ ...args, daily: reversalDays, context: trendContext(reversalDays) });
assert.equal(reversal.exitReason, "trend_exit");
assert.equal(reversal.exitTime, 102 * DAY, "use completed daily reversal only at the following open");
assert.equal(resampleDays(prices).length, 110);
assert.equal(resampleDays(prices.filter((_, i) => i !== 1)).length, 109);
assert.equal(lowerBound(prices, entryTime, "openTime"), 101 * 24);
const pass = { netReturn: 0.02, trades: 40, withoutBestThree: 0.005, maxRealizedDrawdown: 0.01 };
assert(dailyHistoricalGate({ train: pass, validation: pass, test: pass, validationStress: pass, testStress: pass }));
assert(!dailyHistoricalGate({ train: pass, validation: pass, test: { ...pass, withoutBestThree: -0.01 }, validationStress: pass, testStress: pass }));
console.log("multi-horizon: signals, chronology, liquidity, funding notional, missing data, conflicts and gates passed");
