import { fetchPaperModelRunsForModel } from "./storage.js";

// Signal benchmark only: trade at the daily open after the completed-bar decision.
export function completedPortfolioCycles(runs, prices, costPerSide = 0.002) {
  const ordered = [...runs].sort((a, b) => Date.parse(a.rebalance_time) - Date.parse(b.rebalance_time));
  let cash = 1, units = {}, start = null, baseline = 1;
  const periods = [];
  for (const run of ordered) {
    const time = Date.parse(run.rebalance_time);
    const rotation = ["weekly_rebalance", "rotation_rebalance"].includes(run.diagnostics.event);
    if (!start && (!rotation || !run.targets.length)) continue;
    const changing = rotation || ["trend_exit", "risk_off"].includes(run.diagnostics.event);
    if (!changing) continue;
    const symbols = new Set([...Object.keys(units), ...run.targets.map(t => t.symbol)]);
    const marks = {};
    for (const symbol of symbols) {
      const price = prices.get(symbol)?.get(time);
      if (!(Number.isFinite(price) && price > 0)) throw new Error(`${symbol} ${run.rebalance_time} 缺少日线开盘价`);
      marks[symbol] = price;
    }
    const equity = cash + Object.entries(units).reduce((sum, [s, n]) => sum + n * marks[s], 0);
    const target = Object.fromEntries(run.targets.map(t => [t.symbol, t.targetWeight]));
    // On exit-only days retain other coin quantities, rather than rebalancing daily.
    const values = Object.fromEntries([...symbols].map(s => [s, rotation ? equity * (target[s] || 0) : target[s] === undefined ? 0 : (units[s] || 0) * marks[s]]));
    const turnover = [...symbols].reduce((sum, s) => sum + Math.abs(values[s] - (units[s] || 0) * marks[s]), 0);
    const fee = turnover * costPerSide;
    cash = equity - fee - Object.values(values).reduce((sum, v) => sum + v, 0);
    if (cash < -1e-10) throw new Error("模拟现金不足以覆盖交易成本");
    units = Object.fromEntries([...symbols].filter(s => values[s] > 0).map(s => [s, values[s] / marks[s]]));
    const fullyExited = Object.keys(units).length === 0;
    if (start && (rotation || fullyExited)) {
      periods.push({ start, end: run.rebalance_time, netReturn: (equity - fee) / baseline - 1 });
      baseline = equity - fee;
    }
    if (fullyExited) start = null;
    else if (rotation) start = run.rebalance_time;
  }
  return { periods, completed: periods.length, compoundedReturn: periods.length ? periods.reduce((v, p) => v * (1 + p.netReturn), 1) - 1 : null, openCycleStart: start };
}

async function marketPrices(symbol, start, end) {
  const prices = new Map();
  let cursor = start;
  while (cursor <= end) {
    const response = await fetch(`https://data-api.binance.vision/api/v3/klines?symbol=${encodeURIComponent(symbol)}&interval=1d&startTime=${cursor}&endTime=${end}&limit=1000`, { signal: AbortSignal.timeout(15000) });
    if (!response.ok) throw new Error(`${symbol} 行情 HTTP ${response.status}`);
    const rows = await response.json();
    if (!Array.isArray(rows) || !rows.length) break;
    for (const row of rows) prices.set(Number(row[0]), Number(row[1]));
    cursor = Number(rows.at(-1)[0]) + 86400000;
  }
  return prices;
}

export async function enrichClearflowPerformance(run, { history = fetchPaperModelRunsForModel, priceHistory = marketPrices } = {}) {
  try {
    const rows = [];
    let beforeTime = Date.parse(run.rebalance_time);
    for (;;) {
      const page = await history({ modelId: run.model_id, beforeTime, limit: 500 });
      rows.push(...page);
      if (page.length < 500) break;
      const next = Math.min(...page.map(r => Date.parse(r.rebalance_time)));
      if (!(next < beforeTime)) throw new Error("历史分页未前进");
      beforeTime = next;
    }
    rows.push(run);
    rows.sort((a, b) => Date.parse(a.rebalance_time) - Date.parse(b.rebalance_time));
    if (rows[0]?.diagnostics?.event !== "activation") throw new Error("缺少首次启用记录，无法确认完整历史");
    const boundaries = rows.filter(r => ["weekly_rebalance", "rotation_rebalance"].includes(r.diagnostics.event));
    const first = boundaries.find(r => r.targets.length);
    const last = rows.findLast(r => ["weekly_rebalance", "rotation_rebalance", "trend_exit", "risk_off"].includes(r.diagnostics.event));
    let result = { periods: [], completed: 0, compoundedReturn: null, openCycleStart: first?.rebalance_time || null };
    if (first && Date.parse(last.rebalance_time) > Date.parse(first.rebalance_time)) {
      const closed = rows.filter(r => Date.parse(r.rebalance_time) >= Date.parse(first.rebalance_time) && Date.parse(r.rebalance_time) <= Date.parse(last.rebalance_time));
      for (let i = 1; i < closed.length; i++) {
        if (Date.parse(closed[i].rebalance_time) - Date.parse(closed[i - 1].rebalance_time) !== 86400000) throw new Error("周期内日线检查记录不完整");
      }
      const symbols = [...new Set(closed.flatMap(r => r.targets.map(t => t.symbol)))];
      const prices = new Map(await Promise.all(symbols.map(async s => [s, await priceHistory(s, Date.parse(first.rebalance_time), Date.parse(last.rebalance_time))])));
      result = completedPortfolioCycles(closed, prices);
    }
    return { ...run, diagnostics: { ...run.diagnostics, portfolioPerformance: { ...result, asOf: run.rebalance_time } } };
  } catch (error) {
    // Performance lookup must never block an exit notification.
    return { ...run, diagnostics: { ...run.diagnostics, portfolioPerformance: { error: error.message } } };
  }
}

export function clearflowPerformanceLines(run) {
  const p = run.diagnostics.portfolioPerformance;
  const percent = value => `${value >= 0 ? "+" : ""}${(value * 100).toFixed(2)}%`;
  return ["", "已完成组合周期表现（信号模拟，非账户实际收益）：",
    ...(!p || p.error ? [`暂不可用：${p?.error || "尚未计算"}；不会填为 0%。`] : [
      `已完成周期：${p.completed} 期；累计复合净收益：${p.compoundedReturn === null ? "暂无已完成周期" : percent(p.compoundedReturn)}`,
      ...(p.periods.length ? [`最近一期：${p.periods.at(-1).start} 至 ${p.periods.at(-1).end}；净收益 ${percent(p.periods.at(-1).netReturn)}`] : []),
      `当前周期：${p.openCycleStart || "尚未开始"}；未完成周期不计入累计收益。`
    ]),
    "口径：正常换仓建立持仓启动一期，下次换仓或全部退出时结算；按信号日 UTC 开盘价模拟，未调仓期间保留已有持仓数量。单边手续费及滑点合计 0.20%，期末换仓成本归入结束的周期。实际成交、延迟和成本可能不同。"];
}
