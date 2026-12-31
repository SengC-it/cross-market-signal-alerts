import test from "node:test";
import assert from "node:assert/strict";
import { reviewAlertWithCandles } from "../lib/alert-review.js";
import { CONFIG } from "../lib/config.js";
import { normalizeCandles, replayEmailTrade } from "../lib/trade-replay.js";

const HOUR = 3_600_000;
const sentAt = Date.UTC(2026, 0, 1, 1);

function emailAlert(direction = "LONG", overrides = {}) {
  const isShort = direction === "SHORT";
  return {
    signal_key: `BTCUSDT:${direction}`,
    asset: "BTCUSDT",
    sent_at: new Date(sentAt).toISOString(),
    trigger_time: new Date(sentAt - HOUR).toISOString(),
    interval: "1h",
    payload: {
      direction,
      close: 100,
      executionPlan: {
        entryReference: 100,
        stopLoss: isShort ? 103 : 97,
        takeProfit: isShort ? 95.5 : 104.5
      },
      ...overrides
    }
  };
}

function replay({ direction = "LONG", candles, cutoffTime = sentAt + 3 * HOUR, costRate = 0.002, alert, fundingEvents } = {}) {
  return replayEmailTrade({
    alert: alert ?? emailAlert(direction),
    candles,
    cutoffTime,
    intervalMs: HOUR,
    costRate,
    fundingEvents
  });
}

test("long closes at the first take profit after the email", () => {
  const result = replay({
    candles: [
      { openTime: sentAt - HOUR, high: 110, low: 90, close: 100 },
      { openTime: sentAt + HOUR, high: 105, low: 99, close: 104 }
    ]
  });
  assert.equal(result.status, "closed");
  assert.equal(result.outcome, "take_profit");
  assert.equal(result.exitPrice, 104.5);
  assert.ok(Math.abs(result.netReturn - 0.043) < 1e-12);
});

test("long closes at stop loss before a later target", () => {
  const result = replay({
    candles: [
      { openTime: sentAt + HOUR, high: 102, low: 96, close: 98 },
      { openTime: sentAt + 2 * HOUR, high: 106, low: 98, close: 105 }
    ]
  });
  assert.equal(result.outcome, "stop_loss");
  assert.equal(result.exitPrice, 97);
});

test("short closes at take profit", () => {
  const result = replay({
    direction: "SHORT",
    candles: [{ openTime: sentAt + HOUR, high: 101, low: 95, close: 96 }]
  });
  assert.equal(result.outcome, "take_profit");
  assert.ok(Math.abs(result.rawReturn - 0.045) < 1e-12);
});

test("short closes at stop loss", () => {
  const result = replay({
    direction: "SHORT",
    candles: [{ openTime: sentAt + HOUR, high: 104, low: 98, close: 103 }]
  });
  assert.equal(result.outcome, "stop_loss");
  assert.ok(result.netReturn < 0);
});

test("same candle collision is a stop loss", () => {
  const result = replay({
    candles: [{ openTime: sentAt + HOUR, high: 105, low: 96, close: 100 }]
  });
  assert.equal(result.outcome, "stop_loss");
  assert.equal(result.sameCandleCollision, true);
});

test("pre-send and unclosed candles cannot close the trade", () => {
  const result = replay({
    candles: [
      { openTime: sentAt - HOUR, high: 110, low: 90, close: 105 },
      { openTime: sentAt + HOUR, high: 105, low: 99, close: 104 }
    ],
    cutoffTime: sentAt + HOUR + HOUR / 2
  });
  assert.equal(result.status, "open_unresolved");
  assert.equal(result.exitPrice, null);
});

test("an exact-boundary email can use the candle starting at send time", () => {
  const result = replay({
    candles: [{ openTime: sentAt, high: 105, low: 99, close: 104 }],
    cutoffTime: sentAt + HOUR
  });
  assert.equal(result.status, "closed");
  assert.equal(result.outcome, "take_profit");
});

test("untouched trade stays open and reserves round trip cost", () => {
  const result = replay({
    candles: [{ openTime: sentAt + HOUR, high: 102, low: 98, close: 101 }]
  });
  assert.equal(result.status, "open_unresolved");
  assert.equal(result.exitPrice, null);
  assert.ok(Math.abs(result.markedReturn - 0.008) < 1e-12);
});

test("falls back to email close and reports trigger-time observation fallback", () => {
  const alert = emailAlert("LONG");
  delete alert.sent_at;
  delete alert.payload.executionPlan.entryReference;
  const result = replay({
    alert,
    candles: [{ openTime: sentAt, high: 102, low: 98, close: 101 }]
  });
  assert.equal(result.entryPrice, 100);
  assert.equal(result.observationStartSource, "trigger_time");
  assert.ok(result.warnings.includes("entry_reference_missing_used_close"));
  assert.ok(result.warnings.includes("sent_at_missing_used_trigger_time"));
});

test("invalid plan produces an explicit invalid result", () => {
  const alert = emailAlert("LONG", { executionPlan: { entryReference: 100, stopLoss: null, takeProfit: 104 } });
  const result = replay({ alert, candles: [] });
  assert.equal(result.status, "invalid");
  assert.ok(result.warnings.includes("invalid_stop_loss"));
});

test("normalizes unordered candles and keeps the last duplicate", () => {
  const normalized = normalizeCandles([
    { openTime: 2, close: 2 },
    { openTime: 1, close: 1 },
    { openTime: 2, close: 3 },
    { openTime: "invalid", close: 4 }
  ]);
  assert.deepEqual(normalized.map((candle) => [candle.openTime, candle.close]), [[1, 1], [2, 3]]);
});

test("funding applies with direction-aware signs and reports coverage", () => {
  const eventTime = sentAt + HOUR + HOUR / 2;
  const long = replay({
    candles: [{ openTime: sentAt + HOUR, high: 105, low: 99, close: 104 }],
    fundingEvents: [{ fundingTime: eventTime, fundingRate: 0.001 }]
  });
  const short = replay({
    direction: "SHORT",
    candles: [{ openTime: sentAt + HOUR, high: 101, low: 95, close: 96 }],
    fundingEvents: [{ fundingTime: eventTime, fundingRate: 0.001 }]
  });
  assert.equal(long.fundingReturn, -0.001);
  assert.equal(short.fundingReturn, 0.001);
  assert.equal(long.fundingStatus, "complete");
});

test("trigger-time fallback starts funding after the triggering candle closes", () => {
  const alert = emailAlert("LONG");
  delete alert.sent_at;
  const effectiveEntry = sentAt;
  const result = replay({
    alert,
    candles: [{ openTime: effectiveEntry, high: 105, low: 99, close: 104 }],
    cutoffTime: effectiveEntry + HOUR,
    fundingEvents: [
      { fundingTime: effectiveEntry, fundingRate: 0.001 },
      { fundingTime: effectiveEntry + HOUR / 2, fundingRate: 0.002 }
    ]
  });
  assert.equal(result.fundingReturn, -0.002);
});

test("missing funding is explicit instead of silently complete zero", () => {
  const result = replay({
    candles: [{ openTime: sentAt + HOUR, high: 105, low: 99, close: 104 }],
    fundingEvents: null
  });
  assert.equal(result.fundingStatus, "funding_incomplete");
  assert.equal(result.fundingReturn, 0);
});

test("alert review exposes canonical net return cost and funding status", () => {
  const reviewed = reviewAlertWithCandles(
    emailAlert("LONG"),
    [{ openTime: sentAt + HOUR, high: 105, low: 99, close: 104 }],
    sentAt + 2 * HOUR
  );
  assert.equal(reviewed.status, "reviewed");
  assert.equal(reviewed.outcome, "止盈");
  assert.equal(reviewed.exitTime, sentAt + 2 * HOUR);
  assert.equal(reviewed.tradingCost, CONFIG.futuresTradingCost);
  assert.ok(Math.abs(reviewed.netReturn - (0.045 - CONFIG.futuresTradingCost)) < 1e-12);
  assert.equal(reviewed.fundingStatus, "funding_incomplete");
});

test("alert review ignores a pre-send target and never expires an untouched trade", () => {
  const alert = emailAlert("LONG");
  alert.payload.validUntil = sentAt + HOUR;
  const reviewed = reviewAlertWithCandles(
    alert,
    [
      { openTime: sentAt - HOUR, high: 110, low: 90, close: 105 },
      { openTime: sentAt + HOUR, high: 102, low: 98, close: 101 }
    ],
    sentAt + 2 * HOUR
  );
  assert.equal(reviewed.status, "pending");
  assert.equal(Number.isFinite(Number(reviewed.exitPrice)), false);
});
