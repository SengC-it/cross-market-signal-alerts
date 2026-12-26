import assert from "node:assert/strict";
import { capture, basis, forwardSample, partialHour } from "../lib/funding-forward.js";
import { tryReviewFundingCarryV2PaperRun as review, reviewFundingCarryV2PaperRun as calculate } from "../lib/funding-carry-v2-paper.js";

const H=3600000, t=Date.UTC(2026,11,18,3), iso=n=>new Date(n).toISOString();
const target={symbol:"TEST",direction:1,side:"LONG",targetWeight:0.1,referencePrice:200,stopLoss:90,
  nextFundingTime:t+5*H,expectedExitTime:iso(t+48*H),volatility:{atr:0.1}};
const run={created_at:iso(t-500),rebalance_time:iso(t-H),targets:[target],email_status:"sent",email_sent_at:iso(t)};
const book={T:t+1,bids:[[99,2]],asks:[[101,2]]};
const collect = snapshot=>capture(run,t,async()=>snapshot,()=>t+100);
for(const bad of [null,{...book,T:t},{...book,T:t+200},{...book,asks:[[98,2]]},{...book,asks:[[101,0]]}])
  assert.equal(await collect(bad),null);
const forward=await collect(book);
assert.equal(forward.entry,t+60000);
const bar=(openTime,low=101)=>({openTime,open:101,high:102,low,close:101});
const minutes=Array.from({length:59},(_,i)=>bar(t+(i+1)*60000,i===2?95:100));
assert.throws(()=>partialHour(minutes.slice(1),forward.entry,t+H));
const result=await review({run:{...run,email_result:{forward}},now:t+2*H, getCandles:async(s,unit,start)=>{
  if(unit==="1m") return start===forward.entry?minutes:[];
  return unit==="1h"?[bar(t+H)]:[];
},getFunding:async()=>[],persistReview:async()=>{}});
assert.equal(result.basis,basis);
assert.equal(result.entryTime,iso(forward.entry));
assert.equal(result.positions[0].entryPrice,102);
assert.equal(result.positions[0].exitReason,"atr_stop");
assert.equal(result.positions[0].tradingCost,0.0012);
assert.equal(target.referencePrice,200);
assert.ok(forwardSample(result));
assert.ok(!forwardSample({...result,basis:undefined}));
assert.ok(!forwardSample({...result,anchor:forward.entry}));
assert.ok(!forwardSample(result,t));
const event=t+5*H, boundary=event+8*H;
const rates=Array.from({length:100},(_,i)=>({fundingTime:event-(99-i)*8*H,fundingRate:i===99?-0.01:0.0001+i*1e-7}));
const check=rows=>calculate({run:{rebalance_time:iso(event),targets:[{...target,referencePrice:101, fundingRate:-0.01,trendRules:[]}]},
  now:boundary+H,hourlyCandlesBySymbol:new Map([["TEST",Array.from({length:9},(_,i)=>bar(event+i*H))]]),
  fourHourlyBySymbol:new Map([["TEST",Array.from({length:100},(_,i)=>bar(event+(i-98)*4*H))]]),
  fundingBySymbol:new Map([["TEST",rows]])}).positions[0];
assert.equal(check(rates).reason,"funding gap");
const delayed=check([...rates,{fundingTime:boundary+2,fundingRate:0.1}]);
assert.equal(delayed.markTime,iso(boundary));
assert.equal(Math.abs(delayed.fundingReturn),0);


const { buildUnifiedPerformance } = await import("../lib/unified-performance.js");
const row = { ...run, model_id:"funding_carry_perp_reversion_ema100_v2", review:result };
const old = { ...row, review:{...result, basis:undefined, returnPct:0.5} };
const summary = buildUnifiedPerformance([old,row],[]).all.filter(r=>r.name.startsWith("Funding Carry V2"));
assert.equal(summary[0].n,1);
assert.equal(summary[0].net,result.returnPct);
assert.equal(summary[1].net,0.5);
assert.equal(summary[1].policy,"观察");
