import { atr, sma, stdev } from "../indicators.js";
export const HOUR = 3_600_000;
export const EVENT_RULES = ["volume_shock_continuation_v1", "volume_shock_reversal_v1", "range_band_reclaim_v1"];
export function eventSignals(rows, i) {
  if (i < 74 || rows[i].openTime - rows[i - 74].openTime !== 74 * HOUR) return [];
  const c = rows[i];
  const p = rows[i - 1];
  const prior = rows.slice(i - 24, i);
  if (prior.reduce((s, b) => s + b.quoteVolume, 0) < 25_000_000) return [];
  const a = atr(rows, 14, i);
  const stopPct = Math.max(0.01, 2 * a / c.close);
  if (!Number.isFinite(stopPct) || stopPct > 0.08) return [];
  const shock = (index) => {
    const b = rows[index];
    const v = rows.slice(index - 24, index).reduce((s, r) => s + r.quoteVolume, 0) / 24;
    const size = Math.abs(b.close - b.open) / atr(rows, 14, index - 1);
    return v > 0 && b.quoteVolume >= 3 * v && size >= 2 ? Math.sign(b.close - b.open) * size : 0;
  };
  const signals = [];
  const add = (id, side, score) => signals.push({ strategyId: id, direction: side > 0 ? "LONG" : "SHORT", stopPct, score });
  const s = shock(i);
  if (s && c.high > c.low) {
    if (s > 0 && c.close > Math.max(...prior.map((b) => b.high)) && (c.high - c.close) / (c.high - c.low) <= 0.2) add(EVENT_RULES[0], 1, Math.abs(s));
    if (s < 0 && c.close < Math.min(...prior.map((b) => b.low)) && (c.close - c.low) / (c.high - c.low) <= 0.2) add(EVENT_RULES[0], -1, Math.abs(s));
  }
  const previousShock = shock(i - 1);
  if (previousShock > 0 && c.close < c.open && c.close <= (p.open + p.close) / 2) add(EVENT_RULES[1], -1, previousShock);
  if (previousShock < 0 && c.close > c.open && c.close >= (p.open + p.close) / 2) add(EVENT_RULES[1], 1, -previousShock);
  // Freeze the band's mean and dispersion before the previous bar, then require a reclaim.
  const closes = rows.slice(i - 73, i - 1).map((b) => b.close);
  const mean = sma(closes, 72);
  const sd = stdev(closes, 72);
  const travel = closes.slice(1).reduce((sum, v, j) => sum + Math.abs(v - closes[j]), 0);
  if (sd > 0 && travel > 0 && Math.abs(closes.at(-1) - closes[0]) / travel <= 0.25) {
    if (p.close < mean - 2 * sd && c.close >= mean - 2 * sd && c.close > c.open) add(EVENT_RULES[2], 1, (mean - p.close) / sd);
    if (p.close > mean + 2 * sd && c.close <= mean + 2 * sd && c.close < c.open) add(EVENT_RULES[2], -1, (p.close - mean) / sd);
  }
  return signals;
}

export function simulateEvent(rows, i, signal, funding, symbol) {
  const bars = rows.slice(i + 1, i + 13);
  const entryTime = rows[i].openTime + HOUR;
  if (bars.length !== 12 || bars.some((b, j) => b.openTime !== entryTime + j * HOUR)) return null;
  const end = entryTime + 12 * HOUR;
  // Funding array is sorted; select neighboring observations to verify continuous coverage.
  let lo = 0, hi = funding.length;
  while (lo < hi) { const mid = (lo + hi) >>> 1; if (funding[mid].fundingTime < entryTime) lo = mid + 1; else hi = mid; }
  const local = [];
  for (let j = Math.max(0, lo - 1); j < funding.length; j++) {
    local.push(funding[j]);
    if (funding[j].fundingTime >= end) break;
  }
  if (!local.length || local[0].fundingTime > entryTime || local.at(-1).fundingTime < end
    || local.some((f, j) => !Number.isFinite(f.fundingRate) || (j && f.fundingTime - local[j - 1].fundingTime > 12 * HOUR))) return null;
  const side = signal.direction === "LONG" ? 1 : -1;
  const entryPrice = bars[0].open;
  const stop = entryPrice * (1 - side * signal.stopPct);
  const target = entryPrice * (1 + side * signal.stopPct * 2);
  let debit = 0;
  let previousPoint = 0;
  const changes = [];
  for (const [j, b] of bars.entries()) {
    const stopped = side > 0 ? b.low <= stop : b.high >= stop;
    const targeted = side > 0 ? b.high >= target : b.low <= target;
    const exit = stopped || targeted || j === 11;
    const price = stopped ? (side > 0 ? Math.min(stop, b.open) : Math.max(stop, b.open)) : targeted ? target : b.close;
    const time = b.openTime + HOUR;
    for (const f of local) {
      if (f.fundingTime <= Math.max(entryTime, b.openTime) || f.fundingTime > time || side * f.fundingRate <= 0) continue;
      const notional = f.markPrice > 0 ? f.markPrice / entryPrice : Math.max(1, b.high / entryPrice) * 1.1;
      debit -= side * f.fundingRate * notional;
    }
    const point = side * (price / entryPrice - 1) + debit;
    changes.push({ time, delta: point - previousPoint });
    previousPoint = point;
    if (exit) return { ...signal, symbol, entryTime, entryPrice, exitTime: time, exitPrice: price,
      grossReturn: side * (price / entryPrice - 1), fundingReturn: debit,
      netBeforeCost: point, changes, exitReason: stopped ? "stop" : targeted ? "target" : "time" };
  }
}

export function eventPortfolio(trades, start, end, costMultiplier = 1) {
  const ordered = trades.filter((t) => t.entryTime >= start && t.exitTime < end)
    .toSorted((a, b) => a.entryTime - b.entryTime || b.score - a.score || a.symbol.localeCompare(b.symbol));
  const open = [];
  const accepted = [];
  const deltas = new Map();
  const add = (time, value) => deltas.set(time, (deltas.get(time) || 0) + value);
  for (const t of ordered) {
    for (let i = open.length - 1; i >= 0; i--) if (open[i].exitTime <= t.entryTime) open.splice(i, 1);
    const weight = Math.min(0.0025 / t.stopPct, 0.5);
    if (open.length >= 2 || open.some((p) => p.symbol === t.symbol) || open.reduce((s, p) => s + p.weight, weight) > 1) continue;
    const cost = 0.0024 * costMultiplier * weight;
    add(t.entryTime, -cost / 2);
    for (const c of t.changes) add(c.time, c.delta * weight);
    add(t.exitTime, -cost / 2);
    const position = { ...t, weight, contribution: t.netBeforeCost * weight - cost };
    accepted.push(position); open.push(position);
  }
  let equity = 1, peak = 1, maxHourlyDrawdown = 0;
  for (const [, delta] of [...deltas].sort((a, b) => a[0] - b[0])) {
    equity += delta; peak = Math.max(peak, equity);
    maxHourlyDrawdown = Math.max(maxHourlyDrawdown, (peak - equity) / peak);
  }
  const best = accepted.map((t) => t.contribution).sort((a, b) => b - a).slice(0, 3).filter((v) => v > 0);
  return { trades: accepted.length, symbols: new Set(accepted.map((t) => t.symbol)).size,
    netReturn: equity - 1, maxHourlyDrawdown,
    withoutBestThree: equity - 1 - best.reduce((s, v) => s + v, 0),
    bestContributions: best,
    accepted: accepted.map(({ changes, ...t }) => t) };
}
