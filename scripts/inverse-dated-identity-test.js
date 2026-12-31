import assert from "node:assert/strict";
import { inverseEntry, requiredPurchase, inverseSettlement, inverseMark } from "../lib/backtest/inverse-dated-identity.js";
const near = (a,b) => assert(Math.abs(a-b) < 1e-9, `${a} != ${b}`);
const entry = inverseEntry([{ quantity:1,price:100 },{ quantity:1,price:200 }],100);
near(entry.faceUsd,200); near(entry.inverseCoin,1.5); near(entry.effectivePrice,400/3);
near(entry.arithmeticPrice,150);
for (const index of [25,50,100,300,1000]) {
  const r=inverseSettlement({entry,collateralCoin:1.5,index,spotExitUsd:index});
  near(r.terminalUsd,200);
  near(r.shortPnlCoin,100*(1/index-1/100)+100*(1/index-1/200));
}
const wrong=inverseSettlement({entry,collateralCoin:200/150,index:300,spotExitUsd:300});
near(wrong.terminalUsd,150); // arithmetic VWAP produces an under-hedged coin inventory
const mismatch=inverseSettlement({entry,collateralCoin:1.5,index:300,spotExitUsd:298.5});
near(mismatch.terminalUsd,199);
const afterOpening=1.5*(1-0.0005);
const feeDrift=inverseSettlement({entry,collateralCoin:afterOpening,index:300,spotExitUsd:300});
near(feeDrift.terminalUsd,199.775);
const purchase=requiredPurchase({entry,spotStep:0.001,spotBuyFeeRate:0.001,openingFeeRate:0.0005});
assert(purchase.residualCoin>=0);
assert(purchase.residualCoin<0.001*(1-0.001)+1e-12);
near(purchase.collateralCoin,purchase.purchasedCoin*(1-0.001)-0.0005*1.5);
const paid=inverseSettlement({entry,collateralCoin:1.5,index:300,spotExitUsd:300,settlementFeeRate:0.0005,spotSellFeeRate:0.001});
near(paid.terminalUsd,200*(1-0.0005)*(1-0.001));
const doubled=inverseSettlement({entry,collateralCoin:1.5,index:300,spotExitUsd:300,settlementFeeRate:0.001,spotSellFeeRate:0.002});
assert(doubled.terminalUsd<paid.terminalUsd);
const flat=inverseEntry([{quantity:2,price:100}],100);
const start=inverseMark({entry:flat,collateralCoin:2,mark:100,spotUsd:100});
const wide=inverseMark({entry:flat,collateralCoin:2,mark:120,spotUsd:100});
near(start.equityUsd,200); near(wide.equityUsd,200/1.2);
assert((start.equityUsd-wide.equityUsd)/start.equityUsd>0.05);
assert(wide.hypotheticalMarginPassed); // margin pass is NOT a drawdown pass
assert.equal(wide.actualMarginVerified,false);
assert.equal(inverseMark({entry:flat,collateralCoin:0.1,mark:300,spotUsd:300}).hypotheticalMarginPassed,false);
assert.throws(()=>inverseEntry([{quantity:0.5,price:100}],100),/integer/);
assert.throws(()=>inverseEntry([],100),/missing/);
assert.throws(()=>inverseEntry([{quantity:1,price:0}],100),/invalid/);
assert.throws(()=>inverseSettlement({entry,collateralCoin:1,index:0,spotExitUsd:100}),/invalid/);
assert.throws(()=>requiredPurchase({entry,spotStep:0.001,spotBuyFeeRate:1,openingFeeRate:0}),/invalid_fee/);
console.log("Inverse dated identities: harmonic fills, matched inventory, coin fees, residual, mismatch and mark-risk counterexamples passed");
