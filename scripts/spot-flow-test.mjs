import assert from 'node:assert/strict';
import { DAY, evaluatePeriod, historicalGate, parseSpotRows, periodPlan, simulateSleeve } from './research-spot-flow.mjs';

const utc = (day) => Date.parse(`${day}T00:00:00Z`);
const start = '2023-01-03', end = '2023-01-11';
function kline(time, { open = 100, close = 100, quote = 100, buyQuote = 40 } = {}) {
  return [time, String(open), String(Math.max(open, close)), String(Math.min(open, close)), String(close),
    '1', time + DAY - 1, String(quote), 1, '1', String(buyQuote), '0'];
}
const rows = Array.from({ length: 17 }, (_, i) => {
  const time = utc(start) + (i - 9) * DAY;
  if (i === 7) return kline(time, { close: 90, buyQuote: 60 }); // first Sunday
  if (i === 8) return kline(time, { close: 300, quote: 10000, buyQuote: 0 }); // following Monday: excluded from first signal
  if (i === 9) return kline(time, { close: 110 }); // first Tuesday fill
  if (i === 14) return kline(time, { close: 120 }); // second Sunday
  if (i === 15) return kline(time, { close: 50, quote: 10000, buyQuote: 10000 }); // excluded from second signal
  if (i === 16) return kline(time, { open: 120, close: 80 }); // second Tuesday and final evaluated day
  return kline(time, { buyQuote: i >= 1 && i <= 7 ? 60 : 40 });
});
const btc = parseSpotRows([rows.slice(0, 8), rows.slice(8)], 'BTCUSDT');
const days = periodPlan(btc, 'BTCUSDT', start, end);
assert.equal(days.length, 8);
assert.equal(days[0].decisionTime, utc(start) - DAY);
assert.equal(days[0].target.takerFlow, true);
assert.equal(days[0].target.priceMomentum, false);
assert.equal(days[1].target, undefined);
assert.equal(days.at(-1).target.takerFlow, false);
assert.equal(days.at(-1).target.priceMomentum, true);

const rate = 0.0015;
const closeTo = (value, expected) => assert.ok(Math.abs(value - expected) < 1e-12, `${value} != ${expected}`);
const flow = simulateSleeve(days, 'takerFlow', rate);
assert.deepEqual(flow.fillLedger.map(({ time, price, buy }) => [time, price, buy]),
  [[utc(start), 100, true], [utc(end) - DAY, 120, false]]);
const entryNotional = 1 / (1 + rate), exitNotional = entryNotional * 1.2;
closeTo(flow.netReturn, exitNotional * (1 - rate) - 1);
closeTo(flow.fees, rate * (entryNotional + exitNotional));
closeTo(flow.turnover, entryNotional + exitNotional);
assert.equal(flow.exposure, 7 / 8);
assert.equal(flow.trades, 1);
assert.ok(flow.maxDailyCloseDrawdown > 0, 'an intratrade equity decline must count');

const holding = simulateSleeve(days, 'buyAndHold', rate);
assert.equal(holding.fills, 2, 'continuing to hold on Tuesday must not trade');
assert.equal(holding.fillLedger.at(-1).time, utc(end) - 1);
assert.equal(holding.fillLedger.at(-1).price, 80);
closeTo(holding.netReturn, 0.8 * (1 - rate) / (1 + rate) - 1);
const momentum = simulateSleeve(days, 'priceMomentum', rate);
assert.deepEqual(momentum.fillLedger.map(({ time }) => time), [utc(end) - DAY, utc(end) - 1]);

const eth = parseSpotRows([rows.map((row) => row.map((field, i) => i === 10 ? '0' : field))], 'ETHUSDT');
const combined = evaluatePeriod({ BTCUSDT: btc, ETHUSDT: eth }, start, end).models.takerFlow;
assert.equal(combined.base.bySymbol.ETHUSDT.trades, 0);
closeTo(combined.base.netReturn, flow.netReturn / 2);
closeTo(combined.base.withoutBestThree, 0);
assert.ok(combined.stress.netReturn < combined.base.netReturn);

assert.throws(() => parseSpotRows([rows, [rows[0]]], 'BTCUSDT'), /duplicate day/);
assert.throws(() => parseSpotRows([[{ openTime: rows[0][0] }]], 'BTCUSDT'), /invalid kline shape/);
assert.throws(() => parseSpotRows([[rows[0].map((field, i) => i === 10 ? '101' : field)]], 'BTCUSDT'), /invalid daily kline/);
assert.throws(() => parseSpotRows([[rows[0].map((field, i) => i === 6 ? field + 1 : field)]], 'BTCUSDT'), /invalid daily kline/);
assert.throws(() => periodPlan(parseSpotRows([rows.slice(1)], 'BTCUSDT'), 'BTCUSDT', start, end), /missing 2022-12-25/);
assert.throws(() => periodPlan(parseSpotRows([rows.slice(0, -1)], 'BTCUSDT'), 'BTCUSDT', start, end), /missing 2023-01-10/);
assert.throws(() => periodPlan(btc, 'BTCUSDT', '2023-01-04', end), /Tuesday/);

const history = { recent: {} };
for (let year = 2023; year <= 2026; year++) {
  history[`historical${year}`] = { models: {
    takerFlow: { base: { netReturn: 0.1, trades: year < 2025 ? 8 : 7, maxDailyCloseDrawdown: 0.25 },
      stress: { netReturn: 0.08 } },
    priceMomentum: { stress: { netReturn: year < 2026 ? 0.05 : 0.08 } },
    buyAndHold: { stress: { netReturn: year < 2025 ? 0.05 : 0.08 } }
  } };
}
assert.equal(historicalGate(history).passed, true, 'boundary values qualify and the recent diagnostic does not affect the gate');
history.historical2026.models.takerFlow.stress.netReturn = 0;
history.historical2026.models.takerFlow.base.maxDailyCloseDrawdown = 0.26;
const gate = historicalGate(history);
assert.deepEqual(gate.checks, { positiveInEveryPeriod: false, beatsBenchmarksUnderStress: true,
  drawdownsWithinLimit: false, enoughClosedTrades: true });
assert.equal(gate.passed, false);
console.log('Spot flow: decision timing, cost accounting, allocation, coverage, period boundaries and historical gate passed');
