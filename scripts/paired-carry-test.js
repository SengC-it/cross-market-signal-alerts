import assert from "node:assert/strict";
import { DAY, CARRY_RULES, carrySignal, coveredFunding, simulateCarry, carryPortfolio } from "../lib/backtest/paired-carry.js";

const rule = CARRY_RULES[0];
const rates = Array.from({ length: 21 }, () => ({ fundingRate: 0.00011 }));
assert(carrySignal(rule, 0.001, rates) > 0);
assert.equal(carrySignal(rule, -0.001, rates), null);
assert.equal(carrySignal(rule, 0.001, rates.map(() => ({ fundingRate: -0.001 }))), null);
assert(carrySignal(CARRY_RULES[1], 0.006, rates) > 0);
assert.equal(carrySignal(CARRY_RULES[1], 0.004, rates), null);
const spot = new Map();
const futures = new Map();
for (let i = 0; i <= 14; i++) {
  spot.set(i * DAY, { open: 100 + i, close: 101 + i });
  futures.set(i * DAY, { open: 100 + i, close: 101 + i, high: 102 + i });
}
const funding = Array.from({ length: 48 }, (_, i) => ({ fundingTime: (i - 1) * DAY / 3, fundingRate: 0.0001, markPrice: 100 }));
assert(coveredFunding(funding, 0, 14 * DAY));
const trade = simulateCarry({ symbol: "TEST", rule, entryTime: 0, spot, futures, funding, score: 1 });
assert(trade);
assert(Math.abs(trade.gross - trade.fundingPnl) < 1e-12, "equal spot/perp price changes cancel at fixed quantity");
assert(Math.abs(trade.fundingPnl - 41 * 0.001 * 100 * 0.0001) < 1e-12, "no entry/exit timestamp funding windfall");
assert(Math.abs(trade.cost - 0.0004) < 1e-12);
assert.equal(trade.marginPressure, false);
assert.equal(simulateCarry({ symbol: "TEST", rule, entryTime: 0, spot, futures,
  funding: funding.map((f) => ({ ...f, markPrice: null })), score: 1 }), null);
assert.equal(coveredFunding(funding.filter((f) => f.fundingTime < DAY || f.fundingTime > 3 * DAY), 0, 14 * DAY), false);
const portfolio = carryPortfolio([trade], 0, 16 * DAY);
assert(Math.abs(portfolio.netReturn - trade.gross + trade.cost) < 1e-12);
assert(Math.abs(carryPortfolio([trade], 0, 16 * DAY, 2).netReturn - portfolio.netReturn + trade.cost) < 1e-12);
assert.equal(carryPortfolio(Array.from({ length: 8 }, (_, i) => ({ ...trade, symbol: `S${i}` })), 0, 16 * DAY).trades, 5);
assert.equal(carryPortfolio([trade, trade], 0, 16 * DAY).trades, 1);
futures.get(DAY).high = 190;
assert.equal(simulateCarry({ symbol: "TEST", rule, entryTime: 0, spot, futures, funding, score: 1 }).marginPressure, true);
console.log("Paired carry tests passed: hedge arithmetic, costs, funding boundaries, coverage, capital limits, margin stress");
