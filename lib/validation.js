import { removeLargestWinner, summarizePerformance } from "./performance.js";

const TRAINING_START = Date.UTC(2023, 0, 1);
const VALIDATION_START = Date.UTC(2025, 0, 1);
const CONTAMINATED_START = Date.UTC(2026, 0, 1);
const CONTAMINATED_END = Date.UTC(2026, 6, 1);

export const DEFAULT_VALIDATION_LIMITS = Object.freeze({
  minValidationTrades: 20,
  maxDrawdownMagnitude: 0.3,
  maxPositiveSymbolShare: 0.5,
  minStressCompoundReturn: -0.3,
  maxMonteCarloNegativeProbability: 0.25,
  maxMonteCarloDrawdownP95Magnitude: 0.5,
  minNeighborPassRate: 0.6
});

export function splitTradePeriod(trade) {
  const time = Number(trade?.entryTime ?? trade?.observationStart);
  if (!Number.isFinite(time) || time < TRAINING_START) return "outside";
  if (time < VALIDATION_START) return "training";
  if (time < CONTAMINATED_START) return "validation";
  if (time < CONTAMINATED_END) return "contaminated_test";
  return "outside";
}

export function evaluateAcceptanceGates(summary, robustness, customLimits = {}) {
  const limits = { ...DEFAULT_VALIDATION_LIMITS, ...customLimits };
  const realized = summary?.realized || {};
  const failures = [];
  if ((realized.trades ?? 0) < limits.minValidationTrades) failures.push("insufficient_validation_trades");
  if (!(realized.expectancy > 0)) failures.push("expectancy_not_positive");
  if (!(realized.profitFactor > 1)) failures.push("profit_factor_not_above_one");
  if (!((robustness?.afterBestTrade?.realized?.grossReturn ?? -Infinity) >= 0)) failures.push("best_trade_dependent");
  if (Math.abs(realized.maxDrawdown ?? -Infinity) > limits.maxDrawdownMagnitude) failures.push("drawdown_limit_exceeded");
  if ((summary?.concentration?.largestPositiveSymbolShare ?? 1) > limits.maxPositiveSymbolShare) failures.push("symbol_concentration_exceeded");
  if ((robustness?.stress?.realized?.compoundReturn ?? -Infinity) < limits.minStressCompoundReturn) failures.push("stress_loss_exceeded");
  if (
    (robustness?.monteCarlo?.probabilityNegativeReturn ?? 1) > limits.maxMonteCarloNegativeProbability ||
    (robustness?.monteCarlo?.maxDrawdownP95Magnitude ?? Infinity) > limits.maxMonteCarloDrawdownP95Magnitude
  ) failures.push("monte_carlo_risk_exceeded");
  if ((robustness?.neighborPassRate ?? 0) < limits.minNeighborPassRate) failures.push("parameter_neighborhood_unstable");
  return { passed: failures.length === 0, failures, limits };
}

export function runSeededMonteCarlo(returns, { seed = 42, runs = 2000, sampleSize = returns.length } = {}) {
  const finite = returns.map(Number).filter(Number.isFinite);
  if (!finite.length || runs <= 0 || sampleSize <= 0) {
    return {
      seed,
      runs: 0,
      sampleSize: 0,
      medianReturn: null,
      returnP05: null,
      medianMaxDrawdownMagnitude: null,
      maxDrawdownP95Magnitude: null,
      probabilityNegativeReturn: null
    };
  }
  const random = mulberry32(seed >>> 0);
  const compoundReturns = [];
  const drawdownMagnitudes = [];
  let negative = 0;
  for (let run = 0; run < runs; run++) {
    const sample = [];
    for (let index = 0; index < sampleSize; index++) {
      sample.push(finite[Math.floor(random() * finite.length)]);
    }
    const result = compound(sample);
    const drawdown = Math.abs(maxDrawdown(sample));
    compoundReturns.push(result);
    drawdownMagnitudes.push(drawdown);
    if (result < 0) negative++;
  }
  compoundReturns.sort((a, b) => a - b);
  drawdownMagnitudes.sort((a, b) => a - b);
  return {
    seed,
    runs,
    sampleSize,
    medianReturn: percentile(compoundReturns, 0.5),
    returnP05: percentile(compoundReturns, 0.05),
    medianMaxDrawdownMagnitude: percentile(drawdownMagnitudes, 0.5),
    maxDrawdownP95Magnitude: percentile(drawdownMagnitudes, 0.95),
    probabilityNegativeReturn: negative / runs
  };
}

export function evaluateCandidates({
  trades = [],
  candidates = [],
  limits = {},
  seed = 42,
  monteCarloRuns = 2000
} = {}) {
  const reports = candidates.map((candidate, candidateIndex) => {
    const selected = trades.filter((trade) => candidate.predicate(trade));
    const grouped = groupByPeriod(selected);
    const neighborPassRate = evaluateNeighborPassRate({
      trades,
      candidate,
      limits,
      seed: seed + candidateIndex * 1000,
      monteCarloRuns
    });
    return {
      id: candidate.id,
      description: candidate.description || candidate.id,
      selectedTrades: selected.length,
      periods: {
        training: buildPeriodReport(grouped.training, { limits, seed: seed + candidateIndex * 10 + 1, monteCarloRuns, neighborPassRate: 1 }),
        validation: buildPeriodReport(grouped.validation, { limits, seed: seed + candidateIndex * 10 + 2, monteCarloRuns, neighborPassRate }),
        contaminated_test: buildPeriodReport(grouped.contaminated_test, { limits, seed: seed + candidateIndex * 10 + 3, monteCarloRuns, neighborPassRate: 1 })
      }
    };
  });
  const eligible = reports
    .filter((report) => report.periods.validation.gates.passed)
    .sort((a, b) => (b.periods.validation.summary.realized.expectancy ?? -Infinity) - (a.periods.validation.summary.realized.expectancy ?? -Infinity));
  return {
    recommendation: eligible[0]?.id || "stop_trading",
    recommendationBasis: "validation_only",
    candidates: reports
  };
}

function buildPeriodReport(trades, { limits, seed, monteCarloRuns, neighborPassRate }) {
  const primary = trades.map((trade) => applyCost(trade, 0.002));
  const stress = trades.map((trade) => applyCost(trade, 0.004));
  const summary = summarizePerformance(primary);
  const robustness = {
    afterBestTrade: summarizePerformance(removeLargestWinner(primary)),
    stress: summarizePerformance(stress),
    monteCarlo: runSeededMonteCarlo(
      primary.filter((trade) => trade.status === "closed").map((trade) => trade.netReturn),
      { seed, runs: monteCarloRuns }
    ),
    neighborPassRate
  };
  return {
    summary,
    robustness,
    gates: evaluateAcceptanceGates(summary, robustness, limits)
  };
}

function evaluateNeighborPassRate({ trades, candidate, limits, seed, monteCarloRuns }) {
  const neighbors = candidate.neighborPredicates || [];
  if (!neighbors.length) return 1;
  let passed = 0;
  for (let index = 0; index < neighbors.length; index++) {
    const validation = trades
      .filter((trade) => splitTradePeriod(trade) === "validation")
      .filter(neighbors[index]);
    const report = buildPeriodReport(validation, {
      limits: { ...limits, minNeighborPassRate: 0 },
      seed: seed + index,
      monteCarloRuns,
      neighborPassRate: 1
    });
    if (report.gates.passed) passed++;
  }
  return passed / neighbors.length;
}

function groupByPeriod(trades) {
  const grouped = { training: [], validation: [], contaminated_test: [], outside: [] };
  for (const trade of trades) grouped[splitTradePeriod(trade)].push(trade);
  return grouped;
}

function applyCost(trade, costRate) {
  if (trade.status === "closed") {
    const rawReturn = Number(trade.rawReturn);
    const fundingReturn = finiteOrZero(trade.fundingReturn);
    return {
      ...trade,
      tradingCost: costRate,
      netReturn: Number.isFinite(rawReturn) ? rawReturn + fundingReturn - costRate : trade.netReturn
    };
  }
  if (trade.status === "open_unresolved") {
    const rawMarkedReturn = Number(trade.rawMarkedReturn);
    const fundingReturn = finiteOrZero(trade.fundingReturn);
    return {
      ...trade,
      tradingCost: costRate,
      markedReturn: Number.isFinite(rawMarkedReturn) ? rawMarkedReturn + fundingReturn - costRate : trade.markedReturn
    };
  }
  return trade;
}

function maxDrawdown(returns) {
  let equity = 1;
  let peak = 1;
  let drawdown = 0;
  for (const value of returns) {
    equity *= 1 + value;
    peak = Math.max(peak, equity);
    drawdown = Math.min(drawdown, equity / peak - 1);
  }
  return drawdown;
}

function compound(returns) {
  return returns.reduce((equity, value) => equity * (1 + value), 1) - 1;
}

function percentile(sorted, probability) {
  if (!sorted.length) return null;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(probability * sorted.length) - 1));
  return sorted[index];
}

function mulberry32(seed) {
  return function random() {
    let value = seed += 0x6D2B79F5;
    value = Math.imul(value ^ value >>> 15, value | 1);
    value ^= value + Math.imul(value ^ value >>> 7, value | 61);
    return ((value ^ value >>> 14) >>> 0) / 4294967296;
  };
}

function finiteOrZero(value) {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : 0;
}
