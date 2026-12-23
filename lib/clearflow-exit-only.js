// Carry forward only symbols covered by notifications before the pause.
// A suppressed legacy "unchanged" row can still represent an earlier email.
export function exitOnlyState(previous, decision) {
  const prior = previous?.diagnostics || {};
  const live = prior.trackedSymbols ?? (previous?.email_status === "sent" ||
    previous?.email_status === "sending" || prior.event === "unchanged"
    ? previous.targets.map(t => t.symbol) : []);
  const unresolved = ["pending", "failed", "sending"].includes(previous?.email_status)
    ? prior.noticeExits ?? prior.exits ?? [] : [];
  const active = new Set(decision.targets.map(t => t.symbol));
  const entries = ["sent","sending"].includes(previous?.email_status) ? prior.noticeEntries || [] : [];
  const tracked = [...new Set([...live, ...entries, ...unresolved])];
  return {
    trackedSymbols: tracked.filter(s => active.has(s)),
    noticeExits: tracked.filter(s => !active.has(s))
  };
}

export function exitOnlyEmail(run) {
  const exits = run.diagnostics.noticeExits ?? run.diagnostics.exits ?? [];
  if (!exits.length) return null;
  const time = new Date(run.rebalance_time).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" });
  return {
    subject: `[${run.model_id}][PAPER] 模型退出提醒｜${exits.join(" / ")}`,
    text: [`${run.model_id} · ${time}（北京时间）`, `退出观察标的：${exits.join("、")}`,
      "仅跟踪此前通知过的标的，未连接实际持仓，未执行交易。"].join("\n"),
    idempotencyKey: run.model_id + "/exit/" + run.rebalance_time
  };
}

export function notifiedTargets(run) {
  if (run.diagnostics?.noticeEntries?.length) return [...run.targets, ...run.diagnostics.noticeExits.map(symbol => ({symbol, side:"EXIT", targetWeight:0}))];
  return run.diagnostics?.noticeExits?.map(symbol => ({ symbol, side: "EXIT", targetWeight: 0 })) ?? run.targets;
}
