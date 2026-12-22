import assert from "node:assert/strict";
import {btcReport} from "../lib/btc-report.js";
const empty=btcReport([], {trades:0, net:0});
assert.equal(empty.row.net,null);
assert.deepEqual(empty.recent,[]);
const rows=[{events:[{type:"entry",time:1},{type:"exit",time:2,net:30}]},
  {events:[{type:"entry",time:3},{type:"exit",time:3,net:-20},{type:"entry",time:4}]}];
const result=btcReport(rows,{trades:2,net:10,position:{side:1}});
assert.equal(result.row.pending,1);
assert.equal(result.row.total,3);
assert.equal(result.row.net,.005);
assert.equal(result.row.sent,0);
assert.equal(result.group.winRate,.5);
assert.equal(result.group.profitFactor,1.5);
assert.deepEqual(result.recent.map(t=>t.time),[4,3,1]);
assert.throws(()=>btcReport([],{trades:1,net:30}));
