import { DAY_MS } from "./market-rotation.js";
import { enrichClearflowPerformance, clearflowPerformanceLines } from "./clearflow-performance.js";

const API = "https://data-api.binance.vision/api/v3";
const timeText = (time) => new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai", dateStyle: "medium", timeStyle: "short"
}).format(new Date(time));
export function priceText(value) {
  return Number.isFinite(value) && value > 0
    ? new Intl.NumberFormat("en-US", { useGrouping: false, maximumSignificantDigits: 12 }).format(value) : "未取得";
}

// For the NEXT close x, x <= SMA_N is equivalent to x <= sum(last N-1)/(N-1).
export function nextCloseExitLine(bars, cutoff, days) {
  let sum = 0;
  for (let i = 1; i < days; i++) {
    const close = bars?.get(cutoff - i * DAY_MS)?.close;
    if (!(Number.isFinite(close) && close > 0)) return null;
    sum += close;
  }
  return sum / (days - 1);
}

async function request(path) {
  const response = await fetch(`${API}/${path}`, { signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new Error(`行情 HTTP ${response.status}`);
  return response.json();
}

export async function enrichClearflowTradePlan(run, { data, previous, trendDays, now = Date.now(), marketRequest = request } = {}) {
  const cutoff = Date.parse(run.data_cutoff_time);
  const oldWeights = new Map((previous?.targets || []).map((row) => [row.symbol, row.targetWeight]));
  const errors = [];
  const histories = new Map();
  async function bars(symbol, days) {
    if (data?.get(symbol)) return data.get(symbol);
    const key = `${symbol}/${days}`;
    if (!histories.has(key)) histories.set(key, (async () => {
      const rows = await marketRequest(`klines?symbol=${encodeURIComponent(symbol)}&interval=1d&startTime=${cutoff - days * DAY_MS}&endTime=${cutoff - 1}&limit=${days}`);
      return new Map(rows.map((row) => [Number(row[0]), { close: Number(row[4]) }]));
    })());
    return histories.get(key);
  }
  async function line(symbol, days) {
    try {
      const result = nextCloseExitLine(await bars(symbol, days), cutoff, days);
      if (result === null) throw new Error("完整历史不足");
      return result;
    } catch (error) { errors.push(`${symbol} 退出线：${error.message}`); return null; }
  }
  async function quote(symbol) {
    try {
      const row = await marketRequest(`ticker/bookTicker?symbol=${encodeURIComponent(symbol)}`);
      const bid = Number(row.bidPrice), ask = Number(row.askPrice);
      if (!(bid > 0 && ask >= bid && Number.isFinite(ask))) throw new Error("盘口价格无效");
      return { bid, ask, observedAt: new Date().toISOString() };
    } catch (error) { errors.push(`${symbol} 报价：${error.message}`); return null; }
  }
  const rows = await Promise.all((run.targets || []).map(async (target) => {
    const oldWeight = oldWeights.get(target.symbol);
    const isEntry = run.diagnostics.entries?.includes(target.symbol) || oldWeight === 0;
    const action = isEntry ? "新增买入" : oldWeight === undefined ? "持有／按目标调整"
      : target.targetWeight > oldWeight + 1e-10 ? "加仓至目标" : target.targetWeight < oldWeight - 1e-10 ? "减仓至目标" : "持有不加仓";
    const [exitLine, snapshot] = await Promise.all([line(target.symbol, trendDays), quote(target.symbol)]);
    return { symbol: target.symbol, action, targetWeight: target.targetWeight, previousTargetWeight: oldWeight ?? null,
      referencePrice: target.referencePrice, quote: snapshot, nextCloseExitPrice: exitLine,
      hardStopPrice: null, fixedTakeProfitPrice: null };
  }));
  const exits = await Promise.all((run.diagnostics.exits || []).map(async (symbol) => ({ symbol, action: "全部退出", targetWeight: 0, quote: await quote(symbol) })));
  const btcExitLine = await line("BTCUSDT", 100);
  return enrichClearflowPerformance({ ...run, diagnostics: { ...run.diagnostics, executionPlan: {
    version: 1, generatedAt: new Date(now).toISOString(), cutoff: run.data_cutoff_time,
    validForClose: new Date(cutoff + DAY_MS).toISOString(), trendDays, btcExitLine, rows, exits, errors
  } } });
}

export function clearflowTradePlanLines(run, { trendDays, checkMinute }) {
  const plan = run.diagnostics.executionPlan;
  const nextCheck = Date.parse(run.data_cutoff_time) + DAY_MS + checkMinute * 60000;
  const lines = ["", "交易执行清单（USDT 现货，不使用杠杆）："];
  if (!run.targets.length) lines.push("当前目标为现金／空仓，不新增买入。");
  for (const target of run.targets) {
    const row = plan?.rows?.find((item) => item.symbol === target.symbol);
    const action = row?.action || (run.diagnostics.entries?.includes(target.symbol) ? "新增买入" : "持有／按目标调整");
    lines.push("", `${target.symbol.replace(/USDT$/, "/USDT")}（${target.symbol}）｜${action}`,
      `目标仓位：${(target.targetWeight * 100).toFixed(2)}%${row?.previousTargetWeight != null ? `；上次目标 ${(row.previousTargetWeight * 100).toFixed(2)}%` : ""}`,
      `买入参考价（卖一）：${priceText(row?.quote?.ask)} USDT；卖出参考价（买一）：${priceText(row?.quote?.bid)} USDT`,
      ...(row?.quote ? [`盘口采集时间：${timeText(row.quote.observedAt)}`] : ["盘口报价未取得；委托前查询现价，不使用历史收盘价代替现价。"]),
      `止损／跟踪退出参考线：${priceText(row?.nextCloseExitPrice)} USDT（${trendDays} 日趋势规则，供下一次完整日线收盘确认）`,
      "固定止盈价：无；趋势满足时持有，趋势失效或轮换未入选时退出。",
      `信号历史基准价：${priceText(target.referencePrice)} USDT（前一完整日线收盘，不是发信时买入报价）`);
  }
  for (const symbol of run.diagnostics.exits || []) {
    const row = plan?.exits?.find((item) => item.symbol === symbol);
    lines.push("", `${symbol.replace(/USDT$/, "/USDT")}（${symbol}）｜全部退出；目标仓位 0%`,
      `卖出参考价（买一）：${priceText(row?.quote?.bid)} USDT${row?.quote ? `；盘口采集时间 ${timeText(row.quote.observedAt)}` : "；委托前查询现价"}`);
  }
  lines.push("", "退出规则：上述退出线供下一日收盘确认，盘中触及不等于原策略退出；本策略没有盘中硬止损挂单或固定止盈挂单。",
    `BTC 风险退出参考线：${priceText(plan?.btcExitLine)} USDT；下一完整日线收盘不高于该线时，策略目标转为空仓。`,
    `下一次退出检查：${timeText(nextCheck)}（北京时间）。轮换日也可能因排名变化退出，无需等待价格触线。`,
    "参考价为采集时盘口，不保证成交；实际委托前核对最新价格、可用余额和自身持仓。目标仓位是策略账户比例，不代表再次买入同等比例。");
  if (!plan) lines.push("此旧通知未保存执行清单；数值退出线等待新扫描更新，未填造价格。");
  if (plan?.errors?.length) lines.push(`部分执行数据未取得：${plan.errors.join("；")}`);
  return [...lines, ...clearflowPerformanceLines(run)];
}
