import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const snapshotPath = "audit/evidence/production-snapshot.json";
const maturityPath = "artifacts/research-paper-maturity-check-2026-11-05.json";
const protocolPath = "docs/v3-turnover-2026-11-06-protocol.md";
const scriptPath = "scripts/v3-turnover-2026-11-06.mjs";
const week = 168 * 3600_000;
const modelIds = ["v3_1_residual_momentum_beta_neutral", "v3_4_unified_residual_volatility_risk"];
const near = (a, b, label) => assert.ok(Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= 1e-9, label);
const sum = (rows, get) => rows.reduce((acc, row) => acc + get(row), 0);

function reviewTotals(review) {
  const { priceReturn: price, fundingReturn: funding, tradingCost: cost, returnPct: net } = review;
  assert.ok(review.netOfCosts === true && Number.isFinite(cost) && cost >= 0, "invalid modeled cost");
  near(price + funding - cost, net, "portfolio net reconciliation");
  assert.ok(Number.isFinite(price) && Number.isFinite(funding), "missing price or funding return");
  return { price, funding, cost, net };
}

function archivedWeek(row) {
  const { review, targets } = row;
  assert.ok(row.state === "PAPER" && row.capital_weight === 0 && row.deployment_gate_passed === false);
  const start = Date.parse(row.rebalance_time);
  assert.ok(Number.isFinite(start));
  const timestamps = [row.created_at, row.diagnostics?.generatedAt].map(Date.parse);
  const availableLagSeconds = timestamps.every(Number.isFinite) ? (Math.max(...timestamps) - start) / 1000 : null;
  const result = { start, availableLagSeconds, status: review.status };
  if (review.status === "pending") return result;
  const end = Date.parse(review.exitTime);
  assert.ok(review.status === "reviewed" && Date.parse(review.entryTime) === start && end >= start && end <= start + week);
  assert.ok(Date.parse(review.reviewedAt) >= end && review.netOfCosts === true);
  if (!targets.length) {
    assert.ok(review.method === "drawdown_breaker_cash" && review.positions.length === 0 && end === start && review.returnPct === 0);
    return { ...result, end, exitReason: "breaker_cash", legs: [], price: 0, funding: 0, cost: 0, net: 0 };
  }
  const totals = reviewTotals(review);
  assert.ok(review.positions.length === targets.length && new Set(targets.map(x => x.symbol)).size === targets.length);
  assert.equal(new Set(review.positions.map(x => x.symbol)).size, targets.length);
  const legs = targets.map(target => {
    const leg = review.positions.find(x => x.symbol === target.symbol);
    assert.ok(leg && leg.side === target.side && ["LONG", "SHORT"].includes(leg.side), "unmatched review leg");
    near(leg.targetWeight, target.targetWeight, "weight mismatch");
    assert.equal(leg.entryPrice, target.referencePrice, "entry price mismatch");
    assert.ok([leg.entryPrice, leg.exitPrice].every(x => Number.isFinite(x) && x > 0));
    const weight = leg.targetWeight;
    assert.equal(Math.sign(weight), leg.side === "LONG" ? 1 : -1);
    near(leg.tradingCost, 0.0012, "unexpected model round-trip cost rate");
    const price = weight * (leg.exitPrice / leg.entryPrice - 1);
    const funding = Math.abs(weight) * leg.fundingReturn;
    const cost = Math.abs(weight) * leg.tradingCost;
    near(price, leg.priceContribution, "price contribution");
    near(funding, leg.fundingContribution, "funding contribution");
    near(price + funding - cost, leg.netContribution, "net contribution");
    return { symbol: leg.symbol, side: leg.side, quantity: Math.abs(weight) / leg.entryPrice,
      entryPrice: leg.entryPrice, exitPrice: leg.exitPrice, price, funding, cost };
  });
  for (const key of ["price", "funding", "cost"]) near(sum(legs, x => x[key]), totals[key], key);
  const exitReason = review.exitReason ?? "time_exit";
  assert.ok(exitReason === "time_exit" ? end === start + week : exitReason === "catastrophe_stop");
  return { ...result, end, exitReason, legs, ...totals };
}

export function netBoundary(previous, next) {
  const result = { from: new Date(previous.start).toISOString(), to: new Date(next.start).toISOString(),
    availableLagSeconds: next.availableLagSeconds, legs: [] };
  const reason = previous.status !== "reviewed" || next.status !== "reviewed" ? "unsettled"
    : next.start - previous.start !== week ? "missing_week"
    : !previous.legs.length || !next.legs.length ? "cash_week"
    : previous.exitReason !== "time_exit" || previous.end !== next.start ? "nonmatching_exit"
    : null;
  if (reason) return { ...result, reason };
  for (const old of previous.legs) {
    const incoming = next.legs.find(x => x.symbol === old.symbol);
    if (!incoming) continue;
    const base = { symbol: old.symbol, oldSide: old.side, newSide: incoming.side };
    if (old.side !== incoming.side || old.exitPrice !== incoming.entryPrice) {
      result.legs.push({ ...base, reason: old.side !== incoming.side ? "direction_flip" : "price_mismatch" });
      continue;
    }
    const canceledQuantity = Math.min(old.quantity, incoming.quantity);
    result.legs.push({ ...base, canceledQuantity, price: old.exitPrice,
      avoidedTurnover: 2 * canceledQuantity * old.exitPrice,
      oldCostSaved: old.cost / 2 * (canceledQuantity / old.quantity),
      newCostSaved: incoming.cost / 2 * (canceledQuantity / incoming.quantity) });
  }
  return { ...result, reason: result.legs.some(x => !x.reason) ? "matched" : "no_matching_legs" };
}

export function costBound(price, funding, cost) {
  const zeroCostReturn = price + funding;
  return { zeroCostReturn, breakEvenCost: zeroCostReturn >= 0 ? zeroCostReturn : null,
    canBePositiveWithNonnegativeCost: zeroCostReturn > 0,
    minimumCostReductionToBreakEven: zeroCostReturn >= 0 ? Math.max(0, cost - zeroCostReturn) : null };
}

function modelResult(rows) {
  const weeks = rows.map(archivedWeek).sort((a, b) => a.start - b.start);
  assert.equal(new Set(weeks.map(x => x.start)).size, weeks.length, "duplicate weeks");
  const settled = weeks.filter(x => x.status === "reviewed");
  assert.ok(settled.length);
  const boundaries = weeks.slice(1).map((next, i) => netBoundary(weeks[i], next));
  const matches = boundaries.flatMap(x => x.legs).filter(x => !x.reason);
  const modeledCostSaved = sum(matches, x => x.oldCostSaved + x.newCostSaved);
  const avoidedTurnover = sum(matches, x => x.avoidedTurnover);
  const baselineTurnover = sum(settled, x => sum(x.legs, leg => leg.quantity * (leg.entryPrice + leg.exitPrice)));
  const price = sum(settled, x => x.price);
  const funding = sum(settled, x => x.funding);
  const cost = sum(settled, x => x.cost);
  const net = sum(settled, x => x.net);
  assert.ok(modeledCostSaved <= cost && avoidedTurnover <= baselineTurnover);
  return { settled: settled.length, cashWeeks: settled.filter(x => !x.legs.length).length,
    pendingExcluded: weeks.length - settled.length,
    baseline: { price, funding, cost, net, modeledTurnover: baselineTurnover, ...costBound(price, funding, cost) },
    conditionalNetting: { matchedLegs: matches.length, modeledCostSaved, avoidedTurnover,
      boundariesAvailableByOpen: boundaries.filter(x => x.reason === "matched" && x.availableLagSeconds !== null && x.availableLagSeconds <= 0).length,
      cost: cost - modeledCostSaved, net: net + modeledCostSaved, ...costBound(price, funding, cost - modeledCostSaved) },
    boundaries };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const files = Object.fromEntries([snapshotPath, maturityPath, protocolPath, scriptPath].map(path => [path, readFileSync(path)]));
  const snapshot = JSON.parse(files[snapshotPath]);
  const maturity = JSON.parse(files[maturityPath]);
  const recent = Object.fromEntries(modelIds.map(id => {
    const rows = maturity.production.maturity.filter(x => x.model_id === id);
    assert.equal(rows.length, 1);
    const [{ review, rebalance_time: time, capital_weight: capital, deployment_gate_passed: gate, state }] = rows;
    assert.ok(review.status === "reviewed" && review.holdingHours === 168 && state === "PAPER" && capital === 0 && gate === false);
    assert.equal(Date.parse(review.exitTime) - Date.parse(time), week);
    const { price, funding, cost, net } = reviewTotals(review);
    return [id, { time, price, funding, cost, net, ...costBound(price, funding, cost) }];
  }));
  const output = { status: "RETROSPECTIVE_PAPER_COST_DIAGNOSTIC_ONLY", snapshotAt: snapshot.snapshot_at,
    sha256: Object.fromEntries(Object.entries(files).map(([path, bytes]) => [path, createHash("sha256").update(bytes).digest("hex")])),
    models: Object.fromEntries(modelIds.map(id => [id, modelResult(snapshot.paper.filter(x => x.model_id === id))])),
    recentBreakEvenOnly: recent, executionVerified: false, releaseCandidate: false };
  writeFileSync("artifacts/v3-turnover-2026-11-06.json", JSON.stringify(output, null, 2) + "\n");
}
