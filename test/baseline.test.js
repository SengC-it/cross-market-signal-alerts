import test from "node:test";
import assert from "node:assert/strict";
import { buildStrictBaseline, normalizeSignal } from "../lib/strict-baseline.js";

const HOUR = 3_600_000;
const entryTime = Date.UTC(2026, 0, 1);

function signal(overrides = {}) {
  return {
    symbol: "BTCUSDT",
    side: "long",
    entryTime,
    entry: 100,
    recommendationScore: 85,
    momentum24h: 0.09,
    relative: 0.12,
    volumeMultiple: 1.8,
    executionPlan: { entryReference: 100, stopLoss: 97, takeProfit: 104.5 },
    ...overrides
  };
}

const candles = [
  { openTime: entryTime + HOUR, open: 100, high: 105, low: 99, close: 104 },
  { openTime: entryTime + 2 * HOUR, open: 104, high: 106, low: 103, close: 105 }
];

test("normalizes a backtest email row without inventing sent_at", () => {
  const normalized = normalizeSignal(signal());
  assert.equal(normalized.asset, "BTCUSDT");
  assert.equal(normalized.sent_at, undefined);
  assert.equal(normalized.payload.direction, "LONG");
  assert.equal(normalized.payload.details.relativeStrength, 0.12);
});

test("builds low primary and stress scenarios from one deduplicated signal", () => {
  const first = signal();
  const duplicate = signal({ recommendationScore: 99 });
  const report = buildStrictBaseline({
    signals: [first, duplicate],
    candlesBySymbol: new Map([["BTCUSDT", candles]]),
    fundingBySymbol: new Map(),
    cutoffTime: entryTime + 3 * HOUR,
    sourceHashes: { "signals.json": "abc123" },
    dataWarnings: ["survivorship_bias"]
  });
  assert.equal(report.input.signals, 2);
  assert.equal(report.input.uniqueSignals, 1);
  assert.equal(report.input.duplicateSignals, 1);
  assert.deepEqual(Object.keys(report.scenarios), ["low", "primary", "stress"]);
  assert.ok(Math.abs(report.scenarios.low.trades[0].netReturn - 0.0438) < 1e-12);
  assert.ok(Math.abs(report.scenarios.primary.trades[0].netReturn - 0.043) < 1e-12);
  assert.ok(Math.abs(report.scenarios.stress.trades[0].netReturn - 0.041) < 1e-12);
  assert.equal(report.sourceHashes["signals.json"], "abc123");
  assert.ok(report.dataWarnings.includes("survivorship_bias"));
});

test("reports invalid, unresolved, and missing funding coverage", () => {
  const invalid = signal({ symbol: "ETHUSDT", executionPlan: { entryReference: 100, stopLoss: null, takeProfit: 105 } });
  const open = signal({ symbol: "SOLUSDT", entryTime: entryTime + 10 * HOUR });
  const report = buildStrictBaseline({
    signals: [invalid, open],
    candlesBySymbol: new Map([
      ["ETHUSDT", candles],
      ["SOLUSDT", [{ openTime: entryTime + 11 * HOUR, open: 100, high: 102, low: 98, close: 101 }]]
    ]),
    fundingBySymbol: new Map(),
    cutoffTime: entryTime + 12 * HOUR
  });
  const primary = report.scenarios.primary;
  assert.equal(primary.counts.invalid, 1);
  assert.equal(primary.counts.openUnresolved, 1);
  assert.equal(primary.counts.closed, 0);
  assert.equal(primary.funding.incompleteTrades, 2);
  assert.equal(primary.performance.realized.trades, 0);
  assert.equal(primary.performance.open.trades, 1);
});
