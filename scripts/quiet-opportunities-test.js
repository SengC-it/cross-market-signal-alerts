import assert from "node:assert/strict";
import { runClearflow14Scan } from "../lib/clearflow-14.js";
import { runClearflowScan } from "../lib/clearflow-180.js";
import { exitOnlyState, exitOnlyEmail, notifiedTargets } from "../lib/clearflow-exit-only.js";
import { buildUnifiedPerformance } from "../lib/unified-performance.js";
import { routeLiveSignals } from "../lib/production-signal-policy.js";

const now = Date.UTC(2026, 11, 12);
const day = 86400000;
const data = new Map([["BTCUSDT", new Map(Array.from({ length: 105 }, (_, i) =>
  [now - i * day, { close: 100 + i }]))]]);
const prior = { email_status: "sent", targets: [{ symbol: "OLDUSDT", targetWeight: 0.1 }] };
const next = { targets: [{ symbol: "NEWUSDT", targetWeight: 0.1 }] };
assert.deepEqual(exitOnlyState(null, next).noticeExits, []);
const mixed = exitOnlyState(prior, next);
assert.deepEqual(mixed.noticeExits, ["OLDUSDT"]);
assert.deepEqual(mixed.trackedSymbols, []);
const sent = { ...next, diagnostics: mixed, email_status: "sent" };
assert.deepEqual(exitOnlyState(sent, { targets: [] }).noticeExits, []);
assert.deepEqual(exitOnlyState({ ...sent, email_status: "failed" }, next).noticeExits, ["OLDUSDT"]);
assert.deepEqual(notifiedTargets(sent), [{ symbol: "OLDUSDT", side: "EXIT", targetWeight: 0 }]);
assert.deepEqual(exitOnlyState({ ...prior, email_status: "suppressed", diagnostics: { event: "unchanged" } }, next).noticeExits, ["OLDUSDT"]);
assert.equal(exitOnlyEmail({ diagnostics: { entries: ["NEWUSDT"] } }), null);

for (const scan of [runClearflow14Scan, runClearflowScan]) {
  let row;
  const mail = [];
  const deps = {
    configured: () => true, fetchRun: async () => row, previousRun: async () => prior,
    marketData: async () => ({ data, symbolsScanned: 1 }), record: async run => { row = run; },
    claim: async () => row.email_status === "pending" ? row : null,
    send: async msg => { mail.push(msg); return { id: "fixture" }; },
    updateEmail: async r => { row.email_status = r.emailStatus; }
  };
  const preview = await scan({ now, dryRun: true }, deps);
  assert.match(preview.emailPreview.text, /OLDUSDT/);
  assert.equal(mail.length, 0);
  await scan({ now }, deps);
  await scan({ now }, deps);
  assert.equal(mail.length, 1);
  assert.match(mail[0].text, /OLDUSDT/);
  row = { ...row, ...next, email_status: "pending", diagnostics: { entries: ["NEWUSDT"], exits: [] } };
  await scan({ now }, deps);
  assert.equal(row.email_status, "suppressed");
  assert.equal(mail.length, 1);
  row = { ...row, email_status: "pending", diagnostics: { ...mixed, entries: ["NEWUSDT"] } };
  await scan({ now }, deps);
  assert.equal(mail.length, 2);
  assert.doesNotMatch(JSON.stringify(mail[1]), /NEWUSDT|新增买入/);
  assert.match(mail[1].text, /OLDUSDT/);
}
const routed = routeLiveSignals({ observationEmailEnabled: true, strengthObservationEmailEnabled: true,
  candidates: [{ strategy_id: "dynamic_relative_weakness_breakdown", alertTier: "trade" }] });
assert.equal(routed.shadowOnlySignals.length, 1);
assert.equal(routed.emailEligibleSignals.length, 0);
const board = buildUnifiedPerformance([], []).all;
assert.equal(board.find(r => r.name === "Funding Carry V2").policy, "模拟观察邮件");
assert.equal(board.find(r => r.name === "20/10 日通道").policy, "人工关注邮件");
console.log("Exit-only Clearflow, shadow SHORT and unchanged mail policies passed");
