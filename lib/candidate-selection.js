export function selectDailySignals({ candidates, sentToday = [], openRisk = [], recentSelections = [], quotaConfig }) {
  const selected = [];
  const rejected = [];
  const conflictingSymbols = new Set();
  const directionsBySymbol = new Map();
  for (const candidate of candidates) {
    const directions = directionsBySymbol.get(candidate.symbol) || new Set();
    directions.add(candidate.direction);
    directionsBySymbol.set(candidate.symbol, directions);
  }
  for (const [symbol, directions] of directionsBySymbol) {
    if (directions.size > 1) conflictingSymbols.add(symbol);
  }

  const sentSymbols = new Set(sentToday.map((item) => item.symbol));
  const directionCounts = new Map();
  for (const item of sentToday) increment(directionCounts, item.direction);
  const correlationGroups = new Set([...sentToday, ...openRisk].map((item) => item.correlationGroup).filter(Boolean));
  let dailyCount = sentToday.length;

  for (const candidate of [...candidates].sort(compareCandidates)) {
    let reason = null;
    if (conflictingSymbols.has(candidate.symbol)) reason = "direction_conflict";
    else if (candidate.score?.total < quotaConfig.minScore) reason = "below_quality_floor";
    else if (sentSymbols.has(candidate.symbol)) reason = "symbol_daily_limit";
    else if (isCoolingDown(candidate, recentSelections, quotaConfig.cooldownHours)) reason = "cooldown_active";
    else if (candidate.correlationGroup && correlationGroups.has(candidate.correlationGroup)) reason = "correlation_limit";
    else if ((directionCounts.get(candidate.direction) || 0) >= quotaConfig.maxPerDirection) reason = "direction_quota_reached";
    else if (dailyCount >= quotaConfig.maxDaily) reason = "daily_quota_reached";

    if (reason) {
      rejected.push({ ...candidate, reason });
      continue;
    }
    selected.push(candidate);
    dailyCount += 1;
    sentSymbols.add(candidate.symbol);
    increment(directionCounts, candidate.direction);
    if (candidate.correlationGroup) correlationGroups.add(candidate.correlationGroup);
  }
  return { selected, rejected };
}

function isCoolingDown(candidate, recentSelections, cooldownHours) {
  if (!Number.isFinite(cooldownHours) || cooldownHours <= 0) return false;
  const triggerTime = Number(candidate.triggerTime);
  if (!Number.isFinite(triggerTime)) return false;
  const cooldownMs = cooldownHours * 3_600_000;
  return recentSelections.some((selection) => {
    if (selection.symbol !== candidate.symbol || selection.strategyId !== candidate.strategyId) return false;
    const elapsed = triggerTime - Number(selection.triggerTime);
    return elapsed >= 0 && elapsed < cooldownMs;
  });
}

function compareCandidates(a, b) {
  return (b.score?.total || 0) - (a.score?.total || 0) || a.candidateKey.localeCompare(b.candidateKey);
}

function increment(map, key) {
  map.set(key, (map.get(key) || 0) + 1);
}
