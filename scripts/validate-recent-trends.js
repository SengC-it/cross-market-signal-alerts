import { readdir, readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { MULTI_HORIZON_CANDIDATES, trendContext, trendSignal } from "../lib/strategies/multi-horizon-trend.js";
import { DAY, resampleDays, simulateDailyTrend, isVerifiedInactiveMarket } from "../lib/backtest/daily-trend-search.js";
import { portfolioMetrics } from "../lib/backtest/independent-candidates.js";

const START = Date.parse("2026-07-01T00:00:00Z");
const END = Date.parse("2026-10-24T00:00:00Z");
const ids = ["daily_ema_16_64_short_v1", "daily_channel_20_10_long_v1", "daily_channel_55_20_short_v1"];
const candidates = MULTI_HORIZON_CANDIDATES.filter((c) => ids.includes(c.id));
const ROOT = ".backtest-cache/trend-recent-2026-10-25";
const OLD_ROOT = ".backtest-cache/binance-vision-futures-1h";
const expected = JSON.parse(await readFile("artifacts/multi-horizon-search-2026-10-25.json", "utf8")).coverage.map((c) => c.symbol).sort();
const hash = createHash("sha256");
const closureRaw = await readFile("artifacts/verified-market-closures.json", "utf8");
const closures = JSON.parse(closureRaw);
hash.update(closureRaw);
for (const path of ["lib/strategies/multi-horizon-trend.js", "lib/backtest/daily-trend-search.js", "lib/backtest/independent-candidates.js", "scripts/validate-recent-trends.js", "docs/recent-trend-validation-protocol-2026-10-25.md"]) hash.update(await readFile(path));
const allTrades = Object.fromEntries(ids.map((id) => [id, []]));
const coverage = [];
for (const symbol of expected) {
  const raw = await readFile(`${ROOT}/${symbol}.json`, "utf8");
  hash.update(symbol).update(raw);
  const fetched = JSON.parse(raw);
  const byTime = new Map();
  for (const month of (await readdir(`${OLD_ROOT}/${symbol}`)).filter((m) => m >= "2026-03" && m < "2026-07").sort()) {
    for (const file of (await readdir(`${OLD_ROOT}/${symbol}/${month}`)).filter((f) => f.endsWith(".csv")).sort()) {
      const text = await readFile(`${OLD_ROOT}/${symbol}/${month}/${file}`, "utf8");
      hash.update(`${symbol}/${month}/${file}`).update(text);
      for (const line of text.split(/\r?\n/)) {
        if (!line || line.startsWith("open_time")) continue;
        const v = line.split(",").map(Number);
        const p = { openTime: v[0], open: v[1], high: v[2], low: v[3], close: v[4], quoteVolume: v[7] };
        if (Object.values(p).every(Number.isFinite) && p.low > 0) byTime.set(p.openTime, p);
      }
    }
  }
  for (const p of fetched.prices) {
    if (!Object.values(p).every(Number.isFinite) || p.low <= 0
      || p.high < Math.max(p.open, p.close) || p.low > Math.min(p.open, p.close)) throw Error(`Invalid price: ${symbol}`);
    if (p.openTime >= START && p.openTime < END) byTime.set(p.openTime, p);
  }
  const prices = [...byTime.values()].sort((a, b) => a.openTime - b.openTime);
  const funding = fetched.funding.toSorted((a, b) => a.fundingTime - b.fundingTime);
  const daily = resampleDays(prices);
  const context = trendContext(daily);
  let rejected = 0;
  for (const rule of candidates) {
    let nextEntry = START;
    for (let i = 100; i < daily.length; i++) {
      if (daily[i].openTime + DAY < nextEntry || daily[i].openTime + DAY >= END
        || daily[i].openTime - daily[i - 100].openTime !== 100 * DAY) continue;
      const signal = trendSignal(rule, daily, i, context);
      if (!signal) continue;
      const trade = simulateDailyTrend({ rule, signal, daily, dailyIndex: i, context, prices, funding, symbol });
      if (!trade) { rejected++; continue; }
      allTrades[rule.id].push(trade);
      nextEntry = trade.exitTime;
    }
  }
  coverage.push({ symbol, currentStatus: fetched.currentStatus, hours: fetched.prices.length,
    fundingEvents: funding.length, first: fetched.prices[0]?.openTime ?? null,
    last: fetched.prices.at(-1)?.openTime ?? null, errors: fetched.errors, rejected });
}
const acquisitionErrors = coverage.filter((c) => c.errors.length);
const verifiedInactiveMarkets = acquisitionErrors.filter((c) => isVerifiedInactiveMarket(c, closures[c.symbol], START));
const unresolvedAcquisitionErrors = acquisitionErrors.filter((c) => !isVerifiedInactiveMarket(c, closures[c.symbol], START));
const results = candidates.map((rule) => {
  const base = portfolioMetrics(allTrades[rule.id], START, END);
  const stress = portfolioMetrics(allTrades[rule.id], START, END, 2);
  const withoutBestOne = base.netReturn - (base.bestContributions[0] || 0);
  const checks = {
    enoughTrades: base.trades >= 15, enoughSymbols: base.symbols >= 5,
    profitable: base.netReturn > 0, costStressPositive: stress.netReturn > 0,
    survivesLargestWinner: withoutBestOne > 0, realizedDrawdownWithinLimit: base.maxRealizedDrawdown <= 0.05,
    acquisitionComplete: unresolvedAcquisitionErrors.length === 0
  };
  return { ...rule, base, stress, withoutBestOne, checks, emailCandidate: Object.values(checks).every(Boolean) };
});
const result = { generatedAt: new Date().toISOString(), start: new Date(START).toISOString(),
  endExclusive: new Date(END).toISOString(), codeAndInputSha256: hash.digest("hex"),
  protocol: "docs/recent-trend-validation-protocol-2026-10-25.md", candidates: results, coverage,
  verifiedInactiveMarkets: verifiedInactiveMarkets.map((c) => ({ ...c, closure: closures[c.symbol] })),
  unresolvedAcquisitionErrors,
  emailCandidates: results.filter((r) => r.emailCandidate).map((r) => r.id),
  deployed: false, limitations: ["Three hypotheses share this holdout; selection bias remains",
    "Favourable funding credits discarded; missing mark prices use a buffered approximation",
    "Historical replay at next open is not an executable email quote",
    "Realized drawdown omits intratrade equity swings; profitability is not proven"] };
await writeFile("artifacts/recent-trend-validation-2026-10-25.json", JSON.stringify(result, null, 2) + "\n");
await writeFile("artifacts/recent-trend-trades-2026-10-25.json", JSON.stringify(allTrades) + "\n");
console.log(JSON.stringify({ emailCandidates: result.emailCandidates, acquisitionErrors,
  candidates: results.map((c) => ({ id: c.id, trades: c.base.trades, symbols: c.base.symbols,
    netReturn: c.base.netReturn, stress: c.stress.netReturn, withoutBestOne: c.withoutBestOne,
    checks: c.checks })) }, null, 2));
