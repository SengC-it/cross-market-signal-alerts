import { forwardSample } from "./funding-forward.js";
import { fetchProfitSamples, claimPaperModelEmail, updatePaperModelEmail } from "./storage.js";

// One observation per settlement day. Decay in observation time so idle days
// do not disqualify slow strategies. This is a score, not a confidence interval.
export function eligibility(samples, now = Date.now()) {
  const days = new Map();
  for (const {time, value} of samples) {
    const t = typeof time === "number" ? time : Date.parse(time);
    if (!Number.isFinite(t) || t > now || !Number.isFinite(value)) continue;
    const day = Math.floor(t / 86400000);
    const bucket = days.get(day) || {sum:0, n:0};
    bucket.sum += value;
    bucket.n++;
    days.set(day, bucket);
  }
  let sum = 0, weight = 0, squares = 0, best = 0;
  const sorted = [...days].sort(([a],[b]) => b-a);
  sorted.forEach(([, day], i) => {
    const w = 2 ** (-i / 12);
    const contribution = w * day.sum / day.n;
    sum += contribution;
    weight += w;
    squares += contribution ** 2;
    best = Math.max(best, contribution);
  });
  const score = squares ? sum / Math.sqrt(squares) : 0;
  const passed = score > 1.645 && sum > best;
  return { passed, days: days.size, mean: weight ? sum / weight : null, score,
    state: passed ? "开启" : sum < 0 ? "暂停" : "观察" };
}

export function reviewed(rows, now) {
  return eligibility(rows.filter(r => r?.status === "reviewed" && r.netOfCosts === true)
    .map(r => ({time:r.exitTime, value:r.returnPct})), now);
}

export function clearflowGate(run) {
  return eligibility((run?.diagnostics?.portfolioPerformance?.periods || [])
    .map(p => ({time:p.end, value:p.netReturn})));
}

export async function profitGate(id, variant = null, dynamic = false) {
  try {
    const rows = await fetchProfitSamples(id, variant, dynamic);
    return reviewed(id === "funding_carry_perp_reversion_ema100_v2" ? rows.filter(r=>forwardSample(r)) : rows);
  } catch {
    console.warn("Profit lookup unavailable", id);
    return {...eligibility([]), state:"数据不可用"};
  }
}

export async function blockEntry(modelId, rebalanceTime, observe) {
  const gate = await profitGate(modelId);
  if (gate.passed) return null;
  const key = {modelId, rebalanceTime};
  if (await claimPaperModelEmail(key)) {
    await updatePaperModelEmail({...key, emailStatus:"suppressed", emailResult:{reason:"profit_gate",gate,forward:await observe?.()}});
  }
  return {emailStatus:"suppressed", deferredReason:"profit_gate", gate};
}
