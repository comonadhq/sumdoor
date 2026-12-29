import type { TaskPayload } from "@sumdoor/jobs";

import type { ExplicitJobContext } from "../../jobs/context";
import {
  MERCHANT_COLUMNS,
  merchantSpaces,
  type MerchantWriter,
  RESOLUTION_BATCH_SIZE,
  resolutionRows,
} from "../../ledger/read-contracts";
import { commitPage } from "../enrich";
import { merchantNames, MERGE_PROCEDURE, mergeSource } from "../read-contracts";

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
        const movable = rows.filter(
          (row) => !MERCHANT_COLUMNS.some((column) => row.lockedFields.includes(column)),
        );
        if (movable.length) {
          const names = await merchantNames(db, spaceId, [winnerId]);
          const displayName = names.get(winnerId) ?? winner.canonicalName;
          await commitPage(
            db,
            spaceId,
            [loserId, winnerId],
            movable.map((expected) => ({
              expected,
              patch: {
                merchantId: winnerId,
                merchantSource: expected.merchantSource,
                merchantConfidence: expected.merchantConfidence,
                displayName,
              },
            })),
            write,
            record,
          );
        }
        return rows.length === RESOLUTION_BATCH_SIZE ? rows.at(-1)?.id : undefined;
      });
    } while (cursor);
  }
}
