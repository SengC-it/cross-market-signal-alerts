import assert from "node:assert/strict";
import test from "node:test";

import {
  evaluateContinuationCandidate,
  evaluatePullbackCandidate,
  evaluateReversalCandidate
} from "../lib/ranked-strategies.js";

const HOUR = 3_600_000;
const START = Date.UTC(2026, 0, 1);

function hourlySeries({ latestClose = 109, latestVolume = 175, baseClose = 100, futureShock = false } = {}) {
  const rows = Array.from({ length: 50 }, (_, index) => {
    const close = index === 49 ? latestClose : baseClose;
    return {
      openTime: START + index * HOUR,
      open: index === 49 ? (latestClose > baseClose ? latestClose - 1 : latestClose + 1) : baseClose,
      high: index === 49 ? Math.max(latestClose, baseClose) + 1 : baseClose * 1.001,
      low: index === 49 ? Math.min(latestClose, baseClose) - 1 : baseClose * 0.999,
      close,
      volume: index === 49 ? latestVolume : 100,
      quoteVolume: 500_000
    };
  });
  if (futureShock) rows.push({ openTime: START + 50 * HOUR, open: 100, high: 1000, low: 1, close: 900, volume: 1e9, quoteVolume: 1e12 });
  return rows;
}

function context(overrides = {}) {
  return {
    symbol: "TESTUSDT",
    segment: "mature_alt",
    decisionTime: START + 50 * HOUR,
    candles1h: hourlySeries(),
    candles4h: [],
    benchmarkMomentum24h: -0.01,
    btcMomentumAcceleration: 0,
    ...overrides
  };
}

test("continuation ignores unclosed future candles and produces a stable key", () => {
  const params = { momentumMin: 0.04, momentumMax: 0.12, relativeMin: 0.04, volumeMin: 1.2, volumeMax: 3, proximityPct: 0.01 };
  const base = evaluateContinuationCandidate(context(), { direction: "LONG", ...params });
  const future = evaluateContinuationCandidate(context({ candles1h: hourlySeries({ futureShock: true }) }), { direction: "LONG", ...params });
  assert.equal(base.passed, true);
  assert.equal(future.passed, true);
  assert.equal(future.candidateKey, base.candidateKey);
  assert.deepEqual(future.rawFeatures, base.rawFeatures);
  assert.equal(base.strategyId, "ranked_relative_strength_continuation");
  assert.equal(base.executionPlan.entryReference, 109);
  assert.equal(base.executionPlan.rewardRiskRatio, 1.5);
});

test("continuation supports a mirrored short candidate", () => {
  const result = evaluateContinuationCandidate(context({
    candles1h: hourlySeries({ latestClose: 91, latestVolume: 325 }),
    benchmarkMomentum24h: 0.01
  }), {
    direction: "SHORT",
    momentumMin: -0.12,
    momentumMax: -0.04,
    relativeMax: -0.04,
    volumeMin: 2,
    volumeMax: 4,
    proximityPct: 0.01
  });
  assert.equal(result.passed, true);
  assert.equal(result.direction, "SHORT");
});

test("pullback requires a 4h trend, support proximity, and 1h recovery confirmation", () => {
  const candles4h = Array.from({ length: 30 }, (_, index) => ({
    openTime: START - (30 - index) * 4 * HOUR,
    open: 100 + index,
    high: 101 + index,
    low: 99 + index,
    close: 100 + index,
    volume: 100,
    quoteVolume: 1
  }));
  const candles1h = hourlySeries({ latestClose: 120, latestVolume: 120, baseClose: 119 });
  const passed = evaluatePullbackCandidate(context({ candles1h, candles4h }), {
    direction: "LONG",
    emaPeriod: 20,
    maxDistanceAtr: 1,
    confirmationVolumeMin: 1
  });
  assert.equal(passed.passed, true);
  assert.equal(passed.strategyId, "ranked_trend_pullback");

  const noConfirmation = evaluatePullbackCandidate(context({ candles1h: hourlySeries({ latestClose: 118, latestVolume: 120, baseClose: 119 }), candles4h }), {
    direction: "LONG",
    emaPeriod: 20,
    maxDistanceAtr: 1,
    confirmationVolumeMin: 1
  });
  assert.equal(noConfirmation.passed, false);
  assert.ok(noConfirmation.rejectionReasons.includes("missing_recovery_confirmation"));
});

test("reversal requires an extreme state and blocks longs while BTC downside accelerates", () => {
  const rows = Array.from({ length: 40 }, (_, index) => {
    const close = index === 39 ? 64 : 100 - index;
    return { openTime: START + index * HOUR, open: index === 39 ? 61 : close + 0.5, high: close + 1, low: close - 1, close, volume: 100, quoteVolume: 1 };
  });
  const params = { direction: "LONG", rsiExtreme: 30, atrDeviationMin: 1.5, confirmationAtr: 0.25 };
  const passed = evaluateReversalCandidate(context({ decisionTime: START + 40 * HOUR, candles1h: rows }), params);
  assert.equal(passed.passed, true);
  assert.equal(passed.strategyId, "ranked_extreme_reversal");

  const blocked = evaluateReversalCandidate(context({ decisionTime: START + 40 * HOUR, candles1h: rows, btcMomentumAcceleration: -0.03 }), params);
  assert.equal(blocked.passed, false);
  assert.ok(blocked.rejectionReasons.includes("btc_downside_accelerating"));
});

test("each strategy family has a distinct candidate identity", () => {
  const continuation = evaluateContinuationCandidate(context(), { direction: "LONG", momentumMin: 0.04, momentumMax: 0.12, relativeMin: 0.04, volumeMin: 1.2, volumeMax: 3, proximityPct: 0.01 });
  assert.notEqual(continuation.strategyId, "ranked_trend_pullback");
  assert.notEqual(continuation.strategyId, "ranked_extreme_reversal");
  assert.match(continuation.candidateKey, /^TESTUSDT:ranked_relative_strength_continuation:LONG:/);
});
