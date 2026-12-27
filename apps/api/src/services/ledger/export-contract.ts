import { EXPORT_DURATION_SECONDS } from "@sumdoor/db/queries/exports";
import type { ImportBatchStatus } from "@sumdoor/db/vocabularies";
import { z } from "zod";

export const EXPORT_RESULT = z.strictObject({ rowCount: z.int().nonnegative() });
export const EXPORT_PROCEDURE = "export.build";

export { EXPORT_DURATION_SECONDS };
export const exportDeadline = (createdAt: string) =>
  Date.parse(createdAt) + EXPORT_DURATION_SECONDS * 1000;
const DAY_SECONDS = 24 * 60 * 60;
export const exportExpiry = (createdAt: string) =>
  new Date(Date.parse(createdAt) + 7 * DAY_SECONDS * 1000);

type ExportClock = { status: ImportBatchStatus; createdAt: string; now: number };

export function exportAvailability({ status, createdAt, now }: ExportClock) {
  const expiry = exportExpiry(createdAt);
  if (now >= expiry.getTime()) return null;
  const stale = (status === "running" || status === "pending") && now >= exportDeadline(createdAt);
  const seconds =
    status === "completed"
      ? Math.min(DAY_SECONDS, Math.floor((expiry.getTime() - now) / 1000))
      : null;
  if (seconds === 0) return null;
  return { status: stale ? "failed" : status, expiresAt: expiry.toISOString(), seconds } as const;
}
