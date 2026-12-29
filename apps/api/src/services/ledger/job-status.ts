import type { Db } from "@sumdoor/db/queries/db";
import { exportStatus } from "@sumdoor/db/queries/exports";
import { getImportBatchById } from "@sumdoor/db/queries/import-batches";
import { jobSpace, recomputeStatus } from "@sumdoor/db/queries/job-status";
import {
  BASE_CURRENCY_RUN_STATUSES,
  IMPORT_BATCH_STATUSES,
  RULE_RUN_STATUSES,
} from "@sumdoor/db/vocabularies";
import { z } from "zod";

import { ruleRunSpace, ruleRunStatus } from "../enrichment/read-contracts";
import { type Refused, refused } from "./accounts";
import { exportAvailability } from "./export-contract";
import { vault } from "./export-storage";
import { importStatus } from "./import-contract";

export const JOB_INPUT = z.strictObject({
  kind: z.enum(["export", "import", "recompute", "rule_run"]),
  id: z.guid(),
});
export const JOB_STATUS = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("rule_run"), status: z.enum(RULE_RUN_STATUSES) }),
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

export function spaceOfJob(db: Db, { kind, id }: z.output<typeof JOB_INPUT>) {
  return kind === "rule_run" ? ruleRunSpace(db, id) : jobSpace(db, { kind, id });
}

const absent = refused({ code: "FORBIDDEN" });
const unavailable = refused({ code: "SERVICE_UNAVAILABLE", reason: "storage_unavailable" });

export async function readJob(
  db: Db,
  spaceId: string,
  { kind, id }: z.output<typeof JOB_INPUT>,
): Promise<Refused | { ok: true; data: z.output<typeof JOB_STATUS> }> {
  switch (kind) {
    case "rule_run": {
      const status = await ruleRunStatus(db, spaceId, id);
      return status ? { ok: true, data: { kind, status } } : absent;
    }
    case "import": {
      const batch = await getImportBatchById(db, spaceId, id);
      return batch
        ? { ok: true, data: { kind, status: importStatus(batch), rowCount: batch.rowCount } }
        : absent;
    }
    case "recompute": {
      const run = await recomputeStatus(db, spaceId, id);
      return run ? { ok: true, data: { kind, ...run } } : absent;
    }
    case "export": {
      const row = await exportStatus(db, spaceId, id);
      if (!row) return absent;
      const availability = exportAvailability({ ...row, now: Date.now() });
      if (!availability) return absent;
      const { status, expiresAt, seconds } = availability;
      const data = { kind, status, rowCount: row.rowCount, expiresAt, signedUrl: null } as const;
      if (seconds === null) return { ok: true, data };
      const storage = vault();
      if (!storage || !row.path) return unavailable;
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
