import { createHash } from 'node:crypto';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const DAY = 86_400_000;
export const SYMBOLS = ['BTCUSDT', 'ETHUSDT'];
const MODELS = ['takerFlow', 'priceMomentum', 'buyAndHold'];
const PERIODS = {
  historical2023: ['2023-01-03', '2024-01-02'],
  historical2024: ['2024-01-02', '2024-12-31'],
  historical2025: ['2024-12-31', '2025-12-30'],
  historical2026: ['2025-12-30', '2026-10-20'],
  recent: ['2026-10-20', '2026-11-06']
};
const FORWARD = { forward: ['2026-11-10', '2027-02-02'] };
const HISTORICAL_REPORT = 'artifacts/spot-flow-results-2026-11-06.json';

const date = (time) => new Date(time).toISOString().slice(0, 10);
const utc = (day) => Date.parse(`${day}T00:00:00Z`);
const number = (value) => typeof value === 'number' || (typeof value === 'string' && /^\d+(?:\.\d+)?$/.test(value))
  ? Number(value) : NaN;

export function parseSpotRows(chunks, symbol) {
  const bars = new Map();
  for (const rows of chunks) {
    if (!Array.isArray(rows) || !rows.length) throw Error(`${symbol}: expected a nonempty Binance spot kline array`);
    for (const row of rows) {
      if (!Array.isArray(row) || row.length !== 12) throw Error(`${symbol}: invalid kline shape`);
      const [time, open, high, low, close, , closeTime, quote, , , buyQuote] = row.map(number);
      if (!Number.isSafeInteger(time) || time <= 0 || time % DAY !== 0 || closeTime !== time + DAY - 1
        || ![open, high, low, close, quote, buyQuote].every(Number.isFinite)
        || low <= 0 || low > Math.min(open, close) || high < Math.max(open, close)
        || quote <= 0 || buyQuote < 0 || buyQuote > quote) throw Error(`${symbol}: invalid daily kline at ${row[0]}`);
      if (bars.has(time)) throw Error(`${symbol}: duplicate day ${date(time)}`);
      bars.set(time, { time, open, close, quote, buyQuote });
    }
  }
  return bars;
}

export function periodPlan(bars, symbol, start, end) {
  const from = utc(start), to = utc(end);
  if (!Number.isFinite(from) || !Number.isFinite(to) || from >= to || new Date(from).getUTCDay() !== 2) {
    throw Error(`Expected a Tuesday start and a later end: ${start}, ${end}`);
  }
  for (let day = from - 9 * DAY; day < to; day += DAY) {
    if (!bars.has(day)) throw Error(`${symbol}: missing ${date(day)} for ${start} to ${end}`);
  }
  const days = [];
  for (let day = from; day < to; day += DAY) {
    const bar = bars.get(day);
    if ((day - from) % (7 * DAY) !== 0) { days.push(bar); continue; }
    // Tuesday open fill: the decision at Monday 00:00 sees only Sunday and earlier.
    let netFlow = 0;
    for (let lag = 8; lag >= 2; lag--) {
      const { quote, buyQuote } = bars.get(day - lag * DAY);
      netFlow += 2 * buyQuote - quote;
    }
    days.push({ ...bar, decisionTime: day - DAY,
      target: { takerFlow: netFlow > 0, priceMomentum: bars.get(day - 2 * DAY).close > bars.get(day - 9 * DAY).close,
        buyAndHold: true } });
  }
  return days;
}

function maxDrawdown(equity) {
  let peak = 1, drawdown = 0;
  for (const value of equity) {
    peak = Math.max(peak, value);
    drawdown = Math.max(drawdown, 1 - value / peak);
  }
  return drawdown;
}

export function simulateSleeve(days, model, rate) {
  let cash = 1, units = 0, startCash = 0, fees = 0, turnover = 0, exposedDays = 0;
  const equity = [], fills = [], closedTradeReturns = [];
  function fill(time, price, buy) {
    const notional = buy ? cash / (1 + rate) : units * price;
    const cost = notional * rate;
    if (buy) { startCash = cash; units = notional / price; cash = 0; }
    else { cash = notional - cost; units = 0; closedTradeReturns.push(cash - startCash); }
    fees += cost;
    turnover += notional;
    fills.push({ time, price, buy, notional, cost });
  }
  for (const [i, day] of days.entries()) {
    if (day.target && day.target[model] !== (units > 0)) fill(day.time, day.open, day.target[model]);
    if (units > 0) {
      exposedDays++;
      if (i === days.length - 1) fill(day.time + DAY - 1, day.close, false);
    }
    equity.push(cash + units * day.close);
  }
  return { netReturn: equity.at(-1) - 1, maxDailyCloseDrawdown: maxDrawdown(equity),
    trades: closedTradeReturns.length, fills: fills.length, exposure: exposedDays / days.length,
    fees, turnover, equity, fillLedger: fills, closedTradeReturns };
}

export function evaluatePeriod(bars, start, end) {
  const plans = SYMBOLS.map((symbol) => periodPlan(bars[symbol], symbol, start, end));
  return { start, endExclusive: end, days: plans[0].length, models: Object.fromEntries(MODELS.map((model) => [model,
    Object.fromEntries([['base', 0.0015], ['stress', 0.003]].map(([scenario, rate]) => {
      const sleeves = plans.map((plan) => simulateSleeve(plan, model, rate));
      const mean = (key) => (sleeves[0][key] + sleeves[1][key]) / 2;
      const equity = sleeves[0].equity.map((value, i) => (value + sleeves[1].equity[i]) / 2);
      const largestThreePositiveTradeContributions = sleeves.flatMap((s) => s.closedTradeReturns)
        .filter((value) => value > 0).sort((a, b) => b - a).slice(0, 3).map((value) => value / 2);
      const netReturn = equity.at(-1) - 1;
      const bySymbol = Object.fromEntries(SYMBOLS.map((symbol, i) => {
        const { equity, fillLedger, closedTradeReturns, ...metrics } = sleeves[i];
        return [symbol, metrics];
      }));
      return [scenario, { netReturn, maxDailyCloseDrawdown: maxDrawdown(equity),
        trades: sleeves[0].trades + sleeves[1].trades, fills: sleeves[0].fills + sleeves[1].fills,
        exposure: mean('exposure'), fees: mean('fees'), turnover: mean('turnover'),
        withoutBestThree: netReturn - largestThreePositiveTradeContributions.reduce((sum, value) => sum + value, 0),
        largestThreePositiveTradeContributions, bySymbol }];
    }))])) };
}

export function historicalGate(periods) {
  const history = Object.keys(PERIODS).filter((key) => key !== 'recent').map((key) => periods[key].models);
  const counts = { historicalPeriods: history.length, positiveBase: 0, positiveStress: 0,
    beatsPriceMomentumStress: 0, beatsBuyAndHoldStress: 0, withinBaseDrawdownLimit: 0, closedTrades: 0 };
  for (const { takerFlow: { base, stress }, priceMomentum, buyAndHold } of history) {
    if (base.netReturn > 0) counts.positiveBase++;
    if (stress.netReturn > 0) counts.positiveStress++;
    if (stress.netReturn > priceMomentum.stress.netReturn) counts.beatsPriceMomentumStress++;
    if (stress.netReturn > buyAndHold.stress.netReturn) counts.beatsBuyAndHoldStress++;
    if (base.maxDailyCloseDrawdown <= 0.25) counts.withinBaseDrawdownLimit++;
    counts.closedTrades += base.trades;
  }
  const checks = {
    positiveInEveryPeriod: counts.positiveBase === 4 && counts.positiveStress === 4,
    beatsBenchmarksUnderStress: counts.beatsPriceMomentumStress >= 3 && counts.beatsBuyAndHoldStress >= 2,
    drawdownsWithinLimit: counts.withinBaseDrawdownLimit === 4,
    enoughClosedTrades: counts.closedTrades >= 30
  };
  return { checks, counts, passed: Object.values(checks).every(Boolean) };
}

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

async function main() {
  let directory = '.backtest-cache/spot-flow-2026-11-06', forward = false;
  for (let i = 2; i < process.argv.length; i++) {
    const arg = process.argv[i];
    if (arg === '--input' && process.argv[i + 1] && !process.argv[i + 1].startsWith('--')) directory = process.argv[++i];
    else if (arg === '--forward') forward = true;
    else throw Error(`Unknown or incomplete argument: ${arg}`);
  }
  const selectedPeriods = forward ? FORWARD : PERIODS;
  if (Object.values(selectedPeriods).some(([, end]) => Date.now() < utc(end))) {
    throw Error('The final UTC evaluation day has not closed yet');
  }
  if (forward) {
    const historical = JSON.parse(await readFile(HISTORICAL_REPORT, 'utf8'));
    if (historical.historicalGate?.passed !== true) throw Error('Historical gate did not qualify the strategy for forward evaluation');
  }
  const manifest = [];
  async function tracked(path, name = path) {
    const bytes = await readFile(path);
    manifest.push({ path: name, bytes: bytes.length, sha256: sha256(bytes) });
    return bytes;
  }
  for (const path of ['docs/spot-flow-protocol-2026-11-06.md', 'scripts/research-spot-flow.mjs']) await tracked(path);
  const names = (await readdir(directory)).sort();
  const bars = {};
  for (const symbol of SYMBOLS) {
    const files = names.filter((name) => name.startsWith(`${symbol}-`) && name.endsWith('.json'));
    if (!files.length) throw Error(`${symbol}: missing kline files in ${directory}`);
    const chunks = [];
    for (const name of files) chunks.push(JSON.parse(await tracked(join(directory, name), `input/${name}`)));
    bars[symbol] = parseSpotRows(chunks, symbol);
  }
  const periods = Object.fromEntries(Object.entries(selectedPeriods)
    .map(([key, [start, end]]) => [key, evaluatePeriod(bars, start, end)]));
  const gate = forward ? null : historicalGate(periods);
  const sourceCoverage = Object.fromEntries(SYMBOLS.map((symbol) => {
    const times = [...bars[symbol].keys()].sort((a, b) => a - b);
    return [symbol, { rawRows: times.length, firstDay: date(times[0]), lastDay: date(times.at(-1)) }];
  }));
  const output = forward ? 'artifacts/spot-flow-forward-results-2027-02-02.json' : HISTORICAL_REPORT;
  const report = {
    generatedAt: new Date().toISOString(),
    classification: forward ? 'FORWARD_PAPER_ONLY' : gate.passed ? 'QUALIFIED_FOR_FORWARD_PAPER' : 'ARCHIVED_HISTORICAL_GATE_FAILED',
    historicalGate: gate,
    forwardEligible: forward || gate.passed,
    dataSource: 'Binance Spot GET /api/v3/klines, UTC 1d; raw REST arrays',
    sourceCoverage,
    assumptions: { symbols: SYMBOLS, startingWeights: [0.5, 0.5], rebalancedBetweenSleeves: false,
      decision: 'Monday 00:00 UTC from fully closed bars through Sunday', fill: 'Tuesday open',
      finalExit: 'Final UTC day close for all positions still open', perSideBasisPoints: { base: 15, stress: 30 },
      exposure: 'Fraction of sleeve-days with a position; final close liquidation still counts that day',
      feesAndTurnover: 'Fraction of initial capital, with each switch and final liquidation charged',
      drawdown: 'UTC daily close equity; intraday lows and executable order book are not observed',
      cashYield: 0, leverage: false, deployed: false },
    manifest, codeAndInputSha256: sha256(JSON.stringify(manifest)), periods
  };
  await writeFile(output, JSON.stringify(report, null, 2) + '\n');
  console.log(output);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
