import { z } from "zod";

export const EXPORT_RESULT = z.strictObject({ rowCount: z.int().nonnegative() });
export const EXPORT_PROCEDURE = "export.build";

// B09/S7, Open questions 7–9. One task deadline also bounds a lost dispatch.
export const EXPORT_DURATION_SECONDS = 30 * 60;
export const DAY_SECONDS = 24 * 60 * 60;
export const exportExpiry = (createdAt: string) =>
  new Date(Date.parse(createdAt) + 7 * DAY_SECONDS * 1000);
