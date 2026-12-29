import { type EnrichmentRun, enrichmentScope, type TaskPayload } from "@sumdoor/jobs";

import { enrich, refreshCategory } from "../enrichment/enrich";
import { enrichmentEnabled } from "../enrichment/env";
import { applyMerge, restoreMergedMerchants } from "../enrichment/jobs/apply-merge";
import { reResolve } from "../enrichment/jobs/re-resolve";
import { writeMerchantPatches } from "../ledger/merchant-patches";
import { type RestoredTransactions, sourceSpace } from "../ledger/read-contracts";
import type { ActivityEnvelope, ConsumerInlineRuntime } from "../notifications/events";
import { createRecordedTransaction, type ExplicitJobContext } from "./context";

export async function categoryChanged(
  { spaceId, correlationId, ...actor }: ActivityEnvelope,
  categoryId: string,
  runtime: ConsumerInlineRuntime,
) {
  await refreshCategory(
    spaceId,
    categoryId,
    correlationId,
    createRecordedTransaction({ ...runtime, correlationId, actor }),
    writeMerchantPatches,
  );
}

export { enrichmentEnabled };

export function transactionsRestored(
  { spaceId, correlationId, ...actor }: ActivityEnvelope,
  source: RestoredTransactions,
  runtime: ConsumerInlineRuntime,
) {
  return restoreMergedMerchants(
    spaceId,
    source,
    correlationId,
    createRecordedTransaction({ ...runtime, correlationId, actor }),
    writeMerchantPatches,
  );
}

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

export function runMerge(payload: TaskPayload<"merchants.apply_merge">, ctx: ExplicitJobContext) {
  return applyMerge(payload, ctx, writeMerchantPatches);
}

export async function resolveDecision(
  payload: TaskPayload<"merchants.re_resolve">,
  ctx: ExplicitJobContext,
) {
  if (!enrichmentEnabled()) throw new Error("not_enabled");
  await reResolve(payload, ctx, writeMerchantPatches);
}
