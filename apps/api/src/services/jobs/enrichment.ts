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
