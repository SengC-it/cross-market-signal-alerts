import assert from "node:assert/strict";
import {observe} from "../lib/btc-live.js";
const state={},events=[],end=1800000000000;
function tick(t,delay,side,bid=100) {
  const now=t+delay;
  return observe(state,t,events,side,{time:now,askPrice:bid+1,bidPrice:bid,askQty:50,bidQty:50},now,new Map());
}
assert.equal(tick(end,130000,1),undefined);
assert.equal(tick(end+600000,60000,1).price,101);
assert.equal(state.live.missed,1);
events.push({type:"exit",time:end+600000,net:-20});
tick(end+900000,60000,0,103);
assert.equal(state.live.trades,1);
assert(state.live.net>30 && state.live.net<40);
assert.equal(state.live.gate.passed,false);
assert.equal(state.live.position,null);
console.log("live simulation passed");
