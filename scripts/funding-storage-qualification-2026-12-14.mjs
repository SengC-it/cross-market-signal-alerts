import fs from "node:fs";
import assert from "node:assert/strict";
const archived=JSON.parse(fs.readFileSync("artifacts/research-storage-source-2026-12-14.json","utf8"));
const src=archived.content;
function extract(name) {
  const start=src.indexOf("export async function "+name+"(");
  assert.ok(start>=0);
  const next=src.indexOf("\nexport ",start+1);
  return src.slice(start,next<0?src.length:next).replace("export async function","async function");
}
const db=new Map();
const fakeFetch=async (url,opts={})=>{
  const q=new URL(url).searchParams;
  if(opts.method==="POST"){
    const row=JSON.parse(opts.body);
    const key=row.model_id+"/"+row.rebalance_time;
    if(!db.has(key))db.set(key,row);
    return {ok:true};
  }
  if(opts.method==="PATCH"){
    const key=q.get("model_id").slice(3)+"/"+q.get("rebalance_time").slice(3);
    const row=db.get(key);
    const eligible=row?.email_status===q.get("email_status").slice(3);
    if(eligible)Object.assign(row,JSON.parse(opts.body));
    return {ok:true,json:async()=>eligible?[{...row}]:[]};
  }
  return {ok:true,json:async()=>[]}; // both history snapshots precede either insert
};
const code=["fetchPaperModelRunsForModel","recordPaperModelRun","claimPaperModelEmail"].map(extract).join("\n");
const functions=new Function("fetch","fetchWithRetry","isSupabaseConfigured","paperModelRunSelect","readJsonResponse","SUPABASE_URL","TABLES","supabaseHeaders",code+";return {fetchPaperModelRunsForModel,recordPaperModelRun,claimPaperModelEmail};")(
  fakeFetch,fakeFetch,()=>true,()=>"*",r=>r.json(),"https://offline.invalid",{paperModelRuns:"runs"},()=>({})
);
const model="fixture";
const keys=["2026-12-14T00:00:00.000Z","2026-12-14T01:00:00.000Z"];
const histories=await Promise.all(keys.map(at=>functions.fetchPaperModelRunsForModel({modelId:model,beforeTime:at,limit:64})));
assert.deepEqual(histories,[[],[]]);
for(const at of keys)await functions.recordPaperModelRun({model_id:model,rebalance_time:at,email_status:"pending",targets:[{symbol:"FIXTURE",fundingWindowKey:"FIXTURE:123"}]});
const claims=await Promise.all(keys.map(at=>functions.claimPaperModelEmail({modelId:model,rebalanceTime:at})));
assert.equal(claims.filter(Boolean).length,2);
assert.equal(new Set(claims.map(r=>r.targets[0].fundingWindowKey)).size,1);
assert.equal(await functions.claimPaperModelEmail({modelId:model,rebalanceTime:keys[0]}),null);
await functions.recordPaperModelRun({model_id:model,rebalance_time:keys[0],email_status:"pending",targets:[]});
assert.equal(db.size,2);
assert.equal(db.get(model+"/"+keys[0]).email_status,"sending");
console.log(JSON.stringify({checks:4,passed:true,sameRowRepeatClaim:null,distinctRowClaimsSameWindow:2,productionDuplicateObserved:false,scope:"Exact-source storage functions with mocked fetch and matching observed model/rebalance PK; no real network, DB writes or sends"}));
