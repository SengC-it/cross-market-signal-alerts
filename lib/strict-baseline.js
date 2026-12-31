import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { summarizePerformance } from "./performance.js";
import { replayEmailTrade } from "./trade-replay.js";

export const DEFAULT_COST_SCENARIOS = Object.freeze({ low: 0.0012, primary: 0.002, stress: 0.004 });

export function buildStrictBaseline({
  signals = [],
  candlesBySymbol = new Map(),
  fundingBySymbol = new Map(),
  cutoffTime,
  costRates = DEFAULT_COST_SCENARIOS,
  sourceHashes = {},
  dataWarnings = []
} = {}) {
  const normalized = signals.map(normalizeSignal);
  const unique = [];
  const seen = new Set();
  let duplicateSignals = 0;
  for (const alert of normalized) {
    const key = alert.signal_key;
    if (seen.has(key)) {
      duplicateSignals++;
      continue;
    }
    seen.add(key);
    unique.push(alert);
  }

  const scenarios = {};
  for (const [name, costRate] of Object.entries(costRates)) {
    const trades = unique.map((alert) => {
      const symbol = alert.asset;
      const fundingEvents = fundingBySymbol.has(symbol) ? fundingBySymbol.get(symbol) : null;
      const replay = replayEmailTrade({
        alert,
        candles: candlesBySymbol.get(symbol) || [],
        cutoffTime,
        intervalMs: intervalMilliseconds(alert.interval),
        costRate,
        fundingEvents
      });
      return {
        ...replay,
        strategyId: alert.payload.strategyId || null,
        recommendationScore: finiteOrNull(alert.payload.recommendationScore),
        momentum24h: finiteOrNull(alert.payload.details?.momentum24h),
        relativeStrength: finiteOrNull(alert.payload.details?.relativeStrength),
        volumeMultiple: finiteOrNull(alert.payload.details?.volumeMultiple),
        entryTime: replay.observationStart,
        source: alert.payload.source || null
      };
    });
    scenarios[name] = {
      costRate,
      counts: {
        total: trades.length,
        closed: trades.filter((trade) => trade.status === "closed").length,
        openUnresolved: trades.filter((trade) => trade.status === "open_unresolved").length,
        invalid: trades.filter((trade) => trade.status === "invalid").length
      },
      funding: {
        completeTrades: trades.filter((trade) => trade.fundingStatus === "complete").length,
        incompleteTrades: trades.filter((trade) => trade.fundingStatus !== "complete").length
      },
      performance: summarizePerformance(trades),
      trades
    };
  }

  return {
    generatedAt: new Date().toISOString(),
    cutoffTime: Number(cutoffTime),
    input: {
      signals: signals.length,
      uniqueSignals: unique.length,
      duplicateSignals,
      symbols: [...new Set(unique.map((alert) => alert.asset).filter(Boolean))].sort()
    },
    sourceHashes,
    dataWarnings: [...new Set(dataWarnings)],
    scenarios
  };
}

export function normalizeSignal(signal = {}) {
  if (signal.payload) {
    const asset = signal.asset || signal.payload.asset || signal.payload.symbol || "UNKNOWN";
    const trigger = signal.trigger_time || signal.payload.triggerTime || signal.payload.trigger_time;
    return {
      ...signal,
      signal_key: signal.signal_key || signal.payload.signalKey || `${asset}:${signal.strategy_id || signal.payload.strategyId || "unknown"}:${trigger || "unknown"}`,
      asset,
      interval: signal.interval || signal.payload.interval || "1h",
      payload: { ...signal.payload, asset }
    };
  }

  const symbol = signal.symbol || signal.asset || "UNKNOWN";
  const entryTime = Number(signal.entryTime ?? signal.triggerTime);
  const direction = String(signal.side || signal.direction || "").toLowerCase() === "short" ? "SHORT" : "LONG";
  return {
    signal_key: signal.signalKey || signal.signal_key || `${symbol}:${direction}:${entryTime}`,
    asset: symbol,
    trigger_time: Number.isFinite(entryTime) ? new Date(entryTime).toISOString() : signal.trigger_time,
    ...(signal.sent_at ? { sent_at: signal.sent_at } : {}),
    interval: signal.interval || "1h",
    payload: {
      asset: symbol,
      direction,
      close: signal.entry ?? signal.close,
      executionPlan: signal.executionPlan,
      strategyId: signal.strategyId || signal.strategy_id || null,
      recommendationScore: signal.recommendationScore,
      details: {
        momentum24h: signal.momentum24h,
        relativeStrength: signal.relativeStrength ?? signal.relative,
        volumeMultiple: signal.volumeMultiple
      },
      source: signal.sourceFile || null
    }
  };
}

export async function loadSignalArtifact(filePath) {
  const parsed = JSON.parse(await readFile(filePath, "utf8"));
  const rows = Array.isArray(parsed) ? parsed : parsed.trades || parsed.signals;
  if (!Array.isArray(rows)) throw new Error(`Signal artifact has no trades/signals array: ${filePath}`);
  return rows;
}

export async function loadCachedCandles(cacheDir, symbol) {
  const names = (await readdir(cacheDir))
    .filter((name) => name.startsWith(`${symbol}-`) && name.endsWith(".json"))
    .sort();
  const byTime = new Map();
  for (const name of names) {
    const parsed = JSON.parse(await readFile(path.join(cacheDir, name), "utf8"));
    for (const row of Array.isArray(parsed) ? parsed : []) {
      const candle = parseCachedCandle(row);
      if (Number.isFinite(candle.openTime)) byTime.set(candle.openTime, candle);
    }
  }
  return [...byTime.values()].sort((a, b) => a.openTime - b.openTime);
}

export async function loadFundingEvents(fundingDir, symbol) {
  const names = (await readdir(fundingDir))
    .filter((name) => name.startsWith(`${symbol}-`) && name.endsWith(".json"))
    .sort();
  const events = [];
  for (const name of names) {
    const parsed = JSON.parse(await readFile(path.join(fundingDir, name), "utf8"));
    if (Array.isArray(parsed)) events.push(...parsed);
  }
  return events;
}

function parseCachedCandle(row) {
  const values = Array.isArray(row) ? row : row?.value;
  if (Array.isArray(values)) {
    return {
      openTime: Number(values[0]),
      open: Number(values[1]),
      high: Number(values[2]),
      low: Number(values[3]),
      close: Number(values[4]),
      volume: Number(values[5])
    };
  }
  return {
    openTime: Number(row?.openTime),
    open: Number(row?.open),
    high: Number(row?.high),
    low: Number(row?.low),
    close: Number(row?.close),
    volume: Number(row?.volume)
  };
}

function intervalMilliseconds(interval) {
  const match = /^(\d+)(m|h|d)$/.exec(String(interval || "1h"));
  if (!match) return 3_600_000;
  const value = Number(match[1]);
  return value * (match[2] === "m" ? 60_000 : match[2] === "h" ? 3_600_000 : 86_400_000);
}

function finiteOrNull(value) {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : null;
}
