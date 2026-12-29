import { eligibility } from "./profit-gate.js";

const step=300000;
export function observe(state, end, events, side, quote, now, rates) {
  const r=state.live ||= {start:now, scans:0, late:0, missed:0, trades:0, wins:0, net:0, samples:[]};
  r.scans++;
  r.lag=now-end;
  r.checked=now;
  if(r.lag>120000) r.late++;
  if(r.previous) r.missed+=Math.max(0,(end-r.previous)/step-1);
  r.previous=end;
  const valid=quote && +quote.askPrice>=+quote.bidPrice && +quote.bidPrice>0 && Math.abs(now-quote.time)<15000;
  if(!valid) r.badQuotes=(r.badQuotes||0)+1;
  const p=r.position;
  if(p) {
    for(const [time,rate] of rates) if(time>p.time && time<=end) p.funding-=p.side*2000*rate;
    if(events.some(e=>e.type==="exit" && e.time>=p.signal)) p.closing=true;
    if(valid && p.closing) {
      const price=Number(p.side>0?quote.bidPrice:quote.askPrice);
      const net=p.units*(p.side-.0005)*(1-p.side*.0001)*price-2000*(p.side+.0005)+p.funding;
      events.push({type:"liveExit",time:now,price,net,signal:p.signal});
      r.net+=net;r.trades++;r.wins+=Number(net>0);
      r.samples.push({time:now,value:net/2000});
      r.position=null;
    }
  }
  r.gate=eligibility(r.samples,now);
  if(!side || !valid || r.position || r.lag<0 || r.lag>120000) return;
  const price=Number(side>0?quote.askPrice:quote.bidPrice);
  if(!(Number(side>0?quote.askQty:quote.bidQty)*price>=2000)) return;
  r.position={signal:end,time:now,price,side,units:2000/(price*(1+side*.0001)),funding:0};
  events.push({type:"liveEntry",time:now,signal:end,price,side});
  return r.position;
}
