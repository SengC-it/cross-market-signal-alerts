import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  buildStrictBaseline,
  loadCachedCandles,
  loadFundingEvents,
  loadSignalArtifact
} from "../lib/strict-baseline.js";

const HOUR = 3_600_000;

async function main() {
  const signalFile = requiredEnv("STRICT_SIGNAL_FILE");
  const cacheDir = requiredEnv("STRICT_CACHE_DIR");
  const fundingDir = process.env.STRICT_FUNDING_DIR || null;
  const outputFile = process.env.STRICT_OUTPUT_FILE || "strict_email_baseline.json";
  const signals = await loadSignalArtifact(signalFile);
  const symbols = [...new Set(signals.map((signal) => signal.symbol || signal.asset || signal.payload?.asset).filter(Boolean))].sort();
  const candlesBySymbol = new Map();
  const fundingBySymbol = new Map();
  let latestCloseTime = 0;

  for (const symbol of symbols) {
    const candles = await loadCachedCandles(cacheDir, symbol);
    candlesBySymbol.set(symbol, candles);
    const latest = candles.at(-1);
    if (latest) latestCloseTime = Math.max(latestCloseTime, latest.openTime + HOUR);
    if (fundingDir) fundingBySymbol.set(symbol, await loadFundingEvents(fundingDir, symbol));
  }

  const cutoffTime = process.env.STRICT_CUTOFF
    ? new Date(process.env.STRICT_CUTOFF).getTime()
    : latestCloseTime;
  if (!Number.isFinite(cutoffTime) || cutoffTime <= 0) throw new Error("Unable to determine STRICT_CUTOFF from input data");

  const sourceBytes = await readFile(signalFile);
  const report = buildStrictBaseline({
    signals,
    candlesBySymbol,
    fundingBySymbol,
    cutoffTime,
    sourceHashes: { [path.basename(signalFile)]: createHash("sha256").update(sourceBytes).digest("hex") },
    dataWarnings: [
      "survivorship_bias_current_contract_cache",
      ...(fundingDir ? [] : ["funding_data_missing"])
    ]
  });

  await mkdir(path.dirname(path.resolve(outputFile)), { recursive: true });
  const temporary = `${outputFile}.tmp-${process.pid}`;
  await writeFile(temporary, JSON.stringify(report, null, 2));
  await rename(temporary, outputFile);
  console.log(JSON.stringify({ outputFile, input: report.input, scenarios: summarizeScenarios(report.scenarios) }, null, 2));
}

function summarizeScenarios(scenarios) {
  return Object.fromEntries(Object.entries(scenarios).map(([name, scenario]) => [name, {
    costRate: scenario.costRate,
    counts: scenario.counts,
    realized: scenario.performance.realized,
    open: scenario.performance.open,
    funding: scenario.funding
  }]));
}

function requiredEnv(name) {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
