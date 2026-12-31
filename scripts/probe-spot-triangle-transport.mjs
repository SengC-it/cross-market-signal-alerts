import tls from 'node:tls';
import fs from 'node:fs';
const output='artifacts/spot-triangle-transport-input-2026-11-01.json';
if(fs.existsSync(output))throw Error('refuse overwrite');
const results=[];
for(const port of [443,9443]){
 const row={host:'stream.binance.com',port,startedAt:new Date().toISOString(),events:[],status:null,error:null};
 const t=performance.now();
 await new Promise(resolve=>{
  let socket;let done=false;
  const finish=(status,error=null)=>{if(done)return;done=true;row.status=status;row.error=error;row.elapsedMs=performance.now()-t;row.endedAt=new Date().toISOString();clearTimeout(timer);socket?.destroy();resolve();};
  const timer=setTimeout(()=>finish('WALL_TIMEOUT'),12000);
  try{
   socket=tls.connect({host:row.host,port,servername:row.host,rejectUnauthorized:true});
   socket.on('lookup',(error,address,family)=>row.events.push({stage:'lookup',elapsedMs:performance.now()-t,error:error?{code:error.code,message:error.message}:null,address,family}));
   socket.on('connect',()=>row.events.push({stage:'tcpConnect',elapsedMs:performance.now()-t}));
   socket.on('secureConnect',()=>{row.tls={authorized:socket.authorized,authorizationError:socket.authorizationError??null,protocol:socket.getProtocol(),cipher:socket.getCipher()};finish(socket.authorized?'TLS_PASS':'TLS_UNAUTHORIZED');});
   socket.on('error',e=>finish('SOCKET_ERROR',{name:e.name,code:e.code??null,message:e.message,syscall:e.syscall??null}));
   socket.on('close',()=>finish('CLOSED_BEFORE_TLS'));
  }catch(e){finish('CONSTRUCTION_ERROR',{name:e.name,code:e.code??null,message:e.message});}
 });
 results.push(row);
}
fs.writeFileSync(output,JSON.stringify({node:process.version,scope:'one TCP/TLS handshake each; no HTTP/WebSocket payload, subscription or market requests',results},null,2)+'\n',{flag:'wx'});
process.stdout.write(JSON.stringify(results));
