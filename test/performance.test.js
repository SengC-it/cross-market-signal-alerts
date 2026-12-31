import test from "node:test";
import assert from "node:assert/strict";
import { removeLargestWinner, summarizePerformance } from "../lib/performance.js";

function closed(netReturn, symbol = "BTCUSDT", overrides = {}) {
  return {
    status: "closed",
    netReturn,
    rawReturn: netReturn + 0.002,
    tradingCost: 0.002,
    fundingReturn: 0,
    symbol,
    ...overrides
  };
}

test("realized metrics exclude unresolved trades", () => {
  const summary = summarizePerformance([
    closed(0.04),
    closed(-0.02),
    { status: "open_unresolved", markedReturn: 0.5, tradingCost: 0.002, fundingReturn: 0, symbol: "ETHUSDT" }
  ]);
  assert.equal(summary.realized.trades, 2);
  assert.equal(summary.realized.winRate, 0.5);
  assert.equal(summary.open.trades, 1);
  assert.equal(summary.open.averageMarkedReturn, 0.5);
});

test("calculates payoff profit factor drawdown and losing streak", () => {
  const summary = summarizePerformance([closed(0.04), closed(-0.02), closed(-0.01), closed(0.01)]);
  assert.ok(Math.abs(summary.realized.payoffRatio - 5 / 3) < 1e-12);
  assert.ok(Math.abs(summary.realized.profitFactor - 5 / 3) < 1e-12);
  assert.equal(summary.realized.maxConsecutiveLosses, 2);
  assert.ok(Math.abs(summary.realized.maxDrawdown - -0.0298) < 1e-12);
});

test("reports compounded return expectancy and trade sequence Sharpe", () => {
  const summary = summarizePerformance([closed(0.04), closed(-0.02), closed(-0.01), closed(0.01)]);
  const expectedCompound = 1.04 * 0.98 * 0.99 * 1.01 - 1;
  assert.ok(Math.abs(summary.realized.compoundReturn - expectedCompound) < 1e-12);
  assert.ok(Math.abs(summary.realized.expectancy - 0.005) < 1e-12);
  assert.ok(summary.realized.tradeSequenceSharpe > 0);
  assert.equal(summary.realized.sharpeConvention, "mean_trade_return/sample_stdev*sqrt(trades)");
});

test("totals trading costs and funding separately", () => {
  const summary = summarizePerformance([
    closed(0.03, "BTCUSDT", { tradingCost: 0.002, fundingReturn: -0.001 }),
    closed(-0.01, "ETHUSDT", { tradingCost: 0.004, fundingReturn: 0.002 }),
    { status: "open_unresolved", markedReturn: 0.02, tradingCost: 0.004, fundingReturn: -0.001, symbol: "SOLUSDT" }
  ]);
  assert.equal(summary.realized.totalTradingCost, 0.006);
  assert.equal(summary.realized.totalFundingReturn, 0.001);
  assert.equal(summary.open.totalTradingCost, 0.004);
  assert.equal(summary.open.totalFundingReturn, -0.001);
});

test("calculates marked signal-sequence equity without treating it as leveraged portfolio equity", () => {
  const summary = summarizePerformance([
    closed(0.1),
    { status: "open_unresolved", markedReturn: -0.05, symbol: "ETHUSDT" }
  ]);
  assert.ok(Math.abs(summary.markedSignalSequenceReturn - (1.1 * 0.95 - 1)) < 1e-12);
  assert.equal(summary.markedReturnConvention, "sequential_equal_weight_signal_returns_not_account_equity");
});

test("reports largest profitable symbol concentration", () => {
  const summary = summarizePerformance([
    closed(0.04, "BTCUSDT"),
    closed(0.01, "BTCUSDT"),
    closed(0.03, "ETHUSDT"),
    closed(-0.02, "SOLUSDT")
  ]);
  assert.ok(Math.abs(summary.concentration.largestPositiveSymbolShare - 0.625) < 1e-12);
  assert.equal(summary.concentration.largestPositiveSymbol, "BTCUSDT");
});

test("removes exactly the largest realized winner", () => {
  const trades = [closed(0.01), closed(0.05), closed(-0.02), { status: "open_unresolved", markedReturn: 0.2 }];
  const reduced = removeLargestWinner(trades);
  assert.deepEqual(reduced.map((trade) => trade.netReturn ?? trade.markedReturn), [0.01, -0.02, 0.2]);
});

test("handles no closed trades without manufacturing realized results", () => {
  const summary = summarizePerformance([{ status: "open_unresolved", markedReturn: 0.01, symbol: "BTCUSDT" }]);
  assert.equal(summary.realized.trades, 0);
  assert.equal(summary.realized.winRate, null);
  assert.equal(summary.realized.profitFactor, null);
  assert.equal(summary.realized.tradeSequenceSharpe, null);
});
