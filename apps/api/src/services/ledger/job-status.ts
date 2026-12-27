import type { Db } from "@sumdoor/db/queries/db";
import { exportStatus } from "@sumdoor/db/queries/exports";
import { getImportBatchById } from "@sumdoor/db/queries/import-batches";
import { jobSpace, recomputeStatus } from "@sumdoor/db/queries/job-status";
import { BASE_CURRENCY_RUN_STATUSES, IMPORT_BATCH_STATUSES } from "@sumdoor/db/vocabularies";
import { z } from "zod";

import { type Refused, refused } from "./accounts";
import { DAY_SECONDS, EXPORT_DURATION_SECONDS, exportExpiry } from "./export-contract";
import { vault } from "./export-storage";

export const JOB_INPUT = z.strictObject({
  kind: z.enum(["export", "import", "recompute"]),
  id: z.guid(),
});
export const JOB_STATUS = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("export"),
    status: z.enum(IMPORT_BATCH_STATUSES),
    rowCount: z.int().nullable(),
    expiresAt: z.iso.datetime(),
    signedUrl: z.url().nullable(),
  }),
  z.object({ kind: z.literal("import"), status: z.enum(IMPORT_BATCH_STATUSES), rowCount: z.int() }),
  z.object({
    kind: z.literal("recompute"),
    status: z.enum(BASE_CURRENCY_RUN_STATUSES),
    from: z.string(),
    to: z.string(),
    rowsTotal: z.int(),
    rowsRecomputed: z.int(),
  }),
]);

export const spaceOfJob = jobSpace;

const absent = refused({ code: "FORBIDDEN" });
const unavailable = refused({ code: "SERVICE_UNAVAILABLE", reason: "storage_unavailable" });

export async function readJob(
  db: Db,
  spaceId: string,
  { kind, id }: z.output<typeof JOB_INPUT>,
): Promise<Refused | { ok: true; data: z.output<typeof JOB_STATUS> }> {
  switch (kind) {
    case "import": {
      const batch = await getImportBatchById(db, spaceId, id);
      return batch
        ? { ok: true, data: { kind, status: batch.status, rowCount: batch.rowCount } }
        : absent;
    }
    case "recompute": {
      const run = await recomputeStatus(db, spaceId, id);
      return run ? { ok: true, data: { kind, ...run } } : absent;
    }
    case "export": {
      const row = await exportStatus(db, spaceId, id);
      if (!row) return absent;
      const now = Date.now();
      const expiry = exportExpiry(row.createdAt);
      if (now >= expiry.getTime()) return absent;
      const stale =
        (row.status === "running" || row.status === "pending") &&
        now - Date.parse(row.createdAt) >= EXPORT_DURATION_SECONDS * 1000;
      const status = stale ? "failed" : row.status;
      const data = {
        kind,
        status,
        rowCount: row.rowCount,
        expiresAt: expiry.toISOString(),
        signedUrl: null,
      } as const;
      if (status !== "completed") return { ok: true, data };
      const storage = vault();
      if (!storage || !row.path) return unavailable;
      const seconds = Math.min(DAY_SECONDS, Math.floor((expiry.getTime() - now) / 1000));
      if (seconds < 1) return absent;
      try {
        const signedUrl = await storage.sign(row.path, seconds);
        return { ok: true, data: { ...data, signedUrl } };
      } catch {
        return unavailable;
      }
    }
    default: {
      const exhaustive: never = kind;
      return exhaustive;
    }
  }
}
