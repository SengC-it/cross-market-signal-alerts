import assert from "node:assert/strict";
import test from "node:test";

import { selectDailySignals } from "../lib/candidate-selection.js";

function row(symbol, direction, total, extras = {}) {
  return { candidateKey: `${symbol}:${direction}:${total}`, symbol, direction, score: { total }, ...extras };
}

const quotaConfig = { minScore: 65, maxDaily: 3, maxPerDirection: 2, maxPerSymbol: 1 };

test("same-symbol opposite directions are both rejected", () => {
  const result = selectDailySignals({
    candidates: [row("BTCUSDT", "LONG", 90), row("BTCUSDT", "SHORT", 89)],
    sentToday: [], openRisk: [], quotaConfig
  });
  assert.equal(result.selected.length, 0);
  assert.deepEqual(result.rejected.map((item) => item.reason), ["direction_conflict", "direction_conflict"]);
});

test("daily selection enforces symbol direction and total quotas across prior cron sends", () => {
  const result = selectDailySignals({
    candidates: [
      row("ETHUSDT", "LONG", 95),
      row("SOLUSDT", "LONG", 94),
      row("BNBUSDT", "LONG", 93),
      row("XRPUSDT", "SHORT", 92),
      row("ETHUSDT", "LONG", 91, { candidateKey: "ETH-duplicate" })
    ],
    sentToday: [row("BTCUSDT", "SHORT", 99)],
    openRisk: [],
    quotaConfig
  });
  assert.deepEqual(result.selected.map((item) => item.symbol), ["ETHUSDT", "SOLUSDT"]);
  assert.ok(result.rejected.some((item) => item.reason === "daily_quota_reached"));
  assert.ok(result.rejected.some((item) => item.reason === "symbol_daily_limit"));
});

test("correlated candidates keep only the highest-ranked member", () => {
  const result = selectDailySignals({
    candidates: [row("AUSDT", "LONG", 90, { correlationGroup: "meme" }), row("BUSDT", "LONG", 80, { correlationGroup: "meme" })],
    sentToday: [], openRisk: [], quotaConfig
  });
  assert.deepEqual(result.selected.map((item) => item.symbol), ["AUSDT"]);
  assert.equal(result.rejected[0].reason, "correlation_limit");
});

test("quality floor permits zero signals instead of filling quota", () => {
  const result = selectDailySignals({
    candidates: [row("AUSDT", "LONG", 64), row("BUSDT", "SHORT", 20)],
    sentToday: [], openRisk: [], quotaConfig
  });
  assert.equal(result.selected.length, 0);
  assert.ok(result.rejected.every((item) => item.reason === "below_quality_floor"));
});

test("cooldown blocks only the same symbol and strategy until the approved interval elapses", () => {
  const now = Date.UTC(2026, 0, 2);
  const recentSelections = [{ symbol: "AUSDT", strategyId: "reversal", triggerTime: now - 12 * 3_600_000 }];
  const blocked = selectDailySignals({
    candidates: [row("AUSDT", "SHORT", 90, { strategyId: "reversal", triggerTime: now })],
    sentToday: [], openRisk: [], recentSelections,
    quotaConfig: { ...quotaConfig, cooldownHours: 24 }
  });
  assert.equal(blocked.selected.length, 0);
  assert.equal(blocked.rejected[0].reason, "cooldown_active");

  const allowed = selectDailySignals({
    candidates: [
      row("AUSDT", "SHORT", 90, { strategyId: "pullback", triggerTime: now }),
      row("BUSDT", "SHORT", 89, { strategyId: "reversal", triggerTime: now })
    ],
    sentToday: [], openRisk: [], recentSelections,
    quotaConfig: { ...quotaConfig, cooldownHours: 24 }
  });
  assert.equal(allowed.selected.length, 2);
});
