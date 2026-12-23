import {eligibility} from "./profit-gate.js";
export function btcReport(rows, state) {
  const trades = [];
  let wins = 0, losses = 0, gain = 0, loss = 0, peak = 1, dd = 0, compound = 1;
  for (const row of rows) {
    for (const e of row.events) {
      if (e.type === "entry") trades.push({ ...e });
      if (e.type !== "exit") continue;
      const trade = trades.at(-1);
      if (!trade || trade.exit != null || !Number.isFinite(e.net)) throw Error("Invalid BTC paper history");
      trade.exit = e.time;
      trade.net = e.net;
      if (e.net > 0) { wins++; gain += e.net; }
      if (e.net < 0) { losses++; loss -= e.net; }
      compound *= 1 + e.net / 2000;
      const equity = 1 + (gain - loss) / 2000;
      peak = Math.max(peak, equity);
      dd = Math.max(dd, 1 - equity / peak);
    }
  }
  const n = state.trades, total = trades.length, pending = Number(Boolean(state.position));
  if (total !== n + pending || Math.abs(gain - loss - state.net) > .001) throw Error("Incomplete BTC history");
  const name = "BTC 极端情绪反转 · 实验策略";
  const net = n ? state.net / 2000 : null;
  return {
    row: { name, policy: eligibility(trades.map(t=>({time:t.exit,value:t.net/2000}))).state, sent: 0, n, total, pending, wins, net,
      compound: n ? compound - 1 : null, dd: n ? dd : null },
    group: { label: name, scope: "模拟 · 每笔 2,000 USDT", signals: total, reviewed: n, pending, wins, losses,
      winRate: n ? wins/n : null, averageNetReturn: n ? net/n : null, netReturn: net,
      profitFactor: loss ? gain/loss : null, maxDrawdown: n ? -dd : null,
      firstSignalAt: trades[0]?.time, latestSignalAt: trades.at(-1)?.time },
    recent: trades.slice(-10).reverse()
  };
}
