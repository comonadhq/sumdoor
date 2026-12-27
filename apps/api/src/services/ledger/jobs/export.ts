import { completeExport, failExport, lockExport, startExport } from "@sumdoor/db/queries/exports";
import type { TaskPayload } from "@sumdoor/jobs";

import type { ExplicitJobContext } from "../../jobs/context";
import {
  EXPORT_DURATION_SECONDS,
  EXPORT_PROCEDURE,
  EXPORT_RESULT,
  exportExpiry,
} from "../export-contract";

export { EXPORT_DURATION_SECONDS };

type Payload = TaskPayload<"ledger.export">;

export async function endUnfinishedRun({ exportId }: Payload, ctx: ExplicitJobContext) {
  await ctx.withTransaction((db) => failExport(db, exportId));
}

export async function run(payload: Payload, ctx: ExplicitJobContext) {
  const { exportId } = payload;
  try {
    const job = await ctx.withTransaction(async (db) => {
      const row = await lockExport(db, exportId);
      if (!row || row.status === "failed") throw new Error("Export unavailable");
      if (row.status === "completed") return row;
      if (
        !row.isLive ||
        (row.status === "pending" && !(await startExport(db, row.spaceId, exportId)))
      ) {
        await failExport(db, exportId);
        return null;
      }
      return row;
    });
    if (!job) return;
    if (job.status === "completed") return EXPORT_RESULT.parse({ rowCount: job.rowCount });
    ctx.signal.throwIfAborted();
    const counts = EXPORT_RESULT.parse(await ctx.callApi(EXPORT_PROCEDURE, payload));
    ctx.signal.throwIfAborted();
    const completed = await ctx.withTransaction(async (db, recordEvents) => {
      const row = await completeExport(db, job.spaceId, exportId, counts.rowCount);
      if (!row) {
        await failExport(db, exportId);
        return false;
      }
      recordEvents(row.spaceId, [
        {
          event: "export.completed",
          keyParts: [row.id],
          payload: {
            jobId: row.id,
            kind: row.kind,
            signedUrlExpiresAt: exportExpiry(row.createdAt).toISOString(),
          },
        },
      ]);
      return true;
    });
    if (!completed) return;
    ctx.log.info({ event: "ledger.export.completed", ids: { exportId, ...counts } });
    return counts;
  } catch (error) {
    try {
      await endUnfinishedRun(payload, ctx);
    } catch {
      ctx.log.error({ event: "ledger.export.end_not_written", ids: { exportId } });
    }
    throw error;
  }
}
