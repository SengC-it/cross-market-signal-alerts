// Access qualification only. Never computes returns or release eligibility.
import fs from "node:fs";
import crypto from "node:crypto";
import { pathToFileURL } from "node:url";
const HOUR=3_600_000;
export function validateProbeSeries(series,start,end) {
  const errors=[];
  if(series?.response?.isError) return {passed:false,rows:0,errors:["api_error"]};
  let rows;
  try {
    const response=series?.response;
    const raw=response?.structuredContent??JSON.parse(response.content.find(c=>c.type==="text").text);
    rows=raw.result??raw;
  } catch { return {passed:false,rows:0,errors:["unparseable_response"]}; }
  if(!Array.isArray(rows)) return {passed:false,rows:0,errors:["non_array_response"]};
  const expected=(end-start)/HOUR;
  if(rows.length!==expected) errors.push("row_count");
  const seen=new Set();
  for(let i=0;i<rows.length;i++) {
    const row=rows[i],t=row?.[0],closeTime=row?.[6];
    if(!Number.isSafeInteger(t)||t!==start+i*HOUR||seen.has(t)) errors.push("timestamp_grid");
    seen.add(t);
    if(!Number.isSafeInteger(closeTime)||closeTime!==t+HOUR-1||closeTime>=end) errors.push("close_time");
    const [o,h,l,c]=(row?.slice(1,5)??[]).map(Number);
    if(![o,h,l,c].every(v=>Number.isFinite(v)&&v>0)||h<Math.max(o,c,l)||l>Math.min(o,c,h)) errors.push("invalid_ohlc");
  }
  return {passed:errors.length===0,rows:rows.length,errors:[...new Set(errors)]};
}
export function buildProbeManifest(input) {
  const products=[];
  for(const expiry of ["2026-06-26T08:00:00Z","2026-09-25T08:00:00Z"])for(const asset of ["BTC","ETH","BNB","XRP","SOL"]) {
    const end=Date.parse(expiry),start=end-2*HOUR;
    const symbol=asset+"USD_"+(expiry.startsWith("2026-06")?"260626":"260925");
    const series={};
    for(const kind of ["trade","mark","index","spot"]) {
      const matches=input.series.filter(s=>s.asset===asset&&s.expiry===expiry&&s.kind===kind);
      const s=matches[0];
      const key=kind==="index"?"pair":"symbol";
      const expectedSymbol=kind==="index"?asset+"USD":kind==="spot"?asset+"USDT":symbol;
      const requestValid=matches.length===1&&s.args?.[key]===expectedSymbol&&s.args.startTime===start&&s.args.endTime===end-1&&s.args.interval==="1h";
      const result=validateProbeSeries(s,start,end);
      if(!requestValid) {result.errors.push("request_identity_or_window");result.passed=false;}
      series[kind]={...result,preProtocolExploratory:s?.preProtocolExploratory===true};
    }
    products.push({symbol,asset,expiry,start,series,accessProbePassed:Object.values(series).every(s=>s.passed),
      fullHoldingHistoryVerified:false,settlementPriceVerified:false,maintenanceTiersVerified:false,productionEligible:false});
  }
  return {classification:"DATA_QUALIFICATION_ONLY",products,requestRecords:input.series.length,
    collectionErrors:input.errors??[],allAccessProbesPassed:input.series.length===40&&(input.errors??[]).length===0&&products.every(p=>p.accessProbePassed),
    coverageMeaning:"Only the final two hourly bars per series; no full history, execution or settlement certification",
    economicScreenPerformed:false,productionEligible:false};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href) {
  const inputPath="artifacts/inverse-dated-access-input-2026-10-26-1402.json";
  const files=[inputPath,"docs/inverse-dated-data-access-protocol-2026-10-26.md",
    "artifacts/coinm-delivery-specification-2026-01-05.pdf", "scripts/research-inverse-dated-access.js","scripts/inverse-dated-access-test.js"];
  const sha=s=>crypto.createHash("sha256").update(s).digest("hex");
  const hashes=Object.fromEntries(files.map(p=>[p,sha(fs.readFileSync(p))]));
  const result={...buildProbeManifest(JSON.parse(fs.readFileSync(inputPath,"utf8"))),hashes,fingerprint:sha(JSON.stringify(hashes))};
  fs.writeFileSync("artifacts/inverse-dated-access-results-2026-10-26-1402.json",JSON.stringify(result,null,2)+"\n");
  console.log(JSON.stringify({products:result.products.length,requestRecords:result.requestRecords,allAccessProbesPassed:result.allAccessProbesPassed,failed:result.products.filter(p=>!p.accessProbePassed),fingerprint:result.fingerprint}));
}
