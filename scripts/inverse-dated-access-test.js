import assert from "node:assert/strict";
import {validateProbeSeries,buildProbeManifest} from "./research-inverse-dated-access.js";
const start=Date.parse("2026-06-26T06:00:00Z"),end=start+7200000;
const rows=[0,1].map(i=>[start+i*3600000,"100","105","95","101","0",start+(i+1)*3600000-1]);
const wrap=rows=>({response:{structuredContent:{result:rows},isError:false}});
assert(validateProbeSeries(wrap(rows),start,end).passed);
for(const mutate of [
 r=>r.pop(),
 r=>r.push([...r[1]]),
 r=>r[1][0]=r[0][0],
 r=>r[0][0]*=1000,
 r=>r[0][6]=end,
 r=>r[0][2]="99",
 r=>r[0][3]="102",
 r=>r[0][1]="NaN",
 r=>r[0][4]="0",
 r=>r.reverse()
]) {
 const copy=structuredClone(rows);mutate(copy);
 assert.equal(validateProbeSeries(wrap(copy),start,end).passed,false);
}
assert.equal(validateProbeSeries({response:{isError:true}},start,end).passed,false);
assert.equal(validateProbeSeries(undefined,start,end).passed,false);
assert.equal(validateProbeSeries(wrap({}),start,end).passed,false);
const empty=buildProbeManifest({series:[],errors:[]});
assert.equal(empty.products.length,10);assert.equal(empty.allAccessProbesPassed,false);
assert(empty.products.every(p=>!p.productionEligible&&!p.fullHoldingHistoryVerified&&!p.settlementPriceVerified));
assert.equal(empty.economicScreenPerformed,false);
assert.equal(empty.productionEligible,false);
console.log("Inverse dated access: grid, units, duplicates, OHLC, API errors, missing products and non-release classification passed");
