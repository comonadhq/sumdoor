import type { Db } from "@sumdoor/db/queries/db";
import type { TaskPayload } from "@sumdoor/jobs";
import { z } from "zod";

import { ActivityConsumerFailureError, dispatchConsumers } from "../../emission";
import { needsRollup } from "../../insights/read-contracts";
import type { ExplicitJobContext, RecordedTransaction } from "../../jobs/context";
import {
  affectedReportMonths,
  ENRICHMENT_BATCH_SIZE,
  type EnrichmentRow,
  MERCHANT_COLUMNS,
  merchantSpaces,
  type MerchantWriter,
  RESOLUTION_BATCH_SIZE,
  resolutionRows,
  type RestoredTransactions,
} from "../../ledger/read-contracts";
import { mergeBatches, mergedMerchantWinners } from "../../notifications/read-contracts";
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
  source: RestoredTransactions,
  correlationId: string,
  transact: RecordedTransaction<Db>,
  write: MerchantWriter,
) {
  const single = "transactionId" in source;
  const key = single ? source.transactionId : source.importBatchId;
  const restoredIds = single ? [source.transactionId] : source.restoredIds;
  for (let i = 0; i < restoredIds.length; i += RESOLUTION_BATCH_SIZE) {
    const filter = single
      ? source
      : {
          restored: {
            importBatchId: source.importBatchId,
            restoredIds: restoredIds.slice(i, i + RESOLUTION_BATCH_SIZE),
          },
        };
    await transact(async (db, record) => {
      const rows = await resolutionRows(db, spaceId, filter);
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
        await commitPage(db, spaceId, [key, correlationId], changes, write, record);
    });
  }
}

const batchPayload = z.object({ transactionIds: z.array(z.guid()) }).catchall(z.json());

async function replayStaleBatches(ctx: ExplicitJobContext, loserId: string, winnerId: string) {
  let afterId: string | undefined;
  do {
    ctx.signal.throwIfAborted();
    const batches = await ctx.withTransaction((db) =>
      mergeBatches(db, loserId, winnerId, ENRICHMENT_BATCH_SIZE, afterId),
    );
    for (const batch of batches) {
      ctx.signal.throwIfAborted();
      const { spaceId, correlationId } = batch;
      const payload = batchPayload.parse(batch.payload);
      const months = await ctx.withTransaction((db) =>
        affectedReportMonths(db, spaceId, { transactionIds: payload.transactionIds }),
      );
      for (const month of months) {
        ctx.signal.throwIfAborted();
        if (!(await ctx.withTransaction((db) => needsRollup(db, spaceId, month)))) continue;
        ctx.signal.throwIfAborted();
        const failures = await dispatchConsumers(
          { spaceId, correlationId, actorKind: "system", door: "job" },
          [
            {
              event: "transaction.enriched",
              keyParts: [loserId, winnerId, ...batch.dedupKey.split(":").slice(2)],
              payload,
              undo: null,
            },
          ],
          {
            transact: (work) => ctx.withTransaction((db) => work(db)),
            log: ctx.log,
            triggerChildrenAndWait: ctx.triggerChildrenAndWait,
          },
        );
        if (failures.length) throw new ActivityConsumerFailureError(failures);
        break;
      }
    }
    afterId = batches.length === ENRICHMENT_BATCH_SIZE ? batches.at(-1)?.id : undefined;
  } while (afterId);
}

export async function applyMerge(
  payload: TaskPayload<"merchants.apply_merge">,
  ctx: ExplicitJobContext,
  write: MerchantWriter,
) {
  const { loserId, winnerId } = payload;
  const readWinner = async () => {
    ctx.signal.throwIfAborted();
    return mergeSource.parse(await ctx.callApi(MERGE_PROCEDURE, payload));
  };
  if (!(await readWinner())) return;
  await replayStaleBatches(ctx, loserId, winnerId);
  const writtenNames = new Set<string>();
  const spaces = await ctx.withTransaction((db) => merchantSpaces(db, loserId));
  for (const spaceId of spaces) {
    let nextId: string | undefined;
    do {
      const winner = await readWinner();
      if (!winner) throw new Error("Missing merge winner");
      const afterId = nextId;
      const page = await ctx.withTransaction(async (db, record) => {
        const rows = await resolutionRows(db, spaceId, { merchantId: loserId }, afterId);
        const candidates = rows.filter(movable);
        const next = rows.length === RESOLUTION_BATCH_SIZE ? rows.at(-1)?.id : undefined;
        if (!candidates.length) return { next, usedCanonicalName: false };
        const names = await merchantNames(db, spaceId, [winnerId]);
        const override = names.get(winnerId) ?? null;
        const displayName = override ?? winner.canonicalName;
        const changed = await commitPage(
          db,
          spaceId,
          [loserId, winnerId],
          candidates.map((row) => mergeChange(row, winnerId, displayName)),
          write,
          record,
        );
        const usedCanonicalName =
          changed > 0 &&
          override === null &&
          candidates.some((row) => !row.lockedFields.includes("display_name"));
        return { next, usedCanonicalName };
      });
      if (page.usedCanonicalName) writtenNames.add(winner.canonicalName);
      nextId = page.next;
    } while (nextId);
  }
  const latest = await readWinner();
  if (!latest) throw new Error("Missing merge winner");
  if ([...writtenNames].some((name) => name !== latest.canonicalName))
    await ctx.triggerTask("merchants.re_resolve", { merchantId: winnerId });
}
