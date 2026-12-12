import assert from "node:assert/strict";
import { noticeEvents, sendSignalNotices } from "../lib/signal-notices.js";
import { R4, R6, R7, CARRY4, RISK, breakoutPlan, fundingSpreadPlan, planCandidate } from "../lib/candidate-forward.js";
import { scanDailyCandidates } from "../lib/candidate-scan.js";
import { buildUnifiedPerformance } from "../lib/unified-performance.js";

const day = Date.UTC(2026, 11, 12), H = 3600000, now = day + H / 4;
const iso = ms => new Date(ms).toISOString();
const bars = Array.from({ length: 169 }, (_, i) => {
  const close = i < 140 ? (i % 2 ? 105 : 91) : i === 168 ? 101 : 100;
  return { openTime: day + (i - 169) * H, close, high: close, low: close };
});
const series = new Map(["BTCUSDT", "ETHUSDT"].map(s => [s, bars]));
assert.equal(breakoutPlan(R4, series, now).targets.length, 2);
assert.equal(breakoutPlan(R6, series, now).gross_exposure, 1);
bars[0].high = bars[0].close = 110;
assert.equal(breakoutPlan(R6, series, now), null);
assert.equal(breakoutPlan(R4, series, day + H), null);
assert.throws(() => breakoutPlan(R4, new Map(), now));
const records = [];
const rates = s => Array.from({ length: 91 }, (_, i) => ({
  fundingTime: day - (91 - i) * 8 * H, fundingRate: s === "ETHUSDT" ? 0 : (i === 90 ? 0.001 : i % 2 * 0.0001)
}));
const pair = new Map(["BTCUSDT","ETHUSDT"].map(s => [s, rates(s)]));
assert.equal(fundingSpreadPlan(pair, now).targets[0].side, "SHORT");
pair.get("ETHUSDT").pop();
assert.throws(() => fundingSpreadPlan(pair, now));
const fixture = { clock: () => now, candles: async () => bars, rates, history: async () => [], record: async r => records.push(r) };
await scanDailyCandidates(true, fixture);
assert.equal(records.length, 0);
await scanDailyCandidates(false, fixture);
assert.equal(records.length, 2);
assert.ok(records.some(r => r.model_id === R7));
assert.equal(records[0].email_status, "suppressed");

const t = { symbol: "TEST", targetWeight: 0.02, side: "LONG", fundingRate: -0.002,
  stopPct: 0.1, nextFundingTime: day + 2 * H, expectedExitTime: iso(day + 24 * H) };
const src = { targets: [t], rebalance_time: iso(day), email_status: "sent", email_sent_at: iso(now) };
const prior = { rebalance_time: iso(day - H), review: { status: "reviewed" }, targets: [{ ...t, nextFundingTime: day }] };
assert.equal(planCandidate(CARRY4, src, now, [prior]), null);
assert.ok(planCandidate(CARRY4, src, now, [{ ...prior, rebalance_time: iso(day - 168 * H) }]));
const weekly = { ...src, targets: Array.from({ length: 6 }, (_, i) => ({
  symbol: "S" + i, targetWeight: i < 3 ? 1 / 6 : -1 / 6, side: i < 3 ? "LONG" : "SHORT"
})) };
const history = [1, 2].map(i => ({ ...prior, review: { status: "reviewed", netOfCosts: true, returnPct: -0.01, exitTime: iso(day - i * H) }}));
assert.ok(Math.abs(planCandidate(RISK, weekly, now, history).gross_exposure - 0.5) < 1e-8);
history[0].review.exitTime = iso(day + H);
assert.ok(Math.abs(planCandidate(RISK, weekly, now, history).gross_exposure - 1) < 1e-8);
const board = buildUnifiedPerformance(records, []);
assert.equal(board.all.find(r => r.name.includes("R4") && !r.research).pending, 1);
assert.equal(board.mail.length, 0);

const alert = { delivery_mode: "EMAIL", delivery_status: "sent", strategy_id: "dynamic_relative_weakness_breakdown",
  signal_key: "sample", asset: "TEST", sent_at: iso(day - 4 * H), payload: { validUntil: day } };
const exit = { status: "reviewed", exitTime: iso(day), exitReason: "stop_loss" };
const paper = { ...src, model_id: "funding_carry_perp_reversion_ema100_v2", email_sent_at: alert.sent_at,
  targets: [{ ...t, nextFundingTime: day }], review: { positions: [{ ...exit, symbol: t.symbol }] } };
const events = noticeEvents([alert], [paper], now);
assert.equal(events.length, 2);
assert.match(events[0].subject, /过期/);
assert.match(events[1].subject, /退出/);
assert.equal(noticeEvents([alert], [paper], now + 8 * H).length, 0);
assert.equal(noticeEvents([{ ...alert, delivery_mode: "SHADOW_ONLY" }], [{ ...paper, email_status: "suppressed" }], now).length, 0);
assert.equal(noticeEvents([], [{ ...paper, model_id: CARRY4 }], now).length, 0);
assert.equal(noticeEvents([{ ...alert, payload: { ...alert.payload, review: exit } }], [], now).length, 1);
const claims = new Set(), deliveries = [], updates = [];
const mock = { clock: () => now, alerts: async () => [alert], runs: async () => [paper],
  record: async r => assert.equal(r.targets.length, 0),
  claim: async k => !claims.has(k.modelId) && claims.add(k.modelId),
  send: async e => { deliveries.push(e); return { ok: true }; }, update: async u => updates.push(u) };
await sendSignalNotices(true, mock);
assert.equal(claims.size, 0);
await Promise.all([sendSignalNotices(false, mock), sendSignalNotices(false, mock)]);
assert.equal(deliveries.length, 2);
assert.equal(updates.filter(x => x.emailStatus === "sent").length, 2);
console.log("Candidate variants and notification safeguards passed");
