import { ENHANCED, CARRY, R4, R6, R7, CARRY4, RISK, breakoutPlan, fundingSpreadPlan, evaluateCandidate, planCandidate } from "./candidate-forward.js";
import { getFuturesCandlesRange, getFuturesFundingHistory } from "./market-data.js";
import { fetchPaperModelRun, fetchPaperModelRunsForModel, recordPaperModelRun, updatePaperModelReview } from "./storage.js";

const H = 3600000;

// Run only after the ordinary scan. No email dependency or access to its delivery claim.
export async function scanCandidate(result, dryRun, deps = {}, variant = false) {
  if (dryRun || !result.rebalanceTime || !result.modelId || result.durationMs > 35000) return "skipped";
  const weekly = result.group === "v3-paper";
  const id = weekly ? (variant ? RISK : ENHANCED) : (variant ? CARRY4 : CARRY);
  if (!weekly && result.group !== "funding-carry-v2-paper") return "skipped";
  const clock = deps.clock || Date.now;
  try {
    const history = await (deps.history || fetchPaperModelRunsForModel)({
      modelId: id, beforeTime: clock() + H + 1, limit: 100
    });
    const decision = weekly ? Date.parse(result.rebalanceTime) + H : (Math.floor(clock() / H) + 1) * H;
    let recorded = false;
    if (decision > clock() && !history.some(r => Date.parse(r.rebalance_time) === decision) &&
        (weekly || result.targets?.length)) {
      const source = await (deps.source || fetchPaperModelRun)({
        modelId: result.modelId, rebalanceTime: result.rebalanceTime
      });
      if (source?.targets?.length && !source.diagnostics?.dataErrors?.length) {
        const run = planCandidate(id, source, clock(), history);
        if (run && Date.parse(run.rebalance_time) === decision) {
          await (deps.record || recordPaperModelRun)(run);
          recorded = true;
        }
      }
    }
    const due = history.filter(r => r.review?.status === "shadow_open" &&
      Date.parse(r.rebalance_time) + (weekly ? 168 : 1) * H <= clock());
    // Rotate retries so an incomplete old quote cannot starve later reviews.
    if (!due.length) return recorded ? "recorded" : "idle";
    const run = due[Math.floor(clock() / H) % due.length];
    const previous = history.find(r => Date.parse(r.rebalance_time) === Date.parse(run.rebalance_time) - 168 * H);
    const review = await (deps.evaluate || evaluateCandidate)(run, previous, clock(),
      getFuturesCandlesRange, getFuturesFundingHistory);
    if (!review || !Number.isFinite(review.returnPct)) return "awaiting_data";
    await (deps.update || updatePaperModelReview)({ modelId: id, rebalanceTime: run.rebalance_time, review });
    return "reviewed";
  } catch (error) {
    console.warn("Candidate review deferred", id, error.name);
    return "deferred";
  }
}

export async function scanDailyCandidates(dryRun, deps = {}) {
  if (dryRun) return "skipped";
  const clock = deps.clock || Date.now;
  const now = clock();
  const day = Math.floor(now / (24 * H)) * 24 * H;
  const getBars = deps.candles || getFuturesCandlesRange;
  const getRates = deps.rates || getFuturesFundingHistory;
  const ids = [R4, R6, R7];
  const jobs = ids.map(async modelId => {
    const rows = await (deps.history || fetchPaperModelRunsForModel)({ modelId, beforeTime: now + H + 1, limit: 100 });
    const due = rows.filter(r => r.review?.status === "shadow_open" && Date.parse(r.rebalance_time) + 24 * H <= now);
    if (!due.length) return;
    const run = due[Math.floor(now / H) % due.length];
    const review = await evaluateCandidate(run, null, now, getBars, getRates);
    if (Number.isFinite(review?.returnPct)) {
      await (deps.update || updatePaperModelReview)({ modelId, rebalanceTime: run.rebalance_time, review });
    }
  });
  if (now - day <= 55 * 60000) {
    const pair = async read => new Map(await Promise.all(["BTCUSDT", "ETHUSDT"].map(async s => [s, await read(s)])));
    const bars = pair(s => getBars(s, "1h", day - 169 * H, day - 1, 169));
    const rates = pair(s => getRates(s, day - 91 * 8 * H, day - 1));
    jobs.push(...ids.map(async id => {
      const run = id === R7 ? fundingSpreadPlan(await rates, clock()) : breakoutPlan(id, await bars, clock());
      if (run) await (deps.record || recordPaperModelRun)(run);
    }));
  }
  const results = await Promise.allSettled(jobs);
  if (results.some(r => r.status === "rejected")) {
    console.warn("Daily candidate data or persistence incomplete");
    return "deferred";
  }
  return "checked";
}
