import { sendEmail } from "./email.js";
import { profitGate } from "./profit-gate.js";
import { recordPaperModelRun, claimPaperModelEmail, updatePaperModelEmail } from "./storage.js";

export async function recordCandidate(run) {
  const gate = await profitGate(run.model_id);
  const open = Date.parse(run.rebalance_time);
  const eligible = gate.passed && open > Date.now();
  await recordPaperModelRun({...run, email_status:eligible ? "pending" : "suppressed"});
  if (!eligible) return;
  const key = {modelId:run.model_id, rebalanceTime:run.rebalance_time};
  const claimed = await claimPaperModelEmail(key);
  if (!claimed) return;
  const targets = claimed.targets.map(t => t.symbol + " " + t.side + " " + (100*Math.abs(t.targetWeight)).toFixed(1) + "%");
  await sendObservation(key, open, targets.join("\n"));
}

export async function sendObservation(key, validUntil, details) {
  const {modelId, rebalanceTime} = key;
  if (Date.now() >= validUntil) {
    await updatePaperModelEmail({...key,emailStatus:"suppressed",emailResult:{reason:"expired"}});
    return;
  }
  // Leave an uncertain SMTP claim in place to prevent duplicate sends.
  const result = await sendEmail({subject:"策略观察 · " + modelId,
    text:[modelId, details, "提醒有效至 " + new Date(validUntil).toISOString(),
      "基于已结算模拟净收益动态筛选。仅供人工观察，未执行交易，未来可能亏损。"].join("\n"),
    idempotencyKey:modelId+"/"+rebalanceTime});
  const sent = result && !result.skipped && result.accepted?.length !== 0;
  await updatePaperModelEmail({...key,emailStatus:sent?"sent":"failed", sentAt:sent?new Date().toISOString():null});
}
