import { readdir, readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { EVENT_RULES, eventSignals, simulateEvent, eventPortfolio } from "../lib/backtest/intraday-events.js";

const priceRoot = ".backtest-cache/binance-vision-futures-1h";
const fundingRoot = ".backtest-cache/v3-2-funding";
const fundingNames = (await readdir(fundingRoot)).filter((p) => p.endsWith(".json")).sort();
const symbols = JSON.parse(await readFile("artifacts/multi-horizon-search-2026-10-25.json", "utf8")).coverage.map((s) => s.symbol).sort();
const hash = createHash("sha256");
async function raw(path) { const text = await readFile(path, "utf8"); hash.update(path).update(text); return text; }
for (const p of ["lib/backtest/intraday-events.js", "scripts/research-intraday-events.js", "docs/intraday-event-protocol-2026-10-25.md", "lib/indicators.js"]) await raw(p);
const trades = Object.fromEntries(EVENT_RULES.map((id) => [id, []]));
const coverage = [];
for (const symbol of symbols) {
  const prices = new Map();
  const funding = new Map();
  for (const month of (await readdir(`${priceRoot}/${symbol}`)).sort()) {
    for (const file of (await readdir(`${priceRoot}/${symbol}/${month}`)).filter((f) => f.endsWith(".csv")).sort()) {
      for (const line of (await raw(`${priceRoot}/${symbol}/${month}/${file}`)).split(/\r?\n/)) {
        if (!line || line.startsWith("open_time")) continue;
        const v = line.split(",").map(Number);
        const p = { openTime: v[0], open: v[1], high: v[2], low: v[3], close: v[4], quoteVolume: v[7] };
        if (Object.values(p).every(Number.isFinite) && p.low > 0 && p.high >= Math.max(p.open, p.close) && p.low <= Math.min(p.open, p.close)) prices.set(p.openTime, p);
      }
    }
  }
  for (const name of fundingNames.filter((n) => n.startsWith(`${symbol}-`))) {
    for (const f of JSON.parse(await raw(`${fundingRoot}/${name}`))) funding.set(Number(f.fundingTime), { fundingTime: Number(f.fundingTime), fundingRate: Number(f.fundingRate), markPrice: Number(f.markPrice) });
  }
  const recent = JSON.parse(await raw(`.backtest-cache/trend-recent-2026-10-25/${symbol}.json`));
  for (const p of recent.prices) prices.set(p.openTime, p);
  for (const f of recent.funding) funding.set(f.fundingTime, f);
  const rows = [...prices.values()].sort((a, b) => a.openTime - b.openTime);
  const fees = [...funding.values()].sort((a, b) => a.fundingTime - b.fundingTime);
  let signals = 0, rejected = 0;
  for (let i = 74; i < rows.length - 1; i++) {
    for (const signal of eventSignals(rows, i)) {
      signals++;
      const t = simulateEvent(rows, i, signal, fees, symbol);
      if (t) trades[signal.strategyId].push(t); else rejected++;
    }
  }
  coverage.push({ symbol, hours: rows.length, first: rows[0]?.openTime, last: rows.at(-1)?.openTime,
    recentHours: recent.prices.length, fundingEvents: fees.length, signals, rejected, recentErrors: recent.errors });
  if (coverage.length % 10 === 0) console.log(`Hourly events ${coverage.length}/${symbols.length}`);
}
const periods = {
  train: ["2023-01-01", "2025-01-01"], validation: ["2025-01-01", "2026-01-01"],
  test: ["2026-01-01", "2026-07-01"], recent: ["2026-07-01", "2026-10-24"]
};
const closures = JSON.parse(await raw("artifacts/verified-market-closures.json"));
const unresolvedRecentErrors = coverage.filter((c) => c.recentErrors.length && !(c.recentHours === 0
  && closures[c.symbol]?.source?.startsWith("https://www.binance.com/")
  && Date.parse(closures[c.symbol]?.closedAt) < Date.parse("2026-07-01")));
const candidates = EVENT_RULES.map((id) => {
  const result = { id };
  for (const [key, [a, b]] of Object.entries(periods)) {
    result[key] = eventPortfolio(trades[id], Date.parse(a), Date.parse(b));
    result[`${key}Stress`] = eventPortfolio(trades[id], Date.parse(a), Date.parse(b), 2);
  }
  result.checks = { trainPositive: result.train.netReturn > 0, recentAcquisitionComplete: !unresolvedRecentErrors.length };
  for (const key of ["validation", "test", "recent"]) {
    const m = result[key];
    result.checks[key] = m.netReturn > 0 && m.trades >= 30 && m.symbols >= 5
      && result[`${key}Stress`].netReturn > 0 && m.withoutBestThree > 0 && m.maxHourlyDrawdown <= 0.05;
  }
  result.passed = Object.values(result.checks).every(Boolean);
  return result;
});
const selected = [...candidates].sort((a, b) => b.train.netReturn - a.train.netReturn)[0];
await writeFile("artifacts/intraday-event-results-2026-10-25.json", JSON.stringify({ generatedAt: new Date().toISOString(),
  codeAndInputSha256: hash.digest("hex"), protocol: "docs/intraday-event-protocol-2026-10-25.md",
  periods, selectedId: selected.id, candidates, coverage, unresolvedRecentErrors,
  classification: selected.passed ? "REQUIRES_EXECUTION_VALIDATION" : "RESEARCH_ONLY", deployed: false,
  limitations: ["Reused samples and incomplete historical listing universe", "Hourly close equity misses intrahour worst loss",
    "Historical mark missing: adverse funding buffered; favorable credits omitted", "No proven synchronous email execution or liquidation simulation"] }, null, 2) + "\n");
console.log(JSON.stringify({ selected: selected.id, selectedPassed: selected.passed,
  unresolvedRecentErrors, candidates: candidates.map((c) => ({ id: c.id, passed: c.passed,
    periods: Object.fromEntries(Object.keys(periods).map((p) => [p, { trades: c[p].trades, symbols: c[p].symbols,
      netReturn: c[p].netReturn, stress: c[`${p}Stress`].netReturn, drawdown: c[p].maxHourlyDrawdown,
      withoutBestThree: c[p].withoutBestThree }])) })) }, null, 2));
