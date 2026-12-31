import { readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { DAY, fitSpread, spreadZ, simulateSpread, spreadPortfolio } from "../lib/backtest/btc-spread.js";
const hash = createHash("sha256");
async function raw(path) { const v = await readFile(path, "utf8"); hash.update(path).update(v); return v; }
for (const p of ["docs/btc-spread-protocol-2026-10-25.md", "lib/backtest/btc-spread.js", "lib/backtest/paired-carry.js", "lib/backtest/daily-trend-search.js", "scripts/prepare-btc-spread-panel.js", "scripts/research-btc-spread.js"]) await raw(p);
const input = JSON.parse(await raw(".backtest-cache/btc-spread-panel-2026-10-25.json"));
const btc = new Map(input.panel.BTCUSDT.daily.map((d) => [d.openTime, d]));
const trades = [], coverage = [];
for (const [symbol, data] of Object.entries(input.panel)) {
  if (symbol === "BTCUSDT") continue;
  const asset = new Map(data.daily.map((d) => [d.openTime, d]));
  let signals = 0, rejected = 0, fitted = 0;
  for (const d of data.daily) {
    if (d.quoteVolume < 25_000_000 || (btc.get(d.openTime)?.quoteVolume || 0) < 25_000_000) continue;
    const times = Array.from({ length: 60 }, (_, i) => d.openTime - (60 - i) * DAY);
    if (times.some((t) => !asset.has(t) || !btc.has(t))) continue;
    const model = fitSpread(times.map((t) => asset.get(t).close), times.map((t) => btc.get(t).close));
    if (!model) continue;
    fitted++;
    const z = spreadZ(model, d.close, btc.get(d.openTime).close);
    if (Math.abs(z) < 2 || Math.abs(z) >= 4) continue;
    signals++;
    const t = simulateSpread({ symbol, signalTime: d.openTime, model, z, asset, btc,
      assetFunding: data.funding, btcFunding: input.panel.BTCUSDT.funding });
    if (t) trades.push(t); else rejected++;
  }
  coverage.push({ symbol, dailyBars: data.daily.length, fitted, signals, rejected, invalidRows: data.invalidRows,
    recentErrors: data.recentErrors, recentHours: data.recentHours });
}
const periods = { train: ["2023-01-01", "2025-01-01"], validation: ["2025-01-01", "2026-01-01"],
  test: ["2026-01-01", "2026-07-01"], recent: ["2026-07-01", "2026-10-24"] };
const results = {};
for (const [name, [start, end]] of Object.entries(periods)) {
  results[name] = spreadPortfolio(trades, Date.parse(start), Date.parse(end));
  results[`${name}Stress`] = spreadPortfolio(trades, Date.parse(start), Date.parse(end), 2);
}
const closures = JSON.parse(await raw("artifacts/verified-market-closures.json"));
const unresolvedErrors = coverage.filter((c) => c.invalidRows || (c.recentErrors.length && !(c.recentHours === 0
  && closures[c.symbol]?.source?.startsWith("https://www.binance.com/")
  && Date.parse(closures[c.symbol]?.closedAt) < Date.parse("2026-07-01"))));
const checks = { trainPositive: results.train.netReturn > 0, acquisitionComplete: !unresolvedErrors.length,
  noMarginPressure: Object.keys(periods).every((p) => !results[p].marginPressureTrades) };
for (const p of ["validation", "test", "recent"]) {
  const m = results[p];
  checks[p] = m.netReturn > 0 && m.trades >= 30 && m.symbols >= 5 && results[`${p}Stress`].netReturn > 0
    && m.withoutBestThree > 0 && m.maxDailyDrawdown <= 0.05;
}
const output = { generatedAt: new Date().toISOString(), id: "btc_hedged_spread_reversion_v1",
  protocol: "docs/btc-spread-protocol-2026-10-25.md", sourceSha256: input.sourceSha256,
  codeAndInputSha256: hash.digest("hex"), periods, results, coverage, checks, unresolvedErrors,
  historicalPassed: Object.values(checks).every(Boolean), deployed: false,
  limitations: ["Reused calendar periods, no independent forward validation", "No formal cointegration proof or complete historical event inventory",
    "Daily close drawdown misses intraday tails; stressed trades have hypothetical scheduled exits", "Adverse funding approximated when historical mark missing"] };
await writeFile("artifacts/btc-spread-results-2026-10-25.json", JSON.stringify(output, null, 2) + "\n");
console.log(JSON.stringify({ historicalPassed: output.historicalPassed, checks, unresolvedErrors,
  results: Object.fromEntries(Object.keys(periods).map((p) => [p, { trades: results[p].trades, symbols: results[p].symbols,
    netReturn: results[p].netReturn, stress: results[`${p}Stress`].netReturn, withoutBestThree: results[p].withoutBestThree,
    drawdown: results[p].maxDailyDrawdown, marginPressure: results[p].marginPressureTrades }])) }, null, 2));
