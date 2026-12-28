import { refreshCategory } from "../enrichment/enrich";
import { writeMerchantPatches } from "../ledger/merchant-patches";
import type { ActivityEnvelope, ConsumerInlineRuntime } from "../notifications/events";
import { createRecordedTransaction } from "./context";

export async function categoryChanged(
  { spaceId, correlationId }: ActivityEnvelope,
  categoryId: string,
  runtime: ConsumerInlineRuntime,
) {
  await refreshCategory(
    spaceId,
    categoryId,
    correlationId,
    createRecordedTransaction({ ...runtime, correlationId }),
    writeMerchantPatches,
  );
}

import { type EnrichmentRun, enrichmentScope, type TaskPayload } from "@sumdoor/jobs";

import { enrich } from "../enrichment/enrich";
import { enrichmentEnabled } from "../enrichment/env";
import { sourceSpace } from "../ledger/read-contracts";
import type { ExplicitJobContext } from "./context";

export { enrichmentEnabled };

function sourceOf(payload: TaskPayload<"ledger.enrich"> | EnrichmentRun) {
  if (payload.transactionId) return { transactionId: payload.transactionId };
  if (payload.importBatchId) return { importBatchId: payload.importBatchId };
  return null;
}

export async function runInline(payload: TaskPayload<"ledger.enrich">, ctx: ExplicitJobContext) {
  if (!enrichmentEnabled()) throw new Error("not_enabled");
  const source = sourceOf(payload);
  if (source) await enrich(payload.spaceId, source, ctx, { write: writeMerchantPatches });
}

export async function runTrigger(payload: EnrichmentRun, ctx: ExplicitJobContext) {
  if (!enrichmentEnabled()) return;
  const source = sourceOf(payload);
  if (!source) return;
  const spaceId = await ctx.withTransaction((db) => sourceSpace(db, source));
  if (!spaceId || enrichmentScope(spaceId, source) !== payload.scope) return;
  await enrich(spaceId, source, ctx, { write: writeMerchantPatches });
}
