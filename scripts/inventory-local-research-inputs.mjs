import fs from 'node:fs';
import crypto from 'node:crypto';
const output='artifacts/local-input-qualification-input-2026-11-02.json';
if(fs.existsSync(output))throw Error('refuse overwrite');
const sha=x=>crypto.createHash('sha256').update(x).digest('hex');
const inventory=[];
function walk(dir,root){
 for(const e of fs.readdirSync(dir,{withFileTypes:true})){
  const path=dir+'/'+e.name;
  if(e.isDirectory())walk(path,root);
  else if(e.isFile()&&path.endsWith('.json')){
   const rel=path.slice(root.length+1);
   inventory.push({path,size:fs.statSync(path).size,group:root+'/'+(rel.includes('/')?rel.split('/')[0]:rel)});
  }
 }
}
for(const root of ['.backtest-cache','.local/m3-data','.local/m3-7-data'])walk(root,root);
const extra='.local/m3-historical-universe.json';
inventory.push({path:extra,size:fs.statSync(extra).size,group:extra});
inventory.sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);
const groups=Object.groupBy(inventory,x=>x.group);
let readBytes=94872501; // preceding schema discovery bytes, same fixed selection; counts against256MiB combined cap
const samples=[];
function schema(v,depth=0){
 if(v===null)return 'null';
 if(Array.isArray(v))return {type:'array',length:v.length,first:depth<3?schema(v[0],depth+1):typeof v[0]};
 if(typeof v==='object')return {type:'object',keys:Object.keys(v),fields:depth<2?Object.fromEntries(Object.entries(v).slice(0,5).map(([k,x])=>[k,schema(x,depth+1)])):undefined};
 return typeof v;
}
function interval(path,key){
 if(key==='daily')return 86400000;
 if(key==='lowerTimeframeCandles'||path.includes('/5m/'))return 300000;
 if(path.includes('benchmark-BTCUSDT-4h'))return 14400000;
 if(path.includes('paired-carry-spot'))return 86400000;
 if(path.includes('binance-futures-1h')||path.includes('trend-recent')||key==='candles')return 3600000;
 return null;
}
function coverage(rows,timeKey,kind,path,key){
 const times=rows.map(r=>{const v=Array.isArray(r)?r[timeKey]:r?.[timeKey];return typeof v==='number'&&Number.isSafeInteger(v)&&v>0?v:null;});
 const valid=times.filter(x=>x!==null),step=kind==='candle'?interval(path,key):null;
 let duplicates=0,nonMonotone=0,unexpectedSteps=0,gapsAbove8h=0,missingInterior=0,maxDelta=null;
 const seen=new Set();let previous=null;
 for(const t of times){if(t===null)continue;if(seen.has(t))duplicates++;seen.add(t);
 if(previous!==null){const delta=t-previous;if(delta<=0)nonMonotone++;if(maxDelta===null||delta>maxDelta)maxDelta=delta;if(step&&delta!==step){unexpectedSteps++;if(delta>step&&delta%step===0)missingInterior+=delta/step-1;}if(kind==='funding'&&delta>28800000)gapsAbove8h++;}
 previous=t;}
 return {kind,timeKey,rows:rows.length,invalidTimestamp:times.length-valid.length,firstStored:valid[0]??null,lastStored:valid.at(-1)??null,min:valid.length?valid.reduce((a,b)=>Math.min(a,b)):null,max:valid.length?valid.reduce((a,b)=>Math.max(a,b)):null,duplicates,nonMonotone,assumedCandleIntervalMs:step,unexpectedSteps:step?unexpectedSteps:null,missingInteriorOnExactGrid:step?missingInterior:null,maxRawDeltaMs:maxDelta,rawFundingGapsAbove8h:kind==='funding'?gapsAbove8h:null,fundingGapMeaning:kind==='funding'?'Diagnostic only: variable schedules and jitter not certified or rounded':undefined,markFieldRows:kind==='funding'?rows.filter(r=>r&&Object.hasOwn(r,'markPrice')).length:undefined,limitations:'Sampled stored rows only; no expected-boundary/historical-completeness or executable-data certification'};
}
for(const [group,items]of Object.entries(groups)){
 for(const i of [...new Set([0,Math.floor(items.length/2),items.length-1])]){
  const file=items[i],row={...file,decision:'SELECTED',series:[]};
  samples.push(row);
  if(file.size>64*1024**2||readBytes+file.size>256*1024**2){row.decision='SKIPPED_SIZE_OR_BUDGET';continue;}
  readBytes+=file.size;
  try{
   const bytes=fs.readFileSync(file.path);row.sha256=sha(bytes);const data=JSON.parse(bytes.toString('utf8'));row.schema=schema(data);
   function scan(v,keyPath='$',key=''){
    if(Array.isArray(v)){
     if(!v.length)return;
     const first=v[0];
     if(first&&typeof first==='object'&&!Array.isArray(first)){
      if(Object.hasOwn(first,'openTime'))row.series.push({keyPath,...coverage(v,'openTime','candle',file.path,key)});
      else if(Object.hasOwn(first,'fundingTime'))row.series.push({keyPath,...coverage(v,'fundingTime','funding',file.path,key)});
      else if(Object.hasOwn(first,'time')&&Object.hasOwn(first,'rate'))row.series.push({keyPath,...coverage(v,'time','funding',file.path,key)});
     }else if(Array.isArray(first)&&file.path.includes('paired-carry-spot'))row.series.push({keyPath,...coverage(v,0,'candle',file.path,key)});
     return;
    }
    if(v&&typeof v==='object')for(const [k,x]of Object.entries(v))scan(x,keyPath+'.'+k,k);
   }
   scan(data);
   row.manifestFields=Object.fromEntries(['windowStart','windowEnd','historicalUniverseComplete','exchangeFilterProvenance','universeSource'].filter(k=>Object.hasOwn(data,k)).map(k=>[k,data[k]]));
   row.decision='SCHEMA_AND_TIMESTAMPS_ONLY';
  }catch(e){row.decision='READ_OR_PARSE_ERROR';row.error=e.message;}
 }
}
const out={generatedAt:new Date().toISOString(),scope:'Fixed JSON roots only; excludes CSV/ZIP and artifacts outside scope; no credentials/financial values or economic simulation',fileCount:inventory.length,totalNamedBytes:inventory.reduce((a,x)=>a+x.size,0),inventorySha256:sha(JSON.stringify(inventory)),inventory,groupCounts:Object.fromEntries(Object.entries(groups).map(([k,v])=>[k,v.length])),samples,initialDiscoveryReadBytes:94872501,combinedSampleReadBytes:readBytes,limitations:'Name/size inventory is not full content fingerprint; selected samples do not prove absence/presence in unsampled files or other roots. Existing manifest flags are claims not independently revalidated. No price/rate values output.'};
fs.writeFileSync(output,JSON.stringify(out,null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify({fileCount:out.fileCount,totalNamedBytes:out.totalNamedBytes,groups:out.groupCounts,samples:samples.length,combinedReadBytes:readBytes,series:samples.reduce((a,x)=>a+x.series.length,0),issues:samples.filter(x=>x.series.some(s=>s.invalidTimestamp||s.duplicates||s.nonMonotone||s.unexpectedSteps||s.rawFundingGapsAbove8h)).map(x=>({path:x.path,issues:x.series.filter(s=>s.invalidTimestamp||s.duplicates||s.nonMonotone||s.unexpectedSteps||s.rawFundingGapsAbove8h).map(s=>({keyPath:s.keyPath,rows:s.rows,invalid:s.invalidTimestamp,duplicates:s.duplicates,nonMonotone:s.nonMonotone,unexpectedSteps:s.unexpectedSteps,missing:s.missingInteriorOnExactGrid,gaps8h:s.rawFundingGapsAbove8h}))}))}));
