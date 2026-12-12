import assert from "node:assert/strict";
import { CARRY, ENHANCED, evaluateCandidate, planCandidate, settleWeekly } from "../lib/candidate-forward.js";
import { scanCandidate } from "../lib/candidate-scan.js";
import { buildUnifiedPerformance } from "../lib/unified-performance.js";

const H = 3600000, base = Date.UTC(2026, 11, 3), now = base + 50 * 60000;
const iso = t => new Date(t).toISOString();
const long = { symbol: "TEST", targetWeight: 0.025, stopPct: 0.1, fundingRate: -0.001,
  side: "LONG", nextFundingTime: base + 2 * H, expectedExitTime: iso(base + 48 * H) };
const source = { model_id: "source", rebalance_time: iso(base), email_status: "sent",
  email_sent_at: iso(now), targets: [long] };
Object.defineProperty(source, "review", { get() { throw Error("future information"); } });
const plan = planCandidate(CARRY, source, now);
assert.equal(plan.rebalance_time, iso(base + H));
assert.equal(plan.email_status, "suppressed");
assert.equal(plan.capital_weight, 0);
assert.equal(plan.deployment_gate_passed, false);
assert.equal(planCandidate(CARRY, source, now, [plan]), null);
assert.equal(planCandidate(CARRY, source, now + 6 * 60000), null);
for (const bad of [{ nextFundingTime: base + H }, { targetWeight: 1 }, { fundingRate: 1 }, { stopPct: NaN }]) {
  assert.equal(planCandidate(CARRY, { ...source, targets: [{ ...long, ...bad }] }, now), null);
}
const bars = [100, 105, 99].map((open, j) => ({ open, openTime: base + (j + 1) * H, high: open + 1, low: open - 1 }));
const rates = Array.from({ length: 91 }, (_, i) => ({ fundingTime: base + 2 * H + 2 - (90 - i) * 8 * H, fundingRate: i % 2 ? 0.0001 : 0.0002 }));
const evaluate = (prices, events) => evaluateCandidate(plan, null, base + 3 * H, () => prices, () => events);
assert.equal(await evaluate(bars, []), null);
const settled = await evaluate(bars, rates);
assert.equal(settled.positions[0].reason, "funding_threshold");
assert.equal(settled.positions[0].exitPrice, 99);
assert.ok(settled.returnPct < 0);
assert.equal((await evaluate([{ ...bars[0], low: 80 }], [])).positions[0].exitPrice, 90);

const targets = Array.from({ length: 6 }, (_, i) => ({
  symbol: "W" + i, side: i < 3 ? "LONG" : "SHORT", targetWeight: (i < 3 ? 1 : -1) / 6
}));
const weekly = { model_id: "weekly", targets, rebalance_time: iso(base) };
const run = planCandidate(ENHANCED, weekly, now);
assert.equal(planCandidate(ENHANCED, weekly, base + H), null);
const prices = new Map(), funding = new Map();
for (const t of targets) {
  prices.set(t.symbol, Array.from({ length: 169 }, (_, i) => ({ openTime: base + (i + 1) * H, open: 100 })));
  funding.set(t.symbol, Array.from({ length: 21 }, (_, i) => ({ fundingTime: base + (i + 1) * 8 * H, fundingRate: 0 })));
}
const first = settleWeekly(run, null, prices, funding);
assert.ok(Math.abs(first.returnPct + 0.0012) < 1e-10);
const prior = { review: { ...first, exitTime: run.rebalance_time } };
assert.ok(Math.abs(settleWeekly(run, prior, prices, funding).returnPct) < 1e-10);
funding.get("W0").pop();
assert.throws(() => settleWeekly(run, null, prices, funding), /funding/);

const batch = { group: "v3-paper", modelId: "weekly", rebalanceTime: iso(base) };
const records = [];
const deps = { history: async () => records, source: async () => weekly, clock: () => now,
  record: async row => records.push(row) };
assert.equal(await scanCandidate(batch, true, deps), "skipped");
assert.equal(records.length, 0);
assert.equal(await scanCandidate(batch, false, deps), "recorded");
assert.equal(await scanCandidate(batch, false, deps), "idle");
assert.equal(records.length, 1);
const board = buildUnifiedPerformance(records, []);
assert.equal(board.all.find(r => r.name === "V3.1 Enhanced · 前向").pending, 1);
assert.equal(board.mail.length, 0);
let patch;
assert.equal(await scanCandidate(batch, false, { ...deps, clock: () => base + 170 * H,
  evaluate: async () => first, update: async p => { patch = p; } }), "reviewed");
assert.equal(patch.modelId, ENHANCED);
assert.equal(patch.review, first);
console.log("Forward candidate tests passed");
