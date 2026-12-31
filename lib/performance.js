export function summarizePerformance(trades = []) {
  const realizedTrades = trades.filter((trade) => trade?.status === "closed" && Number.isFinite(Number(trade.netReturn)));
  const openTrades = trades.filter((trade) => trade?.status === "open_unresolved");
  const realizedReturns = realizedTrades.map((trade) => Number(trade.netReturn));
  const markedReturns = trades.flatMap((trade) => {
    if (trade?.status === "closed" && Number.isFinite(Number(trade.netReturn))) return [Number(trade.netReturn)];
    if (trade?.status === "open_unresolved" && Number.isFinite(Number(trade.markedReturn))) return [Number(trade.markedReturn)];
    return [];
  });
  const symbolTotals = summarizeSymbols(realizedTrades);
  const positiveSymbols = Object.entries(symbolTotals).filter(([, value]) => value > 0);
  const totalPositiveSymbolReturn = positiveSymbols.reduce((sum, [, value]) => sum + value, 0);
  const largestPositive = positiveSymbols.sort((a, b) => b[1] - a[1])[0] || null;

  return {
    realized: summarizeRealized(realizedTrades, realizedReturns),
    open: summarizeOpen(openTrades),
    markedSignalSequenceReturn: compound(markedReturns),
    markedReturnConvention: "sequential_equal_weight_signal_returns_not_account_equity",
    bySymbol: symbolTotals,
    concentration: {
      largestPositiveSymbol: largestPositive?.[0] ?? null,
      largestPositiveSymbolShare: largestPositive && totalPositiveSymbolReturn > 0
        ? largestPositive[1] / totalPositiveSymbolReturn
        : null
    }
  };
}

export function removeLargestWinner(trades = []) {
  let largestIndex = -1;
  let largestReturn = -Infinity;
  for (let index = 0; index < trades.length; index++) {
    const trade = trades[index];
    const value = Number(trade?.netReturn);
    if (trade?.status === "closed" && Number.isFinite(value) && value > largestReturn) {
      largestIndex = index;
      largestReturn = value;
    }
  }
  return trades.filter((_, index) => index !== largestIndex);
}

function summarizeRealized(trades, returns) {
  const wins = returns.filter((value) => value > 0);
  const losses = returns.filter((value) => value <= 0);
  const grossProfit = sum(wins);
  const grossLoss = Math.abs(sum(losses));
  const averageWin = wins.length ? grossProfit / wins.length : null;
  const averageLoss = losses.length ? grossLoss / losses.length : null;
  return {
    trades: trades.length,
    wins: wins.length,
    losses: losses.length,
    winRate: trades.length ? wins.length / trades.length : null,
    grossReturn: sum(returns),
    compoundReturn: compound(returns),
    expectancy: trades.length ? sum(returns) / trades.length : null,
    averageWin,
    averageLoss,
    payoffRatio: averageWin != null && averageLoss > 0 ? averageWin / averageLoss : null,
    profitFactor: grossLoss > 0 ? grossProfit / grossLoss : null,
    maxDrawdown: maxDrawdown(returns),
    tradeSequenceSharpe: tradeSequenceSharpe(returns),
    sharpeConvention: "mean_trade_return/sample_stdev*sqrt(trades)",
    maxConsecutiveLosses: maxConsecutiveLosses(returns),
    totalTradingCost: sum(trades.map((trade) => finiteOrZero(trade.tradingCost))),
    totalFundingReturn: sum(trades.map((trade) => finiteOrZero(trade.fundingReturn)))
  };
}

function summarizeOpen(trades) {
  const marked = trades.map((trade) => Number(trade.markedReturn)).filter(Number.isFinite);
  return {
    trades: trades.length,
    markedTrades: marked.length,
    averageMarkedReturn: marked.length ? sum(marked) / marked.length : null,
    compoundMarkedReturn: compound(marked),
    totalTradingCost: sum(trades.map((trade) => finiteOrZero(trade.tradingCost))),
    totalFundingReturn: sum(trades.map((trade) => finiteOrZero(trade.fundingReturn)))
  };
}

function summarizeSymbols(trades) {
  const totals = {};
  for (const trade of trades) {
    const symbol = trade.symbol || "UNKNOWN";
    totals[symbol] = (totals[symbol] || 0) + Number(trade.netReturn);
  }
  return totals;
}

function maxDrawdown(returns) {
  if (!returns.length) return null;
  let equity = 1;
  let peak = 1;
  let drawdown = 0;
  for (const value of returns) {
    equity *= 1 + value;
    peak = Math.max(peak, equity);
    drawdown = Math.min(drawdown, equity / peak - 1);
  }
  return drawdown;
}

function tradeSequenceSharpe(returns) {
  if (returns.length < 2) return null;
  const mean = sum(returns) / returns.length;
  const variance = returns.reduce((total, value) => total + (value - mean) ** 2, 0) / (returns.length - 1);
  const deviation = Math.sqrt(variance);
  return deviation > 0 ? mean / deviation * Math.sqrt(returns.length) : null;
}

function maxConsecutiveLosses(returns) {
  let current = 0;
  let maximum = 0;
  for (const value of returns) {
    current = value <= 0 ? current + 1 : 0;
    maximum = Math.max(maximum, current);
  }
  return maximum;
}

function compound(returns) {
  if (!returns.length) return null;
  return returns.reduce((equity, value) => equity * (1 + value), 1) - 1;
}

function finiteOrZero(value) {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : 0;
}

function sum(values) {
  return values.reduce((total, value) => total + value, 0);
}
