import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { evaluateCandidates } from "../lib/validation.js";

async function main() {
  const baselineFile = process.env.STRICT_BASELINE_FILE || "strict_email_baseline_2026h1.json";
  const outputFile = process.env.STRICT_VALIDATION_OUTPUT || "strict_email_validation_2026h1.json";
  const seed = Number(process.env.MONTE_CARLO_SEED || 42);
  const monteCarloRuns = Number(process.env.MONTE_CARLO_RUNS || 2000);
  const baseline = JSON.parse(await readFile(baselineFile, "utf8"));
  const trades = baseline?.scenarios?.primary?.trades;
  if (!Array.isArray(trades)) throw new Error(`Baseline has no scenarios.primary.trades: ${baselineFile}`);

  const candidates = candidateDefinitions();
  const evaluation = evaluateCandidates({ trades, candidates, seed, monteCarloRuns });
  const report = {
    generatedAt: new Date().toISOString(),
    sourceBaseline: path.basename(baselineFile),
    sourceHashes: baseline.sourceHashes || {},
    dataWarnings: baseline.dataWarnings || [],
    periodWarning: "2026H1 is contaminated_test because it was used by previous optimization",
    fundingWarning: baseline.scenarios.primary.funding,
    seed,
    monteCarloRuns,
    ...evaluation
  };

  await mkdir(path.dirname(path.resolve(outputFile)), { recursive: true });
  const temporary = `${outputFile}.tmp-${process.pid}`;
  await writeFile(temporary, JSON.stringify(report, null, 2));
  await rename(temporary, outputFile);
  console.log(JSON.stringify({
    outputFile,
    recommendation: report.recommendation,
    recommendationBasis: report.recommendationBasis,
    candidates: report.candidates.map((candidate) => ({
      id: candidate.id,
      selectedTrades: candidate.selectedTrades,
      validationTrades: candidate.periods.validation.summary.realized.trades,
      validationPassed: candidate.periods.validation.gates.passed,
      validationFailures: candidate.periods.validation.gates.failures,
      contaminated: candidate.periods.contaminated_test.summary.realized
    }))
  }, null, 2));
}

function candidateDefinitions() {
  const scoreAtLeast = (score) => (trade) => (trade.recommendationScore ?? -Infinity) >= score;
  return [
    { id: "all", description: "All strict email signals", predicate: () => true },
    { id: "long_only", description: "Long signals only", predicate: (trade) => trade.direction === "LONG" },
    { id: "short_only", description: "Short signals only", predicate: (trade) => trade.direction === "SHORT" },
    {
      id: "score_85_plus",
      description: "Recommendation score at least 85",
      predicate: scoreAtLeast(85),
      neighborPredicates: [scoreAtLeast(84), scoreAtLeast(86)]
    },
    { id: "score_90_plus", description: "Recommendation score at least 90", predicate: scoreAtLeast(90) },
    {
      id: "volume_1_5_to_2",
      description: "Volume multiple between 1.5 and 2.0",
      predicate: (trade) => trade.volumeMultiple >= 1.5 && trade.volumeMultiple <= 2,
      neighborPredicates: [
        (trade) => trade.volumeMultiple >= 1.4 && trade.volumeMultiple <= 2.1,
        (trade) => trade.volumeMultiple >= 1.6 && trade.volumeMultiple <= 1.9
      ]
    },
    {
      id: "momentum_8_to_15",
      description: "Long momentum between 8% and 15%",
      predicate: (trade) => trade.direction === "LONG" && trade.momentum24h >= 0.08 && trade.momentum24h <= 0.15
    }
  ];
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
