import { readdir, readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { resampleDays } from "../lib/backtest/daily-trend-search.js";
const root = ".backtest-cache/binance-vision-futures-1h";
const fundingRoot = ".backtest-cache/v3-2-funding";
const names = (await readdir(fundingRoot)).filter((f) => f.endsWith(".json")).sort();
const symbols = JSON.parse(await readFile("artifacts/multi-horizon-search-2026-10-25.json", "utf8")).coverage.map((c) => c.symbol).sort();
const hash = createHash("sha256");
async function raw(path) { const v = await readFile(path, "utf8"); hash.update(path).update(v); return v; }
const panel = {};
for (const symbol of symbols) {
  const prices = new Map(), fees = new Map();
  let invalidRows = 0;
  for (const month of (await readdir(`${root}/${symbol}`)).sort()) {
    for (const file of (await readdir(`${root}/${symbol}/${month}`)).filter((f) => f.endsWith(".csv")).sort()) {
      for (const line of (await raw(`${root}/${symbol}/${month}/${file}`)).split(/\r?\n/)) {
        if (!line || line.startsWith("open_time")) continue;
        const v = line.split(",").map(Number);
        const p = { openTime: v[0], open: v[1], high: v[2], low: v[3], close: v[4], quoteVolume: v[7] };
        if (Object.values(p).every(Number.isFinite) && p.low > 0 && p.high >= Math.max(p.open, p.close) && p.low <= Math.min(p.open, p.close)) prices.set(p.openTime, p);
        else invalidRows++;
      }
    }
  }
  for (const name of names.filter((f) => f.startsWith(`${symbol}-`))) {
    for (const f of JSON.parse(await raw(`${fundingRoot}/${name}`))) fees.set(Number(f.fundingTime), { fundingTime: Number(f.fundingTime), fundingRate: Number(f.fundingRate), markPrice: Number(f.markPrice) || null });
  }
  const recent = JSON.parse(await raw(`.backtest-cache/trend-recent-2026-10-25/${symbol}.json`));
  for (const p of recent.prices) prices.set(p.openTime, p);
  for (const f of recent.funding) fees.set(f.fundingTime, f);
  panel[symbol] = { daily: resampleDays([...prices.values()].sort((a, b) => a.openTime - b.openTime)),
    funding: [...fees.values()].sort((a, b) => a.fundingTime - b.fundingTime), invalidRows,
    recentHours: recent.prices.length, recentErrors: recent.errors };
  if (Object.keys(panel).length % 20 === 0) console.log(`Daily panel ${Object.keys(panel).length}/${symbols.length}`);
}
await writeFile(".backtest-cache/btc-spread-panel-2026-10-25.json", JSON.stringify({ sourceSha256: hash.digest("hex"), panel }) + "\n");
console.log(`Saved daily and funding panel: ${symbols.length} contracts`);
