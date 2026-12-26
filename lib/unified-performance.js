import { basis, forwardSample } from "./funding-forward.js";
import { reviewed } from "./profit-gate.js";
import { strategyGroupForSignal, V42_SHADOW_GROUP } from "./strategy-display-groups.js";
import { CARRY, ENHANCED, R4, R6, R7, CARRY4, RISK } from "./candidate-forward.js";

const funding = "funding_carry_perp_reversion_ema100_v2";
const models = [
  ["funding_carry_perp_trend_filter","Funding Carry","动态"],
  ["v3_1_residual_momentum_beta_neutral", "V3.1", "静默复盘"],
  [funding, "Funding Carry V2", "模拟观察邮件"],
  [ENHANCED, "V3.1 Enhanced · 前向", "静默验证"],
  [CARRY, "Funding Carry V3 · 前向", "静默验证"],
  [R4, "R4 波动收缩突破 · 前向", "静默验证"],
  [R6, "R6 趋势突破 · 前向", "静默验证"],
  [R7, "R7 资金费差 · 前向", "静默验证"],
  [CARRY4, "Funding Carry V4 · 前向", "静默验证"],
  [RISK, "V3.1 风控版 · 前向", "静默验证"],
  ["v3_4_unified_residual_volatility_risk", "V3.4", "停止新增机会邮件"],
  ["v3_3_vol_target_catastrophe_breaker", "V3.3", "历史归档"],
  ["CLEARFLOW_14", "Clearflow 14", "仅原信号退出"],
  ["CLEARFLOW_180", "Clearflow 180", "仅原信号退出"],
  ["daily_channel_20_10_long_v1", "20/10 日通道", "人工关注邮件"]
];

// Frozen 2026-12-12 offline replay. Never feed these results into the scanner.
const research = [
  { name: "R7 资金费差 · 7–12月", policy: "前段亏损 · 样本不足", n: 8, wins: 4, net: 0.01273787833, compound: 0.01276295154, dd: 0.00359714881 },
  { name: "R7 资金费差 · 2025至2026年6月", policy: "回测亏损", n: 36, wins: 15, net: -0.14297613501, compound: -0.13524419267, dd: 0.15209313789 },
  { name: "R4 波动收缩突破 · 7–12月", policy: "新时段亏损", n: 4, wins: 1, net: -0.00537144758, compound: -0.00544371326, dd: 0.01452760742 },
  { name: "R6 趋势突破 · 7–12月", policy: "新时段亏损", n: 2, wins: 0, net: -0.00752084585, compound: -0.00751111068, dd: 0.00752084585 },
  { name: "Funding Carry V4 · 延迟重放", policy: "同币冷却 7 天 · 样本不足", n: 15, wins: 7, net: 0.01338368050, compound: 0.01343274004, dd: 0.00187319913 },
  { name: "V3.1 风控版 · 延迟重放", policy: "回测亏损", n: 19, wins: 9, net: -0.03019009737, compound: -0.03363786421, dd: 0.08484904038 },
  { name: "V3.1 Enhanced · 延迟重放", policy: "未通过 · 去最佳期后亏损", n: 19, wins: 9, net: 0.04151627751, compound: 0.03620554480, dd: 0.09124769597 },
  { name: "Funding Carry V3 · 延迟重放", policy: "未通过 · 信号间隔和集中度", n: 28, wins: 12, net: 0.02402089192, compound: 0.02422518774, dd: 0.00239535369 },
  { name: "V3.1 Enhanced", policy: "研究 · 理想换仓", n: 20, wins: 8, net: 0.08207129236, compound: 0.07780477409, dd: 0.09267971217 },
  { name: "Funding Carry V3", policy: "研究 · 事后过滤", n: 35, wins: 15, net: 0.02183253983, compound: 0.02197724591, dd: 0.00262299891 }
];

function stats(rows) {
  const settled = rows.filter(r => r.status === "reviewed" && r.netOfCosts === true && Number.isFinite(r.returnPct));
  const result = { total: rows.length, n: settled.length, pending: rows.filter(r => ["pending", "shadow_open"].includes(r.status)).length };
  if (!settled.length) return result;
  const events = new Map();
  let net = 0, compound = 1, wins = 0;
  for (const r of settled) {
    const time = Date.parse(r.exitTime);
    events.set(time, (events.get(time) || 0) + r.returnPct);
    net += r.returnPct;
    compound *= 1 + r.returnPct;
    if (r.returnPct > 0) wins++;
  }
  let equity = 1, peak = 1, dd = 0;
  for (const [, change] of [...events].sort(([a], [b]) => a - b)) {
    equity += change;
    peak = Math.max(peak, equity);
    dd = Math.max(dd, 1 - equity / peak);
  }
  return { ...result, wins, net, compound: compound - 1, dd: events.has(NaN) ? null : dd };
}

export function buildUnifiedPerformance(runs, alerts) {
  const all = [], mail = [], after = [];
  function add(name, policy, records, gateRecords = records) {
    const mailed = records.filter(r => r.sent);
    const base = { name, policy: reviewed(gateRecords).state, sent: mailed.length };
    all.push({ ...base, ...stats(records) });
    if (mailed.length) mail.push({ ...base, ...stats(mailed) });
    return mailed;
  }
  for (const [id, name, policy] of models) {
    const notification = id.startsWith("CLEARFLOW") || id.startsWith("daily_channel");
    const records = runs.filter(r => r.model_id === id && (notification || r.targets?.length))
      .map(r => ({ ...r.review, sent: r.email_status === "sent" && Boolean(r.email_sent_at) }));
    const split = id === funding && records.some(r => r.basis === basis);
    const current = split ? records.filter(r => r.basis === basis) : records;
    const sent = add(name, policy, current, id === funding ? current.filter(r => forwardSample(r)) : current);
    if (split) add(name + " · 旧模拟（不参与评分）", policy, records.filter(r => r.basis !== basis), []);
    if (id !== funding) continue;
    for (const delay of [0, 5, 15, 30]) {
      const simulated = sent.map(r => {
        const b = r.deliveryBenchmark?.find(item => item.delay === delay);
        return { ...r, returnPct: b?.status === "modeled" ? b.netReturn : null, expired: b?.status === "expired" };
      });
      after.push({ name, policy: "+" + delay + " 分钟 · 过期 " + simulated.filter(r => r.expired).length,
        sent: sent.length, ...stats(simulated) });
    }
  }
  const tagged = [], shadow = [];
  for (const alert of alerts) {
    if (alert.delivery_status !== "sent") continue;
    if (strategyGroupForSignal(alert)?.id === V42_SHADOW_GROUP.id) shadow.push(alert.payload?.review || {});
    else if (alert.delivery_mode) tagged.push(alert);
  }
  if (shadow.length) {
    all.push({ name: V42_SHADOW_GROUP.label, policy: "仅影子复盘", sent: 0, ...stats(shadow) });
  }
  for (const [name, policy, match, gateExtras] of [
    ["动态弱势 SHORT", "仅影子复盘", a => a.strategy_id === "dynamic_relative_weakness_breakdown"],
    ["动态强势扩展", "仅影子复盘", a => a.payload?.signalVariant === "STRONG_EXTENSION_10_15", shadow],
    ["动态强势核心", "仅网页", a => a.payload?.signalVariant === "STRONG_CORE_8_10"]
  ]) {
    const records = tagged.filter(match).map(a => ({ ...a.payload?.review, sent: a.delivery_mode === "EMAIL" }));
    // The live profit gate still evaluates the whole variant across delivery modes.
    add(name, policy, records, gateExtras ? records.concat(gateExtras) : records);
  }
  return { all: all.concat(research.map(r => ({ ...r, total: r.n, research: true }))), mail, after };
}
