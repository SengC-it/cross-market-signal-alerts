import { getFuturesOrderBook } from "./market-data.js";

export const basis = "v2_forward_book_minute_1";
const minute = 60000;

// Small paper reference only. Never assume the displayed size fills a live order.
export async function capture(run, anchor, book = getFuturesOrderBook, clock = Date.now) {
  try {
    const after = Math.max(Date.parse(run.created_at), anchor);
    const quotes = await Promise.all(run.targets.map(async t => {
      let snapshot = await book(t.symbol, 5);
      if (book === getFuturesOrderBook && snapshot && Number(snapshot.T) <= after) {
        await new Promise(resolve => setTimeout(resolve, 300));
        snapshot = await book(t.symbol, 5);
      }
      const received = clock();
      const [ask, askQty] = snapshot.asks[0].map(Number);
      const [bid, bidQty] = snapshot.bids[0].map(Number);
      const exchange = Number(snapshot.T);
      if (![ask, bid, askQty, bidQty, exchange, received, after].every(Number.isFinite)
        || !(exchange > after && exchange <= received && received - exchange <= 2000)
        || !(ask > bid && bid > 0 && Math.min(askQty*ask,bidQty*bid) >= 100)
        || !(t.direction * ((t.direction > 0 ? ask : bid) - t.stopLoss) > 0)) throw Error("invalid book");
      return {symbol:t.symbol, exchange, received, ask, bid, askQty, bidQty};
    }));
    const entry = (Math.floor(Math.max(...quotes.map(q=>q.received))/minute)+1)*minute;
    if (!run.targets.every(t=>entry < t.nextFundingTime && entry < Date.parse(t.expectedExitTime))) return null;
    return {basis, after, entry, quotes};
  } catch {
    return null;
  }
}

export function forwardSample(r, now = Date.now()) {
  return Number.isFinite(r?.anchor) && ["post_send", "shadow"].includes(r.observation) && r.basis === basis && r.status === "reviewed" && r.netOfCosts === true &&
    Number.isFinite(r.returnPct) && r.anchor < Date.parse(r.entryTime) &&
    Date.parse(r.entryTime) <= Date.parse(r.exitTime) && Date.parse(r.exitTime) <= Date.parse(r.reviewedAt)
    && Date.parse(r.reviewedAt) <= now;
}

export function partialHour(rows, start, end) {
  if (rows.length !== (end-start)/minute || !rows.length || rows.some((r,i) =>
    Number(r.openTime)!==start+i*minute || ![r.open,r.high,r.low,r.close].every(x=>Number.isFinite(x)&&x>0)
    || r.high<Math.max(r.open,r.close) || r.low>Math.min(r.open,r.close))) throw Error("Incomplete forward minutes");
  return {openTime:start,open:rows[0].open,high:Math.max(...rows.map(r=>r.high)),
    low:Math.min(...rows.map(r=>r.low)),close:rows.at(-1).close};
}
