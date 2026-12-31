import { readdir, readFile, mkdir, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { MULTI_HORIZON_CANDIDATES, MULTI_HORIZON_EXECUTION, trendContext, trendSignal } from "../lib/strategies/multi-horizon-trend.js";
import { DAY, resampleDays, simulateDailyTrend, dailyHistoricalGate } from "../lib/backtest/daily-trend-search.js";
import { portfolioMetrics } from "../lib/backtest/independent-candidates.js";

const ROOT = ".backtest-cache/binance-vision-futures-1h";
const FUNDING_ROOT = ".backtest-cache/v3-2-funding";
const START = Date.parse("2023-01-01T00:00:00Z");
const VALIDATION = Date.parse("2025-01-01T00:00:00Z");
const TEST = Date.parse("2026-01-01T00:00:00Z");
const END = Date.parse("2026-07-01T00:00:00Z");
const fundingFiles = (await readdir(FUNDING_ROOT)).filter((n) => n.endsWith(".json")).sort();
const symbols = [...new Set(fundingFiles.map((n) => n.split("-")[0]))].filter((s) => /^[A-Z0-9]+USDT$/.test(s)).sort();
const hash = createHash("sha256");
for (const file of ["lib/strategies/multi-horizon-trend.js", "lib/backtest/daily-trend-search.js", "lib/backtest/independent-candidates.js", "scripts/research-multi-horizon.js", "docs/multi-horizon-search-protocol-2026-10-25.md"]) hash.update(await readFile(file));
const allTrades = Object.fromEntries(MULTI_HORIZON_CANDIDATES.map((r) => [r.id, []]));
const coverage = [];
for (const symbol of symbols) {
  const pricesByTime = new Map();
  for (const month of (await readdir(`${ROOT}/${symbol}`)).sort()) {
    for (const file of (await readdir(`${ROOT}/${symbol}/${month}`)).filter((f) => f.endsWith(".csv")).sort()) {
      const raw = await readFile(`${ROOT}/${symbol}/${month}/${file}`, "utf8");
      hash.update(`${symbol}/${month}/${file}`).update(raw);
      for (const line of raw.split(/\r?\n/)) {
        if (!line || line.startsWith("open_time")) continue;
        const v = line.split(",").map(Number);
        const p = { openTime: v[0], open: v[1], high: v[2], low: v[3], close: v[4], quoteVolume: v[7] };
        if (Object.values(p).every(Number.isFinite) && p.low > 0 && p.high >= Math.max(p.open, p.close)
          && p.low <= Math.min(p.open, p.close) && p.openTime >= START && p.openTime < END) pricesByTime.set(p.openTime, p);
      }
    }
  }
  const fundingByTime = new Map();
  for (const name of fundingFiles.filter((n) => n.startsWith(`${symbol}-`))) {
    const raw = await readFile(`${FUNDING_ROOT}/${name}`, "utf8");
    hash.update(name).update(raw);
    for (const f of JSON.parse(raw)) {
      if (Number.isFinite(Number(f.fundingTime)) && Number.isFinite(Number(f.fundingRate))) {
        fundingByTime.set(Number(f.fundingTime), { fundingTime: Number(f.fundingTime), fundingRate: Number(f.fundingRate), markPrice: Number(f.markPrice) || null });
      }
    }
  }
  const prices = [...pricesByTime.values()].sort((a, b) => a.openTime - b.openTime);
  const funding = [...fundingByTime.values()].sort((a, b) => a.fundingTime - b.fundingTime);
  const daily = resampleDays(prices);
  const context = trendContext(daily);
  let rejected = 0;
  for (const rule of MULTI_HORIZON_CANDIDATES) {
    let nextEntry = 0;
    for (let i = 100; i < daily.length; i++) {
      if (daily[i].openTime - daily[i - 100].openTime !== 100 * DAY || daily[i].openTime + DAY < nextEntry) continue;
      const signal = trendSignal(rule, daily, i, context);
      if (!signal) continue;
      const trade = simulateDailyTrend({ rule, signal, daily, dailyIndex: i, context, prices, funding, symbol });
      if (!trade) { rejected++; continue; }
      allTrades[rule.id].push(trade);
      nextEntry = trade.exitTime;
    }
  }
  coverage.push({ symbol, hours: prices.length, days: daily.length, fundingEvents: funding.length, rejected });
  if (coverage.length % 10 === 0) console.log(`${coverage.length}/${symbols.length} daily-trend symbols`);
}
const candidates = MULTI_HORIZON_CANDIDATES.map((rule) => {
  const trades = allTrades[rule.id];
  const train = portfolioMetrics(trades, START, VALIDATION);
  const validation = portfolioMetrics(trades, VALIDATION, TEST);
  const test = portfolioMetrics(trades, TEST, END);
  const validationStress = portfolioMetrics(trades, VALIDATION, TEST, 2);
  const testStress = portfolioMetrics(trades, TEST, END, 2);
  const weeklySd = Math.sqrt(train.weeklyReturns.reduce((sum, r) => sum + (r - train.weeklyMean) ** 2, 0) / (train.weeklyReturns.length - 1));
  const result = { ...rule, train, validation, test, validationStress, testStress,
    trainRank: train.netReturn > 0 && weeklySd > 0 ? train.weeklyMean / weeklySd : -1e9 };
  return { ...result, historicalPassed: dailyHistoricalGate(result) };
});
const selected = [...candidates].sort((a, b) => b.trainRank - a.trainRank || a.id.localeCompare(b.id))[0];
const result = { generatedAt: new Date().toISOString(), codeAndInputSha256: hash.digest("hex"),
  protocol: "docs/multi-horizon-search-protocol-2026-10-25.md", execution: MULTI_HORIZON_EXECUTION,
  dataEndExclusive: new Date(END).toISOString(), selectedId: selected.id,
  selectedHistoricalPassed: selected.historicalPassed, productionEligible: false,
  blockers: ["recent_2026_07_to_present_validation_required", ...(!selected.historicalPassed ? ["train_selected_candidate_failed_historical_gate"] : [])],
  candidates, coverage };
await mkdir("artifacts", { recursive: true });
await writeFile("artifacts/multi-horizon-search-2026-10-25.json", JSON.stringify(result, null, 2) + "\n");
await writeFile("artifacts/multi-horizon-trades-2026-10-25.json", JSON.stringify(allTrades) + "\n");
console.log(JSON.stringify({ selectedId: selected.id, selectedHistoricalPassed: selected.historicalPassed,
  candidates: candidates.map((c) => ({ id: c.id, train: c.train.netReturn, validation: c.validation.netReturn,
    test: c.test.netReturn, valTrades: c.validation.trades, testTrades: c.test.trades,
    stress: c.testStress.netReturn, historicalPassed: c.historicalPassed })) }, null, 2));
