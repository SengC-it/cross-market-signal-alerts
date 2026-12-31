import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  assessFundingCarryV2Integrity,
  canonicalFundingWindow
} from "./funding-carry-v2-integrity-2026-11-06.mjs";

test("a prior open target and a new candidate use one window, regardless of side", () => {
  const nextFundingTime = 1791993600000;
  const prior = { symbol: "BATUSDT", nextFundingTime, side: "LONG", fundingWindowKey: `BATUSDT:${nextFundingTime}` };
  const candidate = { symbol: "BATUSDT", nextFundingTime, side: "SHORT" };
  const oldExclusions = new Set([`${prior.symbol}:${prior.fundingWindowKey}`]);
  const canonicalExclusions = new Set([canonicalFundingWindow(prior)]);
  assert.equal(oldExclusions.has(canonicalFundingWindow(candidate)), false);
  assert.equal(canonicalExclusions.has(canonicalFundingWindow(candidate)), true);
  assert.equal(canonicalExclusions.has(canonicalFundingWindow({ ...candidate, nextFundingTime: nextFundingTime + 1 })), false);
  assert.equal(canonicalExclusions.has(canonicalFundingWindow({ ...candidate, symbol: "GTCUSDT" })), false);
});

test("window identity fails closed on missing, coerced or conflicting settlement data", () => {
  assert.throws(() => canonicalFundingWindow({ symbol: "BATUSDT" }), /settlement timestamp/);
  assert.throws(() => canonicalFundingWindow({ symbol: "BATUSDT", nextFundingTime: "1791993600000" }), /settlement timestamp/);
  assert.throws(() => canonicalFundingWindow({ symbol: "BATUSDT", nextFundingTime: 1791993600000, fundingWindowKey: "GTCUSDT:1791993600000" }), /Conflicting/);
});

test("the frozen audit proves the exclusion mismatch and the forward chronology gap", () => {
  const bytes = readFileSync(new URL("../audit/evidence/production-snapshot.json", import.meta.url));
  assert.equal(createHash("sha256").update(bytes).digest("hex"), "100d7e65db1f11297e4614b85fbf87368cfd73bc6fa930c3a78195d409310f95");
  const snapshot = JSON.parse(bytes);
  // Snapshot row order may differ from availability order.
  snapshot.paper.reverse();
  const { windowIdentity, chronology, recordedContributionSensitivity } = assessFundingCarryV2Integrity(snapshot);
  assert.equal(windowIdentity.extraLegs, 12);
  assert.equal(windowIdentity.extraLegsWithLegacyDoublePrefixInExclusions, 12);
  assert.equal(windowIdentity.earliestRecordedLegReviewed, 28);
  assert.equal(chronology.assumedEntryBeforeGenerationLegs, 41);
  assert.equal(chronology.recordedExitBeforeCreationLegs, 1);
  assert.equal(chronology.settlementAtOrBeforeFirstFullHourAfterAvailabilityLegs, 14);
  assert.ok(Math.abs(recordedContributionSensitivity.earliestRecordedLegPerWindowSum - 0.007912609176724051) < 1e-12);
  assert.equal(recordedContributionSensitivity.largestRepeatedWindow.key, "GTCUSDT:1791129600000");
});
