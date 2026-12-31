import { readdir, readFile, mkdir, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { candidateContext, evaluateIndependentCandidates, INDEPENDENT_CANDIDATES, CANDIDATE_EXECUTION } from "../lib/strategies/independent-candidates.js";
import { HOUR, resampleCompleteFourHours, simulateCandidateTrade, portfolioMetrics, historicalCandidateGate } from "../lib/backtest/independent-candidates.js";

const PRICE_ROOT = ".backtest-cache/binance-vision-futures-1h";
const FUNDING_ROOT = ".backtest-cache/v3-2-funding";
const START = Date.parse("2023-01-01T00:00:00Z");
const VALIDATION = Date.parse("2025-01-01T00:00:00Z");
const TEST = Date.parse("2026-01-01T00:00:00Z");
const END = Date.parse("2026-07-01T00:00:00Z");
const output = "artifacts/independent-candidates-2026-10-25.json";
const hash = createHash("sha256");
hash.update(await readFile("lib/strategies/independent-candidates.js"));
hash.update(await readFile("lib/backtest/independent-candidates.js"));
hash.update(await readFile("scripts/research-independent-candidates.js"));
const fundingNames = (await readdir(FUNDING_ROOT)).filter((n) => n.endsWith(".json")).sort();
const symbols = [...new Set(fundingNames.map((n) => n.split("-")[0]))].filter((s) => /^[A-Z0-9]+USDT$/.test(s)).sort();
const allTrades = Object.fromEntries(INDEPENDENT_CANDIDATES.map((s) => [s.id, []]));
const coverage = [];

for (const symbol of symbols) {
  const pricesByTime = new Map();
  let months;
  try { months = await readdir(`${PRICE_ROOT}/${symbol}`, { withFileTypes: true }); }
  catch (e) { if (e.code !== "ENOENT") throw e; coverage.push({ symbol, error: "no_price_cache" }); continue; }
  for (const month of months.filter((m) => m.isDirectory()).sort((a, b) => a.name.localeCompare(b.name))) {
    for (const file of (await readdir(`${PRICE_ROOT}/${symbol}/${month.name}`)).filter((n) => n.endsWith(".csv")).sort()) {
      const raw = await readFile(`${PRICE_ROOT}/${symbol}/${month.name}/${file}`, "utf8");
      hash.update(`${symbol}/${month.name}/${file}`).update(raw);
      for (const line of raw.split(/\r?\n/)) {
        if (!line || line.startsWith("open_time")) continue;
        const v = line.split(",").map(Number);
        const row = { openTime: v[0], open: v[1], high: v[2], low: v[3], close: v[4], quoteVolume: v[7] };
        if (Object.values(row).every(Number.isFinite) && row.open > 0 && row.low > 0
          && row.high >= Math.max(row.open, row.close) && row.low <= Math.min(row.open, row.close)
          && row.openTime >= START && row.openTime < END) pricesByTime.set(row.openTime, row);
      }
    }
  }
  const fundingByTime = new Map();
  for (const name of fundingNames.filter((n) => n.startsWith(`${symbol}-`))) {
    const raw = await readFile(`${FUNDING_ROOT}/${name}`, "utf8");
    hash.update(name).update(raw);
    for (const f of JSON.parse(raw)) {
      const row = { fundingTime: Number(f.fundingTime), fundingRate: Number(f.fundingRate) };
      if (Object.values(row).every(Number.isFinite)) fundingByTime.set(row.fundingTime, row);
    }
  }
  const prices = [...pricesByTime.values()].sort((a, b) => a.openTime - b.openTime);
  const funding = [...fundingByTime.values()].sort((a, b) => a.fundingTime - b.fundingTime);
  const fourHour = resampleCompleteFourHours(prices);
  const priceIndices = new Map(prices.map((p, i) => [p.openTime, i]));
  const context = candidateContext(fourHour);
  const nextEntry = {};
  let rejected = 0;
  for (let i = 200; i < fourHour.length; i++) {
    if (fourHour[i].openTime - fourHour[i - 200].openTime !== 200 * 4 * HOUR) continue;
    for (const signal of evaluateIndependentCandidates(fourHour, i, context)) {
      const entryTime = fourHour[i].openTime + 4 * HOUR;
      if (entryTime < (nextEntry[signal.strategyId] || 0)) continue;
      const trade = simulateCandidateTrade({ symbol, signal, signalTime: fourHour[i].openTime,
        prices, funding, priceIndex: priceIndices.get(entryTime) ?? prices.length });
      if (!trade) { rejected++; continue; }
      allTrades[signal.strategyId].push(trade);
      nextEntry[signal.strategyId] = trade.exitTime;
    }
  }
  coverage.push({ symbol, hours: prices.length, first: prices[0]?.openTime, last: prices.at(-1)?.openTime,
    fundingEvents: funding.length, rejectedIncompleteTrades: rejected });
  if (coverage.length % 10 === 0) console.log(`Research ${coverage.length}/${symbols.length} symbols`);
}

const candidates = INDEPENDENT_CANDIDATES.map((rule) => {
  const trades = allTrades[rule.id];
  const train = portfolioMetrics(trades, START, VALIDATION);
  const validation = portfolioMetrics(trades, VALIDATION, TEST);
  const test = portfolioMetrics(trades, TEST, END);
  const stress = portfolioMetrics(trades, TEST, END, 2);
  return { ...rule, train, validation, test, stress,
    historicalPassed: historicalCandidateGate({ train, validation, test, stress }) };
});
const selected = [...candidates].sort((a, b) => b.train.weeklyMeanLowerBound - a.train.weeklyMeanLowerBound)[0];
const result = {
  generatedAt: new Date().toISOString(), protocol: "docs/independent-strategy-research.md",
  inputAndCodeSha256: hash.digest("hex"), execution: CANDIDATE_EXECUTION,
  start: new Date(START).toISOString(), endExclusive: new Date(END).toISOString(),
  selection: "One family selected using Train weekly lower bound only; no symbol selection or parameter tuning",
  selectedId: selected.id, candidates, coverage,
  productionEligible: false, classification: "RESEARCH_ONLY",
  blockers: [
    ...(!selected.historicalPassed ? ["train_selected_family_failed_historical_gate"] : []),
    "cached_data_ends_2026_06_30_requires_recent_out_of_sample",
    "historical_cache_universe_not_complete_delisting_coverage",
    "funding_uses_entry_notional_not_historical_mark_price_notional",
    "realized_drawdown_excludes_open_position_mark_to_market"
  ]
};
await mkdir("artifacts", { recursive: true });
await writeFile(output, JSON.stringify(result, null, 2) + "\n");
await writeFile("artifacts/independent-candidate-trades-2026-10-25.json", JSON.stringify(allTrades) + "\n");
console.log(JSON.stringify({ output, selectedId: result.selectedId, blockers: result.blockers,
  candidates: candidates.map((c) => ({ id: c.id, historicalPassed: c.historicalPassed,
    train: c.train.netReturn, validation: c.validation.netReturn, test: c.test.netReturn,
    testTrades: c.test.trades, stress: c.stress.netReturn, weeklyLowerBound: c.test.weeklyMeanLowerBound })) }, null, 2));
