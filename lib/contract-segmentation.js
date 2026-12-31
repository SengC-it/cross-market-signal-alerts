import { atr } from "./indicators.js";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

export const DEFAULT_SEGMENT_BOUNDARIES = Object.freeze({
  minimumObservedHours: 168,
  newListingDays: 30,
  matureDays: 90,
  majorDays: 180,
  matureQuoteVolume30d: 90_000_000,
  majorQuoteVolume30d: 2_000_000_000,
  majorExitQuoteVolume30d: 1_500_000_000,
  majorMaxAtrPct: 0.03,
  majorExitMaxAtrPct: 0.035,
  highBetaMinAtrPct: 0.04,
  highBetaExitAtrPct: 0.035,
  highBetaMinAbsBeta: 1.8,
  highBetaExitAbsBeta: 1.5,
  highBetaMinExtremeBarRatio: 0.08,
  highBetaExitExtremeBarRatio: 0.03,
  matureExitQuoteVolume30d: 60_000_000
});

export function calculateContractFeatures({ contract, candles = [], btcCandles = [], funding = [], decisionTime }) {
  const closed = candles
    .filter((candle) => Number(candle.openTime) + HOUR <= decisionTime)
    .sort((a, b) => Number(a.openTime) - Number(b.openTime))
    .slice(-720);
  const closedBtc = btcCandles
    .filter((candle) => Number(candle.openTime) + HOUR <= decisionTime)
    .sort((a, b) => Number(a.openTime) - Number(b.openTime))
    .slice(-720);
  const latestIndex = closed.length - 1;
  const latestAtr = latestIndex >= 14 ? atr(closed, 14, latestIndex) : null;
  const latestClose = Number(closed.at(-1)?.close);
  const returns = hourlyReturns(closed);
  const paired = alignedReturnPairs(closed, closedBtc);
  const recentFunding = funding
    .filter((event) => Number(event.fundingTime) <= decisionTime && Number(event.fundingTime) > decisionTime - 30 * DAY)
    .map((event) => Number(event.fundingRate))
    .filter(Number.isFinite);

  return {
    historyDays: Math.max(0, (decisionTime - Number(contract?.onboardDate)) / DAY),
    observedHours: closed.length,
    quoteVolume30d: closed.reduce((sum, candle) => sum + Number(candle.quoteVolume || 0), 0),
    atrPct: Number.isFinite(latestAtr) && latestClose > 0 ? latestAtr / latestClose : null,
    btcBeta: beta(paired),
    extremeBarRatio: returns.length ? returns.filter((row) => Math.abs(row.value) >= 0.05).length / returns.length : null,
    fundingVolatility: standardDeviation(recentFunding)
  };
}

export function classifyContract(features, boundaries = DEFAULT_SEGMENT_BOUNDARIES, previousSegment = null) {
  const historyDays = Number(features?.historyDays);
  const observedHours = Number(features?.observedHours);
  if (!Number.isFinite(historyDays) || historyDays < boundaries.newListingDays) return "new_listing";
  if (!Number.isFinite(observedHours) || observedHours < boundaries.minimumObservedHours) return "insufficient_data";

  const atrPct = Number(features?.atrPct);
  const btcBeta = Number(features?.btcBeta);
  const extremeBarRatio = Number(features?.extremeBarRatio);
  if (
    previousSegment === "high_beta" && (
      (Number.isFinite(atrPct) && atrPct >= boundaries.highBetaExitAtrPct) ||
      (Number.isFinite(btcBeta) && Math.abs(btcBeta) >= boundaries.highBetaExitAbsBeta) ||
      (Number.isFinite(extremeBarRatio) && extremeBarRatio >= boundaries.highBetaExitExtremeBarRatio)
    )
  ) return "high_beta";
  if (
    (Number.isFinite(atrPct) && atrPct >= boundaries.highBetaMinAtrPct) ||
    (Number.isFinite(btcBeta) && Math.abs(btcBeta) >= boundaries.highBetaMinAbsBeta) ||
    (Number.isFinite(extremeBarRatio) && extremeBarRatio >= boundaries.highBetaMinExtremeBarRatio)
  ) return "high_beta";

  const quoteVolume30d = Number(features?.quoteVolume30d);
  if (
    previousSegment === "major_liquid" &&
    historyDays >= boundaries.majorDays &&
    quoteVolume30d >= boundaries.majorExitQuoteVolume30d &&
    Number.isFinite(atrPct) && atrPct <= boundaries.majorExitMaxAtrPct
  ) return "major_liquid";
  if (
    historyDays >= boundaries.majorDays &&
    quoteVolume30d >= boundaries.majorQuoteVolume30d &&
    Number.isFinite(atrPct) && atrPct <= boundaries.majorMaxAtrPct
  ) return "major_liquid";
  if (previousSegment === "mature_alt" && historyDays >= boundaries.matureDays && quoteVolume30d >= boundaries.matureExitQuoteVolume30d) return "mature_alt";
  if (historyDays >= boundaries.matureDays && quoteVolume30d >= boundaries.matureQuoteVolume30d) return "mature_alt";
  return "insufficient_data";
}

export function monthlyDecisionTimes(start, end) {
  const byMonth = new Map();
  const cursor = new Date(Date.UTC(new Date(start).getUTCFullYear(), new Date(start).getUTCMonth() + 1, 1));
  while (cursor.getTime() < end) {
    byMonth.set(cursor.toISOString().slice(0, 7), cursor.getTime());
    cursor.setUTCMonth(cursor.getUTCMonth() + 1);
  }
  const finalTime = end - 1;
  byMonth.set(new Date(finalTime).toISOString().slice(0, 7), finalTime);
  return [...byMonth.values()].sort((a, b) => a - b);
}

function hourlyReturns(candles) {
  const rows = [];
  for (let index = 1; index < candles.length; index++) {
    const previous = Number(candles[index - 1].close);
    const current = Number(candles[index].close);
    const value = current / previous - 1;
    if (previous > 0 && Number.isFinite(value)) rows.push({ time: Number(candles[index].openTime), value });
  }
  return rows;
}

function beta(pairs) {
  if (pairs.length < 24) return null;
  const assetMean = pairs.reduce((sum, pair) => sum + pair[0], 0) / pairs.length;
  const btcMean = pairs.reduce((sum, pair) => sum + pair[1], 0) / pairs.length;
  let covariance = 0;
  let variance = 0;
  for (const [asset, btc] of pairs) {
    covariance += (asset - assetMean) * (btc - btcMean);
    variance += (btc - btcMean) ** 2;
  }
  return variance > 0 ? covariance / variance : null;
}

function alignedReturnPairs(assetCandles, btcCandles) {
  const assetByTime = new Map(assetCandles.map((candle) => [Number(candle.openTime), Number(candle.close)]));
  const aligned = btcCandles
    .map((candle) => ({ time: Number(candle.openTime), btcClose: Number(candle.close), assetClose: assetByTime.get(Number(candle.openTime)) }))
    .filter((row) => row.btcClose > 0 && row.assetClose > 0)
    .sort((a, b) => a.time - b.time);
  const pairs = [];
  for (let index = 1; index < aligned.length; index++) {
    const assetReturn = aligned[index].assetClose / aligned[index - 1].assetClose - 1;
    const btcReturn = aligned[index].btcClose / aligned[index - 1].btcClose - 1;
    if (Number.isFinite(assetReturn) && Number.isFinite(btcReturn)) pairs.push([assetReturn, btcReturn]);
  }
  return pairs;
}

function standardDeviation(values) {
  if (values.length < 2) return values.length ? 0 : null;
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  return Math.sqrt(values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / values.length);
}
