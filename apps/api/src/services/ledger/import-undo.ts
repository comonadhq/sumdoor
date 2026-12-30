import type { Db } from "@sumdoor/db/queries/db";
import type { DomainEvent } from "@sumdoor/db/queries/events";
import { hasImportMark, restoreImportRows } from "@sumdoor/db/queries/imports";
import { holdSpaceBaseCurrency } from "@sumdoor/db/queries/space_base_currency";
import type { z } from "zod";

import { UNDO_STALE } from "./accounts";
import { type IMPORT_UNDO, type IMPORT_UNDONE, REVIEWED_ROW } from "./import-contract";
import { lockPurchaseCredits, withRefundRefusal } from "./refund-history";
import { refreshPurchaseCredits } from "./refunds";
import { triggerSnapshot, type WriteHooks } from "./snapshot-trigger";

type ImportChange = z.output<typeof IMPORT_UNDO>;

export async function checkImportUndo(db: Db, spaceId: string, { undo }: ImportChange) {
  if (!(await hasImportMark(db, spaceId, undo.importBatchId, undo.undoneAt))) return UNDO_STALE;
  return { ok: true as const, prepared: null };
}

export const restoreImport = withRefundRefusal(restoreBatch);

async function restoreBatch(db: Db, spaceId: string, { undo }: ImportChange, hooks: WriteHooks) {
  await holdSpaceBaseCurrency(db, spaceId);
  const { importBatchId, undoneAt, transactionIds } = undo;
  const locked = await lockPurchaseCredits(db, spaceId, transactionIds);
  const restoredIds = await restoreImportRows(db, spaceId, importBatchId, undoneAt, transactionIds);
  if (restoredIds === null) return UNDO_STALE;
  const derived = await refreshPurchaseCredits(db, spaceId, restoredIds, locked);
  await triggerSnapshot(db, spaceId, hooks);
  const event: DomainEvent & { undo: null } = {
    event: "import.restored",
    keyParts: [importBatchId],
    payload: { importBatchId, restoredIds },
    undo: null,
  };
  return { ok: true as const, events: [event, ...derived] };
}

export function reviewImportRows(rows: readonly unknown[]) {
  const softDeletedIds: string[] = [];
  const keptForReview: z.output<typeof IMPORT_UNDONE>["keptForReview"] = [];
  for (const row of rows) {
    const { id, reason } = REVIEWED_ROW.parse(row);
    if (reason === null) softDeletedIds.push(id);
    else if (reason === "superseded_by_id")
      keptForReview.push({ id, reason: "merged_into_id", protectedBy: reason });
    else if (
      reason === "recurring_series_id" ||
      reason === "recurring_membership" ||
      reason === "reconciled_at"
    )
      keptForReview.push({ id, reason: "locked_fields", protectedBy: reason });
    else keptForReview.push({ id, reason });
  }
  return { softDeletedIds, keptForReview };
}
