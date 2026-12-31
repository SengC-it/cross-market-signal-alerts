import assert from "node:assert/strict";
import { HOUR, EVENT_RULES, eventSignals, simulateEvent, eventPortfolio } from "../lib/backtest/intraday-events.js";
const rows = Array.from({ length: 120 }, (_, i) => ({ openTime: i * HOUR,
  open: 100, close: 100 + Math.sin(i) * 0.1, high: 100.3, low: 99.7, quoteVolume: 3_000_000 }));
rows[90] = { ...rows[90], open: 100, close: 103, high: 103.1, low: 99.9, quoteVolume: 10_000_000 };
assert(eventSignals(rows, 90).some((s) => s.strategyId === EVENT_RULES[0] && s.direction === "LONG"));
const frozen = eventSignals(rows, 90);
rows[110].close = 1000;
assert.deepEqual(eventSignals(rows, 90), frozen, "future prices cannot change historical signals");
rows[91] = { ...rows[91], open: 103, close: 101, high: 103.1, low: 100.9 };
assert(eventSignals(rows, 91).some((s) => s.strategyId === EVENT_RULES[1] && s.direction === "SHORT"));
assert.equal(eventSignals(rows, 20).length, 0);
assert.equal(eventSignals(rows.map((r) => ({ ...r, quoteVolume: 0 })), 90).length, 0);
const ranging = Array.from({ length: 120 }, (_, i) => ({ openTime: i * HOUR, open: 100,
  close: 100 + (i % 2 ? 0.1 : -0.1), high: 100.2, low: 99.8, quoteVolume: 3_000_000 }));
ranging[89] = { ...ranging[89], open: 100, close: 99.6, low: 99.5 };
ranging[90] = { ...ranging[90], open: 99.6, close: 100, low: 99.5 };
assert(eventSignals(ranging, 90).some((s) => s.strategyId === EVENT_RULES[2] && s.direction === "LONG"));
const bars = Array.from({ length: 30 }, (_, i) => ({ openTime: i * HOUR, open: 100, close: 100,
  high: 100.5, low: 99.5, quoteVolume: 1_000_000 }));
const signal = { strategyId: EVENT_RULES[0], direction: "LONG", stopPct: 0.01, score: 1 };
const funding = Array.from({ length: 8 }, (_, i) => ({ fundingTime: (i - 1) * 8 * HOUR, fundingRate: 0.001, markPrice: 110 }));
const t = simulateEvent(bars, 0, signal, funding, "TEST");
assert.equal(t.entryTime, HOUR);
assert.equal(t.exitTime, 13 * HOUR);
assert(Math.abs(t.fundingReturn + 0.0011) < 1e-12, "fixed quantity funding uses settlement mark");
assert.equal(simulateEvent(bars, 0, { ...signal, direction: "SHORT" }, funding, "TEST").fundingReturn, 0, "favorable receipts discarded");
assert.equal(simulateEvent(bars, 0, signal, [], "TEST"), null);
const gap = structuredClone(bars); gap[3].openTime += HOUR;
assert.equal(simulateEvent(gap, 0, signal, funding, "TEST"), null);
bars[1].high = 104; bars[1].low = 97;
const collision = simulateEvent(bars, 0, signal, funding, "TEST");
assert.equal(collision.exitReason, "stop"); assert.equal(collision.exitPrice, 99);
bars[1].open = 98;
const gapStop = simulateEvent(bars, 0, signal, funding, "TEST");
// Stops are based on actual next-open entry, not the earlier signal close.
assert.equal(gapStop.entryPrice, 98); assert.equal(gapStop.exitPrice, 97.02);
const portfolio = eventPortfolio([t], 0, 30 * HOUR);
assert(Math.abs(portfolio.netReturn - (t.netBeforeCost - 0.0024) * 0.25) < 1e-12);
assert(portfolio.maxHourlyDrawdown >= -portfolio.netReturn);
assert.equal(eventPortfolio([t, t], 0, 30 * HOUR).trades, 1);
assert.equal(eventPortfolio(Array.from({ length: 4 }, (_, i) => ({ ...t, symbol: `S${i}` })), 0, 30 * HOUR).trades, 2);
assert(eventPortfolio([t], 0, 30 * HOUR, 2).netReturn < portfolio.netReturn);
const floating = { ...t, netBeforeCost: 0, fundingReturn: 0,
  changes: [{ time: 2 * HOUR, delta: -0.008 }, { time: 3 * HOUR, delta: 0.008 }] };
assert(eventPortfolio([floating], 0, 30 * HOUR).maxHourlyDrawdown > 0.002,
  "drawdown must include open loss even when trade closes flat");
console.log("Intraday events: no lookahead, volume filters, execution, funding, costs, floating equity and position limits passed");
