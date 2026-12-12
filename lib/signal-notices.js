import { createHash } from "node:crypto";
import { sendEmail } from "./email.js";
import {
  fetchRecentSentAlerts, fetchRecentPaperEmailRuns, recordPaperModelRun,
  claimPaperModelEmail, updatePaperModelEmail
} from "./storage.js";

const H = 3600000;
const reasons = {
  stop_loss: "模拟止损", atr_stop: "波动止损", take_profit: "模拟止盈",
  funding_threshold: "资金费条件变化", trend_reversal: "趋势反转",
  max_holding: "持有期结束", time_exit: "持有期结束", catastrophe_stop: "组合风控触发"
};
const stamp = value => /^\d{13}$/.test(String(value)) ? Number(value) : Date.parse(value);
const display = time => new Date(time + 8 * H).toISOString().slice(0, 16).replace("T", " ") + " 北京时间";

export function noticeEvents(alerts, runs, now) {
  const events = [];
  function add(key, label, asset, sent, expiry, review) {
    const sentAt = stamp(sent);
    if (!(sentAt <= now && now - sentAt <= 9 * 24 * H) || !asset || !key) return;
    const closed = review?.status === "reviewed" && stamp(review.exitTime) <= now;
    const at = closed ? stamp(review.exitTime) : stamp(expiry);
    if (!(at > sentAt && at <= now && now - at <= (closed ? 6 : 1) * H)) return;
    const type = closed ? "模型退出" : "入场窗口已过期";
    const note = closed ? reasons[review.exitReason] || "模型已结束跟踪" : "原入场条件已过期，不代表已有仓位触发退出。";
    const hash = createHash("sha256").update(JSON.stringify([key, asset, type])).digest("hex");
    events.push({ modelId: "notice:" + hash, rebalanceTime: new Date(sentAt).toISOString(),
      subject: "【" + type + "】" + label + " · " + asset,
      text: [label + " · " + asset, "原邮件时间 " + display(sentAt), type + " " + display(at),
        note, "仅跟踪原观察信号。未连接实际持仓，未执行交易。"].join("\n") });
  }
  for (const a of alerts) {
    if (a.delivery_mode !== "EMAIL" || a.delivery_status !== "sent" ||
        a.strategy_id !== "dynamic_relative_weakness_breakdown") continue;
    add(a.signal_key, "动态弱势 SHORT", a.asset, a.sent_at, a.payload?.validUntil, a.payload?.review);
  }
  for (const r of runs) {
    if (r.email_status !== "sent" || !r.email_sent_at) continue;
    const key = r.model_id + "/" + r.rebalance_time;
    if (r.model_id === "funding_carry_perp_reversion_ema100_v2") {
      for (const t of r.targets) {
        const position = r.review?.positions?.find(p => p.symbol === t.symbol);
        add(key, "Funding Carry V2", t.symbol, r.email_sent_at, t.nextFundingTime, position);
      }
    } else if (r.model_id === "v3_4_unified_residual_volatility_risk") {
      add(key, "V3.4", r.targets.map(t => t.symbol).join(" / "), r.email_sent_at, null, r.review);
    } else if (r.model_id === "daily_channel_20_10_long_v1") {
      for (const t of r.diagnostics?.entries || []) add(key, "20/10 日通道", t.asset, r.email_sent_at, t.validUntil);
    }
  }
  return events;
}

async function deliver(event, deps) {
  const { modelId, rebalanceTime, subject, text } = event;
  await (deps.record || recordPaperModelRun)({
    model_id: modelId, model_version: "signal_notice_1", model_fingerprint: modelId.slice(7, 23),
    code_commit: process.env.VERCEL_GIT_COMMIT_SHA || "local",
    rebalance_time: rebalanceTime, data_cutoff_time: rebalanceTime,
    state: "PAPER", deployment_gate_passed: false, capital_weight: 0, gross_exposure: 0,
    targets: [], eligible_symbols: 0, risk_state: { notificationOnly: true }, diagnostics: { subject },
    email_status: "pending", review: { status: "not_applicable" }
  });
  const key = { modelId, rebalanceTime };
  if (!await (deps.claim || claimPaperModelEmail)(key)) return false;
  // If SMTP acceptance is uncertain leave the claim in place, never replay automatically.
  const result = await (deps.send || sendEmail)({ subject, text, idempotencyKey: modelId });
  const sent = Boolean(result && !result.skipped && (!Array.isArray(result.accepted) || result.accepted.length));
  await (deps.update || updatePaperModelEmail)({ ...key, emailStatus: sent ? "sent" : "failed",
    sentAt: sent ? new Date().toISOString() : null, emailResult: { id: result?.messageId || result?.id || null } });
  return sent ? true : "failed";
}

export async function sendSignalNotices(dryRun, deps = {}) {
  if (dryRun) return { skipped: true };
  try {
    const [alerts, runs] = await Promise.all([
      (deps.alerts || fetchRecentSentAlerts)(100), (deps.runs || fetchRecentPaperEmailRuns)(100)
    ]);
    const events = noticeEvents(alerts, runs, (deps.clock || Date.now)());
    const results = await Promise.allSettled(events.map(e => deliver(e, deps)));
    const failed = results.filter(r => r.status === "rejected" || r.value === "failed").length;
    if (failed) console.warn("Unconfirmed signal notices", failed);
    return { sent: results.filter(r => r.value === true).length, failed };
  } catch (error) {
    console.warn("Notice lookup deferred", error.name);
    return { deferred: true };
  }
}
