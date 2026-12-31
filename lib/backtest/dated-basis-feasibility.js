// Research only: conditional linear dated-futures carry; no orders or email eligibility.
const DAY = 86_400_000;
function gcd(a, b) { while (b) [a, b] = [b, a % b]; return a; }
export function commonStep(a, b) {
  const x = Math.round(a * 1e8), y = Math.round(b * 1e8);
  if (x <= 0 || y <= 0) throw Error("invalid_quantity_step");
  return x / gcd(x, y) * y / 1e8;
}
export function bookValue(levels, quantity, side) {
  let left = quantity, value = 0, previous = side === "ask" ? 0 : Infinity;
  if (!(quantity > 0)) throw Error("invalid_quantity");
  for (const [rawPrice, rawSize] of levels || []) {
    const p = Number(rawPrice), size = Number(rawSize);
    if (!(p > 0) || !(size >= 0) || !Number.isFinite(p + size)
      || (side === "ask" ? p < previous : p > previous)) throw Error("invalid_book");
    previous = p;
    const take = Math.min(left, size);
    value += take * p; left -= take;
    if (left <= quantity * 1e-10) return value;
  }
  throw Error("insufficient_depth");
}
function lot(meta) {
  const filters = meta.filters || [];
  const base = filters.find((f) => f.filterType === "LOT_SIZE");
  const market = filters.find((f) => f.filterType === "MARKET_LOT_SIZE");
  if (!base || !(Number(base.stepSize) > 0)) throw Error("missing_lot_filter");
  const step = Number(market?.stepSize) > 0 ? commonStep(Number(base.stepSize), Number(market.stepSize)) : Number(base.stepSize);
  const max = Math.min(...[base.maxQty, market?.maxQty].map(Number).filter((v) => v > 0));
  const min = Math.max(...[base.minQty, market?.minQty].map(Number).filter((v) => v > 0));
  const notional = Math.max(0, ...filters.filter((f) => ["MIN_NOTIONAL", "NOTIONAL"].includes(f.filterType))
    .map((f) => Number(f.minNotional ?? f.notional) || 0));
  return { step, max, min, notional };
}
export function linearCarry({ quantity, spot, future, index, spotExit, feeMultiplier = 1 }) {
  const fees = quantity * feeMultiplier * (0.001 * spot + 0.0005 * future + 0.0005 * index + 0.001 * spotExit);
  const slippage = quantity * 0.0005 * (spot + future + spotExit);
  const gross = quantity * (future - spot + spotExit - index);
  return { gross, fees, slippage, pnl: gross - fees - slippage };
}
export function evaluateDatedBasis({ contract, spotMetadata, spotQuote, futureQuote, observedAt }) {
  if (!["CURRENT_QUARTER", "NEXT_QUARTER"].includes(contract.contractType)
    || contract.status !== "TRADING" || contract.marginAsset !== "USDT" || contract.quoteAsset !== "USDT"
    || spotMetadata.status !== "TRADING" || contract.pair !== spotMetadata.symbol
    || contract.baseAsset !== spotMetadata.baseAsset) throw Error("ineligible_product");
  if (spotQuote.error || futureQuote.error) throw Error("quote_error");
  const times = [spotQuote.startedAt, spotQuote.completedAt, futureQuote.startedAt, futureQuote.completedAt];
  if (!times.every(Number.isFinite) || spotQuote.completedAt < spotQuote.startedAt || futureQuote.completedAt < futureQuote.startedAt) throw Error("invalid_observation_window");
  const windowStart = Math.min(spotQuote.startedAt, futureQuote.startedAt);
  const windowEnd = Math.max(spotQuote.completedAt, futureQuote.completedAt);
  const quoteTime = futureQuote.data.T;
  const synchronizedRequestWindow = windowEnd - windowStart <= 30_000
    && Number.isFinite(quoteTime) && quoteTime >= windowStart - 5_000 && quoteTime <= windowEnd + 5_000
    && observedAt >= windowEnd && observedAt - windowEnd <= 30_000;
  const days = (contract.deliveryDate - observedAt) / DAY;
  if (!(days > 1)) throw Error("expired_or_near_delivery");
  const a = lot(spotMetadata), b = lot(contract), step = commonStep(a.step, b.step);
  const ask = Number(spotQuote.data.asks?.[0]?.[0]);
  if (!(ask > 0)) throw Error("invalid_spot_ask");
  const quantity = Math.floor((1000 / ask + 1e-12) / step) * step;
  if (quantity < Math.max(a.min, b.min) || quantity > Math.min(a.max, b.max)) throw Error("quantity_limits");
  const spotValue = bookValue(spotQuote.data.asks, quantity, "ask");
  const futureValue = bookValue(futureQuote.data.bids, quantity, "bid");
  if (spotValue < a.notional || futureValue < b.notional) throw Error("minimum_notional");
  const spot = spotValue / quantity, future = futureValue / quantity;
  const collateral = 2 * futureValue;
  const scenarios = {};
  for (const multiplier of [1, 2]) {
    const stressIndex = 3 * spot;
    const reserve = quantity * multiplier * (0.001 * spot + 0.0005 * future + 0.0015 * stressIndex)
      + quantity * 0.0005 * (spot + future + stressIndex);
    const capital = spotValue + collateral + reserve;
    const conditional = linearCarry({ quantity, spot, future, index: spot, spotExit: spot, feeMultiplier: multiplier });
    const adverse = linearCarry({ quantity, spot, future, index: stressIndex, spotExit: stressIndex * 0.995, feeMultiplier: multiplier });
    const marginRemaining = collateral - quantity * (stressIndex - future)
      - quantity * multiplier * 0.0005 * (future + stressIndex);
    const hypotheticalMaintenance = quantity * stressIndex * 0.05;
    const hurdle = capital * 0.05 * days / 365;
    scenarios[multiplier === 1 ? "base" : "doubleFees"] = { capital, collateral, hurdle,
      conditional: { ...conditional, capitalReturn: conditional.pnl / capital,
        simpleAnnualCapitalReturn: conditional.pnl / capital * 365 / days, excessOverHurdle: conditional.pnl - hurdle },
      adverse, marginRemaining, hypotheticalMaintenance,
      marginDiagnosticPassed: marginRemaining > hypotheticalMaintenance };
  }
  return { symbol: contract.symbol, pair: contract.pair, expiry: contract.deliveryDate, days, quantity,
    spotVwap: spot, futureVwap: future, entryPremium: future / spot - 1, synchronizedRequestWindow, scenarios,
    economicScreenPassed: synchronizedRequestWindow && Object.values(scenarios).every((s) =>
      s.conditional.excessOverHurdle > 0 && s.marginDiagnosticPassed),
    classification: "DATA_QUALIFICATION_ONLY", productionEligible: false,
    blockers: ["Spot exchange timestamp unavailable", "Maintenance tiers not independently verified",
      "No settlement/spot exit mismatch history", "No frozen forward observations", "Hypothetical fee tier and opportunity cost"] };
}
