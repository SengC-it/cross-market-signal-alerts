import assert from "node:assert/strict";
import test from "node:test";

import { DEFAULT_SCORE_WEIGHTS, deriveCandidateScoreContext, scoreCandidate } from "../lib/candidate-score.js";

const DECISION_TIME = Date.UTC(2026, 0, 1);

function candidate(overrides = {}) {
  return {
    strategyId: "ranked_relative_strength_continuation",
    direction: "LONG",
    triggerTime: DECISION_TIME - 3_600_000,
    rawFeatures: { relativeMomentum: 0.08, volumeMultiple: 1.8 },
    executionPlan: { rewardRiskRatio: 1.5 },
    ...overrides
  };
}

function context(overrides = {}) {
  return {
    decisionTime: DECISION_TIME,
    strategyEdge: 0.7,
    marketRegimeFit: 0.7,
    entryConfirmation: 0.7,
    quoteVolume30d: 100_000_000,
    estimatedRoundTripCost: 0.002,
    fundingComplete: true,
    completedTrades: [],
    diversificationFit: 0.7,
    ...overrides
  };
}

test("score component caps add to exactly 100", () => {
  assert.equal(Object.values(DEFAULT_SCORE_WEIGHTS).reduce((sum, value) => sum + value, 0), 100);
  const scored = scoreCandidate(candidate({ executionPlan: { rewardRiskRatio: 2 } }), context({
    strategyEdge: 1,
    marketRegimeFit: 1,
    entryConfirmation: 1,
    quoteVolume30d: 1_000_000_000,
    estimatedRoundTripCost: 0,
    completedTrades: [{ closedAt: DECISION_TIME - 1, netReturn: 0.02 }],
    diversificationFit: 1
  }));
  assert.equal(scored.total, 100);
});

test("score improves monotonically without collapsing nearby candidates to one value", () => {
  const totals = Array.from({ length: 20 }, (_, index) => scoreCandidate(
    candidate(),
    context({ strategyEdge: 0.40 + index * 0.01 })
  ).total);
  assert.equal(new Set(totals).size, 20);
  assert.ok(totals.every((value, index) => index === 0 || value > totals[index - 1]));
});

test("completed-trade stability ignores trades closing after the decision time", () => {
  const baseline = scoreCandidate(candidate(), context());
  const future = scoreCandidate(candidate(), context({
    completedTrades: [{ closedAt: DECISION_TIME + 1, netReturn: 1 }]
  }));
  assert.equal(future.components.completedTradeStability, baseline.components.completedTradeStability);
  const known = scoreCandidate(candidate(), context({
    completedTrades: [{ closedAt: DECISION_TIME - 1, netReturn: 0.02 }]
  }));
  assert.ok(known.components.completedTradeStability > baseline.components.completedTradeStability);
});

test("missing liquidity cost or funding evidence is rejected instead of scored optimistically", () => {
  const scored = scoreCandidate(candidate(), context({
    quoteVolume30d: null,
    estimatedRoundTripCost: null,
    fundingComplete: false
  }));
  assert.ok(scored.rejectionReasons.includes("missing_liquidity"));
  assert.ok(scored.rejectionReasons.includes("missing_cost_estimate"));
  assert.ok(scored.rejectionReasons.includes("funding_incomplete"));
  assert.equal(scored.components.liquidityCost, 0);
});

test("raw evidence maps monotonically without using future outcomes", () => {
  const weak = deriveCandidateScoreContext(candidate({
    rawFeatures: { relativeMomentum: 0.04, volumeMultiple: 1.2 }
  }), {
    decisionTime: DECISION_TIME,
    quoteVolume30d: 100_000_000,
    estimatedRoundTripCost: 0.002,
    fundingComplete: true,
    marketRegimeFit: 0.5,
    diversificationFit: 0.5,
    completedTrades: [{ closedAt: DECISION_TIME + 1, netReturn: 10 }]
  });
  const strong = deriveCandidateScoreContext(candidate({
    rawFeatures: { relativeMomentum: 0.12, volumeMultiple: 2.0 }
  }), {
    decisionTime: DECISION_TIME,
    quoteVolume30d: 100_000_000,
    estimatedRoundTripCost: 0.002,
    fundingComplete: true,
    marketRegimeFit: 0.5,
    diversificationFit: 0.5,
    completedTrades: []
  });
  assert.ok(strong.strategyEdge > weak.strategyEdge);
  assert.ok(strong.entryConfirmation > weak.entryConfirmation);
  assert.equal(scoreCandidate(candidate(), weak).components.completedTradeStability, 5);
});
