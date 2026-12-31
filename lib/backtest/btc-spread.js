import { coveredFunding } from "./paired-carry.js";
export const DAY = 86_400_000;
const mean = (v) => v.reduce((s, x) => s + x, 0) / v.length;
function correlation(a, b) {
  const x = mean(a), y = mean(b);
  let xx = 0, yy = 0, xy = 0;
  for (let i = 0; i < a.length; i++) { xx += (a[i] - x) ** 2; yy += (b[i] - y) ** 2; xy += (a[i] - x) * (b[i] - y); }
  return xx > 0 && yy > 0 ? xy / Math.sqrt(xx * yy) : 0;
}

export function fitSpread(asset, btc) {
  if (asset.length !== 60 || btc.length !== 60) return null;
  const x = btc.map(Math.log), y = asset.map(Math.log);
  if (![...x, ...y].every(Number.isFinite)) return null;
  const mx = mean(x), my = mean(y);
  const variance = x.reduce((s, v) => s + (v - mx) ** 2, 0);
  if (!variance) return null;
  const beta = x.reduce((s, v, i) => s + (v - mx) * (y[i] - my), 0) / variance;
  if (beta < 0.3 || beta > 3) return null;
  const intercept = my - beta * mx;
  const residuals = x.map((v, i) => y[i] - intercept - beta * v);
  const sd = Math.sqrt(mean(residuals.map((v) => v * v)));
  if (sd < 0.005) return null;
  const lag = residuals.slice(0, -1), next = residuals.slice(1);
  const lm = mean(lag), nm = mean(next);
  const denominator = lag.reduce((s, v) => s + (v - lm) ** 2, 0);
  const phi = denominator > 0 ? lag.reduce((s, v, i) => s + (v - lm) * (next[i] - nm), 0) / denominator : 0;
  if (phi <= 0 || phi >= 1) return null;
  const halfLife = -Math.log(2) / Math.log(phi);
  const ar = y.slice(1).map((v, i) => v - y[i]);
  const br = x.slice(1).map((v, i) => v - x[i]);
  const corr = correlation(ar, br);
  if (halfLife < 1 || halfLife > 15 || corr < 0.7
    || correlation(ar.slice(0, 29), br.slice(0, 29)) < 0.6
    || correlation(ar.slice(29), br.slice(29)) < 0.6) return null;
  return { beta, intercept, sd, halfLife, correlation: corr };
}
export function spreadZ(model, asset, btc) {
  return (Math.log(asset) - model.intercept - model.beta * Math.log(btc)) / model.sd;
}

export function simulateSpread({ symbol, signalTime, model, z, asset, btc, assetFunding, btcFunding }) {
  const entryTime = signalTime + DAY;
  if (Math.abs(z) < 2 || Math.abs(z) >= 4) return null;
  const a = asset.get(entryTime), b = btc.get(entryTime);
  if (!a || !b) return null;
  const side = z > 0 ? -1 : 1;
  const aq = 0.2 / (1 + model.beta) / a.open;
  const bq = 0.2 * model.beta / (1 + model.beta) / b.open;
  let exitTime = entryTime + 7 * DAY;
  let reason = "time";
  for (let j = 0; j < 7; j++) {
    const time = entryTime + j * DAY;
    const ac = asset.get(time), bc = btc.get(time);
    if (!ac || !bc) return null;
    const current = spreadZ(model, ac.close, bc.close);
    if (Math.abs(current) <= 0.5 || Math.abs(current) >= 4) {
      exitTime = time + DAY; reason = Math.abs(current) >= 4 ? "spread_stop" : "convergence"; break;
    }
  }
  if (!asset.has(exitTime) || !btc.has(exitTime) || !coveredFunding(assetFunding, entryTime, exitTime)
    || !coveredFunding(btcFunding, entryTime, exitTime)) return null;
  const af = assetFunding.filter((f) => f.fundingTime > entryTime && f.fundingTime <= exitTime);
  const bf = btcFunding.filter((f) => f.fundingTime > entryTime && f.fundingTime <= exitTime);
  const charges = (fees, direction, quantity, candles, startPrice, through) => fees.reduce((s, f) => {
    if (f.fundingTime > through || direction * f.fundingRate <= 0) return s;
    const day = candles.get(Math.min(exitTime - DAY, Math.floor(f.fundingTime / DAY) * DAY));
    const mark = f.markPrice > 0 ? f.markPrice : Math.max(startPrice, day.high) * 1.1;
    return s - quantity * mark * direction * f.fundingRate;
  }, 0);
  let marginPressure = false;
  let debit = 0;
  const points = [];
  for (let time = entryTime; time < exitTime; time += DAY) {
    const ac = asset.get(time), bc = btc.get(time);
    if (!ac || !bc) return null;
    const ad = charges(af, side, aq, asset, a.open, time + DAY);
    const bd = charges(bf, -side, bq, btc, b.open, time + DAY);
    debit = ad + bd;
    if ((side < 0 && aq * (ac.high - a.open) - ad >= aq * a.open * 0.8)
      || (side > 0 && bq * (bc.high - b.open) - bd >= bq * b.open * 0.8)
      || -ad >= aq * a.open * 0.8 || -bd >= bq * b.open * 0.8) marginPressure = true;
    points.push({ time: time + DAY, pnl: side * aq * (ac.close - a.open) - side * bq * (bc.close - b.open) + debit });
  }
  const gross = side * aq * (asset.get(exitTime).open - a.open) - side * bq * (btc.get(exitTime).open - b.open) + debit;
  points[points.length - 1] = { time: exitTime, pnl: gross };
  return { symbol, entryTime, exitTime, model, z, score: Math.abs(z), side,
    assetQuantity: aq, btcQuantity: bq, assetEntry: a.open, btcEntry: b.open,
    cost: 0.2 * 0.0024, gross, fundingDebit: debit, reason, marginPressure, points };
}

export function spreadPortfolio(trades, start, end, multiplier = 1) {
  const accepted = [];
  for (const t of trades.filter((t) => t.entryTime >= start && t.exitTime < end)
    .toSorted((a, b) => a.entryTime - b.entryTime || b.score - a.score || a.symbol.localeCompare(b.symbol))) {
    const open = accepted.filter((p) => p.exitTime > t.entryTime);
    if (open.length < 3 && !open.some((p) => p.symbol === t.symbol)) accepted.push(t);
  }
  const deltas = new Map();
  const add = (time, value) => deltas.set(time, (deltas.get(time) || 0) + value);
  for (const t of accepted) {
    add(t.entryTime, -t.cost * multiplier / 2);
    let previous = 0;
    for (const p of t.points) { add(p.time, p.pnl - previous); previous = p.pnl; }
    add(t.exitTime, -t.cost * multiplier / 2);
  }
  let equity = 1, peak = 1, maxDailyDrawdown = 0;
  const dailyEquity = [];
  for (let time = start; time <= end; time += DAY) {
    equity += deltas.get(time) || 0; peak = Math.max(peak, equity);
    maxDailyDrawdown = Math.max(maxDailyDrawdown, (peak - equity) / peak);
    dailyEquity.push({ time, equity });
  }
  const best = accepted.map((t) => t.gross - t.cost * multiplier).filter((p) => p > 0).sort((a, b) => b - a).slice(0, 3);
  return { trades: accepted.length, symbols: new Set(accepted.map((t) => t.symbol)).size,
    netReturn: equity - 1, withoutBestThree: equity - 1 - best.reduce((s, v) => s + v, 0),
    maxDailyDrawdown, marginPressureTrades: accepted.filter((t) => t.marginPressure).length,
    fundingDebit: accepted.reduce((s, t) => s + t.fundingDebit, 0), dailyEquity,
    accepted: accepted.map(({ points, ...t }) => t) };
}
