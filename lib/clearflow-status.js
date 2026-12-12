import { notifiedTargets } from "./clearflow-exit-only.js";

const DISPLAY_180 = Object.freeze({ id: "CLEARFLOW_180", key: "clearflow180", order: 45, ownTrend: 100 });
const DISPLAY_14 = Object.freeze({ id: "CLEARFLOW_14", key: "clearflow14", order: 46, ownTrend: 50 });

export function addClearflowStatus(body, runs, model = DISPLAY_180) {
  const sent = runs.filter((run) => run.model_id === model.id && run.email_status === "sent" && run.email_sent_at)
    .map(run => ({ ...run, targets: notifiedTargets(run) }))
    .sort((a, b) => new Date(a.rebalance_time) - new Date(b.rebalance_time));
  const group = {
    id: model.id, label: model.id, order: model.order,
    scope: "现货趋势轮动观察；无假定成交，暂无前向收益", unit: "periods",
    signals: sent.reduce((sum, run) => sum + Math.max(1, run.targets?.length || 0), 0), periods: sent.length,
    reviewed: 0, pending: 0, wins: 0, losses: 0, flat: 0,
    winRate: null, averageNetReturn: null, netReturn: null, compoundedReturn: null,
    maxDrawdown: null, profitFactor: null, dataCompleteness: null,
    firstSignalAt: sent[0]?.email_sent_at || null, latestSignalAt: sent.at(-1)?.email_sent_at || null
  };
  const notifications = sent.flatMap((run) => (run.targets.length ? run.targets : [{ symbol: "CASH", side: "CASH", targetWeight: 0 }])
    .map((target) => ({
      signal_key: `paper:${model.id}:${run.rebalance_time}:${target.symbol}`,
      asset: target.symbol, strategy_id: model.id, model_id: model.id, model_version: model.id,
      interval: "1d", trigger_time: run.data_cutoff_time, sent_at: run.email_sent_at,
      delivery_mode: "PAPER", delivery_status: "sent", recommendation_score: null,
      payload: {
        modelId: model.id, modelVersion: model.id, strategyId: model.id,
        strategyName: model.id, market: "Binance Spot", direction: target.side,
        ...(run.diagnostics.testEmail ? { testEmail: true } : {}),
        triggerReason: run.diagnostics.event,
        invalidCondition: model.ownTrend === 100 ? "BTC 或个币日线跌破 100 日均线" : "BTC 日线跌破 100 日均线，或个币跌破 50 日均线",
        historicalSampleStatus: "追加历史研究；独立样本外验证尚未通过",
        delivery: { mode: "PAPER", emailSuppressed: false }, alertTierLabel: "PAPER 观察",
        executionPlan: { kind: "spot_observation", side: target.side,
          targetWeight: target.targetWeight, referencePrice: target.referencePrice ?? null },
        review: { status: "not_applicable", reason: "仅信号通知；无假定成交与前向盈亏" }
      }
    })));
  return {
    ...body,
    performanceSummary: { ...body.performanceSummary,
      strategyPerformance: { ...body.performanceSummary?.strategyPerformance, [model.key]: group } },
    emailNotifications: [...(body.emailNotifications || []).filter((alert) => alert.strategy_id !== model.id && alert.model_id !== model.id), ...notifications]
      .sort((a, b) => new Date(b.sent_at) - new Date(a.sent_at))
  };
}

export function addClearflow14Status(body, runs) {
  return addClearflowStatus(body, runs, DISPLAY_14);
}
