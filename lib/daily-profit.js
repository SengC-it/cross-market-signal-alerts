import {getFuturesCandlesRange, getFuturesFundingHistory} from "./market-data.js";
import {updatePaperModelReview} from "./storage.js";

export async function settleDaily(rows, now) {
  for (const row of rows) {
    const entries = row.diagnostics?.entries;
    if (!entries?.length || row.review?.status === "reviewed" || entries.some(e => e.reservedUntil > now)) continue;
    const returns = await Promise.all(entries.map(async e => {
      const hour = 3600000;
      const start = Math.ceil(e.quoteObservedAt/hour)*hour;
      const end = Math.floor(e.reservedUntil/hour)*hour;
      const [bars,rates] = await Promise.all([getFuturesCandlesRange(e.asset,"1h",start,end-1,200),
        getFuturesFundingHistory(e.asset,e.quoteObservedAt,end)]);
      if (!rates.length || !bars.length || bars.length !== (end-start)/hour) throw Error("Incomplete daily replay");
      let price, exit;
      for (const [i,b] of bars.entries()) {
        if (b.openTime !== start+i*hour) throw Error("Daily replay gap");
        exit = b.openTime+hour;
        price = b.close;
        if (b.low <= e.stopLoss) {price=Math.min(b.open,e.stopLoss);break;}
        if (b.high >= e.takeProfit) {price=e.takeProfit;break;}
      }
      const cost = rates.filter(r=>r.fundingTime<exit).reduce((s,r)=>s+Math.max(0,r.fundingRate),0);
      return price/e.referencePrice-1-.0024-cost;
    }));
    const value=returns.reduce((s,r)=>s+r,0)/returns.length;
    if (Number.isFinite(value)) await updatePaperModelReview({modelId:row.model_id,rebalanceTime:row.rebalance_time,
      review:{status:"reviewed",netOfCosts:true,returnPct:value,exitTime:new Date(Math.max(...entries.map(e=>e.reservedUntil))).toISOString(),basis:"168h shadow, complete hourly bars"}});
    break;
  }
}
