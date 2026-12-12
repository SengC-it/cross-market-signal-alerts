// Research-only, unlevered spot portfolio. All decisions use completed daily bars.
export const DAY_MS = 86_400_000;
export const ROTATION_CANDIDATES = Object.freeze([
  { id: "momentum_30_regime_200", family: "momentum", lookback: 30, regime: 200 },
  { id: "momentum_90_regime_200", family: "momentum", lookback: 90, regime: 200 },
  { id: "momentum_90_regime_100", family: "momentum", lookback: 90, regime: 100 },
  { id: "reversal_3_regime_200", family: "reversal", lookback: 3, regime: 200 },
  { id: "reversal_7_regime_200", family: "reversal", lookback: 7, regime: 200 },
  { id: "reversal_7_regime_100", family: "reversal", lookback: 7, regime: 100 }
].map((candidate) => Object.freeze({
  ...candidate, rebalanceDays: 7, liquidityRank: 50, minDailyQuoteVolume: 10_000_000,
  positions: 5, maxWeight: 0.2, targetAnnualVolatility: 0.3,
  feePerSide: 0.001, slippagePerSide: 0.001
})));

// A separate follow-up experiment: liquid, established trends, not pump chasing.
// V1's historical holdout has already been inspected; V2 is exploratory research.
export const DEFENSIVE_ROTATION_CANDIDATES = Object.freeze([
  { id: "quality_momentum_90_btc_100", family: "quality_momentum", lookback: 90, regime: 100 },
  { id: "quality_momentum_90_btc_200", family: "quality_momentum", lookback: 90, regime: 200 },
  { id: "quality_momentum_180_btc_100", family: "quality_momentum", lookback: 180, regime: 100 },
  { id: "quality_momentum_180_btc_200", family: "quality_momentum", lookback: 180, regime: 200 },
  { id: "trend_pullback_7_btc_100", family: "trend_pullback", lookback: 7, regime: 100 },
  { id: "trend_pullback_7_btc_200", family: "trend_pullback", lookback: 7, regime: 200 }
].map((candidate) => Object.freeze({
  ...ROTATION_CANDIDATES[0], ...candidate, liquidityRank: 20, ownTrend: 100,
  validationSharpeFloor: 0.5
})));

const mean = (values) => values.reduce((a, b) => a + b, 0) / values.length;

export function prepareRotationData(series) {
  const data = new Map();
  for (const [symbol, rows] of Object.entries(series)) {
    const bars = new Map();
    for (const bar of rows) {
      if (!Number.isFinite(bar.time) || bar.time % DAY_MS !== 0
        || ![bar.open, bar.close].every((x) => Number.isFinite(x) && x > 0)
        || !Number.isFinite(bar.quoteVolume) || bar.quoteVolume < 0 || bars.has(bar.time)) {
        throw new Error(`Invalid or duplicate daily candle: ${symbol} ${bar.time}`);
      }
      bars.set(bar.time, bar);
    }
    data.set(symbol, bars);
  }
  return data;
}

function trailing(bars, time, count) {
  const rows = [];
  for (let offset = count - 1; offset >= 0; offset--) {
    const bar = bars?.get(time - offset * DAY_MS);
    if (!bar) return null;
    rows.push(bar);
  }
  return rows;
}

export function rotationTargets(data, signalTime, model) {
  const benchmark = trailing(data.get("BTCUSDT"), signalTime, model.regime);
  if (!benchmark || benchmark.at(-1).close <= mean(benchmark.map((b) => b.close))) return {};
  const pool = [];
  for (const [symbol, bars] of data) {
    const rows = trailing(bars, signalTime, Math.max(91, model.lookback + 1, model.ownTrend || 0));
    if (!rows) continue;
    const volume = mean(rows.slice(-20).map((b) => b.quoteVolume));
    if (volume < model.minDailyQuoteVolume) continue;
    const returns = rows.slice(-21).slice(1).map((b, i) => b.close / rows.slice(-21)[i].close - 1);
    const average = mean(returns);
    const volatility = Math.sqrt(mean(returns.map((r) => (r - average) ** 2)));
    if (volatility < 0.002 || !Number.isFinite(volatility)) continue;
    const momentum = rows.at(-1).close / rows.at(-1 - model.lookback).close - 1;
    const ownTrendPassed = !model.ownTrend || rows.at(-1).close > mean(rows.slice(-model.ownTrend).map((b) => b.close));
    const longMomentum = rows.at(-1).close / rows.at(-91).close - 1;
    pool.push({ symbol, volume, momentum, volatility, ownTrendPassed, longMomentum });
  }
  const liquid = pool.sort((a, b) => b.volume - a.volume || a.symbol.localeCompare(b.symbol))
    .slice(0, model.liquidityRank);
  const isMomentum = model.family === "momentum" || model.family === "quality_momentum";
  const score = (p) => model.family === "quality_momentum" ? p.momentum / p.volatility : p.momentum;
  const candidates = liquid.filter((p) => p.ownTrendPassed
    && (model.family !== "trend_pullback" || p.longMomentum > 0)
    && (isMomentum ? p.momentum > 0 : p.momentum < 0))
    .sort((a, b) => (isMomentum ? score(b) - score(a) : score(a) - score(b))
      || a.symbol.localeCompare(b.symbol)).slice(0, model.positions);
  // Per-position volatility scaling, with unused allocation kept in cash.
  return Object.fromEntries(candidates.map((p) => [p.symbol, Math.min(
    model.maxWeight, model.targetAnnualVolatility / (p.volatility * Math.sqrt(365) * model.positions)
  )]));
}

export function rotationTurnover(before, after) {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .reduce((sum, symbol) => sum + Math.abs((after[symbol] || 0) - (before[symbol] || 0)), 0);
}

export function backtestRotation({ data, model, start, end, costMultiplier = 1 }) {
  const startTime = Date.parse(start);
  const endTime = Date.parse(end);
  let weights = {};
  let equity = 1;
  let peak = 1;
  let maxDrawdown = 0;
  let costTotal = 0;
  let turnoverTotal = 0;
  let rebalanceCount = 0;
  const daily = [];
  const failures = [];
  for (let time = startTime; time < endTime; time += DAY_MS) {
    const signalTime = time - DAY_MS;
    const benchmark = data.get("BTCUSDT")?.get(time);
    const nextBenchmark = data.get("BTCUSDT")?.get(time + DAY_MS);
    if (!benchmark || !nextBenchmark) throw new Error(`Missing benchmark execution bar: ${new Date(time).toISOString()}`);
    const before = equity;
    const regimeRows = trailing(data.get("BTCUSDT"), signalTime, model.regime);
    const regimeOff = !regimeRows || regimeRows.at(-1).close <= mean(regimeRows.map((b) => b.close));
    // Fixed UTC weekly schedule, plus daily risk-off exit.
    const weekly = Math.floor(time / DAY_MS) % model.rebalanceDays === 0;
    const exits = Object.keys(weights).filter((symbol) => {
      if (!model.ownTrend) return false;
      const rows = trailing(data.get(symbol), signalTime, model.ownTrend);
      return !rows || rows.at(-1).close <= mean(rows.map((b) => b.close));
    });
    if (weekly || regimeOff || exits.length) {
      const targets = weekly || regimeOff ? rotationTargets(data, signalTime, model) : { ...weights };
      for (const symbol of exits) delete targets[symbol];
      for (const symbol of Object.keys(targets)) {
        // Signal is frozen before checking execution; never replace an unfillable pick.
        if (!data.get(symbol).has(time)) delete targets[symbol];
      }
      const turnover = rotationTurnover(weights, targets);
      const cost = turnover * (model.feePerSide + model.slippagePerSide) * costMultiplier;
      equity *= 1 - cost;
      costTotal += before * cost;
      turnoverTotal += turnover;
      if (turnover > 0) rebalanceCount++;
      weights = targets;
    }
    const exposure = Object.values(weights).reduce((a, b) => a + b, 0);
    let portfolioReturn = 0;
    const growth = {};
    for (const [symbol, weight] of Object.entries(weights)) {
      const bars = data.get(symbol);
      const entry = bars.get(time);
      const exit = bars.get(time + DAY_MS);
      // A held asset disappearing is a total loss, never a free last-price liquidation.
      const change = entry && exit ? exit.open / entry.open - 1 : -1;
      if (!entry || !exit) failures.push({ symbol, time, reason: "missing_held_bar_total_loss" });
      portfolioReturn += weight * change;
      growth[symbol] = weight * (1 + change);
    }
    equity *= 1 + portfolioReturn;
    weights = Object.fromEntries(Object.entries(growth).filter(([, value]) => value > 0)
      .map(([symbol, value]) => [symbol, value / (1 + portfolioReturn)]));
    peak = Math.max(peak, equity);
    maxDrawdown = Math.min(maxDrawdown, equity / peak - 1);
    daily.push({ time, equity, return: equity / before - 1, exposure });
  }
  // Liquidate at the final open so the period includes both sides' costs.
  const finalCost = Object.values(weights).reduce((a, b) => a + b, 0)
    * (model.feePerSide + model.slippagePerSide) * costMultiplier;
  costTotal += equity * finalCost;
  turnoverTotal += Object.values(weights).reduce((a, b) => a + b, 0);
  equity *= 1 - finalCost;
  if (daily.length) {
    const previous = daily.length > 1 ? daily.at(-2).equity : 1;
    daily.at(-1).equity = equity;
    daily.at(-1).return = equity / previous - 1;
    maxDrawdown = Math.min(maxDrawdown, equity / peak - 1);
  }
  const returns = daily.map((d) => d.return);
  const average = returns.length ? mean(returns) : 0;
  const deviation = returns.length ? Math.sqrt(mean(returns.map((r) => (r - average) ** 2))) : 0;
  const positive = returns.filter((r) => r > 0).reduce((a, b) => a + b, 0);
  const negative = -returns.filter((r) => r < 0).reduce((a, b) => a + b, 0);
  return {
    start, end, totalReturn: equity - 1, annualizedReturn: equity ** (365 / Math.max(1, daily.length)) - 1,
    maxDrawdown, sharpe: deviation ? average / deviation * Math.sqrt(365) : 0,
    dailyProfitFactor: negative ? positive / negative : null,
    activeDays: daily.filter((d) => d.exposure > 0).length, rebalanceCount,
    turnover: turnoverTotal, costInInitialEquity: costTotal, dataFailures: failures, daily
  };
}

export function selectRotationCandidate(results) {
  // Never accept holdout statistics here; select using train + validation only.
  const eligible = results.filter((r) => r.train.totalReturn > 0 && r.validation.totalReturn > 0
    && r.validation.sharpe >= (r.model.validationSharpeFloor || 0)
    && r.train.maxDrawdown > -0.4 && r.validation.maxDrawdown > -0.3
    && r.train.rebalanceCount >= 20 && r.validation.rebalanceCount >= 10
    && r.train.dataFailures.length === 0 && r.validation.dataFailures.length === 0);
  return eligible.sort((a, b) => b.validation.sharpe - a.validation.sharpe
    || a.model.id.localeCompare(b.model.id))[0] || null;
}
