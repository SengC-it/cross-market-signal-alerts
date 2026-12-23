import assert from "node:assert/strict";
import { runDailyChannelScan, renderDailyChannelEmail } from "../lib/daily-channel-alerts.js";
import { DAILY_CHANNEL_POLICY as POLICY } from "../lib/daily-channel-policy.js";
import cronHandler from "../api/cron.js";

const DAY = 86_400_000;
const now = Date.parse("2026-10-25T00:05:00Z");
const day = Math.floor(now / DAY) * DAY;
const daily = Array.from({ length: 128 }, (_, i) => ({ openTime: day - (128 - i) * DAY,
  open: 100, high: 101, low: 99, close: 100, quoteVolume: 1e8 }));
daily[127] = { ...daily[127], high: 103, close: 102 };
function fixture(extra = {}) {
  const rows = new Map();
  const sent = [];
  let writes = 0;
  const key = (id, time) => `${id}/${new Date(time).toISOString()}`;
  const deps = { profitGate:async()=>({passed:true}), settleDaily:async()=>{}, configured: () => true, clock: () => now,
    getSymbols: async () => ["AAVEUSDT", "ADAUSDT", "ALGOUSDT"], getCandles: async () => daily,
    getBook: async () => ({ asks: [["102.1", "1000"]], T: now }),
    fetchRun: async ({ modelId, rebalanceTime }) => rows.get(key(modelId, rebalanceTime)) || null,
    fetchRuns: async () => [],
    recordRun: async (r) => { writes++; if (!rows.has(key(r.model_id, r.rebalance_time))) rows.set(key(r.model_id, r.rebalance_time), structuredClone(r)); },
    claimEmail: async ({ modelId, rebalanceTime }) => {
      const row = rows.get(key(modelId, rebalanceTime));
      if (!row || row.email_status !== "pending") return null;
      row.email_status = "sending";
      return structuredClone(row);
    },
    updateEmail: async ({ modelId, rebalanceTime, emailStatus, sentAt, emailResult }) => {
      const row = rows.get(key(modelId, rebalanceTime));
      Object.assign(row, { email_status: emailStatus, email_sent_at: sentAt, email_result: emailResult });
    },
    sendEmail: async (email) => { sent.push(email); return { messageId: "test-accepted", accepted: ["recipient"] }; },
    ...extra };
  return { deps, rows, sent, writes: () => writes };
}
let f = fixture();
const dry = await runDailyChannelScan({ dryRun: true }, f.deps);
assert.equal(dry.entries.length, 2);
assert.equal(dry.fresh, true);
assert.equal(f.writes(), 0);
assert.equal(f.sent.length, 0);
assert(dry.entries.every((e) => e.quoteObservedAt >= e.signalCandleClosedAt));
assert(dry.entries.every((e) => e.stopLoss < e.referencePrice && e.referencePrice < e.takeProfit));
const concurrent = await Promise.all([runDailyChannelScan({}, f.deps), runDailyChannelScan({}, f.deps)]);
assert.equal(concurrent.filter((r) => r.emailed).length, 1);
assert.equal(f.sent.length, 1, "atomic claim prevents concurrent duplicate emails");
const saved = [...f.rows.values()][0];
assert.equal(saved.targets.length, 0, "notifications must not create assumed trades");
assert.equal(saved.capital_weight, 0);
assert.equal(saved.review.status, "not_applicable");
assert(f.sent[0].text.includes("尚未证明稳定盈利"));
assert(f.sent[0].text.includes("不是成交价"));
assert.equal((await runDailyChannelScan({}, f.deps)).emailed, false);

f = fixture({ clock: () => day + 2 * 3_600_000, getSymbols: async () => { throw Error("must not fetch stale signals"); } });
assert.equal((await runDailyChannelScan({}, f.deps)).status, "outside_signal_window");
f = fixture({ configured: () => false });
await assert.rejects(runDailyChannelScan({}, f.deps), /durable storage/);
f = fixture({ getCandles: async () => daily.slice(0, -1) });
assert.equal((await runDailyChannelScan({}, f.deps)).status, "market_data_incomplete");
assert.equal(f.sent.length, 0);
f = fixture({ getBook: async () => ({ asks: [["110", "1000"]], T: now }) });
assert.equal((await runDailyChannelScan({}, f.deps)).status, "no_new_signals");
f = fixture({ getBook: async () => ({ asks: [["102.1", "1000"]], T: now - 31_000 }) });
assert.equal((await runDailyChannelScan({}, f.deps)).status, "no_new_signals");
f = fixture({ fetchRuns: async () => [{ email_status: "sent", diagnostics: { entries: [
  { asset: "AAVEUSDT", entryKey: "one", reservedUntil: now + DAY },
  { asset: "ADAUSDT", entryKey: "two", reservedUntil: now + DAY }
] } }] });
assert.equal((await runDailyChannelScan({}, f.deps)).status, "no_new_signals", "reserve at most two simultaneous alerts");
const exiting = daily.map((d) => ({ ...d }));
exiting[127] = { ...exiting[127], close: 98, low: 97 };
f = fixture({ getCandles: async () => exiting, fetchRuns: async () => [{ email_status: "sent", diagnostics: { entries: [
  { asset: "AAVEUSDT", entryKey: "one", reservedUntil: now + DAY }
] } }] });
const exited = await runDailyChannelScan({}, f.deps);
assert.equal(exited.exits, 1);
assert.equal(exited.entries, 0);
assert(f.sent[0].text.includes("日线跌破10日通道退出提醒"));

f = fixture({ sendEmail: async () => ({ skipped: true, reason: "missing_email_provider" }) });
assert.equal((await runDailyChannelScan({}, f.deps)).emailed, false);
assert.equal([...f.rows.values()][0].email_status, "failed");
f = fixture({ sendEmail: async () => { throw Error("SMTP acceptance uncertain"); } });
await assert.rejects(runDailyChannelScan({}, f.deps), /SMTP/);
assert.equal([...f.rows.values()][0].email_status, "failed");
assert.equal((await runDailyChannelScan({}, f.deps)).emailed, false, "uncertain delivery cannot auto-resend");
f = fixture();
await runDailyChannelScan({ activation: true }, f.deps);
await runDailyChannelScan({ activation: true }, f.deps);
assert.equal(f.sent.length, 1, "activation confirmation is sent once");
assert(f.sent[0].subject.includes("已启用"));
assert(renderDailyChannelEmail([...f.rows.values()][0]).text.includes("没有当前入场信号"));
assert.equal(POLICY.validation.trades, 24);
function response() {
  return { statusCode: null, body: null, setHeader() {}, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; } };
}
const oldSecret = process.env.CRON_SECRET;
process.env.CRON_SECRET = "daily-channel-test-only";
let res = response();
await cronHandler({ headers: {}, query: { group: "daily-channel-alerts", activation: "1" } }, res);
assert.equal(res.statusCode, 401);
res = response();
await cronHandler({ headers: { authorization: "Bearer daily-channel-test-only" }, query: { groups: "daily-channel-alerts,dynamic-spot" } }, res);
assert.equal(res.statusCode, 400);
if (oldSecret === undefined) delete process.env.CRON_SECRET; else process.env.CRON_SECRET = oldSecret;
console.log("daily-channel alerts: freshness, drift, capacity, exits, atomic delivery, dry-run and zero assumed trades passed");
