import assert from "node:assert/strict";
import { buildUnifiedPerformance } from "../lib/unified-performance.js";

const run = {
  model_id: "funding_carry_perp_reversion_ema100_v2",
  email_status: "sent", email_sent_at: "2026-12-01T00:00:00Z", targets: [{}]
};
const review = { status: "reviewed", netOfCosts: true, returnPct: 0.1, exitTime: "2026-12-02T00:00:00Z" };
const data = buildUnifiedPerformance([
  { ...run, review: { ...review, deliveryBenchmark: [
    { delay: 0, status: "modeled", netReturn: -0.01 },
    { delay: 5, status: "expired", netReturn: 1 }
  ] } },
  { ...run, review: { ...review, returnPct: -0.05 }, email_status: "suppressed" },
  { ...run, review: { ...review, status: "pending" } },
  { ...run, review: { ...review, netOfCosts: false } },
  { ...run, review, targets: [] }
], ["EMAIL", "WEB", "SHADOW_ONLY", null].map(delivery_mode => ({
  delivery_mode, delivery_status: "sent", strategy_id: "dynamic_relative_weakness_breakdown"
})));
const fund = data.all.find(r => r.name === "Funding Carry V2");
assert.equal(fund.n, 2);
assert.equal(fund.net, 0.05);
assert.equal(fund.dd, 0);
assert.ok(Math.abs(fund.compound - 0.045) < 1e-10);
assert.equal(fund.pending, 1);
assert.equal(data.mail[0].net, 0.1);
assert.equal(data.mail[1].sent, 1);
assert.equal(data.mail.length, 2);
assert.equal(data.after[0].net, -0.01);
assert.equal(data.after[1].net, undefined);
assert.equal(data.after[2].n, 0);
