import { runSignalBatch, runSignalScan } from "../lib/scanner.js";
import { runReviewRecovery } from "../lib/review-recovery.js";
import { isAuthorizedRequest, setPrivateResponseHeaders } from "../lib/api-auth.js";
import { runV31PaperScan } from "../lib/v3-paper.js";
import { runV33PaperScan } from "../lib/v3-3-paper.js";
import { runV34PaperScan } from "../lib/v3-4-paper.js";
import { runFundingCarryPaperScan } from "../lib/funding-carry-paper.js";
import { runFundingCarryV2PaperScan } from "../lib/funding-carry-v2-paper.js";
import { runDailyChannelScan } from "../lib/daily-channel-alerts.js";
import { scanCandidate, scanDailyCandidates } from "../lib/candidate-scan.js";
import { sendSignalNotices } from "../lib/signal-notices.js";

export const config = {
  maxDuration: 60
};

const ENABLED_CRON_GROUPS = new Set([
  "daily-channel-alerts",
  "dynamic-spot",
  "dynamic-weak-spot",
  "review",
  "v3-paper",
  "v3-3-paper",
  "v3-4-paper",
  "funding-carry-paper",
  "funding-carry-v2-paper"
]);

export default async function handler(req, res) {
  setPrivateResponseHeaders(res);
  if (!isAuthorizedRequest(req)) {
    console.warn("Unauthorized cron request", {
      hasAuthorizationHeader: Boolean(req.headers.authorization),
      hasQuerySecret: Boolean(req.query?.secret),
      queryKeys: Object.keys(req.query || {}).filter((key) => key !== "secret")
    });
    res.status(401).json({ ok: false, error: "unauthorized" });
    return;
  }

  try {
    if (req.query?.quick === "1") {
      res.status(200).json({ ok: true, mode: "quick", message: "cron endpoint reachable" });
      return;
    }

    const requestedGroups = parseCronGroups(req.query || {});
    const groups = requestedGroups.filter((group) => ENABLED_CRON_GROUPS.has(group));
    const skippedGroups = requestedGroups.filter((group) => !ENABLED_CRON_GROUPS.has(group));
    if (!groups.length) {
      res.status(200).json({
        ok: true,
        mode: "skipped_no_enabled_groups",
        requestedGroups,
        skippedGroups,
        enabledGroups: [...ENABLED_CRON_GROUPS]
      });
      return;
    }

    const paperGroups = groups.filter((group) =>
      group === "v3-paper"
      || group === "v3-3-paper"
      || group === "v3-4-paper"
      || group === "funding-carry-paper"
      || group === "funding-carry-v2-paper"
    );
    if (groups.includes("daily-channel-alerts")) {
      if (groups.length !== 1) {
        res.status(400).json({ ok: false, error: "daily_channel_must_run_as_a_dedicated_group" });
        return;
      }
      const result = await runDailyChannelScan({ dryRun: req.query?.dryRun === "1", activation: req.query?.activation === "1" });
      const ok = !["market_data_incomplete", "email_not_accepted", "signal_expired_during_scan"].includes(result.status);
      res.status(ok ? 200 : 503).json({ ...result, ok });
      return;
    }
    if (paperGroups.length && groups.length > 1) {
      res.status(400).json({
        ok: false,
        error: "paper_model_must_run_as_a_dedicated_group"
      });
      return;
    }

    if (groups.includes("review") && groups.length > 1) {
      res.status(400).json({
        ok: false,
        error: "review_must_run_as_a_dedicated_group"
      });
      return;
    }

    if (groups[0] === "review") {
      const result = await runReviewRecovery({ dryRun: req.query?.dryRun === "1" });
      res.status(200).json({ ok: true, skippedGroups, ...result });
      return;
    }

    if (groups[0] === "v3-paper") {
      const result = await runV31PaperScan({ dryRun: req.query?.dryRun === "1" });
      const dry = req.query?.dryRun === "1";
      [result.candidate, result.riskVariant, result.dailyCandidates] = await Promise.all([
        scanCandidate(result, dry), scanCandidate(result, dry, {}, true),
        scanDailyCandidates(dry || result.durationMs > 35000)
      ]);
      res.status(200).json({ ok: true, skippedGroups, ...result });
      return;
    }

    if (groups[0] === "v3-3-paper") {
      const result = await runV33PaperScan({ dryRun: req.query?.dryRun === "1" });
      res.status(200).json({ ok: true, skippedGroups, ...result });
      return;
    }

    if (groups[0] === "v3-4-paper") {
      const result = await runV34PaperScan({ dryRun: req.query?.dryRun === "1" });
      res.status(200).json({ ok: true, skippedGroups, ...result });
      return;
    }

    if (groups[0] === "funding-carry-paper") {
      const result = await runFundingCarryPaperScan({ dryRun: req.query?.dryRun === "1" });
      res.status(200).json({ ok: true, skippedGroups, ...result });
      return;
    }

    if (groups[0] === "funding-carry-v2-paper") {
      const result = await runFundingCarryV2PaperScan({ dryRun: req.query?.dryRun === "1" });
      const dry = req.query?.dryRun === "1";
      [result.candidate, result.carryVariant] = await Promise.all([
        scanCandidate(result, dry), scanCandidate(result, dry, {}, true)
      ]);
      res.status(200).json({ ok: true, skippedGroups, ...result });
      return;
    }

    const started = Date.now();
    const result = groups.length > 1
      ? await runSignalBatch({ dryRun: req.query?.dryRun === "1", groups })
      : await runSignalScan({
        dryRun: req.query?.dryRun === "1",
        group: groups[0] || "all"
      });
    const notices = groups.includes("dynamic-weak-spot") && Date.now() - started < 35000
      ? await sendSignalNotices(req.query?.dryRun === "1") : undefined;
    res.status(200).json({ ok: true, skippedGroups, ...result, notices });
  } catch (error) {
    console.error(error);
    res.status(500).json({
      ok: false,
      error: error instanceof Error ? error.message : String(error)
    });
  }
}

export function parseCronGroups(query) {
  if (query?.groups) {
    return String(query.groups)
      .split(",")
      .map((group) => group.trim())
      .filter(Boolean);
  }
  if (query?.group) return [String(query.group).trim()].filter(Boolean);
  return ["all"];
}
