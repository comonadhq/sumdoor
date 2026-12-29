import type { Db } from "@sumdoor/db/queries/db";
import type { TaskPayload } from "@sumdoor/jobs";

import type { ExplicitJobContext, RecordedTransaction } from "../../jobs/context";
import {
  type EnrichmentRow,
  MERCHANT_COLUMNS,
  merchantSpaces,
  type MerchantWriter,
  RESOLUTION_BATCH_SIZE,
  resolutionRows,
  type RestoredImport,
} from "../../ledger/read-contracts";
import { mergedMerchantWinners } from "../../notifications/read-contracts";
import { approvedMerchantsByIds } from "../../platform/read-contracts";
import { commitPage } from "../enrich";
import { merchantNames, MERGE_PROCEDURE, mergeSource } from "../read-contracts";

function movable(row: EnrichmentRow) {
  return !MERCHANT_COLUMNS.some((column) => row.lockedFields.includes(column));
}

function mergeChange(expected: EnrichmentRow, merchantId: string, displayName: string) {
  const { merchantSource, merchantConfidence } = expected;
  return { expected, patch: { merchantId, merchantSource, merchantConfidence, displayName } };
}

export async function restoreMergedMerchants(
  spaceId: string,
  { importBatchId, restoredIds }: RestoredImport,
  correlationId: string,
  transact: RecordedTransaction<Db>,
  write: MerchantWriter,
) {
  for (let i = 0; i < restoredIds.length; i += RESOLUTION_BATCH_SIZE) {
    const ids = restoredIds.slice(i, i + RESOLUTION_BATCH_SIZE);
    await transact(async (db, record) => {
      const rows = await resolutionRows(db, spaceId, {
        restored: { importBatchId, restoredIds: ids },
      });
      const candidates = rows.filter(movable);
      const losers = new Set(candidates.flatMap((row) => row.merchantId ?? []));
      const winners = await mergedMerchantWinners(db, spaceId, [...losers]);
      if (!winners.size) return;
      const winnerIds = [...new Set(winners.values())];
      const overrides = await merchantNames(db, spaceId, winnerIds);
      const approved = await approvedMerchantsByIds(db, winnerIds);
      const names = new Map(
        approved.map(({ id, canonicalName }) => [id, overrides.get(id) ?? canonicalName]),
      );
      const changes = candidates.flatMap((row) => {
        const winner = row.merchantId && winners.get(row.merchantId);
        const name = winner && names.get(winner);
        return winner && name ? [mergeChange(row, winner, name)] : [];
      });
      if (changes.length)
        await commitPage(db, spaceId, [importBatchId, correlationId], changes, write, record);
    });
  }
}

export async function applyMerge(
  payload: TaskPayload<"merchants.apply_merge">,
  ctx: ExplicitJobContext,
  write: MerchantWriter,
) {
  const { loserId, winnerId } = payload;
  const winner = mergeSource.parse(await ctx.callApi(MERGE_PROCEDURE, payload));
  if (!winner) return;
  const spaces = await ctx.withTransaction((db) => merchantSpaces(db, loserId));
  for (const spaceId of spaces) {
    let cursor: string | undefined;
    do {
      ctx.signal.throwIfAborted();
      const afterId = cursor;
      cursor = await ctx.withTransaction(async (db, record) => {
        const rows = await resolutionRows(db, spaceId, { merchantId: loserId }, afterId);
        const candidates = rows.filter(movable);
        if (candidates.length) {
          const names = await merchantNames(db, spaceId, [winnerId]);
          const displayName = names.get(winnerId) ?? winner.canonicalName;
          await commitPage(
            db,
            spaceId,
            [loserId, winnerId],
            candidates.map((row) => mergeChange(row, winnerId, displayName)),
            write,
            record,
          );
        }
        return rows.length === RESOLUTION_BATCH_SIZE ? rows.at(-1)?.id : undefined;
      });
    } while (cursor);
  }
}
