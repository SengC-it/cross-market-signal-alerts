import { observe } from "./btc-live.js";
import { sendObservation } from "./profit-notice.js";
import { claimPaperModelEmail, fetchPaperModelRunsForModel, recordPaperModelRun, isSupabaseConfigured } from "./storage.js";

export const modelId = "btc_extreme_paper_1";
const step = 300000, day = 86400000;
const iso = t => new Date(t).toISOString();

export function direction(bars, i, ratios, flow) {
  function band(j) {
    const prices = bars.slice(j - 19, j + 1).map(b => +b[4]);
    const mean = prices.reduce((a,b) => a+b, 0)/20;
    const width = 2*Math.sqrt(prices.reduce((s,p) => s+(p-mean)**2, 0)/20);
    const delta = mean-prices.at(-1);
    return width && Math.abs(delta)>=width ? Math.sign(delta) : 0;
  }
  const side = band(i-2);
  if (!side || side === band(i-1)) return 0;
  const t = bars[i][0]-step, ratio = ratios.get(t);
  if (!ratio || !flow.has(t)) return null;
  let below=0, count=0;
  for(let h=1;h<=168;h++) {
    const old=ratios.get(t-h*3600000);
    if(old) { count++; below+=old<ratio; }
  }
  if(count<160) return null;
  const rank=below/count;
  return side===Math.sign(flow.get(t)-1) && (side===1 ? rank<=.1 : rank>=.9) ? side : 0;
}

export function replay(state, bars, ratios, flow, rates) {
  const s=structuredClone(state), events=[];
  for(let i=21;i<bars.length;i++) {
    const [t,o,h,l,c]=bars[i].slice(0,5).map(Number);
    if(t<s.next) continue;
    if(t!==s.next || !(l>0 && h>=Math.max(o,c) && l<=Math.min(o,c))) throw Error("BTC candle gap");
    if(t%day===0) Object.assign(s,{daily:0,count:0,streak:0});
    if(!s.position && s.daily<30-1e-8 && s.daily>-40+1e-8 && s.count<3 && s.streak<2) {
      const side=direction(bars,i,ratios,flow);
      if(side===null) s.skipped=(s.skipped||0)+1;
      if(side) {
        s.position={side,time:t,price:o,units:2000/(o*(1+side*.0001)),fund:0};
        s.count++;
        events.push({type:"entry",time:t,side,price:o});
      }
    }
    if(s.position) {
      const p=s.position, d=p.side;
      if(t>p.time) p.fund-=d*p.units*o*(rates.get(t)||0);
      const net=x=>p.units*(d-.0005)*(1-d*.0001)*x-2000*(d+.0005)+p.fund;
      const stop=Math.max(-20,-40-s.daily), target=30-s.daily;
      const result=net(o)<=stop ? net(o) : net(o)>=target ? target :
        net(d>0?l:h)<=stop ? stop : net(d>0?h:l)>=target ? target :
        (t+step)%day===0 ? net(c) : null;
      if(result!==null) {
        s.daily+=result; s.net+=result; s.trades++;
        s.streak=result<0?s.streak+1:0;
        events.push({type:"exit",time:t,side:d,net:result,funding:p.fund});
        s.position=null;
      }
    }
    s.next=t+step;
  }
  if(events.length) s.last=events.at(-1);
  return {s,events};
}

async function market(path,params) {
  const url = new URL("https://fapi.binance.com/"+path);
  url.search=new URLSearchParams({symbol:"BTCUSDT",...params});
  const r=await fetch(url,{signal:AbortSignal.timeout(12000)});
  if(!r.ok) throw Error(path+" HTTP "+r.status);
  return r.json();
}

export async function scan(now=Date.now()) {
  if(!isSupabaseConfigured()) throw Error("Missing paper storage");
  const [prev]=await fetchPaperModelRunsForModel({modelId,beforeTime:now+1,limit:1});
  const until=Math.floor((now-15000)/step)*step;
  const state=prev?.diagnostics?.btc || {start:until,next:until,net:0,trades:0,count:0,daily:0,streak:0};
  if(prev && state.next>=until) return state;
  const end=Math.min(until,state.next+day);
  let entry;
  let outcome={s:state,events:[]};
  if(end>state.next) {
    const startTime=state.next-step,endTime=end-1;
    const params={period:"5m",limit:500,endTime};
    const [bars,flow,funding,...history]=await Promise.all([
      market("fapi/v1/klines",{interval:"5m",startTime:state.next-21*step,endTime,limit:500}),
      market("futures/data/takerlongshortRatio",{...params,startTime}),
      market("fapi/v1/fundingRate",{startTime:state.next,endTime}),
      ...Array.from({length:5},(_,i)=>market("futures/data/globalLongShortAccountRatio",{...params,endTime:endTime-i*500*step}))
    ]);
    const map=(rows,key)=>new Map(rows.filter(r=>Number.isFinite(+r[key])).map(r=>[+r.timestamp,+r[key]]));
    if(!flow.length || history.some(page=>!page.length)) throw Error("BTC metrics unavailable");
    const rates=new Map(funding.map(r=>[Math.round(r.fundingTime/step)*step,+r.fundingRate]));
    outcome=replay(state,bars,map(history.flat(),"longShortRatio"),map(flow,"buySellRatio"),rates);
    if(outcome.s.next!==end) throw Error("Incomplete BTC candles");
    const s=outcome.s;
    const reset=end%day===0;
    const allowed=!s.position && (reset || (s.daily<30-1e-8 && s.daily>-40+1e-8 && s.count<3 && s.streak<2));
    const side=allowed ? direction([...bars,[end]],bars.length,map(history.flat(),"longShortRatio"),map(flow,"buySellRatio")) : 0;
    const quote=await market("fapi/v1/ticker/bookTicker",{}).catch(()=>null);
    entry=observe(s,end,outcome.events,side,quote,Date.now(),rates);
    if(side===null) s.live.missing=(s.live.missing||0)+1;
  }
  const eligible=Boolean(entry && outcome.s.live.gate.passed);
  await recordPaperModelRun({model_id:modelId,model_version:"btc_extreme_1",state:"PAPER",
    rebalance_time:iso(end),data_cutoff_time:iso(end),capital_weight:0,targets:[],
    deployment_gate_passed:false,email_status:eligible?"pending":"suppressed",diagnostics:{btc:outcome.s,events:outcome.events}});
  const key = {modelId,rebalanceTime:iso(end)};
  if (eligible && await claimPaperModelEmail(key)) {
    await sendObservation(key, entry.signal+step, "BTCUSDT " + (entry.side>0?"LONG":"SHORT") + " 模拟入场参考 " + entry.price);
  }
  return outcome.s;
}
