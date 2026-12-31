import { CANDIDATE_EXECUTION as RULES } from "../strategies/independent-candidates.js";

export const HOUR = 3_600_000;
export const WEEK = 7 * 24 * HOUR;

export function resampleCompleteFourHours(rows) {
  const result = [];
  for (let i = 0; i < rows.length; i++) {
    if (rows[i].openTime % (4 * HOUR)) continue;
    const bars = rows.slice(i, i + 4);
    if (bars.length !== 4 || bars.some((b, j) => b.openTime !== bars[0].openTime + j * HOUR)) continue;
    result.push({
      openTime: bars[0].openTime, open: bars[0].open,
      high: Math.max(...bars.map((b) => b.high)), low: Math.min(...bars.map((b) => b.low)),
      close: bars[3].close, quoteVolume: bars.reduce((sum, b) => sum + b.quoteVolume, 0)
    });
  }
  return result;
}

export function simulateCandidateTrade({ symbol, signal, signalTime, prices, funding, priceIndex }) {
  const entryTime = signalTime + 4 * HOUR;
  const bars = prices.slice(priceIndex, priceIndex + RULES.holdHours);
  if (bars.length !== RULES.holdHours || bars.some((b, j) => b.openTime !== entryTime + j * HOUR)) return null;
  // Require funding coverage on both sides; never replace missing rates with zero.
  if (!funding.length || funding[0].fundingTime > entryTime
    || funding.at(-1).fundingTime < entryTime + RULES.holdHours * HOUR) return null;
  const localFunding = funding.filter((f) => f.fundingTime >= entryTime - 12 * HOUR
    && f.fundingTime <= entryTime + (RULES.holdHours + 12) * HOUR);
  if (!localFunding.length || localFunding[0].fundingTime > entryTime
    || localFunding.at(-1).fundingTime < entryTime + RULES.holdHours * HOUR) return null;
  if (localFunding.some((f, i) => i && f.fundingTime - localFunding[i - 1].fundingTime > 12 * HOUR)) return null;
  const side = signal.direction === "LONG" ? 1 : -1;
  const entryPrice = bars[0].open;
  const stop = entryPrice * (1 - side * signal.stopPct);
  const target = entryPrice * (1 + side * signal.stopPct * RULES.rewardRisk);
  let exitPrice = bars.at(-1).close;
  let exitTime = entryTime + RULES.holdHours * HOUR;
  let exitBarTime = exitTime;
  let exitReason = "time";
  for (const bar of bars) {
    const stopped = side === 1 ? bar.low <= stop : bar.high >= stop;
    const targeted = side === 1 ? bar.high >= target : bar.low <= target;
    if (stopped || targeted) {
      // An adverse opening gap fills at the open; favourable gaps receive no improvement.
      exitPrice = stopped ? (side === 1 ? Math.min(stop, bar.open) : Math.max(stop, bar.open)) : target;
      exitTime = bar.openTime + HOUR;
      exitBarTime = bar.openTime;
      exitReason = stopped ? "stop" : "target";
      break;
    }
  }
  let fundingReturn = 0;
  for (const f of localFunding) {
    if (f.fundingTime <= entryTime || f.fundingTime > exitTime) continue;
    // Unknown intrabar fill time: charge debits, do not assume favourable credits.
    const value = -side * f.fundingRate;
    if (f.fundingTime <= exitBarTime || value < 0) fundingReturn += value;
  }
  const grossReturn = side * (exitPrice / entryPrice - 1);
  return { symbol, ...signal, entryTime, entryPrice, exitTime, exitPrice, exitReason,
    grossReturn, fundingReturn, netReturn: grossReturn + fundingReturn - RULES.roundTripCost };
}

export function portfolioMetrics(trades, start, end, costMultiplier = 1) {
  const ordered = trades.filter((t) => t.entryTime >= start && t.exitTime < end)
    .toSorted((a, b) => a.entryTime - b.entryTime || a.symbol.localeCompare(b.symbol));
  const open = [];
  const accepted = [];
  const realized = [];
  const closeThrough = (time) => {
    open.sort((a, b) => a.exitTime - b.exitTime);
    while (open.length && open[0].exitTime <= time) realized.push(open.shift());
  };
  for (const trade of ordered) {
    closeThrough(trade.entryTime);
    if (open.length >= RULES.maxPositions || open.some((t) => t.symbol === trade.symbol)) continue;
    const weight = Math.min(RULES.riskPerTrade / trade.stopPct, 0.5);
    if (open.reduce((sum, t) => sum + t.weight, weight) > RULES.maxGrossExposure) continue;
    const net = trade.grossReturn + trade.fundingReturn - RULES.roundTripCost * costMultiplier;
    const position = { ...trade, weight, contribution: weight * net };
    accepted.push(position);
    open.push(position);
  }
  closeThrough(Infinity);
  const weeks = Array(Math.ceil((end - start) / WEEK)).fill(0);
  let equity = 1;
  let peak = 1;
  let maxRealizedDrawdown = 0;
  for (const trade of realized) {
    weeks[Math.floor((trade.exitTime - start) / WEEK)] += trade.contribution;
    equity += trade.contribution;
    peak = Math.max(peak, equity);
    maxRealizedDrawdown = Math.max(maxRealizedDrawdown, (peak - equity) / peak);
  }
  const mean = weeks.reduce((a, b) => a + b, 0) / weeks.length;
  const sd = Math.sqrt(weeks.reduce((sum, r) => sum + (r - mean) ** 2, 0) / Math.max(1, weeks.length - 1));
  const best = accepted.map((t) => t.contribution).sort((a, b) => b - a).slice(0, 3);
  return {
    trades: accepted.length, symbols: new Set(accepted.map((t) => t.symbol)).size,
    netReturn: equity - 1, maxRealizedDrawdown,
    winRate: accepted.length ? accepted.filter((t) => t.contribution > 0).length / accepted.length : null,
    weeklyMean: mean, weeklyMeanLowerBound: mean - 2.4 * sd / Math.sqrt(weeks.length),
    withoutBestThree: equity - 1 - best.reduce((a, b) => a + b, 0),
    bestContributions: best,
    weeklyReturns: weeks
  };
}

export function historicalCandidateGate({ train, validation, test, stress }) {
  return train.netReturn > 0 && validation.netReturn > 0 && test.netReturn > 0
    && validation.trades >= 100 && test.trades >= 100
    && validation.weeklyMeanLowerBound > 0 && test.weeklyMeanLowerBound > 0
    && stress.netReturn > 0 && test.withoutBestThree > 0;
}
