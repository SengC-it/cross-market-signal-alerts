import { calculateFundingZScore } from "./funding-carry-v2-paper.js";
import { buildModelMetadata } from "./model-metadata.js";

export const ENHANCED = "v31_enhanced_forward_1";
export const CARRY = "funding_carry_v3_forward_1";
export const R4 = "r4_compression_forward_1";
export const R6 = "r6_trend_compression_forward_1";
export const R7 = "r7_funding_spread_forward_1";
export const CARRY4 = "funding_carry_v4_forward_1";
export const RISK = "v31_risk_forward_1";
const H = 3600000;
const WEEK = 168 * H;
const COST = 0.0012;
const iso = ms => new Date(ms).toISOString();
const sum = xs => xs.reduce((a, b) => a + b, 0);

// Only information available at the decision time. Never inspect the source review.
export function planCandidate(id, source, now, history = []) {
  const weekly = id === ENHANCED || id === RISK;
  const base = Date.parse(source.rebalance_time);
  const entry = weekly ? base + H : (Math.floor(now / H) + 1) * H;
  if (!Number.isFinite(base) || !Number.isFinite(now) || entry - now < 5 * 60000 || base > now) return null;
  const available = source.email_status === "sent" ? source.email_sent_at
    : source.email_result?.reason === "profit_gate" ? source.created_at : null;
  if (!weekly && (![CARRY, CARRY4].includes(id) || !available ||
      !(Date.parse(available) <= now) || now - Date.parse(available) > 5 * 60000)) return null;
  const targets = source.targets;
  if (!targets?.length || targets.some(t => !t.symbol || !Number.isFinite(t.targetWeight) ||
    !(t.side === "LONG" ? t.targetWeight > 0 : t.side === "SHORT" && t.targetWeight < 0))) return null;
  if (weekly && (targets.length !== 6 || new Set(targets.map(t => t.symbol)).size !== 6 ||
      targets.filter(t => t.side === "LONG").length !== 3 ||
      Math.abs(sum(targets.map(t => Math.abs(t.targetWeight))) - 1) > 1e-8)) return null;
  const open = history.filter(r => r.review.status !== "reviewed").flatMap(r => r.targets);
  const seen = new Set(history.flatMap(r => r.targets.map(t => t.symbol + ":" + t.nextFundingTime)));
  const cooling = new Set(history.filter(r => entry - Date.parse(r.rebalance_time) < WEEK)
    .flatMap(r => r.targets.map(t => t.symbol)));
  let selected = weekly ? targets : targets.filter(t => {
    if (id === CARRY4 && cooling.has(t.symbol)) return false;
    const key = t.symbol + ":" + t.nextFundingTime;
    if (seen.has(key) || !Number.isFinite(t.nextFundingTime) || !(t.nextFundingTime > entry && t.nextFundingTime <= entry + 8 * H) ||
        !(Date.parse(t.expectedExitTime) > entry) || !(t.stopPct > 0 && t.stopPct < 1) ||
        !(t.targetWeight * t.fundingRate < 0)) return false;
    const risk = sum([...open, t].map(p => Math.abs(p.targetWeight) * p.stopPct));
    if (open.length >= 3 || !(risk <= 0.005000001)) return false;
    open.push(t);
    cooling.add(t.symbol);
    seen.add(key);
    return true;
  });
  if (!selected.length) return null;
  if (id === RISK) {
    const closed = history.filter(r => r.review.status === "reviewed" && r.review.netOfCosts === true &&
      Date.parse(r.review.exitTime) <= now && Number.isFinite(r.review.returnPct))
      .sort((a, b) => Date.parse(b.review.exitTime) - Date.parse(a.review.exitTime)).slice(0, 2);
    if (closed.length === 2 && sum(closed.map(r => r.review.returnPct)) < 0) {
      selected = selected.map(t => ({ ...t, targetWeight: t.targetWeight / 2 }));
    }
  }
  return shadowRun(id, selected, entry, now, source);
}

function shadowRun(id, selected, entry, now, source) {
  const metadata = buildModelMetadata({ modelFamily: id, modelVersion: id, configSnapshot: { cost: COST, minimumLeadMinutes: 5 } });
  return {
    model_id: id, model_version: id, model_fingerprint: metadata.fingerprint,
    code_commit: metadata.codeCommit,
    rebalance_time: iso(entry), data_cutoff_time: iso(now), state: "PAPER",
    deployment_gate_passed: false, capital_weight: 0, email_status: "suppressed",
    gross_exposure: sum(selected.map(t => Math.abs(t.targetWeight))), eligible_symbols: selected.length,
    targets: selected, risk_state: { shadow: true },
    diagnostics: { source: source.model_id, sourceTime: source.rebalance_time },
    review: { status: "shadow_open" }
  };
}

// At 00:00 UTC use only the preceding 169 complete hourly bars.
export function breakoutPlan(id, bySymbol, now) {
  const day = Math.floor(now / (24 * H)) * 24 * H;
  if (![R4, R6].includes(id) || now > day + 55 * 60000) return null;
  const selected = [];
  for (const symbol of ["BTCUSDT", "ETHUSDT"]) {
    const bars = bySymbol.get(symbol)?.slice(-169);
    if (bars?.length !== 169 || bars.some((b, i) => b.openTime !== day + (i - 169) * H ||
        !(b.high >= b.close && b.close >= b.low && b.low > 0))) throw new Error("Incomplete breakout history");
    const close = bars.at(-1).close;
    const range = bars.slice(-25, -1);
    const side = close > Math.max(...range.map(b => b.high)) ? 1 : close < Math.min(...range.map(b => b.low)) ? -1 : 0;
    const volatility = n => Math.sqrt(sum(bars.slice(-n).map((b, i) =>
      Math.log(b.close / bars[168 - n + i].close) ** 2)) / n);
    if (!side || volatility(24) >= 0.7 * volatility(168)) continue;
    if (id === R6 && side * (close - bars[0].close) <= 0) continue;
    selected.push({ symbol, side: side > 0 ? "LONG" : "SHORT", targetWeight: side / 2, referencePrice: close });
  }
  return selected.length ? shadowRun(id, selected, day + H, now, { model_id: "closed_1h", rebalance_time: iso(day) }) : null;
}

function priceAt(bars, time) {
  const price = bars.find(b => b.openTime === time)?.open;
  if (!(price > 0 && Number.isFinite(price))) throw new Error("missing opening price");
  return price;
}

export function fundingSpreadPlan(bySymbol, now) {
  const day = Math.floor(now / (24 * H)) * 24 * H;
  if (now > day + 55 * 60000) return null;
  const symbols = ["BTCUSDT", "ETHUSDT"];
  const series = symbols.map(s => {
    const rates = bySymbol.get(s);
    if (rates?.length !== 91 || rates.some((r, i) => !Number.isFinite(r.fundingRate) ||
        !Number.isFinite(r.fundingTime) || Math.abs(r.fundingTime - (day - (91 - i) * 8 * H)) > 60000)) {
      throw new Error("Incomplete funding spread history");
    }
    return rates.map(r => r.fundingRate);
  });
  const diffs = series[0].map((r, i) => r - series[1][i]);
  const current = diffs.pop();
  const mean = sum(diffs) / diffs.length;
  const sd = Math.sqrt(sum(diffs.map(d => (d - mean) ** 2)) / diffs.length);
  if (!sd || !current || Math.abs(current - mean) < 2 * sd) return null;
  const targets = symbols.map((symbol, i) => {
    const weight = Math.sign(current) * (i ? 0.5 : -0.5);
    return { symbol, side: weight > 0 ? "LONG" : "SHORT", targetWeight: weight };
  });
  return shadowRun(R7, targets, day + H, now, { model_id: "funding_spread_8h", rebalance_time: iso(day) });
}

// Charge both sides up front. Credit a matched quantity only at the next observed rebalance.
export function settleWeekly(run, previous, prices, funding) {
  const start = Date.parse(run.rebalance_time);
  const end = start + ([R4, R6, R7].includes(run.model_id) ? 24 * H : WEEK);
  const prior = previous?.review?.status === "reviewed" && Date.parse(previous.review.exitTime) === start
    ? previous.review.positions : [];
  const positions = run.targets.map(t => {
    const bars = prices.get(t.symbol);
    const entryPrice = priceAt(bars, start);
    const exitPrice = priceAt(bars, end);
    const old = prior.find(p => p.symbol === t.symbol && p.side === t.side && p.exitPrice === entryPrice);
    const weight = Math.abs(t.targetWeight);
    const matched = old ? Math.min(weight, old.quantity * entryPrice) : 0;
    const saved = COST / 2 * matched * (1 + (old ? old.entryPrice / entryPrice : 0));
    const rates = funding.get(t.symbol);
    let last = start, carry = 0;
    for (const r of rates) {
      if (r.fundingTime <= last || r.fundingTime > end || r.fundingTime - last > 8 * H + 60000 ||
          !Number.isFinite(r.fundingRate)) throw new Error("invalid funding history");
      carry += r.fundingRate * priceAt(bars, Math.floor(r.fundingTime / H) * H);
      last = r.fundingTime;
    }
    if (end - last >= 8 * H) throw new Error("incomplete funding history");
    const cost = COST * weight - saved;
    const netContribution = t.targetWeight * ((exitPrice - carry) / entryPrice - 1) - cost;
    return { symbol: t.symbol, side: t.side, entryPrice, exitPrice, quantity: weight / entryPrice, saved, cost, netContribution };
  });
  return { status: "reviewed", netOfCosts: true, entryTime: iso(start), exitTime: iso(end), positions,
    returnPct: sum(positions.map(p => p.netContribution)), cost: sum(positions.map(p => p.cost)),
    savings: sum(positions.map(p => p.saved)) };
}

export async function evaluateCandidate(run, previous, now, candles, rates) {
  const start = Date.parse(run.rebalance_time);
  const daily = [R4, R6, R7].includes(run.model_id);
  const weekly = run.model_id === ENHANCED || run.model_id === RISK;
  const fixed = daily || weekly;
  const duration = daily ? 24 * H : weekly ? WEEK : 48 * H;
  if (now < start + (fixed ? duration : H)) return null;
  const end = Math.min(now, start + duration);
  const hourly = new Map(), four = new Map(), funding = new Map();
  const targets = await Promise.all(run.targets.map(async t => {
    const [bars, history, trend] = await Promise.all([
      candles(t.symbol, "1h", start, end, 169),
      rates(t.symbol, fixed ? start + 1 : start - 280 * 8 * H, end),
      fixed ? [] : candles(t.symbol, "4h", start - 140 * 4 * H, end, 160)
    ]);
    hourly.set(t.symbol, bars);
    funding.set(t.symbol, history);
    four.set(t.symbol, trend);
    if (fixed) return t;
    const price = priceAt(bars, start);
    return { ...t, referencePrice: price, stopLoss: price * (1 - Math.sign(t.targetWeight) * t.stopPct) };
  }));
  if (fixed) return settleWeekly(run, daily ? null : previous, hourly, funding);
  const positions = targets.map(t => settleCarry(t, start, now, hourly.get(t.symbol), four.get(t.symbol), funding.get(t.symbol)));
  if (positions.some(p => !p)) return null;
  return { status: "reviewed", entryTime: iso(start), exitTime: iso(Math.max(...positions.map(p => Date.parse(p.exitTime)))),
    positions, netOfCosts: true, returnPct: sum(positions.map(p => p.netContribution)), cost: COST * run.gross_exposure };
}

// Only closed bars and published rates can trigger a discretionary exit.
// Use the next hourly open for execution. Protective stops are already standing.
function settleCarry(t, start, now, bars, trendBars, rates) {
  const direction = Math.sign(t.targetWeight);
  let carry = 0, last = null, queued = null;
  function close(time, price, reason) {
    const netContribution = t.targetWeight * ((price - carry) / t.referencePrice - 1) - COST * Math.abs(t.targetWeight);
    return { symbol: t.symbol, side: t.side, entryPrice: t.referencePrice, exitTime: iso(time),
      exitPrice: price, reason, netContribution };
  }
  for (let i = 0; i <= 48 && start + i * H <= now; i++) {
    const time = start + i * H;
    const bar = bars[i];
    if (bar?.openTime !== time || !(bar.open > 0)) return null;
    if (queued || i === 48) return close(time, bar.open, queued || "max_holding");
    if (time + H > now || !(bar.low > 0 && bar.low <= bar.open && bar.high >= bar.open)) return null;
    const hit = direction > 0 ? bar.low <= t.stopLoss : bar.high >= t.stopLoss;
    const gap = direction * (bar.open - t.stopLoss) <= 0;
    if (gap) return close(time, bar.open, "gap_stop");
    const events = rates.filter(r => r.fundingTime >= time && r.fundingTime < time + H);
    if (events.length > 1) return null;
    const event = events[0];
    if (event) {
      if (!Number.isFinite(event.fundingRate) || (last == null && Math.abs(event.fundingTime - t.nextFundingTime) > 60000) ||
          (last != null && event.fundingTime - last > 8 * H + 60000)) return null;
      last = event.fundingTime;
      carry += event.fundingRate * bar.open;
      const z = calculateFundingZScore(rates.filter(r => r.fundingTime <= last), 90);
      if (!z) return null;
      if (Math.sign(event.fundingRate) !== Math.sign(t.fundingRate) || z.signedZ < 0.5) queued = "funding_threshold";
    }
    if (time + H > (last == null ? t.nextFundingTime : last + 8 * H) + 60000) return null;
    if (hit) return close(time + H, t.stopLoss, "atr_stop");
    if (!queued && time % (4 * H) === 0) {
      const history = trendBars.filter(b => b.openTime + 4 * H <= time);
      if (history.at(-1)?.openTime !== time - 4 * H ||
          history.some((b, j) => !(b.close > 0) || (j && b.openTime !== history[j - 1].openTime + 4 * H))) return null;
      if (history.length < 113) return null;
      const closes = history.map(b => b.close);
      const ema100 = a => a.slice(100).reduce((v, price) => (2 * price + 99 * v) / 101, sum(a.slice(0, 100)) / 100);
      const current = ema100(closes);
      if (direction * (closes.at(-1) - current) <= 0 || direction * (current - ema100(closes.slice(0, -12))) <= 0) {
        queued = "trend_reversal";
      }
    }
  }
  return null;
}
