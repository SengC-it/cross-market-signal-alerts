export function createRollingScoreCalibrator({ minSamples = 30 } = {}) {
  const historyByKey = new Map();
  return {
    observe(key, value) {
      const history = historyByKey.get(key) || [];
      const rank = history.length < minSamples ? 0.5 : percentileRank(history, value);
      history.push(value);
      historyByKey.set(key, history);
      return rank;
    }
  };
}

function percentileRank(history, value) {
  let lower = 0;
  let equal = 0;
  for (const prior of history) {
    if (prior < value) lower += 1;
    else if (prior === value) equal += 1;
  }
  return (lower + equal / 2) / history.length;
}
