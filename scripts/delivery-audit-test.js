import assert from "node:assert/strict";
import { clearflow14Decision } from "../lib/clearflow-14.js";
import { clearflowDecision } from "../lib/clearflow-180.js";
import { runDailyChannelScan } from "../lib/daily-channel-alerts.js";
import { fundingWindowOpen, deliveryBenchmark, reviewFundingCarryV2PaperRun } from "../lib/funding-carry-v2-paper.js";
import { buildForwardStrategyPerformance, buildSignalPerformanceSnapshot } from "../lib/performance-summary.js";

const day = 86400000, hour = 3600000, cutoff = Date.UTC(2026, 11, 12);
const data = new Map([["BTCUSDT", new Map(Array.from({ length: 102 }, (_, i) => [cutoff - i * day, { close: 100 + i }]))]]);
for (const decide of [clearflow14Decision, clearflowDecision]) {
  const first = decide({ data, cutoff, previous: { targets: [{ symbol: "AAAUSDT", targetWeight: 0.1 }] } });
  assert.equal(first.event, "risk_off");
  for (const email_status of ["pending", "failed", "sending", "sent"]) {
    const next = decide({ data, cutoff: cutoff + day, previous: { targets: [], email_status, diagnostics: first } });
    assert.equal(next.shouldEmail, email_status !== "sent");
    assert.deepEqual(next.exits, email_status === "sent" ? [] : ["AAAUSDT"]);
  }
}

const bars = Array.from({ length: 110 }, (_, i) => ({
  openTime: cutoff - (110 - i) * day, open: 100, high: 101, low: 99, close: i === 109 ? 80 : 100, volume: 1e6
}));
for (const offset of [60000, 2 * hour]) {
  const result = await runDailyChannelScan({ dryRun: true }, {
    clock: () => cutoff + offset, configured: () => true, fetchRun: async () => null,
    fetchRuns: async () => [{ email_status: "sent", diagnostics: { entries: [{ asset: "BTCUSDT", entryKey: "x", reservedUntil: cutoff + day }] } }],
    getSymbols: async () => { throw Error("universe unavailable"); },
    getCandles: async symbol => { assert.equal(symbol, "BTCUSDT"); return bars; }
  });
  assert.equal(result.exits.length, 1);
  assert.equal(result.entries.length, 0);
}

const run = { rebalance_time: new Date(cutoff).toISOString(), email_sent_at: new Date(cutoff + 2000).toISOString(),
  targets: [{ symbol: "X", direction: 1, side: "LONG", referencePrice: 100, stopLoss: 95, targetWeight: 0.1,
    maxHoldingHours: 2, nextFundingTime: cutoff + 2 * hour, expectedExitTime: new Date(cutoff + 2 * hour).toISOString() }] };
assert(fundingWindowOpen(run, cutoff + hour));
assert(!fundingWindowOpen(run, cutoff + 2 * hour));
assert(!fundingWindowOpen({ ...run, review: { status: "reviewed" } }, cutoff));
const candle = (i, low) => ({ openTime: cutoff + i * hour, open: 100 + i, high: 105, low, close: 102 });
const review = series => reviewFundingCarryV2PaperRun({ run, now: cutoff + 5 * hour, hourlyCandlesBySymbol: new Map([["X", series]]) });
assert.equal(review([candle(0, 90)]).positions[0].exitReason, "atr_stop");
assert.equal(review([candle(1, 99), candle(2, 100)]).status, "pending");
assert.equal(review([candle(0, 99), candle(2, 100)]).status, "pending");
assert.equal(review([candle(0, 99), candle(1, 99), candle(2, 100)]).status, "pending");
const positions = [{ symbol: "X", side: "LONG", exitPrice: 110, exitTime: new Date(cutoff + 12 * 60000).toISOString(), tradingCost: 0.0012 }];
const marks = await deliveryBenchmark(run, { positions }, new Map([["X", []]]), async () => [{ openTime: cutoff + 60000, open: 100 }]);
assert.deepEqual(marks.map(m => m.status), ["modeled", "missing_price", "expired", "expired"]);
assert(Math.abs(marks[0].netReturn - 0.00988) < 1e-10);
const signals = [{ signal_key: "one", strategy_id: "legacy", payload: { review: { status: "reviewed", returnPct: 0.01, netOfCosts: false } } }];
assert.match(buildSignalPerformanceSnapshot({ signals }).basis, /未确认扣费/);
assert.equal(buildForwardStrategyPerformance({ emailNotifications: signals }).legacyProduction.netReturn, null);
console.log("Delivery and review integrity checks passed");

import { routeLiveSignals } from "../lib/production-signal-policy.js";
import { sendV33PaperEmailIfNeeded, V34_MODEL } from "../lib/v3-3-paper.js";
const routed = routeLiveSignals({
  strengthObservationEmailEnabled: true,
  candidates: [
    { signalKey: "extension", strategyId: "dynamic_relative_strength_breakout", signalVariant: "STRONG_EXTENSION_10_15" },
    { signalKey: "weak", strategyId: "dynamic_relative_weakness_breakdown" }
  ]
});
assert.deepEqual(routed.shadowOnlySignals.map(s => s.signalKey), ["extension", "weak"]);
assert.deepEqual(routed.emailCandidates.map(s => s.signalKey), []);
assert.equal((await sendV33PaperEmailIfNeeded({ modelId: V34_MODEL.id })).emailStatus, "suppressed");
