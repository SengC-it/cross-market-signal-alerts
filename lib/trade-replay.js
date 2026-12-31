export function normalizeCandles(candles = []) {
  const byTime = new Map();
  for (const candle of candles) {
    const openTime = Number(candle?.openTime);
    if (Number.isFinite(openTime)) byTime.set(openTime, { ...candle, openTime });
  }
  return [...byTime.values()].sort((a, b) => a.openTime - b.openTime);
}

export function replayEmailTrade({
  alert,
  candles = [],
  cutoffTime = Date.now(),
  intervalMs = 3_600_000,
  costRate = 0.002,
  fundingEvents = null
} = {}) {
  const payload = alert?.payload || alert || {};
  const warnings = [];
  const signalKey = alert?.signal_key || payload.signalKey || payload.signal_key || null;
  const symbol = alert?.asset || payload.asset || payload.symbol || null;
  const plan = payload.executionPlan || {};
  const entryReference = finitePositive(plan.entryReference);
  const fallbackClose = finitePositive(payload.close);
  const entryPrice = entryReference ?? fallbackClose;
  if (entryReference == null && fallbackClose != null) warnings.push("entry_reference_missing_used_close");

  const sentTime = parseTime(alert?.sent_at ?? payload.sentAt ?? payload.sent_at);
  const triggerTime = parseTime(alert?.trigger_time ?? payload.triggerTime ?? payload.trigger_time);
  const observationStart = sentTime ?? triggerTime;
  const observationStartSource = sentTime != null ? "sent_at" : triggerTime != null ? "trigger_time" : null;
  const entryTime = sentTime != null
    ? Math.ceil(sentTime / intervalMs) * intervalMs
    : triggerTime != null ? triggerTime + intervalMs : null;
  if (sentTime == null && triggerTime != null) warnings.push("sent_at_missing_used_trigger_time");

  const stopLoss = finitePositive(plan.stopLoss);
  const takeProfit = finitePositive(plan.takeProfit);
  const direction = parseDirection(payload) ?? inferDirection({ entryPrice, stopLoss, takeProfit });
  const validationWarnings = validatePlan({ direction, entryPrice, stopLoss, takeProfit, observationStart, cutoffTime, intervalMs, costRate });
  if (validationWarnings.length) {
    return baseResult({
      status: "invalid",
      signalKey,
      symbol,
      direction,
      entryPrice,
      stopLoss,
      takeProfit,
      observationStart,
      observationStartSource,
      entryTime,
      costRate,
      warnings: [...warnings, ...validationWarnings]
    });
  }

  const eligible = normalizeCandles(candles).filter((candle) =>
    candle.openTime >= entryTime && candle.openTime + intervalMs <= cutoffTime
  );
  const multiplier = direction === "SHORT" ? -1 : 1;
  const firstPrice = finitePositive(eligible[0]?.open) ?? finitePositive(eligible[0]?.close);
  const entryDrift = firstPrice == null ? null : firstPrice / entryPrice - 1;

  for (const candle of eligible) {
    const high = Number(candle.high);
    const low = Number(candle.low);
    if (!Number.isFinite(high) || !Number.isFinite(low)) continue;
    const hitStop = direction === "SHORT" ? high >= stopLoss : low <= stopLoss;
    const hitTarget = direction === "SHORT" ? low <= takeProfit : high >= takeProfit;
    if (!hitStop && !hitTarget) continue;

    const outcome = hitStop ? "stop_loss" : "take_profit";
    const exitPrice = hitStop ? stopLoss : takeProfit;
    const exitTime = candle.openTime + intervalMs;
    const rawReturn = (exitPrice / entryPrice - 1) * multiplier;
    const funding = calculateFunding({ fundingEvents, direction, startTime: entryTime, endTime: exitTime });
    return {
      ...baseResult({
        status: "closed",
        signalKey,
        symbol,
        direction,
        entryPrice,
        stopLoss,
        takeProfit,
        observationStart,
        observationStartSource,
        entryTime,
        costRate,
        warnings
      }),
      outcome,
      exitPrice,
      exitTime,
      rawReturn,
      netReturn: rawReturn + funding.returnValue - costRate,
      markedReturn: null,
      fundingReturn: funding.returnValue,
      fundingStatus: funding.status,
      fundingEventsApplied: funding.count,
      sameCandleCollision: hitStop && hitTarget,
      firstObservablePrice: firstPrice,
      entryDrift
    };
  }

  const lastCandle = eligible.at(-1);
  const markPrice = finitePositive(lastCandle?.close);
  const markTime = lastCandle ? lastCandle.openTime + intervalMs : null;
  const fundingEnd = markTime ?? entryTime;
  const funding = calculateFunding({ fundingEvents, direction, startTime: entryTime, endTime: fundingEnd });
  const rawMarkedReturn = markPrice == null ? null : (markPrice / entryPrice - 1) * multiplier;
  return {
    ...baseResult({
      status: "open_unresolved",
      signalKey,
      symbol,
      direction,
      entryPrice,
      stopLoss,
      takeProfit,
      observationStart,
      observationStartSource,
      entryTime,
      costRate,
      warnings: markPrice == null ? [...warnings, "no_eligible_closed_candle"] : warnings
    }),
    markPrice,
    markTime,
    rawMarkedReturn,
    markedReturn: rawMarkedReturn == null ? null : rawMarkedReturn + funding.returnValue - costRate,
    fundingReturn: funding.returnValue,
    fundingStatus: funding.status,
    fundingEventsApplied: funding.count,
    firstObservablePrice: firstPrice,
    entryDrift
  };
}

function baseResult({ status, signalKey, symbol, direction, entryPrice, stopLoss, takeProfit, observationStart, observationStartSource, entryTime, costRate, warnings }) {
  return {
    status,
    signalKey,
    symbol,
    direction,
    entryPrice,
    stopLoss,
    takeProfit,
    exitPrice: null,
    exitTime: null,
    rawReturn: null,
    netReturn: null,
    markedReturn: null,
    tradingCost: costRate,
    fundingReturn: 0,
    fundingStatus: "funding_incomplete",
    fundingEventsApplied: 0,
    sameCandleCollision: false,
    observationStart,
    observationStartSource,
    entryTime,
    warnings
  };
}

function validatePlan({ direction, entryPrice, stopLoss, takeProfit, observationStart, cutoffTime, intervalMs, costRate }) {
  const warnings = [];
  if (!direction) warnings.push("invalid_direction");
  if (entryPrice == null) warnings.push("invalid_entry_price");
  if (stopLoss == null) warnings.push("invalid_stop_loss");
  if (takeProfit == null) warnings.push("invalid_take_profit");
  if (observationStart == null) warnings.push("invalid_observation_start");
  if (!Number.isFinite(Number(cutoffTime))) warnings.push("invalid_cutoff_time");
  if (!Number.isFinite(Number(intervalMs)) || Number(intervalMs) <= 0) warnings.push("invalid_interval_ms");
  if (!Number.isFinite(Number(costRate)) || Number(costRate) < 0) warnings.push("invalid_cost_rate");
  if (direction && entryPrice != null && stopLoss != null && takeProfit != null) {
    const invalidLong = direction === "LONG" && !(stopLoss < entryPrice && takeProfit > entryPrice);
    const invalidShort = direction === "SHORT" && !(stopLoss > entryPrice && takeProfit < entryPrice);
    if (invalidLong || invalidShort) warnings.push("invalid_plan_boundaries");
  }
  return warnings;
}

function calculateFunding({ fundingEvents, direction, startTime, endTime }) {
  if (!Array.isArray(fundingEvents)) return { returnValue: 0, status: "funding_incomplete", count: 0 };
  let returnValue = 0;
  let count = 0;
  const multiplier = direction === "SHORT" ? 1 : -1;
  for (const event of fundingEvents) {
    const time = parseTime(event?.fundingTime ?? event?.time ?? event?.timestamp);
    const rate = Number(event?.fundingRate ?? event?.rate);
    if (time == null || !Number.isFinite(rate) || time <= startTime || time > endTime) continue;
    returnValue += rate * multiplier;
    count++;
  }
  return { returnValue, status: "complete", count };
}

function parseDirection(payload) {
  const text = `${payload?.direction || ""} ${payload?.strategyId || ""} ${payload?.strategy_id || ""}`.toUpperCase();
  if (text.includes("SHORT") || text.includes("做空") || text.includes("下跌") || text.includes("WEAKNESS") || text.includes("BREAKDOWN")) return "SHORT";
  if (text.includes("LONG") || text.includes("做多") || text.includes("上涨") || text.includes("STRENGTH") || text.includes("BREAKOUT")) return "LONG";
  return null;
}

function inferDirection({ entryPrice, stopLoss, takeProfit }) {
  if (entryPrice == null || stopLoss == null || takeProfit == null) return null;
  if (stopLoss < entryPrice && takeProfit > entryPrice) return "LONG";
  if (takeProfit < entryPrice && stopLoss > entryPrice) return "SHORT";
  return null;
}

function parseTime(value) {
  if (value == null || value === "") return null;
  const numeric = Number(value);
  if (Number.isFinite(numeric)) return numeric;
  const parsed = new Date(value).getTime();
  return Number.isFinite(parsed) ? parsed : null;
}

function finitePositive(value) {
  if (value == null || value === "") return null;
  const numeric = Number(value);
  return Number.isFinite(numeric) && numeric > 0 ? numeric : null;
}
