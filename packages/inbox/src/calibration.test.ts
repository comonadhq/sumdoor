import { expect, test } from "bun:test";

import { calibrate } from "./calibration";

function decisions(count: number, status: "confirmed" | "declined", confidence: number) {
  return Array.from({ length: count }, (_, index) => ({
    id: String(index + 1),
    status,
    confidence,
  }));
}

test("[control:MATCH-FLOOR] a decision window moves once and falls back below 20 pairs", () => {
  const previous = { suggestedFloor: 700, lastDecisionId: "19" };
  const nineteen = decisions(19, "declined", 950);
  expect(calibrate(nineteen, previous)).toEqual({
    suggestedFloor: 600,
    autoMatchFloor: 900,
    lastDecisionId: "19",
  });
  expect(calibrate(decisions(20, "declined", 950), previous).suggestedFloor).toBe(700);
  const twenty = decisions(20, "declined", 849);
  const next = calibrate(twenty, previous);
  expect(next).toEqual({ suggestedFloor: 730, autoMatchFloor: 950, lastDecisionId: "20" });
  expect(calibrate(twenty, next)).toEqual(next);
  expect(calibrate(nineteen, next)).toEqual(calibrate(nineteen));
  expect(calibrate(twenty, { ...previous, suggestedFloor: 845 })).toMatchObject({
    suggestedFloor: 850,
    autoMatchFloor: 950,
  });
  const lower = decisions(20, "confirmed", 550);
  expect(calibrate(lower)).toMatchObject({ suggestedFloor: 570, autoMatchFloor: 880 });
  expect(calibrate(lower, { ...previous, suggestedFloor: 565 })).toMatchObject({
    suggestedFloor: 550,
    autoMatchFloor: 880,
  });
  expect(calibrate(decisions(20, "declined", 608))).toMatchObject({
    suggestedFloor: 609,
    autoMatchFloor: 909,
  });
});
