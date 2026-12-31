// Finite public sequence-access probe. No orders, no monetary calculation.
import fs from "node:fs";
import {createHash} from "node:crypto";
const output="artifacts/spot-triangle-access-final-stream-2026-10-31.json";
if(fs.existsSync(output))throw Error("result exists");
const graph=JSON.parse(fs.readFileSync("artifacts/spot-triangle-access-final-graph-2026-10-31.json","utf8"));
const symbols=graph.selectedCycle.legs.map(x=>x.symbol);
if(new Set(symbols).size!==3)throw Error("three symbols required");
const start=performance.now(), abort=new AbortController();
const result={symbols,startedAt:new Date().toISOString(),startedWallMs:Date.now(),messages:[],snapshots:{},clock:null,errors:[],messageBytes:0,bootstrapStarted:false};
let done=false, socket;
const hash=s=>createHash("sha256").update(s).digest("hex");
function finish(reason){
  if(done)return;done=true;clearTimeout(deadline);abort.abort();
  result.stopReason=reason;result.completedAt=new Date().toISOString();
  result.assessmentWallMs=Date.now();result.assessmentMonoMs=performance.now();
  result.elapsedMs=performance.now()-start;
  try{socket?.close();}catch{}
  fs.writeFileSync(output,JSON.stringify(result,null,2),{flag:"wx"});
  process.stdout.write(JSON.stringify({reason,elapsedMs:result.elapsedMs,messages:result.messages.length,snapshots:Object.keys(result.snapshots),errors:result.errors})+"\n");
  process.exit(0);
}
const deadline=setTimeout(()=>finish("40second hard deadline"),40000);
async function request(path){
  const r={url:"https://api.binance.com"+path,startedWallMs:Date.now(),startedMonoMs:performance.now()};
  try{
    const h=await fetch(r.url,{signal:abort.signal,redirect:"error"});
    r.httpStatus=h.status;r.body=await h.text();r.bodySha256=hash(r.body);
    if(!h.ok)r.error="HTTP "+h.status;
  }catch(e){r.error=String(e);r.bodyComplete=false;}
  r.completedWallMs=Date.now();r.completedMonoMs=performance.now();
  return r;
}
async function bootstrap(){
  result.bootstrapStarted=true;
  const tasks=symbols.map(async symbol=>{result.snapshots[symbol]=await request("/api/v3/depth?symbol="+encodeURIComponent(symbol)+"&limit=5000");});
  tasks.push((async()=>{result.clock=await request("/api/v3/time");})());
  await Promise.allSettled(tasks);
  result.bootstrapCompletedMonoMs=performance.now();
}
const seen=new Set();
result.streamUrl="wss://stream.binance.com:9443/stream?streams="+symbols.map(s=>s.toLowerCase()+"@depth@100ms").join("/");
try{
  socket=new WebSocket(result.streamUrl);
  socket.addEventListener("open",()=>{result.openedAt=new Date().toISOString();});
  socket.addEventListener("message",event=>{
    if(done)return;
    const raw=typeof event.data==="string"?event.data:String(event.data);
    const bytes=Buffer.byteLength(raw);
    if(result.messages.length>=5000 || result.messageBytes+bytes>16*1024*1024){finish("message count/byte cap");return;}
    const rec={receivedWallMs:Date.now(),receivedMonoMs:performance.now(),raw,sha256:hash(raw)};
    result.messageBytes+=bytes;result.messages.push(rec);
    try{
      const d=JSON.parse(raw).data;
      if(d?.e!=="depthUpdate" || !symbols.includes(d.s))throw Error("unexpected stream identity/type");
      seen.add(d.s);
      if(seen.size===3 && !result.bootstrapStarted)void bootstrap();
    }catch(e){result.errors.push(String(e));finish("invalid message");}
  });
  socket.addEventListener("error",()=>{result.errors.push("WebSocket connection error; transport detail unavailable");finish("socket error");});
  socket.addEventListener("close",()=>{if(!done)finish("socket closed before deadline");});
}catch(e){result.errors.push(String(e));finish("socket construction failure");}
