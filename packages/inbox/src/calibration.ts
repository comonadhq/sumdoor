import { AUTO_MATCH_FLOOR, CALIBRATED_FLOOR, CALIBRATION, SUGGESTED_FLOOR } from "./thresholds";

interface Decision {
  id: string;
  confidence: number;
  status: "confirmed" | "declined";
}

interface Checkpoint {
  suggestedFloor: number;
  lastDecisionId: string | null;
  labelCount?: number;
}

export function calibrate(labels: readonly Decision[], previous?: Checkpoint) {
  const lastDecisionId = labels.at(-1)?.id ?? null;
  if (labels.length < CALIBRATION.minimum) {
    return { suggestedFloor: SUGGESTED_FLOOR, autoMatchFloor: AUTO_MATCH_FLOOR, lastDecisionId };
  }
  const start = previous?.suggestedFloor ?? SUGGESTED_FLOOR;
  let suggestedFloor = start;
  if (
    previous?.lastDecisionId !== lastDecisionId ||
    (previous.labelCount !== undefined && previous.labelCount !== labels.length)
  ) {
    const errors = (floor: number) =>
      labels.reduce(
        (sum, label) => sum + Number(label.confidence >= floor !== (label.status === "confirmed")),
        0,
      );
    let best = errors(start);
    for (let floor = CALIBRATED_FLOOR.min; floor <= CALIBRATED_FLOOR.max; floor++) {
      const loss = errors(floor);
      if (
        loss < best ||
        (loss === best && Math.abs(floor - start) < Math.abs(suggestedFloor - start))
      ) {
        best = loss;
        suggestedFloor = floor;
      }
    }
    suggestedFloor = Math.max(
      start - CALIBRATION.step,
      Math.min(start + CALIBRATION.step, suggestedFloor),
    );
  }
  const autoMatchFloor = Math.max(
    CALIBRATION.autoMin,
    Math.min(CALIBRATION.autoMax, suggestedFloor + CALIBRATION.offset),
  );
  return { suggestedFloor, autoMatchFloor, lastDecisionId };
}
