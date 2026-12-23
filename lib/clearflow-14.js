import { clearflowGate } from "./profit-gate.js";
import { exitOnlyEmail, exitOnlyState } from "./clearflow-exit-only.js";
import { sendEmail } from "./email.js";
import { enrichClearflowTradePlan, clearflowTradePlanLines } from "./clearflow-trade-plan.js";
import { buildModelMetadata } from "./model-metadata.js";
import { DAY_MS, prepareRotationData, rotationTargets } from "./market-rotation.js";
import {
  fetchPaperModelRun, fetchPreviousPaperModelRun, recordPaperModelRun,
  claimPaperModelEmail, updatePaperModelEmail, isSupabaseConfigured
} from "./storage.js";

export const CLEARFLOW_14_MODEL = Object.freeze({
  family: "quality_momentum", lookback: 14, regime: 100, ownTrend: 50,
  rebalanceDays: 3, liquidityRank: 20, minDailyQuoteVolume: 1_000_000,
  positions: 5, maxWeight: 0.2, targetAnnualVolatility: 0.3,
  feePerSide: 0.001, slippagePerSide: 0.001,
  id: "CLEARFLOW_14", name: "CLEARFLOW_14", version: "CLEARFLOW_14",
  state: "PAPER", capitalWeight: 0, deploymentGatePassed: false, notificationOnly: true
});
const metadata = buildModelMetadata({ modelVersion: CLEARFLOW_14_MODEL.version,
  modelFamily: CLEARFLOW_14_MODEL.id, configSnapshot: CLEARFLOW_14_MODEL });
const average = (rows) => rows.reduce((sum, row) => sum + row.close, 0) / rows.length;
const timeText = (time) => new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai", dateStyle: "medium", timeStyle: "short"
}).format(new Date(time));

function history(data, symbol, cutoff, count) {
  const bars = data.get(symbol);
  const rows = [];
  for (let i = count; i > 0; i--) {
    const bar = bars?.get(cutoff - i * DAY_MS);
    if (!bar) throw new Error(`${symbol}: 完整日线不足，暂不改变观察目标`);
    rows.push(bar);
  }
  return rows;
}

export function clearflow14Decision({ data, cutoff, previous }) {
  const benchmark = history(data, "BTCUSDT", cutoff, CLEARFLOW_14_MODEL.regime);
  const btcTrend = benchmark.at(-1).close > average(benchmark);
  const rebalance = Math.floor(cutoff / DAY_MS) % CLEARFLOW_14_MODEL.rebalanceDays === 0;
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
  } else if (rebalance) {
    weights = rotationTargets(data, cutoff - DAY_MS, CLEARFLOW_14_MODEL);
    if (previous) event = "rotation_rebalance";
  } else {
    for (const target of oldTargets) {
      const rows = history(data, target.symbol, cutoff, CLEARFLOW_14_MODEL.ownTrend);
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
  return { event, btcTrend, rebalance, targets,
    entries: targets.filter((target) => !previousSymbols.has(target.symbol)).map((target) => target.symbol),
    exits: [...new Set([...oldTargets.map(t => t.symbol), ...unresolved])].filter(s => !currentSymbols.has(s)),
    reconcile: unresolved.filter(s => !currentSymbols.has(s)),
    shouldEmail: event !== "unchanged" || unresolved.some(s => !currentSymbols.has(s)) };
}

const API = "https://data-api.binance.vision/api/v3";
async function marketRequest(path) {
  const response = await fetch(`${API}/${path}`, { signal: AbortSignal.timeout(15_000) });
  if (!response.ok) throw new Error(`CLEARFLOW_14行情请求失败 ${response.status}`);
  return response.json();
}

export async function clearflow14MarketData({ cutoff, previous }) {
  async function candles(symbol) {
    const rows = await marketRequest(`klines?symbol=${encodeURIComponent(symbol)}&interval=1d&startTime=${cutoff - 101 * DAY_MS}&endTime=${cutoff - 1}&limit=101`);
    if (!Array.isArray(rows)) throw new Error(`Invalid daily candles: ${symbol}`);
    return rows.map((row) => ({ time: Number(row[0]), open: Number(row[1]), close: Number(row[4]), quoteVolume: Number(row[7]) }));
  }
  const series = { BTCUSDT: await candles("BTCUSDT") };
  const benchmarkData = prepareRotationData(series);
  const benchmark = history(benchmarkData, "BTCUSDT", cutoff, CLEARFLOW_14_MODEL.regime);
  // Risk-off only needs BTC; no full-market scan or fabricated positions.
  if (benchmark.at(-1).close <= average(benchmark)) return { data: benchmarkData, symbolsScanned: 1 };
  let symbols = previous?.targets?.map((target) => target.symbol) || [];
  if (Math.floor(cutoff / DAY_MS) % CLEARFLOW_14_MODEL.rebalanceDays === 0) {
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

export function renderClearflow14Email(run) {
  const labels = { activation: "观察已启用", rotation_rebalance: "三日轮动观察", risk_off: "趋势转弱／空仓提醒", trend_exit: "个币趋势退出提醒" };
  const decision = run.diagnostics;
  const exposure = run.targets.reduce((sum, target) => sum + target.targetWeight, 0);
  const lines = [
    ...(decision.reconcile?.length ? ["【退出核对】上次投递未确认，请核对实际持仓，已退出请勿重复操作：" + decision.reconcile.join("、")] : []),
    ...(decision.testEmail ? ["【上线测试邮件】通过正式提醒链路发送；当前目标仅供观察，不代表成交。"] : []),
    `CLEARFLOW_14｜${labels[decision.event] || "观察状态"}`,
    `日线数据截止：${timeText(run.data_cutoff_time)}（该时刻之前的完整日线）`,
    `邮件生成：${timeText(Date.now())}；以下为现货执行参考，不是假定成交。`,
    `BTC 100 日趋势：${decision.btcTrend ? "向上" : "转弱，观察目标为空仓"}`,
    `新增观察：${decision.entries.join("、") || "无"}`,
    `退出观察：${decision.exits.join("、") || "无"}`,
    ...clearflowTradePlanLines(run, { trendDays: CLEARFLOW_14_MODEL.ownTrend, checkMinute: 15 }),
    `现金目标：${((1 - exposure) * 100).toFixed(2)}%`,
    "", "检查时间：北京时间每天 08:15；行情失败于 08:35、08:55 补查。按 UTC 日期序号每 3 天选择，其他日期检查退出。BTC 趋势窗口 100 日，个币趋势窗口 50 日。",
    "首次启用不补记历史持仓；非轮动日从空仓开始，等待下一轮动日。仅在启用、三日轮动或退出时发送，重复执行不会重复通知。",
    "", "研究结果：2025-01-01 至 2026-10-27 模拟净收益 +24.86%，最大日频回撤 8.31%；双倍成本净收益 +17.15%。",
    "成本假设：往返手续费及滑点共 0.40%；2025 单年 +9.92%，2026 截至研究日 +13.59%。候选是在 34 个方案近期结果中事后筛出，历史已重复使用，独立前向验证尚未通过。",
    "当前为观察提醒；未自动下单，实际持仓未知，未假设邮件送达即成交，未生成模拟前向盈利。",
    "策略表现：https://cross-market-signal-alerts.vercel.app/",
    `模型：${CLEARFLOW_14_MODEL.version}；真实资金配置：0。`
  ];
  return { subject: `[CLEARFLOW_14][PAPER]${decision.testEmail ? "[TEST]" : ""} ${labels[decision.event] || "状态"}｜${run.targets.length ? `${run.targets.length} 个币` : "现金／空仓"}`,
    text: lines.join("\n"), idempotencyKey: `clearflow14/${run.rebalance_time}` };
}

const services = {
  configured: isSupabaseConfigured, fetchRun: fetchPaperModelRun, previousRun: fetchPreviousPaperModelRun,
  record: recordPaperModelRun, claim: claimPaperModelEmail, updateEmail: updatePaperModelEmail,
  marketData: clearflow14MarketData, tradePlan: enrichClearflowTradePlan, send: sendEmail
};

export async function runClearflow14Scan({ dryRun = false, testEmail = false, now = Date.now() } = {}, deps = services) {
  const cutoff = Math.floor(now / DAY_MS) * DAY_MS;
  const rebalanceTime = new Date(cutoff).toISOString();
  const key = { modelId: CLEARFLOW_14_MODEL.id, rebalanceTime };
  if (!dryRun && !deps.configured()) throw new Error("CLEARFLOW_14需要持久化通知去重记录");
  let run = await deps.fetchRun(key);
  if (!run) {
    const previous = await deps.previousRun({ modelId: CLEARFLOW_14_MODEL.id, beforeTime: cutoff });
    const market = await deps.marketData({ cutoff, previous });
    const decision = clearflow14Decision({ data: market.data, cutoff, previous });
    const delivery = exitOnlyState(previous, decision);
    run = {
      model_id: CLEARFLOW_14_MODEL.id, model_version: CLEARFLOW_14_MODEL.version,
      model_fingerprint: metadata.fingerprint, code_commit: metadata.codeCommit,
      rebalance_time: rebalanceTime, data_cutoff_time: rebalanceTime,
      state: "PAPER", deployment_gate_passed: false, capital_weight: 0, predicted_beta: null,
      gross_exposure: decision.targets.reduce((sum, target) => sum + target.targetWeight, 0),
      eligible_symbols: market.symbolsScanned, targets: decision.targets,
      risk_state: { notificationOnly: true, actualPositionsUnknown: true },
      diagnostics: { ...delivery, event: decision.event, btcTrend: decision.btcTrend, rebalance: decision.rebalance,
        testEmail: testEmail && !previous,
        entries: decision.entries, exits: decision.exits, reconcile: decision.reconcile, modelConfig: CLEARFLOW_14_MODEL },
      review: { status: "not_applicable", reason: "通知记录；无假定成交，无前向模拟盈亏" },
      email_status: delivery.noticeExits.length ? "pending" : "suppressed"
    };
    if (deps.tradePlan && decision.shouldEmail) run = await deps.tradePlan(run, { data: market.data, previous, trendDays: CLEARFLOW_14_MODEL.ownTrend, now });
    if (decision.shouldEmail && decision.entries.length && clearflowGate(run).passed) {
      run.diagnostics.noticeEntries = decision.entries;
      run.email_status = "pending";
    }
    if (!dryRun) { await deps.record(run); run = await deps.fetchRun(key); }
  }
  if (dryRun && deps.tradePlan && (!run.diagnostics.executionPlan || !run.diagnostics.portfolioPerformance)) {
    const previous = await deps.previousRun({ modelId: CLEARFLOW_14_MODEL.id, beforeTime: cutoff });
    run = await deps.tradePlan(run, { previous, trendDays: CLEARFLOW_14_MODEL.ownTrend, now });
  }
  if (dryRun) return { ok: true, dryRun: true, model: CLEARFLOW_14_MODEL.name, run, emailPreview: exitOnlyEmail(run) };
  if (!run) throw new Error("CLEARFLOW_14通知记录写入后未查到，未发送邮件");
  const claimed = await deps.claim(key);
  const message = claimed && (claimed.diagnostics.noticeEntries?.length ? renderClearflow14Email(claimed) : exitOnlyEmail(claimed));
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
  return { ok: !["sending", "failed"].includes(current.email_status), model: CLEARFLOW_14_MODEL.name, modelId: CLEARFLOW_14_MODEL.id,
    event: current.diagnostics.event, testEmail: Boolean(current.diagnostics.testEmail), emailStatus: current.email_status,
    emailSentAt: current.email_sent_at || null, targetCount: current.targets.length,
    dataCutoffTime: current.data_cutoff_time, capitalWeight: 0 };
}
