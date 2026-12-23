import { profitGate } from "./profit-gate.js";
import { markSignalAsWebOverflow } from "./production-signal-policy.js";

// Re-route actionable scans only. Frozen offline research never enters these queues.
export async function routeProfit(route, lookup = profitGate) {
  const signals = [...route.emailEligibleSignals, ...route.webSignals, ...route.shadowOnlySignals];
  const decisions = new Map();
  route.emailEligibleSignals = [];
  route.webSignals = [];
  route.shadowOnlySignals = [];
  for (const signal of signals) {
    const {strategyId, signalVariant} = signal;
    const key = JSON.stringify([strategyId, signalVariant]);
    if (!decisions.has(key)) decisions.set(key, lookup(strategyId, signalVariant || null, true));
  }
  for (const signal of signals) {
    const gate = await decisions.get(JSON.stringify([signal.strategyId, signal.signalVariant]));
    if (!gate.passed) {
      if (signal.signalTier === "SHADOW_ONLY") route.shadowOnlySignals.push(signal);
      else route.webSignals.push(markSignalAsWebOverflow(signal, "profit_gate"));
      continue;
    }
    route.emailEligibleSignals.push({...signal, signalTier: "TRADE_WATCH",
      signalTierLabel:"动态盈利观察", productionPolicyReason:"近期已结算扣费收益通过动态评估",
      delivery:{...signal.delivery, mode:"EMAIL", emailSuppressed:false, suppressionReason:null, shadowRecorded:false}});
  }
  route.emailEligibleSignals.sort((a,b) => b.recommendationScore-a.recommendationScore);
  route.eligibleHighQualitySignals = route.emailEligibleSignals.length;
  route.emailCandidates = route.emailEligibleSignals;
}
