import { clearflowGate } from "./profit-gate.js";
import { exitOnlyEmail, exitOnlyState } from "./clearflow-exit-only.js";
import { sendEmail } from "./email.js";
import { enrichClearflowTradePlan, clearflowTradePlanLines } from "./clearflow-trade-plan.js";
import { buildModelMetadata } from "./model-metadata.js";
import { DAY_MS, DEFENSIVE_ROTATION_CANDIDATES, prepareRotationData, rotationTargets } from "./market-rotation.js";
import {
  fetchPaperModelRun, fetchPreviousPaperModelRun, recordPaperModelRun,
  claimPaperModelEmail, updatePaperModelEmail, isSupabaseConfigured
} from "./storage.js";

export const CLEARFLOW_MODEL = Object.freeze({
  ...DEFENSIVE_ROTATION_CANDIDATES.find((model) => model.id === "quality_momentum_180_btc_100"),
  id: "CLEARFLOW_180", name: "CLEARFLOW_180", version: "CLEARFLOW_180",
  state: "PAPER", capitalWeight: 0, deploymentGatePassed: false, notificationOnly: true
});
const metadata = buildModelMetadata({ modelVersion: CLEARFLOW_MODEL.version,
  modelFamily: CLEARFLOW_MODEL.id, configSnapshot: CLEARFLOW_MODEL });
const average = (rows) => rows.reduce((sum, row) => sum + row.close, 0) / rows.length;
const timeText = (time) => new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai", dateStyle: "medium", timeStyle: "short"
}).format(new Date(time));

function history(data, symbol, cutoff) {
  const bars = data.get(symbol);
  const rows = [];
  for (let i = 100; i > 0; i--) {
    const bar = bars?.get(cutoff - i * DAY_MS);
    if (!bar) throw new Error(`${symbol}: 完整日线不足，暂不改变观察目标`);
    rows.push(bar);
  }
  return rows;
}

export function clearflowDecision({ data, cutoff, previous }) {
  const benchmark = history(data, "BTCUSDT", cutoff);
  const btcTrend = benchmark.at(-1).close > average(benchmark);
  const weekly = Math.floor(cutoff / DAY_MS) % 7 === 0;
  const oldTargets = previous?.targets || [];
  // An ambiguous delivery is not proof of a position. Send a new dated reconciliation.
  const unresolved = ["pending", "failed", "sending"].includes(previous?.email_status)
    ? previous.diagnostics?.exits || [] : [];
  let weights = Object.fromEntries(oldTargets.map((target) => [target.symbol, target.targetWeight]));
  let event = previous ? "unchanged" : "activation";
  const exits = [];
  if (!btcTrend) {
    weights = {};
    if (oldTargets.length) event = "risk_off";
  } else if (weekly) {
    weights = rotationTargets(data, cutoff - DAY_MS, CLEARFLOW_MODEL);
    if (previous) event = "weekly_rebalance";
  } else {
    for (const target of oldTargets) {
      const rows = history(data, target.symbol, cutoff);
      if (rows.at(-1).close <= average(rows)) {
        delete weights[target.symbol];
        exits.push(target.symbol);
      }
    }
    if (exits.length) event = "trend_exit";
  }
  const targets = Object.entries(weights).map(([symbol, targetWeight]) => ({
    symbol, side: "LONG", targetWeight,
    referencePrice: data.get(symbol)?.get(cutoff - DAY_MS)?.close,
    referenceTime: new Date(cutoff).toISOString()
  }));
  const currentSymbols = new Set(targets.map((target) => target.symbol));
  const previousSymbols = new Set(oldTargets.map((target) => target.symbol));
  return { event, btcTrend, weekly, targets,
    entries: targets.filter((target) => !previousSymbols.has(target.symbol)).map((target) => target.symbol),
    exits: [...new Set([...oldTargets.map(t => t.symbol), ...unresolved])].filter(s => !currentSymbols.has(s)),
    reconcile: unresolved.filter(s => !currentSymbols.has(s)),
    shouldEmail: event !== "unchanged" || unresolved.some(s => !currentSymbols.has(s)) };
}

const API = "https://data-api.binance.vision/api/v3";
async function marketRequest(path) {
  const response = await fetch(`${API}/${path}`, { signal: AbortSignal.timeout(15_000) });
  if (!response.ok) throw new Error(`CLEARFLOW_180行情请求失败 ${response.status}`);
  return response.json();
}

export async function clearflowMarketData({ cutoff, previous }) {
  async function candles(symbol) {
    const rows = await marketRequest(`klines?symbol=${encodeURIComponent(symbol)}&interval=1d&startTime=${cutoff - 201 * DAY_MS}&endTime=${cutoff - 1}&limit=201`);
    if (!Array.isArray(rows)) throw new Error(`Invalid daily candles: ${symbol}`);
    return rows.map((row) => ({ time: Number(row[0]), open: Number(row[1]), close: Number(row[4]), quoteVolume: Number(row[7]) }));
  }
  const series = { BTCUSDT: await candles("BTCUSDT") };
  const benchmarkData = prepareRotationData(series);
  const benchmark = history(benchmarkData, "BTCUSDT", cutoff);
  // Risk-off only needs BTC; no full-market scan or fabricated positions.
  if (benchmark.at(-1).close <= average(benchmark)) return { data: benchmarkData, symbolsScanned: 1 };
  let symbols = previous?.targets?.map((target) => target.symbol) || [];
  if (Math.floor(cutoff / DAY_MS) % 7 === 0) {
    const exchange = await marketRequest("exchangeInfo");
    const bases = new Set(exchange.symbols.map((symbol) => symbol.baseAsset));
    symbols = exchange.symbols.filter((symbol) => {
      const underlying = symbol.baseAsset.replace(/(UP|DOWN|BULL|BEAR)$/, "");
      return symbol.quoteAsset === "USDT" && symbol.status === "TRADING" && symbol.isSpotTradingAllowed !== false
        && !(underlying !== symbol.baseAsset && bases.has(underlying));
    }).map((symbol) => symbol.symbol);
  }
  symbols = [...new Set(symbols)].filter((symbol) => symbol !== "BTCUSDT");
  let next = 0;
  const errors = [];
  await Promise.all(Array.from({ length: Math.min(24, symbols.length) }, async () => {
    while (next < symbols.length && errors.length === 0) {
      const symbol = symbols[next++];
      try { series[symbol] = await candles(symbol); }
      catch (error) { errors.push(`${symbol}: ${error.message}`); }
    }
  }));
  if (errors.length) throw new Error(`Incomplete universe; email suppressed: ${errors[0]}`);
  return { data: prepareRotationData(series), symbolsScanned: Object.keys(series).length };
}

export function renderClearflowEmail(run) {
  const labels = { activation: "观察已启用", weekly_rebalance: "周度换仓观察", risk_off: "趋势转弱／空仓提醒", trend_exit: "个币趋势退出提醒" };
  const decision = run.diagnostics;
  const exposure = run.targets.reduce((sum, target) => sum + target.targetWeight, 0);
  const lines = [
    ...(decision.reconcile?.length ? ["【退出核对】上次投递未确认，请核对实际持仓，已退出请勿重复操作：" + decision.reconcile.join("、")] : []),
    `CLEARFLOW_180｜${labels[decision.event] || "观察状态"}`,
    `日线数据截止：${timeText(run.data_cutoff_time)}（该时刻之前的完整日线）`,
    `邮件生成：${timeText(Date.now())}；以下为现货执行参考，不是假定成交。`,
    `BTC 100 日趋势：${decision.btcTrend ? "向上" : "转弱，观察目标为空仓"}`,
    `新增观察：${decision.entries.join("、") || "无"}`,
    `退出观察：${decision.exits.join("、") || "无"}`,
    ...clearflowTradePlanLines(run, { trendDays: CLEARFLOW_MODEL.ownTrend, checkMinute: 10 }),
    `现金目标：${((1 - exposure) * 100).toFixed(2)}%`,
    "", "检查时间：北京时间每天 08:10；失败于 08:30、08:50 重试。周四执行周度选择，其他日期只检查退出。",
    "首次启用从空仓观察开始；不会补记历史持仓。仅在启用、周度轮换或退出发生时发送，重复执行不会重复通知。",
    "", "研究结果：2025-01-01 至 2026-10-27 模拟净收益 +8.92%，最大回撤 15.20%；双倍成本净收益 +5.57%。",
    "成本假设：往返手续费及滑点共 0.40%；2025 单年 -2.17%。这段历史在追加研究中被重复使用，独立样本外验证尚未通过。",
    "当前为观察提醒；未自动下单，实际持仓未知，未假设邮件送达即成交，未生成模拟前向盈利。",
    "策略表现：https://cross-market-signal-alerts.vercel.app/",
    `模型：${CLEARFLOW_MODEL.version}；真实资金配置：0。`
  ];
  return { subject: `[CLEARFLOW_180][PAPER] ${labels[decision.event] || "状态"}｜${run.targets.length ? `${run.targets.length} 个币` : "现金／空仓"}`,
    text: lines.join("\n"), idempotencyKey: `clearflow180/${run.rebalance_time}` };
}

const services = {
  configured: isSupabaseConfigured, fetchRun: fetchPaperModelRun, previousRun: fetchPreviousPaperModelRun,
  record: recordPaperModelRun, claim: claimPaperModelEmail, updateEmail: updatePaperModelEmail,
  marketData: clearflowMarketData, tradePlan: enrichClearflowTradePlan, send: sendEmail
};

export async function runClearflowScan({ dryRun = false, now = Date.now() } = {}, deps = services) {
  const cutoff = Math.floor(now / DAY_MS) * DAY_MS;
  const rebalanceTime = new Date(cutoff).toISOString();
  const key = { modelId: CLEARFLOW_MODEL.id, rebalanceTime };
  if (!dryRun && !deps.configured()) throw new Error("CLEARFLOW_180需要持久化通知去重记录");
  let run = await deps.fetchRun(key);
  if (!run) {
    const previous = await deps.previousRun({ modelId: CLEARFLOW_MODEL.id, beforeTime: cutoff });
    const market = await deps.marketData({ cutoff, previous });
    const decision = clearflowDecision({ data: market.data, cutoff, previous });
    const delivery = exitOnlyState(previous, decision);
    run = {
      model_id: CLEARFLOW_MODEL.id, model_version: CLEARFLOW_MODEL.version,
      model_fingerprint: metadata.fingerprint, code_commit: metadata.codeCommit,
      rebalance_time: rebalanceTime, data_cutoff_time: rebalanceTime,
      state: "PAPER", deployment_gate_passed: false, capital_weight: 0, predicted_beta: null,
      gross_exposure: decision.targets.reduce((sum, target) => sum + target.targetWeight, 0),
      eligible_symbols: market.symbolsScanned, targets: decision.targets,
      risk_state: { notificationOnly: true, actualPositionsUnknown: true },
      diagnostics: { ...delivery, event: decision.event, btcTrend: decision.btcTrend, weekly: decision.weekly,
        entries: decision.entries, exits: decision.exits, reconcile: decision.reconcile, modelConfig: CLEARFLOW_MODEL },
      review: { status: "not_applicable", reason: "通知记录；无假定成交，无前向模拟盈亏" },
      email_status: delivery.noticeExits.length ? "pending" : "suppressed"
    };
    if (deps.tradePlan && decision.shouldEmail) run = await deps.tradePlan(run, { data: market.data, previous, trendDays: CLEARFLOW_MODEL.ownTrend, now });
    if (decision.shouldEmail && decision.entries.length && clearflowGate(run).passed) {
      run.diagnostics.noticeEntries = decision.entries;
      run.email_status = "pending";
    }
    if (!dryRun) { await deps.record(run); run = await deps.fetchRun(key); }
  }
  if (dryRun && deps.tradePlan && (!run.diagnostics.executionPlan || !run.diagnostics.portfolioPerformance)) {
    const previous = await deps.previousRun({ modelId: CLEARFLOW_MODEL.id, beforeTime: cutoff });
    run = await deps.tradePlan(run, { previous, trendDays: CLEARFLOW_MODEL.ownTrend, now });
  }
  if (dryRun) return { ok: true, dryRun: true, model: CLEARFLOW_MODEL.name, run, emailPreview: exitOnlyEmail(run) };
  if (!run) throw new Error("CLEARFLOW_180通知记录写入后未查到，未发送邮件");
  const claimed = await deps.claim(key);
  const message = claimed && (claimed.diagnostics.noticeEntries?.length ? renderClearflowEmail(claimed) : exitOnlyEmail(claimed));
  if (claimed && !message) {
    await deps.updateEmail({ ...key, emailStatus: "suppressed", emailResult: { reason: "entries_paused" } });
  } else if (message) {
    let accepted = false;
    try {
      const result = await deps.send(message);
      if (!result || result.accepted?.length === 0) throw new Error("邮件未被接受");
      if (result?.skipped) throw new Error("邮件服务未配置");
      accepted = true;
      await deps.updateEmail({ ...key, emailStatus: "sent", sentAt: new Date().toISOString(),
        emailResult: { messageId: result.messageId || result.id || null, accepted: result.accepted || null } });
    } catch (error) {
      if (accepted) throw error; // Preserve sending until reconciliation.
      await deps.updateEmail({ ...key, emailStatus: "failed", emailResult: { error: error.message } });
      throw error;
    }
  }
  const current = await deps.fetchRun(key);
  return { ok: !["sending", "failed"].includes(current.email_status), model: CLEARFLOW_MODEL.name, modelId: CLEARFLOW_MODEL.id,
    event: current.diagnostics.event, emailStatus: current.email_status,
    emailSentAt: current.email_sent_at || null, targetCount: current.targets.length,
    dataCutoffTime: current.data_cutoff_time, capitalWeight: 0 };
}
