import assert from "node:assert/strict";
import test from "node:test";

import { calculateContractFeatures, classifyContract, DEFAULT_SEGMENT_BOUNDARIES, monthlyDecisionTimes } from "../lib/contract-segmentation.js";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const DECISION = Date.UTC(2026, 0, 31);

function hourlyCandles({ hours = 800, quoteVolume = 3_000_000, move = 0.001, futureShock = false } = {}) {
  const start = DECISION - hours * HOUR;
  const rows = Array.from({ length: hours }, (_, index) => {
    const close = 100 * (1 + move) ** index;
    return {
      openTime: start + index * HOUR,
      open: close / (1 + move),
      high: close * 1.005,
      low: close * 0.995,
      close,
      volume: 100,
      quoteVolume
    };
  });
  if (futureShock) rows.push({ openTime: DECISION, open: 100, high: 500, low: 1, close: 400, volume: 1e9, quoteVolume: 1e12 });
  return rows;
}

test("feature calculation ignores the current unclosed and future candles", () => {
  const contract = { symbol: "TESTUSDT", onboardDate: DECISION - 365 * DAY };
  const base = calculateContractFeatures({ contract, candles: hourlyCandles(), btcCandles: hourlyCandles({ move: 0.0005 }), funding: [], decisionTime: DECISION });
  const shocked = calculateContractFeatures({ contract, candles: hourlyCandles({ futureShock: true }), btcCandles: hourlyCandles({ move: 0.0005 }), funding: [], decisionTime: DECISION });
  assert.deepEqual(shocked, base);
});

test("new contracts stay in the new-listing segment during the cooling period", () => {
  const features = {
    historyDays: 10,
    observedHours: 240,
    quoteVolume30d: 1e12,
    atrPct: 0.2,
    btcBeta: 3,
    extremeBarRatio: 0.5,
    fundingVolatility: 0.01
  };
  assert.equal(classifyContract(features, DEFAULT_SEGMENT_BOUNDARIES), "new_listing");
});

test("classification depends on features rather than symbol identity", () => {
  const features = { historyDays: 365, observedHours: 720, quoteVolume30d: 2e12, atrPct: 0.03, btcBeta: 0.9, extremeBarRatio: 0.01, fundingVolatility: 0.0001 };
  assert.equal(classifyContract({ symbol: "BTCUSDT", ...features }), "major_liquid");
  assert.equal(classifyContract({ symbol: "RANDOMUSDT", ...features }), "major_liquid");
});

test("high-beta and mature-alt boundaries are deterministic", () => {
  assert.equal(classifyContract({ historyDays: 200, observedHours: 720, quoteVolume30d: 5e10, atrPct: 0.09, btcBeta: 2.1, extremeBarRatio: 0.04 }), "high_beta");
  assert.equal(classifyContract({ historyDays: 200, observedHours: 720, quoteVolume30d: 5e8, atrPct: 0.03, btcBeta: 1.2, extremeBarRatio: 0.02 }), "mature_alt");
  assert.equal(classifyContract({ historyDays: 200, observedHours: 100, quoteVolume30d: 5e8, atrPct: 0.03, btcBeta: 1.2, extremeBarRatio: 0.02 }), "insufficient_data");
});

test("BTC beta compares aligned 4h returns rather than one-hour asset returns", () => {
  const btcReturns = Array.from({ length: 30 }, (_, index) => index % 2 === 0 ? 0.01 : -0.005);
  let btcClose = 100;
  let assetClose = 100;
  const btcCandles = [];
  const assetCandles = [];
  for (let index = 0; index < btcReturns.length; index++) {
    btcClose *= 1 + btcReturns[index];
    assetClose *= 1 + btcReturns[index] * 2;
    const openTime = DECISION - (btcReturns.length - index) * 4 * HOUR;
    btcCandles.push({ openTime, open: btcClose, high: btcClose, low: btcClose, close: btcClose, quoteVolume: 1 });
    assetCandles.push({ openTime, open: assetClose, high: assetClose, low: assetClose, close: assetClose, quoteVolume: 1 });
  }
  const features = calculateContractFeatures({ contract: { onboardDate: DECISION - 365 * DAY }, candles: assetCandles, btcCandles, funding: [], decisionTime: DECISION });
  assert.ok(Math.abs(features.btcBeta - 2) < 1e-9);
});

test("monthly research decisions contain at most one snapshot per UTC month", () => {
  const decisions = monthlyDecisionTimes(Date.UTC(2025, 6, 10), Date.UTC(2026, 6, 10));
  const months = decisions.map((time) => new Date(time).toISOString().slice(0, 7));
  assert.equal(new Set(months).size, months.length);
  assert.equal(months.at(-1), "2026-07");
});

test("previous segment uses hysteresis without bypassing new-listing rules", () => {
  const base = { historyDays: 200, observedHours: 720, quoteVolume30d: 80_000_000, atrPct: 0.02, btcBeta: 1, extremeBarRatio: 0.01 };
  assert.equal(classifyContract(base), "insufficient_data");
  assert.equal(classifyContract(base, DEFAULT_SEGMENT_BOUNDARIES, "mature_alt"), "mature_alt");
  assert.equal(classifyContract({ ...base, quoteVolume30d: 1_700_000_000 }, DEFAULT_SEGMENT_BOUNDARIES, "major_liquid"), "major_liquid");
  assert.equal(classifyContract({ ...base, atrPct: 0.037 }, DEFAULT_SEGMENT_BOUNDARIES, "high_beta"), "high_beta");
  assert.equal(classifyContract({ ...base, historyDays: 10 }, DEFAULT_SEGMENT_BOUNDARIES, "major_liquid"), "new_listing");
});
