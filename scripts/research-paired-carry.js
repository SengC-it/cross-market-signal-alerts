import { readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { DAY, CARRY_RULES, carrySignal, coveredFunding, simulateCarry, carryPortfolio } from "../lib/backtest/paired-carry.js";
import { resampleDays } from "../lib/backtest/daily-trend-search.js";

const start = Date.parse("2026-08-01T00:00:00Z");
const split = Date.parse("2026-09-01T00:00:00Z");
const end = Date.parse("2026-10-24T00:00:00Z");
const hash = createHash("sha256");
async function input(path) { const raw = await readFile(path, "utf8"); hash.update(path).update(raw); return raw; }
const universe = JSON.parse(await input("artifacts/paired-carry-universe-2026-10-25.json"));
const spotRaw = JSON.parse(await input(".backtest-cache/paired-carry-spot-2026-10-25.json"));
for (const p of ["docs/paired-carry-protocol-2026-10-25.md", "lib/backtest/paired-carry.js", "scripts/research-paired-carry.js"]) await input(p);
const trades = Object.fromEntries(CARRY_RULES.map((r) => [r.id, []]));
const coverage = [];
for (const mapping of universe.mapped) {
  const { symbol, multiplier } = mapping;
  const cached = JSON.parse(await input(`.backtest-cache/trend-recent-2026-10-25/${symbol}.json`));
  const spot = new Map((spotRaw[symbol] || []).map((v) => [Number(v[0]), {
    open: Number(v[1]) * multiplier, high: Number(v[2]) * multiplier,
    low: Number(v[3]) * multiplier, close: Number(v[4]) * multiplier
  }]));
  if ([...spot.values()].some((b) => Object.values(b).some((v) => !Number.isFinite(v) || v <= 0)
    || b.high < Math.max(b.open, b.close) || b.low > Math.min(b.open, b.close))) throw Error(`Invalid spot ${symbol}`);
  const daily = resampleDays(cached.prices);
  const futures = new Map(daily.map((d) => [d.openTime, d]));
  const funding = cached.funding.toSorted((a, b) => a.fundingTime - b.fundingTime);
  let signals = 0;
  let rejected = 0;
  for (let time = start; time < end; time += DAY) {
    const previous = time - DAY;
    if (!spot.has(previous) || !futures.has(previous) || !coveredFunding(funding, time - 7 * DAY, time)) continue;
    const premium = futures.get(previous).close / spot.get(previous).close - 1;
    const history = funding.filter((f) => f.fundingTime >= time - 7 * DAY && f.fundingTime < time);
    for (const rule of CARRY_RULES) {
      if (time + rule.holdDays * DAY >= end) continue;
      const score = carrySignal(rule, premium, history);
      if (score === null) continue;
      signals++;
      const trade = simulateCarry({ symbol, rule, entryTime: time, spot, futures, funding, score });
      if (trade) trades[rule.id].push(trade); else rejected++;
    }
  }
  coverage.push({ ...mapping, spotDays: spot.size, futuresDays: daily.length,
    fundingEvents: funding.length, signals, rejected, errors: cached.errors });
}
const results = CARRY_RULES.map((rule) => {
  const development = carryPortfolio(trades[rule.id], start, split);
  const test = carryPortfolio(trades[rule.id], split, end);
  const stress = carryPortfolio(trades[rule.id], split, end, 2);
  const checks = { developmentPositive: development.netReturn > 0, testPositive: test.netReturn > 0,
    enoughTrades: test.trades >= 15, enoughSymbols: test.symbols >= 5, stressPositive: stress.netReturn > 0,
    survivesBestOne: test.withoutBestOne > 0, drawdown: test.maxDailyDrawdown <= 0.05,
    noMarginPressure: development.marginPressureTrades + test.marginPressureTrades === 0,
    acquisitionComplete: coverage.every((c) => !c.errors.length && c.spotDays === 115 && c.futuresDays === 115) };
  return { ...rule, development, test, stress, checks, emailCandidate: Object.values(checks).every(Boolean) };
});
const output = { generatedAt: new Date().toISOString(), inputAndCodeSha256: hash.digest("hex"),
  start, split, endExclusive: end, protocol: "docs/paired-carry-protocol-2026-10-25.md", coverage,
  excluded: universe.excluded, candidates: results, deployed: false,
  limitations: ["Current spot universe introduces survivorship bias", "Reused calendar window; not a pristine holdout",
    "Daily paired prints do not prove synchronous execution; intraday margin stress blocks qualification",
    "Scheduled exits are modeled even for stressed trades, so their PnL is hypothetical and not realizable proof"] };
await writeFile("artifacts/paired-carry-results-2026-10-25.json", JSON.stringify(output, null, 2) + "\n");
console.log(JSON.stringify({ coverage: coverage.length, excluded: universe.excluded.length,
  candidates: results.map(({ id, development, test, stress, checks, emailCandidate }) => ({ id,
    development: { trades: development.trades, netReturn: development.netReturn, marginPressure: development.marginPressureTrades },
    test: { trades: test.trades, symbols: test.symbols, netReturn: test.netReturn, withoutBestOne: test.withoutBestOne,
      drawdown: test.maxDailyDrawdown, marginPressure: test.marginPressureTrades },
    stressReturn: stress.netReturn, checks, emailCandidate })) }, null, 2));
