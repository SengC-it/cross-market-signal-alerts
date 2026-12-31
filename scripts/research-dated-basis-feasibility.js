import fs from "node:fs";
import crypto from "node:crypto";
import {evaluateDatedBasis} from "../lib/backtest/dated-basis-feasibility.js";
const path="artifacts/dated-basis-feasibility-input-2026-10-25-1400.json";
const raw=fs.readFileSync(path,"utf8"),input=JSON.parse(raw);
const hash=crypto.createHash("sha256");
for(const p of ["docs/dated-basis-feasibility-protocol-2026-10-25.md","lib/backtest/dated-basis-feasibility.js","scripts/research-dated-basis-feasibility.js",path])hash.update(p).update(fs.readFileSync(p));
const observedAt=Math.max(...input.quotes.map(q=>q.completedAt).filter(Number.isFinite));
const results=input.contracts.map(contract=>{
try{
const spotMetadata=input.spotMetadata.find(s=>s.symbol===contract.pair);
const spotQuote=input.quotes.find(q=>q.symbol===contract.pair&&q.kind==="spot");
const futureQuote=input.quotes.find(q=>q.symbol===contract.symbol&&q.kind==="future");
if(!spotMetadata||!spotQuote||!futureQuote)throw Error("missing_inputs");
return evaluateDatedBasis({contract,spotMetadata,spotQuote,futureQuote,observedAt});
}catch(e){return {symbol:contract.symbol,error:e.message,productionEligible:false};}});
const output={generatedAt:new Date().toISOString(),observedAt,codeAndInputSha256:hash.digest("hex"),results,
classification:"DATA_QUALIFICATION_ONLY",productionEligible:false,
limitations:["Snapshot analysis at capture time, not a current signal","No observed maturity PnL or forward evidence",
"Fee tier, 5% opportunity hurdle and maintenance stress are research assumptions","No orders, mail or production changes"]};
fs.writeFileSync("artifacts/dated-basis-feasibility-results-2026-10-25-1400.json",JSON.stringify(output,null,2)+"\n");
console.log(JSON.stringify(output,null,2));
