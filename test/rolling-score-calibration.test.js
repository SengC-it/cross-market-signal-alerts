import assert from "node:assert/strict";
import test from "node:test";

import { createRollingScoreCalibrator } from "../lib/rolling-score-calibration.js";

test("calibration ranks against prior same-key observations and inserts current only afterward", () => {
  const calibrator = createRollingScoreCalibrator({ minSamples: 2 });
  assert.equal(calibrator.observe("continuation:LONG", 10), 0.5);
  assert.equal(calibrator.observe("continuation:LONG", 20), 0.5);
  assert.equal(calibrator.observe("continuation:LONG", 30), 1);
  assert.equal(calibrator.observe("continuation:LONG", 5), 0);
});

test("calibration histories are isolated by strategy and direction", () => {
  const calibrator = createRollingScoreCalibrator({ minSamples: 1 });
  assert.equal(calibrator.observe("continuation:LONG", 10), 0.5);
  assert.equal(calibrator.observe("reversal:SHORT", 100), 0.5);
  assert.equal(calibrator.observe("continuation:LONG", 20), 1);
  assert.equal(calibrator.observe("reversal:SHORT", 50), 0);
});

test("ties receive their mid-rank instead of an optimistic maximum", () => {
  const calibrator = createRollingScoreCalibrator({ minSamples: 2 });
  calibrator.observe("pullback:LONG", 10);
  calibrator.observe("pullback:LONG", 10);
  assert.equal(calibrator.observe("pullback:LONG", 10), 0.5);
});
