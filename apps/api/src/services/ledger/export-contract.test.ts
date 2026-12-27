import { expect, test } from "bun:test";

import { exportAvailability } from "./export-contract";

test("[control:B09-S7-CLOCK] only a completed export has a signing window, bounded by both deadlines", () => {
  const createdAt = "2026-12-27T12:00:00.000Z";
  const start = Date.parse(createdAt);
  const expiresAt = "2027-01-03T12:00:00.000Z";
  const end = Date.parse(expiresAt);
  for (const status of ["pending", "running", "failed", "completed"] as const) {
    const read = (now: number) => exportAvailability({ createdAt, status, now });
    expect(read(start)).toEqual({
      status,
      expiresAt,
      seconds: status === "completed" ? 86400 : null,
    });
    expect(read(start + 1800000)?.status).toBe(status === "completed" ? "completed" : "failed");
    expect(read(end - 1000)?.seconds).toBe(status === "completed" ? 1 : null);
    expect(read(end)).toBeNull();
  }
});
