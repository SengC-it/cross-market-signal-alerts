import {profitGate} from "./profit-gate.js";
import {settleDaily} from "./daily-profit.js";
import { DAILY_CHANNEL_POLICY as POLICY } from "./daily-channel-policy.js";
import { MULTI_HORIZON_CANDIDATES, trendContext, trendSignal } from "./strategies/multi-horizon-trend.js";
import { lowest } from "./indicators.js";
import { getFuturesCandles, getFuturesExchangeSymbols, getFuturesOrderBook } from "./market-data.js";
import { sendEmail } from "./email.js";
import { isSupabaseConfigured, fetchPaperModelRun, fetchPaperModelRunsForModel,
  recordPaperModelRun, claimPaperModelEmail, updatePaperModelEmail } from "./storage.js";

const DAY = 86_400_000;
const RULE = MULTI_HORIZON_CANDIDATES.find((r) => r.id === POLICY.strategyId);
const defaults = { profitGate, settleDaily, getCandles: getFuturesCandles, getSymbols: getFuturesExchangeSymbols,
  getBook: getFuturesOrderBook, sendEmail, configured: isSupabaseConfigured,
  fetchRun: fetchPaperModelRun, fetchRuns: fetchPaperModelRunsForModel, recordRun: recordPaperModelRun,
  claimEmail: claimPaperModelEmail, updateEmail: updatePaperModelEmail, clock: () => Date.now() };

export function renderDailyChannelEmail(run) {
  const d = run.diagnostics;
  const s = POLICY.validation;
  const lines = [
    d.activation ? "20/10日通道做多邮件提醒已启用。此邮件仅确认配置，没有当前入场信号。" : "20/10日通道做多｜人工关注提醒",
    "观察策略，尚未证明稳定盈利；不自动下单，不代表已成交或持有仓位。",
    "规则：日线收盘突破前20日最高价，3ATR止损、3R止盈，最长7天；日线跌破前10日最低价时人工退出。",
    "扫描北京时间每日08:05，08:20、08:35重试；没有新信号不发邮件。",
    `后续回放 ${s.start.slice(0, 10)} 至 ${new Date(Date.parse(s.endExclusive) - DAY).toISOString().slice(0, 10)}：${s.trades}笔/${s.symbols}币种，模拟组合净收益${pct(s.netReturn)}；成本加倍${pct(s.doubleCostReturn)}。`,
    "回放仅供参考：三个候选共用后续样本，存在筛选偏差；删除最大两笔盈利会转负，不保证未来收益。",
    "每轮成本按0.24%估算，实际手续费、滑点和资金费可能更高；参考单笔风险不超过账户0.25%，同时最多两笔、总风险不超过0.5%，需自行核对已有持仓。"
  ];
  for (const warning of d.warnings || []) if (warning.error) lines.push("行情异常，请独立核对：" + warning.symbol);
  for (const e of d.entries || []) lines.push("", `${e.asset}｜LONG 做多关注`,
    `参考卖一报价 ${e.referencePrice}（${new Date(e.quoteObservedAt).toISOString()}），不是成交价；仅在收到邮件后自行决定。`,
    `参考止损 ${e.stopLoss}；参考止盈 ${e.takeProfit}；最长168小时。`,
    `本次入场提醒失效于 ${new Date(e.validUntil).toISOString()}；过期或价格偏离日线收盘超过0.3%不追单。`);
  for (const e of d.exits || []) lines.push("", `${e.asset}｜日线跌破10日通道退出提醒`,
    "仅针对你自行持有的相关仓位作人工检查；系统没有持仓信息，不代表已执行平仓。");
  lines.push("", "系统为提醒服务，交易与风险管理由你决定。资金费有利收入未计入回放，不利支出已扣除。",
    `版本 ${POLICY.modelVersion}；研究指纹 ${POLICY.researchFingerprint}`);
  return { subject: d.activation ? "新策略提醒已启用｜20/10日通道做多（观察）"
    : `日线通道观察｜${d.entries.length}个入场/${d.exits.length}个退出提醒`,
    text: lines.join("\n"), idempotencyKey: `${run.model_id}/${run.rebalance_time}` };
}

function pct(v) { return `${(v * 100).toFixed(2)}%`; }
function notificationRow(modelId, rebalanceTime, diagnostics) {
  return { model_id: modelId, model_version: POLICY.modelVersion,
    model_fingerprint: POLICY.researchFingerprint,
    code_commit: process.env.DAILY_CHANNEL_RELEASE_SOURCE_SHA256 ? `source-sha256:${process.env.DAILY_CHANNEL_RELEASE_SOURCE_SHA256}` : "uncommitted",
    rebalance_time: new Date(rebalanceTime).toISOString(), data_cutoff_time: new Date(rebalanceTime).toISOString(),
    state: "PAPER", deployment_gate_passed: false, capital_weight: 0, gross_exposure: 0,
    eligible_symbols: diagnostics.entries.length, targets: [], diagnostics,
    risk_state: { notificationOnly: true, actualPositionsUnknown: true }, email_status: "pending",
    review: { status: "not_applicable", reason: "Notification ledger only; no assumed fills or simulated forward PnL" } };
}

async function deliver(row, deps) {
  if (row.diagnostics.entries.length && !row.diagnostics.exits.length && !(await deps.profitGate(row.model_id)).passed) {
    await deps.recordRun({...row,email_status:"suppressed"});
    return {status:"observing", emailed:false};
  }
  await deps.recordRun(row);
  const claimed = await deps.claimEmail({ modelId: row.model_id, rebalanceTime: row.rebalance_time });
  if (!claimed) return { status: "duplicate_or_delivery_uncertain", emailed: false };
  if (!claimed.diagnostics.activation && claimed.diagnostics.entries.some((e) =>
    e.validUntil <= deps.clock() || deps.clock() - e.quoteObservedAt > 30_000)) {
    await deps.updateEmail({ modelId: row.model_id, rebalanceTime: row.rebalance_time,
      emailStatus: "suppressed", emailResult: { reason: "quote_expired_before_delivery" } });
    return { status: "quote_expired_before_delivery", emailed: false };
  }
  let result;
  try {
    result = await deps.sendEmail(renderDailyChannelEmail(claimed));
    if (!result || result.skipped || (Array.isArray(result.accepted) && !result.accepted.length)) {
      await deps.updateEmail({ modelId: row.model_id, rebalanceTime: row.rebalance_time,
        emailStatus: "failed", emailResult: { skipped: true, reason: result?.reason || "recipient_not_accepted" } });
      return { status: "email_not_accepted", emailed: false };
    }
  } catch (e) {
    await deps.updateEmail({ modelId: row.model_id, rebalanceTime: row.rebalance_time,
      emailStatus: "failed", emailResult: { error: String(e.message).slice(0, 200) } });
    throw e;
  }
  // A delivery-status write failure must retain the sending claim: never send again automatically.
  await deps.updateEmail({ modelId: row.model_id, rebalanceTime: row.rebalance_time,
    emailStatus: "sent", sentAt: new Date(deps.clock()).toISOString(),
    emailResult: { messageId: result?.messageId || result?.id || null, accepted: result?.accepted || null } });
  return { status: "email_accepted", emailed: true, messageId: result?.messageId || result?.id || null };
}

export async function runDailyChannelScan({ dryRun = false, activation = false } = {}, overrides = {}) {
  const deps = { ...defaults, ...overrides };
  const now = deps.clock();
  if (!POLICY.enabled || !RULE) return { status: "disabled", emailed: false };
  if (!deps.configured()) throw Error("Daily-channel notifications require durable storage");
  const day = Math.floor(now / DAY) * DAY;
  if (activation) {
    const row = notificationRow(`${POLICY.strategyId}:activation`, Date.parse("2026-10-24T00:00:00Z"),
      { activation: true, entries: [], exits: [], preparedAt: new Date(now).toISOString() });
    return dryRun ? { status: "dry_run", email: renderDailyChannelEmail(row) } : deliver(row, deps);
  }
  const fresh = now - day <= POLICY.freshMinutes * 60_000;
  // A late scan can still evaluate previously notified exits.
  const existing = await deps.fetchRun({ modelId: POLICY.strategyId, rebalanceTime: day });
  if (existing && !dryRun) {
    if (existing.email_status !== "pending") return { status: "duplicate_or_delivery_uncertain", emailed: false };
    return deliver(existing, deps);
  }
  const prior = await deps.fetchRuns({ modelId: POLICY.strategyId, beforeTime: day, limit: 10 });
  const reservedRuns = prior.filter((r) => ["sent", "sending", "failed"].includes(r.email_status));
  const exited = new Set(reservedRuns.filter((r) => r.email_status === "sent")
    .flatMap((r) => (r.diagnostics?.exits || []).map((e) => e.entryKey)));
  const active = reservedRuns.flatMap((r) => r.diagnostics?.entries || [])
    .filter((e) => e.reservedUntil > now && !exited.has(e.entryKey));
  if (!fresh && !active.length && !dryRun) return { status: "outside_signal_window", emailed: false };
  const held = new Set(active.map(e => e.asset));
  const symbols = [...held];
  const evaluations = new Map();
  const errors = [];
  let cursor = 0;
  async function worker() {
    while (cursor < symbols.length) {
      const symbol = symbols[cursor++];
      try {
        const daily = (await deps.getCandles(symbol, "1d", 128)).filter((c) => c.openTime + DAY <= now);
        const i = daily.length - 1;
        if (i < 100) {
          if (held.has(symbol)) throw Error("missing_position_history");
          continue;
        }
        if (daily[i].openTime + DAY !== day || daily.slice(i - 100).some((c, j) =>
          c.openTime !== daily[i - 100].openTime + j * DAY)) throw Error("stale_or_missing_daily_candles");
        const context = trendContext(daily);
        evaluations.set(symbol, { signal: trendSignal(RULE, daily, i, context), close: daily[i].close,
          channelExit: daily[i].close < lowest(context.lows, 10, i) });
      } catch (e) { errors.push({ symbol, error: String(e.message).slice(0, 150) }); }
    }
  }
  await Promise.all(Array.from({ length: 12 }, () => worker()));

  const exits = active.filter((e) => evaluations.get(e.asset)?.channelExit).map((e) => ({ asset: e.asset, entryKey: e.entryKey }));
  if (!exits.length && fresh && !errors.length) {
    try {
      const tradable = new Set(await deps.getSymbols());
      if (!tradable.size) throw Error("missing_symbol_list");
      symbols.push(...POLICY.universe.filter(s => !held.has(s) && tradable.has(s)).sort());
      await Promise.all(Array.from({ length: 12 }, () => worker()));
    } catch (error) {
      errors.push({ symbol: "universe", error: String(error.message).slice(0, 150) });
    }
  }
  if (!dryRun && !exits.length) {
    try { await deps.settleDaily(prior,now); } catch { console.warn("Daily replay deferred"); }
  }
  const capacity = Math.max(0, POLICY.maxReservedAlerts - active.length);
  const entries = [];
  const warnings = [...errors];
  for (const symbol of symbols) {
    if (exits.length || !fresh || errors.length || entries.length >= Math.min(POLICY.maxNewSignals, capacity)) break;
    const e = evaluations.get(symbol);
    if (!e?.signal || held.has(symbol)) continue;
    const book = await deps.getBook(symbol, 5);
    const price = Number(book?.asks?.[0]?.[0]);
    const quoteTime = Number(book?.T || book?.E);
    const observedAt = deps.clock();
    if (!(price > 0) || !Number.isFinite(quoteTime) || Math.abs(observedAt - quoteTime) > 30_000
      || Math.abs(price / e.close - 1) > POLICY.maxPriceDrift) {
      warnings.push({ symbol, reason: "stale_quote_or_price_drift" }); continue;
    }
    entries.push({ asset: symbol, direction: "LONG", entryKey: `${POLICY.strategyId}/${day}/${symbol}`,
      referencePrice: price, quoteObservedAt: observedAt, signalCandleClosedAt: day,
      stopLoss: price * (1 - e.signal.stopPct), takeProfit: price * (1 + 3 * e.signal.stopPct),
      validUntil: Math.min(day + POLICY.freshMinutes * 60_000, observedAt + 15 * 60_000),
      reservedUntil: observedAt + POLICY.reservationHours * 3_600_000 });
  }
  if (!exits.length && errors.length) return { status: "market_data_incomplete", emailed: false, errors };
  if (dryRun) return { status: "dry_run", fresh, emailed: false, scanned: symbols.length, entries, exits, warnings };
  if (!entries.length && !exits.length) return { status: "no_new_signals", emailed: false, scanned: symbols.length, warnings };
  if (!exits.length && deps.clock() - day > POLICY.freshMinutes * 60_000) return { status: "signal_expired_during_scan", emailed: false };
  const row = notificationRow(POLICY.strategyId, day, { entries, exits, warnings,
    notificationOnly: true, preparedAt: new Date(deps.clock()).toISOString() });
  return { ...await deliver(row, deps), scanned: symbols.length, entries: entries.length, exits: exits.length };
}
