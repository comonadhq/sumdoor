import { LANE_A_ACTIVITY_TYPES } from "@sumdoor/db/vocabularies";
import { z } from "zod";

import {
  type ConsumerInput,
  registerActivityConsumer,
  registerActivityEvents,
} from "../notifications/events";

registerActivityEvents(LANE_A_ACTIVITY_TYPES, [
  {
    event: "rollup.rebuilt",
    includeCorrelationIdInKey: true,
    activities: [{ type: "rollup_rebuilt", band: "audit", priority: 4 }],
  },
]);

function payload({ envelope: { spaceId }, event }: ConsumerInput) {
  const { importBatchId, transactionId, syncRunId, postedIds } = event.payload;
  switch (event.event) {
    case "transaction.posted":
      if (
        [importBatchId, transactionId, syncRunId].filter((value) => value !== undefined).length > 1
      )
        throw new Error("Ambiguous posted Transaction source");
      if (syncRunId !== undefined) return { spaceId, syncRunId: z.string().parse(syncRunId) };
      if (importBatchId !== undefined)
        return { spaceId, importBatchId: z.string().parse(importBatchId) };
      return {
        spaceId,
        transactionId:
          transactionId === undefined
            ? z.tuple([z.string()]).parse(postedIds)[0]
            : z.string().parse(transactionId),
      };
    case "import.undone":
    case "import.restored":
      return { spaceId, importBatchId: z.string().parse(importBatchId) };
    case "transaction.updated":
      return { spaceId, transactionId: z.string().parse(transactionId) };
    default:
      return { spaceId };
  }
}

for (const event of [
  "transaction.posted",
  "transaction.updated",
  "transaction.canonical_moved",
  "transfer.linked",
  "rule.applied",
  "transaction.enriched",
  "import.undone",
  "import.restored",
  "base_currency.recomputed",
])
  registerActivityConsumer({ event, id: "analytics.rollup", kind: "task", payload });
