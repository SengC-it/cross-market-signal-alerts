import { CONFIG, intervalHours } from "./config.js";
import { replayEmailTrade } from "./trade-replay.js";

const DEFAULT_SPOT_STOP_PCT = 0.03;
const DEFAULT_REWARD_RISK = CONFIG.futuresRewardRiskRatio || 1.5;

export function reviewAlertWithCandles(alert, candles, now = Date.now()) {
  const payload = alert?.payload || {};
  const triggerTime = new Date(alert?.trigger_time || payload.triggerTime).getTime();
  const entry = Number(payload.executionPlan?.entryReference ?? payload.close);
  if (!Number.isFinite(triggerTime) || !Number.isFinite(entry)) {
    return pendingReview("复盘数据缺失");
  }

  const plan = tradePlan(payload, entry);
  if (!plan) return pendingReview("缺少止损止盈");

  const intervalMs = intervalHours(alert?.interval || payload.interval || "1h") * 3600 * 1000;
  const replay = replayEmailTrade({
    alert: {
      ...alert,
      payload: { ...payload, executionPlan: plan }
    },
    candles,
    cutoffTime: now,
    intervalMs,
    costRate: reviewTradingCost(payload),
    fundingEvents: null
  });
  if (replay.status === "invalid") return pendingReview(`复盘数据缺失: ${replay.warnings.join(",")}`);
  if (replay.status !== "closed") return pendingReview("等待止盈止损触发", now + intervalMs);

  return {
    status: "reviewed",
    outcome: replay.outcome === "take_profit" ? "止盈" : "止损",
    exitPrice: replay.exitPrice,
    exitTime: replay.exitTime,
    returnPct: replay.rawReturn,
    netReturn: replay.netReturn,
    tradingCost: replay.tradingCost,
    fundingReturn: replay.fundingReturn,
    fundingStatus: replay.fundingStatus,
    sameCandleCollision: replay.sameCandleCollision,
    reviewedAt: now
  };
}

export function reviewArbitrageAlert(alert, now = Date.now()) {
  const payload = alert?.payload || {};
  const details = payload.details || {};
  const validUntil = Number(payload.validUntil || details.nextFundingTime);
  if (Number.isFinite(validUntil) && now < validUntil) {
    return pendingReview("等待资金费结算", validUntil);
  }

  const funding = Number(details.fundingRate);
  const dailyFunding = Number(details.estimatedDailyFunding);
  return {
    status: "reviewed",
    outcome: "已结算",
    exitPrice: Number(payload.close),
    exitTime: Number.isFinite(validUntil) ? validUntil : now,
    returnPct: Number.isFinite(dailyFunding) ? dailyFunding : Math.abs(funding) * 3,
    reviewedAt: now,
    note: "套利复盘仅按资金费估算，未包含实际滑点、手续费和两边成交差"
  };
}

function tradePlan(payload, entry) {
  const stopLoss = Number(payload.executionPlan?.stopLoss);
  const takeProfit = Number(payload.executionPlan?.takeProfit);
  if (Number.isFinite(stopLoss) && Number.isFinite(takeProfit)) {
    return { stopLoss, takeProfit };
  }

  const stopDistance = entry * DEFAULT_SPOT_STOP_PCT;
  const targetDistance = stopDistance * DEFAULT_REWARD_RISK;
  const isShort = isShortSignal(payload);
  return {
    stopLoss: isShort ? entry + stopDistance : entry - stopDistance,
    takeProfit: isShort ? entry - targetDistance : entry + targetDistance
  };
}

function pendingReview(reason, reviewAfter = null) {
  return {
    status: "pending",
    reason,
    reviewAfter
  };
}

function isShortSignal(payload) {
  const text = `${payload.direction || ""} ${payload.strategyId || ""} ${payload.strategy_id || ""}`;
  return text.includes("SHORT") || text.includes("空") || text.includes("下跌");
}

function reviewTradingCost(payload) {
  const market = String(payload.market || "").toLowerCase();
  return market.includes("spot") || market.includes("现货")
    ? CONFIG.cryptoTradingCost
    : CONFIG.futuresTradingCost;
}
