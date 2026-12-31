import test from "node:test";
import assert from "node:assert/strict";
import {
  evaluateAcceptanceGates,
  evaluateCandidates,
  runSeededMonteCarlo,
  splitTradePeriod
} from "../lib/validation.js";

function trade(netReturn, entryTime, overrides = {}) {
  return {
    status: "closed",
    symbol: "BTCUSDT",
    direction: "LONG",
    entryTime,
    rawReturn: netReturn + 0.002,
    netReturn,
    tradingCost: 0.002,
    fundingReturn: 0,
    recommendationScore: 85,
    ...overrides
  };
}

test("splits exact training validation and contaminated test boundaries", () => {
  assert.equal(splitTradePeriod(trade(0.01, Date.UTC(2023, 0, 1))), "training");
  assert.equal(splitTradePeriod(trade(0.01, Date.UTC(2024, 11, 31, 23))), "training");
  assert.equal(splitTradePeriod(trade(0.01, Date.UTC(2025, 0, 1))), "validation");
  assert.equal(splitTradePeriod(trade(0.01, Date.UTC(2025, 11, 31, 23))), "validation");
  assert.equal(splitTradePeriod(trade(0.01, Date.UTC(2026, 0, 1))), "contaminated_test");
  assert.equal(splitTradePeriod(trade(0.01, Date.UTC(2026, 6, 1))), "outside");
});

test("seeded Monte Carlo is deterministic and reports requested risk fields", () => {
  const first = runSeededMonteCarlo([0.04, -0.02, 0.01, -0.01], { seed: 42, runs: 200, sampleSize: 4 });
  const second = runSeededMonteCarlo([0.04, -0.02, 0.01, -0.01], { seed: 42, runs: 200, sampleSize: 4 });
  assert.deepEqual(first, second);
  assert.equal(first.runs, 200);
  assert.ok(Number.isFinite(first.medianReturn));
  assert.ok(Number.isFinite(first.returnP05));
  assert.ok(Number.isFinite(first.maxDrawdownP95Magnitude));
  assert.ok(first.probabilityNegativeReturn >= 0 && first.probabilityNegativeReturn <= 1);
});

test("acceptance gates reject non-positive expectancy and profit factor", () => {
  const result = evaluateAcceptanceGates({
    realized: { trades: 20, expectancy: -0.001, profitFactor: 0.9, maxDrawdown: -0.1 },
    concentration: { largestPositiveSymbolShare: 0.3 }
  }, {
    afterBestTrade: { realized: { grossReturn: 0.1 } },
    stress: { realized: { compoundReturn: 0.1 } },
    monteCarlo: { probabilityNegativeReturn: 0.1, maxDrawdownP95Magnitude: 0.2 },
    neighborPassRate: 1
  });
  assert.equal(result.passed, false);
  assert.ok(result.failures.includes("expectancy_not_positive"));
  assert.ok(result.failures.includes("profit_factor_not_above_one"));
});

test("acceptance gates reject concentration drawdown stress and best-trade dependence", () => {
  const result = evaluateAcceptanceGates({
    realized: { trades: 20, expectancy: 0.01, profitFactor: 1.2, maxDrawdown: -0.4 },
    concentration: { largestPositiveSymbolShare: 0.8 }
  }, {
    afterBestTrade: { realized: { grossReturn: -0.01 } },
    stress: { realized: { compoundReturn: -0.5 } },
    monteCarlo: { probabilityNegativeReturn: 0.4, maxDrawdownP95Magnitude: 0.6 },
    neighborPassRate: 0.4
  });
  assert.equal(result.passed, false);
  assert.ok(result.failures.includes("best_trade_dependent"));
  assert.ok(result.failures.includes("drawdown_limit_exceeded"));
  assert.ok(result.failures.includes("symbol_concentration_exceeded"));
  assert.ok(result.failures.includes("stress_loss_exceeded"));
  assert.ok(result.failures.includes("monte_carlo_risk_exceeded"));
  assert.ok(result.failures.includes("parameter_neighborhood_unstable"));
});

test("returns stop_trading instead of the least bad losing candidate", () => {
  const losingTrades = [
    trade(-0.02, Date.UTC(2025, 0, 1)),
    trade(-0.01, Date.UTC(2025, 0, 2))
  ];
  const result = evaluateCandidates({
    trades: losingTrades,
    candidates: [{ id: "all", predicate: () => true }],
    seed: 42,
    monteCarloRuns: 100
  });
  assert.equal(result.recommendation, "stop_trading");
  assert.equal(result.candidates[0].periods.validation.gates.passed, false);
});

test("never promotes a candidate using contaminated test data without validation trades", () => {
  const contaminatedWins = [
    trade(0.04, Date.UTC(2026, 0, 1)),
    trade(0.03, Date.UTC(2026, 0, 2))
  ];
  const result = evaluateCandidates({
    trades: contaminatedWins,
    candidates: [{ id: "all", predicate: () => true }],
    seed: 42,
    monteCarloRuns: 100
  });
  assert.equal(result.recommendation, "stop_trading");
  assert.ok(result.candidates[0].periods.validation.gates.failures.includes("insufficient_validation_trades"));
  assert.equal(result.candidates[0].periods.contaminated_test.summary.realized.trades, 2);
});
