import assert from "node:assert/strict";
// Isolated qualification fixture; no imports of production/network/storage/email code.
const HOUR=3600000;
const time=t=>Number.isSafeInteger(t)&&t>0;
function entryEligibility({generatedAt,createdAt,emailSentAt,settlement,candleOpen,observedAt}) {
  if(![generatedAt,createdAt,emailSentAt,settlement,candleOpen,observedAt].every(time)) return {status:"ineligible",reason:"missing_or_invalid_time"};
  const anchor=Math.max(generatedAt,createdAt,emailSentAt);
  const firstOpen=(Math.floor(anchor/HOUR)+1)*HOUR;
  if(candleOpen!==firstOpen) return {status:"ineligible",reason:"not_first_post_anchor_hour"};
  if(observedAt<candleOpen+HOUR) return {status:"pending",reason:"candle_not_closed"};
  if(settlement<=candleOpen) return {status:"ineligible",reason:"settlement_not_after_entry"};
  return {status:"modeled_entry_only",entryTime:firstOpen,fundingAfter:firstOpen};
}
function key({venue,model,symbol,settlement}) {
  if(![venue,model,symbol].every(s=>typeof s==="string"&&s.length>0)||!time(settlement)) throw Error("invalid_window_identity");
  return JSON.stringify([venue,model,symbol,settlement]);
}
function ledger(serialized="[]") {
  const journal=JSON.parse(serialized);
  const windows=new Map();
  for(const event of journal) windows.set(event.key,event);
  const append=e=>{journal.push(Object.freeze(e));windows.set(e.key,e);};
  return {
    reserve(input,owner) {
      if(typeof owner!=="string"||!owner) throw Error("invalid_owner");
      const k=key(input);
      if(windows.has(k))return false;
      append({key:k,owner,state:"reserved",settlement:input.settlement});
      return true;
    },
    claim(input,owner,now) {
      if(!time(now))throw Error("invalid_now");
      const k=key(input), row=windows.get(k);
      if(!row||row.owner!==owner||!["reserved","rejected_before_acceptance"].includes(row.state))return null;
      if(now>=row.settlement){append({...row,state:"expired"});return null;}
      append({...row,state:"sending"});
      return k; // same provider key on an explicitly rejected retry
    },
    result(input,owner,result) {
      const row=windows.get(key(input));
      if(!row||row.owner!==owner||row.state!=="sending")throw Error("invalid_delivery_transition");
      if(!["accepted","unknown_acceptance","rejected_before_acceptance"].includes(result))throw Error("invalid_result");
      append({...row,state:result});
    },
    snapshot:()=>JSON.stringify(journal)
  };
}
const checks=[];
function check(name,fn){fn();checks.push(name);}
const base=Date.UTC(2026,11,15);
const input={generatedAt:base+10,createdAt:base+20,emailSentAt:base+30,settlement:base+8*HOUR,candleOpen:base+HOUR,observedAt:base+2*HOUR};
check("missing and invalid anchors rejected",()=>{for(const value of [null,undefined,NaN,Infinity,0,-1])assert.equal(entryEligibility({...input,emailSentAt:value}).status,"ineligible");});
check("max anchor and strict next-hour boundary",()=>{assert.equal(entryEligibility(input).entryTime,base+HOUR);assert.equal(entryEligibility({...input,emailSentAt:base+HOUR,candleOpen:base+2*HOUR,observedAt:base+3*HOUR}).entryTime,base+2*HOUR);});
check("no prior entry or unclosed candle",()=>{assert.equal(entryEligibility({...input,candleOpen:base}).status,"ineligible");assert.equal(entryEligibility({...input,observedAt:base+2*HOUR-1}).status,"pending");});
check("expired funding cannot accrue",()=>assert.equal(entryEligibility({...input,settlement:base+HOUR}).status,"ineligible"));
const w={venue:"BINANCE",model:"fixture",symbol:"FIXTUREUSDT",settlement:base+8*HOUR};
check("side-independent and invalid identity",()=>{assert.equal(key({...w,side:"LONG"}),key({...w,side:"SHORT"}));assert.throws(()=>key({...w,settlement:NaN}));});
check("same and distinct scan contenders reserve once",()=>{const l=ledger();assert.equal(l.reserve(w,"scan0"),true);assert.equal(l.reserve(w,"scan0"),false);assert.equal(l.reserve(w,"scan1"),false);assert.ok(l.claim(w,"scan0",base));assert.equal(l.claim(w,"scan0",base),null);});
check("crash after reservation retains ownership",()=>{const a=ledger();a.reserve(w,"scan0");const b=ledger(a.snapshot());assert.equal(b.reserve(w,"scan1"),false);assert.ok(b.claim(w,"scan0",base));});
check("known preacceptance rejection retries same key",()=>{const l=ledger();l.reserve(w,"scan0");const k=l.claim(w,"scan0",base);l.result(w,"scan0","rejected_before_acceptance");assert.equal(l.claim(w,"scan0",base+1),k);});
check("crash or unknown acceptance blocks blind resend",()=>{const l=ledger();l.reserve(w,"scan0");l.claim(w,"scan0",base);assert.equal(ledger(l.snapshot()).claim(w,"scan0",base),null);l.result(w,"scan0","unknown_acceptance");assert.equal(ledger(l.snapshot()).claim(w,"scan0",base),null);});
check("accepted delivery and expiry never release window",()=>{const l=ledger();l.reserve(w,"scan0");l.claim(w,"scan0",base);l.result(w,"scan0","accepted");assert.equal(l.reserve(w,"scan1"),false);assert.equal(l.claim(w,"scan0",base),null);const e=ledger();e.reserve(w,"scan0");assert.equal(e.claim(w,"scan0",w.settlement),null);assert.equal(ledger(e.snapshot()).reserve(w,"scan1"),false);});
console.log(JSON.stringify({passed:true,checks,qualification:"fixture_only",releaseEligible:false,limitations:["Synchronous in-memory reference journal and serialized restart fixture; not production DB atomicity or durable fsync verification.","Causal timestamp checks only; no price/depth/fees/funding replay, PnL, full risk path or live delivery.","No economic forward calendar started and no deployed source linkage established."]}));
