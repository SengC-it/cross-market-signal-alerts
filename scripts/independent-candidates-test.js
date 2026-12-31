import assert from "node:assert/strict";
import { candidateContext, evaluateIndependentCandidates, INDEPENDENT_CANDIDATES } from "../lib/strategies/independent-candidates.js";
import { HOUR, resampleCompleteFourHours, simulateCandidateTrade, portfolioMetrics, historicalCandidateGate } from "../lib/backtest/independent-candidates.js";

const candles = Array.from({ length: 201 }, (_, i) => ({
  openTime: i * 4 * HOUR, open: 100, high: 101, low: 99, close: 100, quoteVolume: 20_000_000
}));
candles[200] = { ...candles[200], open: 99, high: 102, low: 95, close: 101 };
const signals = evaluateIndependentCandidates(candles, 200);
assert(signals.some((s) => s.strategyId === "failed_channel_break_reversal_v1" && s.direction === "LONG"));
const future = [...candles, { ...candles[200], close: 1_000_000 }];
assert.deepEqual(evaluateIndependentCandidates(future, 200, candidateContext(future)), signals,
  "future candles cannot change a historical signal");
assert.deepEqual(evaluateIndependentCandidates(candles, 199), [], "require warmup");
assert.deepEqual(evaluateIndependentCandidates(candles.map((c) => ({ ...c, quoteVolume: 1 })), 200), [],
  "illiquid symbols cannot pass");

const entryTime = 804 * HOUR;
const prices = Array.from({ length: 24 }, (_, i) => ({
  openTime: entryTime + i * HOUR, open: 100, high: 101, low: 99, close: 100, quoteVolume: 1e8
}));
const funding = Array.from({ length: 6 }, (_, i) => ({ fundingTime: entryTime + (i * 8 - 8) * HOUR, fundingRate: 0.001 }));
const args = { symbol: "ANYUSDT", signal: { strategyId: INDEPENDENT_CANDIDATES[0].id, direction: "LONG", stopPct: 0.02 },
  signalTime: entryTime - 4 * HOUR, prices, funding, priceIndex: 0 };
const trade = simulateCandidateTrade(args);
assert.equal(trade.entryTime, entryTime, "enter after the signal has closed");
assert.equal(trade.exitTime, entryTime + 24 * HOUR);
assert.equal(trade.fundingReturn, -0.003, "charge funding at every held settlement");
assert(Math.abs(trade.netReturn + 0.0054) < 1e-10, "include fees/slippage and funding");
assert.equal(simulateCandidateTrade({ ...args, funding: [] }), null);
assert.equal(simulateCandidateTrade({ ...args, funding: [funding[0], {
  fundingTime: entryTime + 100 * HOUR, fundingRate: 0.001
}] }), null, "a funding outage must not be silently counted as zero funding");
assert.equal(simulateCandidateTrade({ ...args, prices: prices.filter((_, i) => i !== 5) }), null);
const both = prices.map((p) => ({ ...p }));
both[0].high = 104;
both[0].low = 97;
assert.equal(simulateCandidateTrade({ ...args, prices: both }).exitPrice, 98, "stop takes priority over target");
both[0].open = 100;
both[1].open = 95;
both[1].low = 94;
both[0].low = 99;
both[0].high = 101;
assert.equal(simulateCandidateTrade({ ...args, prices: both }).exitPrice, 95, "adverse gap fills below stop");
assert.equal(resampleCompleteFourHours(prices).length, 6);
assert.equal(resampleCompleteFourHours(prices.filter((_, i) => i !== 1)).length, 5);
const overlapping = ["AAAUSDT", "BBBUSDT", "CCCUSDT"].map((symbol) => ({ ...trade, symbol }));
const metrics = portfolioMetrics(overlapping, entryTime, entryTime + 7 * 24 * HOUR);
assert.equal(metrics.trades, 2, "portfolio admits at most two concurrent positions");
assert(metrics.netReturn < 0 && metrics.weeklyMeanLowerBound < 0);
assert.equal(portfolioMetrics(overlapping, entryTime, trade.exitTime).trades, 0, "purge boundary-crossing trades");
const pass = { netReturn: 0.1, trades: 150, weeklyMeanLowerBound: 0.001, withoutBestThree: 0.01 };
assert(historicalCandidateGate({ train: pass, validation: pass, test: pass, stress: pass }));
assert(!historicalCandidateGate({ train: pass, validation: pass, test: { ...pass, weeklyMeanLowerBound: -0.001 }, stress: pass }));
assert(!historicalCandidateGate({ train: pass, validation: pass, test: pass, stress: { ...pass, netReturn: -0.01 } }));
console.log("independent candidates: timing, liquidity, costs, funding, gaps, execution conflicts, exposure and gates passed");
