import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const MODEL_ID = "funding_carry_perp_reversion_ema100_v2";
const SNAPSHOT = new URL("../audit/evidence/production-snapshot.json", import.meta.url);
const HOUR_MS = 3_600_000;

export function canonicalFundingWindow({ symbol, nextFundingTime, fundingWindowKey }) {
  if (typeof symbol !== "string" || !/^[A-Z0-9]+USDT$/.test(symbol)
    || !Number.isSafeInteger(nextFundingTime) || nextFundingTime <= 0) {
    throw new Error("Missing exact Binance USDT symbol or funding settlement timestamp");
  }
  const key = `${symbol}:${nextFundingTime}`;
  if (fundingWindowKey !== undefined && fundingWindowKey !== key) {
    throw new Error(`Conflicting funding-window key for ${key}`);
  }
  return key;
}

function time(value, field) {
  const ms = typeof value === "string" ? Date.parse(value) : NaN;
  if (!Number.isFinite(ms)) throw new Error(`Missing or invalid ${field}`);
  return ms;
}

function recordedLegs(run) {
  const created = time(run.created_at, "created_at");
  const generated = time(run.diagnostics?.generatedAt, "diagnostics.generatedAt");
  const sent = run.email_status === "sent" ? time(run.email_sent_at, "email_sent_at") : null;
  const available = Math.max(created, generated, sent ?? 0);
  const nextFullHour = (Math.floor(available / HOUR_MS) + 1) * HOUR_MS;
  const completed = run.review?.status === "reviewed";
  const positions = run.review?.positions ?? [];
  if (new Set(run.targets.map((target) => target.symbol)).size !== run.targets.length
    || (completed && positions.length !== run.targets.length)) {
    throw new Error("Cannot uniquely reconcile the archived targets and reviewed positions");
  }
  return run.targets.map((target) => {
    const key = canonicalFundingWindow(target);
    const entry = time(target.entryTime, "target.entryTime");
    const position = positions.filter((item) => item.symbol === target.symbol && item.side === target.side);
    if (completed && (position.length !== 1 || position[0].status !== "reviewed"
      || !Number.isFinite(position[0].netContribution)
      || time(position[0].entryTime, "reviewed position.entryTime") !== entry)) {
      throw new Error(`Cannot reconcile the reviewed position for ${key}`);
    }
    const exit = completed ? time(position[0].exitTime, "reviewed position.exitTime") : null;
    const excluded = run.diagnostics?.excludedFundingWindows;
    if (!Array.isArray(excluded)) throw new Error(`Missing archived excluded funding windows for ${key}`);
    return {
      key, entry, exit, created, generated, sent, nextFullHour,
      referenceEqualsReviewedEntry: completed && target.referencePrice === position[0].entryPrice,
      settlementAtOrBeforeNextFullHour: target.nextFundingTime <= nextFullHour,
      recordedLegacyDoublePrefix: excluded.includes(`${target.symbol}:${key}`) && !excluded.includes(key),
      netContribution: completed ? position[0].netContribution : null
    };
  });
}

export function assessFundingCarryV2Integrity(snapshot) {
  if (!Array.isArray(snapshot.paper)) throw new Error("Missing paper records in audit snapshot");
  const runs = snapshot.paper.filter((run) => run.model_id === MODEL_ID && run.targets?.length);
  if (!runs.length) throw new Error("No active Funding Carry V2 paper rows in audit snapshot");
  const legs = runs.flatMap(recordedLegs).sort((a, b) => a.created - b.created || a.entry - b.entry);
  const byWindow = new Map();
  for (const leg of legs) {
    if (!byWindow.has(leg.key)) byWindow.set(leg.key, []);
    byWindow.get(leg.key).push(leg);
  }
  const windows = [...byWindow.values()];
  const repeated = windows.flatMap((group) => group.slice(1));
  const reviewed = legs.filter((leg) => leg.netContribution !== null);
  const firstReviewed = windows.map(([first]) => first).filter((leg) => leg.netContribution !== null);
  const contribution = (items) => items.reduce((sum, leg) => sum + (leg.netContribution ?? 0), 0);
  const recordedTotal = contribution(reviewed);
  const firstOnly = contribution(firstReviewed);
  const largestRepeatedWindow = windows.filter((group) => group.length > 1)
    .sort((a, b) => contribution(b) - contribution(a))[0];
  const entryLeadMinutes = legs.map((leg) => (leg.generated - leg.entry) / 60_000).sort((a, b) => a - b);

  return {
    snapshotAt: snapshot.snapshot_at,
    modelId: MODEL_ID,
    activeRuns: runs.length,
    reviewedRuns: runs.filter((run) => run.review?.status === "reviewed").length,
    windowIdentity: {
      totalLegs: legs.length,
      uniqueWindows: windows.length,
      repeatedWindows: windows.filter((group) => group.length > 1).length,
      extraLegs: repeated.length,
      extraLegsWithLegacyDoublePrefixInExclusions: repeated.filter((leg) => leg.recordedLegacyDoublePrefix).length,
      reviewedLegs: reviewed.length,
      earliestRecordedLegReviewed: firstReviewed.length
    },
    chronology: {
      assumedEntryBeforeGenerationLegs: legs.filter((leg) => leg.entry < leg.generated).length,
      assumedEntryBeforeCreationLegs: legs.filter((leg) => leg.entry < leg.created).length,
      generatedMinutesAfterAssumedEntry: { min: entryLeadMinutes[0], max: entryLeadMinutes.at(-1) },
      emailSentLegs: legs.filter((leg) => leg.sent !== null).length,
      assumedEntryBeforeEmailSentLegs: legs.filter((leg) => leg.sent !== null && leg.entry < leg.sent).length,
      recordedExitBeforeCreationLegs: reviewed.filter((leg) => leg.exit < leg.created).length,
      reviewedEntryPriceEqualsArchivedReferenceLegs: reviewed.filter((leg) => leg.referenceEqualsReviewedEntry).length,
      settlementAtOrBeforeFirstFullHourAfterAvailabilityLegs: legs.filter((leg) => leg.settlementAtOrBeforeNextFullHour).length
    },
    recordedContributionSensitivity: {
      reviewedLegsSum: recordedTotal,
      earliestRecordedLegPerWindowSum: firstOnly,
      difference: recordedTotal - firstOnly,
      largestRepeatedWindow: largestRepeatedWindow ? {
        key: largestRepeatedWindow[0].key,
        reviewedLegsSum: contribution(largestRepeatedWindow),
        extraReviewedLegsSum: contribution(largestRepeatedWindow.slice(1)),
        shareOfRecordedTotal: recordedTotal !== 0 ? contribution(largestRepeatedWindow) / recordedTotal : null
      } : null
    },
    limitation: "Archived modeled contribution only. No trades replayed, fills inferred, returns corrected, or deployment gate evaluated."
  };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const bytes = readFileSync(SNAPSHOT);
  const snapshotSha256 = createHash("sha256").update(bytes).digest("hex");
  const report = assessFundingCarryV2Integrity(JSON.parse(bytes));
  console.log(JSON.stringify({ snapshotSha256, ...report }, null, 2));
}
