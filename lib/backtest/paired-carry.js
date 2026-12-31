export const DAY = 86_400_000;
export const CARRY_RULES = [
  { id: "paired_stable_funding_14d_v1", holdDays: 14 },
  { id: "paired_premium_convergence_7d_v1", holdDays: 7 }
];

export function carrySignal(rule, premium, history) {
  if (!history.length) return null;
  const total = history.reduce((s, f) => s + f.fundingRate, 0);
  const positive = history.filter((f) => f.fundingRate > 0).length / history.length;
  if (rule.id === CARRY_RULES[0].id) {
    return total >= 0.0021 && positive >= 0.8 && premium >= 0 && premium <= 0.003 ? total : null;
  }
  return premium >= 0.005 && total >= 0 ? premium : null;
}

export function coveredFunding(funding, start, end) {
  const rows = funding.filter((f) => f.fundingTime >= start - DAY / 2 && f.fundingTime <= end + DAY / 2);
  return rows.length > 1 && rows[0].fundingTime <= start && rows.at(-1).fundingTime >= end
    && rows.every((f, i) => Number.isFinite(f.fundingRate) && (!i || f.fundingTime - rows[i - 1].fundingTime <= DAY / 2));
}

export function simulateCarry({ symbol, rule, entryTime, spot, futures, funding, score }) {
  const exitTime = entryTime + rule.holdDays * DAY;
  const days = Array.from({ length: rule.holdDays + 1 }, (_, i) => entryTime + i * DAY);
  if (days.some((t) => !spot.has(t) || !futures.has(t)) || !coveredFunding(funding, entryTime, exitTime)) return null;
  const paid = funding.filter((f) => f.fundingTime > entryTime && f.fundingTime < exitTime);
  if (paid.some((f) => !Number.isFinite(f.markPrice) || f.markPrice <= 0)) return null;
  const s = spot.get(entryTime).open;
  const p = futures.get(entryTime).open;
  // Ten percent spot plus ten percent isolated USDT collateral per paired trade.
  const quantity = 0.1 / s;
  const cost = quantity * (s + p) / 2 * 0.004;
  const points = [];
  let marginPressure = false;
  for (const time of days.slice(0, -1)) {
    const fundingPnl = paid.filter((f) => f.fundingTime < time + DAY)
      .reduce((sum, f) => sum + quantity * f.markPrice * f.fundingRate, 0);
    const debits = paid.filter((f) => f.fundingTime < time + DAY && f.fundingRate < 0)
      .reduce((sum, f) => sum + quantity * f.markPrice * f.fundingRate, 0);
    // Conservative daily-high check; spot gains cannot rescue isolated collateral.
    if (quantity * (futures.get(time).high - p) - debits >= 0.08) marginPressure = true;
    points.push({ time: time + DAY, gross: quantity * (spot.get(time).close - s - futures.get(time).close + p) + fundingPnl });
  }
  const fundingPnl = paid.reduce((sum, f) => sum + quantity * f.markPrice * f.fundingRate, 0);
  const gross = quantity * (spot.get(exitTime).open - s - futures.get(exitTime).open + p) + fundingPnl;
  // Last point is the actual modeled next-open exit, not the previous closing print.
  points[points.length - 1] = { time: exitTime, gross };
  return { symbol, rule: rule.id, entryTime, exitTime, score, quantity,
    spotEntry: s, futuresEntry: p, fundingPnl, gross, cost, marginPressure, points };
}

export function carryPortfolio(trades, start, end, costMultiplier = 1) {
  const ordered = trades.filter((t) => t.entryTime >= start && t.exitTime < end)
    .toSorted((a, b) => a.entryTime - b.entryTime || b.score - a.score || a.symbol.localeCompare(b.symbol));
  const accepted = [];
  for (const trade of ordered) {
    const open = accepted.filter((t) => t.exitTime > trade.entryTime);
    if (open.length < 5 && !open.some((t) => t.symbol === trade.symbol)) accepted.push(trade);
  }
  const dailyEquity = [];
  let peak = 1;
  let maxDailyDrawdown = 0;
  for (let time = start; time <= end; time += DAY) {
    let equity = 1;
    for (const t of accepted) {
      if (t.entryTime > time) continue;
      const point = t.points.findLast((p) => p.time <= time);
      equity += (point?.gross || 0) - t.cost * costMultiplier * (t.exitTime <= time ? 1 : 0.5);
    }
    peak = Math.max(peak, equity);
    maxDailyDrawdown = Math.max(maxDailyDrawdown, (peak - equity) / peak);
    dailyEquity.push({ time, equity });
  }
  const pnl = accepted.map((t) => t.gross - t.cost * costMultiplier);
  const netReturn = pnl.reduce((s, v) => s + v, 0);
  return { trades: accepted.length, symbols: new Set(accepted.map((t) => t.symbol)).size,
    netReturn, withoutBestOne: netReturn - Math.max(0, ...pnl), maxDailyDrawdown,
    marginPressureTrades: accepted.filter((t) => t.marginPressure).length,
    fundingReturn: accepted.reduce((s, t) => s + t.fundingPnl, 0), dailyEquity,
    accepted: accepted.map(({ points, ...t }) => t) };
}
