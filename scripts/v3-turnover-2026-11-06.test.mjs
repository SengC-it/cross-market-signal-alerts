import assert from "node:assert/strict";
import { test } from "node:test";
import { costBound, netBoundary } from "./v3-turnover-2026-11-06.mjs";

const week = 168 * 3600_000;
const old = { start: 0, end: week, status: "reviewed", exitReason: "time_exit", legs: [
  { symbol: "BTCUSDT", side: "LONG", quantity: 1, exitPrice: 10, cost: 0.04 },
  { symbol: "ETHUSDT", side: "SHORT", quantity: 1, exitPrice: 8, cost: 0.04 },
  { symbol: "SOLUSDT", side: "SHORT", quantity: 1, exitPrice: 6, cost: 0.04 }
] };
const next = { start: week, status: "reviewed", availableLagSeconds: 900, legs: [
  { symbol: "BTCUSDT", side: "LONG", quantity: 0.5, entryPrice: 10, cost: 0.03 },
  { symbol: "ETHUSDT", side: "LONG", quantity: 1, entryPrice: 8, cost: 0.04 },
  { symbol: "SOLUSDT", side: "SHORT", quantity: 1, entryPrice: 7, cost: 0.04 }
] };

test("only matching quantity and price can net, and a delayed target stays delayed", () => {
  const result = netBoundary(old, next);
  assert.equal(result.availableLagSeconds, 900);
  assert.deepEqual(result.legs[0], { symbol: "BTCUSDT", oldSide: "LONG", newSide: "LONG",
    canceledQuantity: 0.5, price: 10, avoidedTurnover: 10, oldCostSaved: 0.01, newCostSaved: 0.015 });
  assert.deepEqual(result.legs.slice(1).map(x => x.reason), ["direction_flip", "price_mismatch"]);
});

test("early exit, missing week, cash, and floating review never net", () => {
  assert.equal(netBoundary({ ...old, exitReason: "catastrophe_stop" }, next).reason, "nonmatching_exit");
  assert.equal(netBoundary(old, { ...next, start: week * 2 }).reason, "missing_week");
  assert.equal(netBoundary(old, { ...next, legs: [] }).reason, "cash_week");
  assert.equal(netBoundary(old, { ...next, status: "pending" }).reason, "unsettled");
});

test("fee savings alone cannot produce positive net when price plus funding is nonpositive", () => {
  assert.equal(costBound(-0.5, 0.25, 1).minimumCostReductionToBreakEven, null);
  assert.equal(costBound(-0.5, 0.5, 1).canBePositiveWithNonnegativeCost, false);
  assert.deepEqual(costBound(-0.5, 0.75, 1), { zeroCostReturn: 0.25, breakEvenCost: 0.25,
    canBePositiveWithNonnegativeCost: true, minimumCostReductionToBreakEven: 0.75 });
});
