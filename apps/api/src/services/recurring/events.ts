import { rekeyMerchant } from "@sumdoor/db/queries/recurring";
import { LANE_A_ACTIVITY_TYPES } from "@sumdoor/db/vocabularies";
import { z } from "zod";

import { ActivityConsumerFailureError, dispatchConsumers } from "../emission";
import {
  postedSource,
  registerActivityConsumer,
  registerActivityEvents,
} from "../notifications/events";
import { recheckInvoiceLinks, syncInvoice } from "./invoices";
import { recheckHistory } from "./series";
import { seriesUndo } from "./undo";
import { withRecurringWrite } from "./write";

registerActivityEvents(LANE_A_ACTIVITY_TYPES, [
  {
    event: "series.detected",
    activities: [{ type: "series_detected", band: "audit", priority: 4 }],
  },
  { event: "series.matured", activities: [{ type: "series_matured", band: "audit", priority: 4 }] },
  {
    event: "series.confirmed",
    activities: [{ type: "series_confirmed", band: "audit", priority: 4 }],
    handler: seriesUndo("confirm"),
  },
  {
    event: "series.muted",
    activities: [{ type: "series_muted", band: "audit", priority: 4 }],
    handler: seriesUndo("mute"),
  },
  {
    event: "series.amount_changed",
    activities: [{ type: "series_amount_changed", band: "notify", priority: 3 }],
  },
  {
    event: "series.account_changed",
    activities: [{ type: "series_account_changed", band: "notify", priority: 3 }],
  },
  {
    event: "series.missed",
    activities: [
      {
        type: "series_missed",
        band: "notify",
        priority: 3,
        when: ({ importance }) => importance === "essential",
      },
    ],
  },
  {
    event: "series.tombstoned",
    activities: [{ type: "series_tombstoned", band: "audit", priority: 4 }],
  },
  {
    event: "bill.due_soon",
    activities: [
      { type: "bill_due", band: "notify", priority: 2, when: ({ source }) => source !== "invoice" },
      {
        type: "invoice_due",
        band: "notify",
        priority: 2,
        when: ({ source }) => source === "invoice",
      },
    ],
  },
  { event: "bill.paid", activities: [{ type: "bill_paid", band: "audit", priority: 4 }] },
]);

const guid = z.guid();
const pair = z.object({ canonicalId: guid, loserId: guid });
const change = z.discriminatedUnion("event", [
  z.object({ event: z.literal("receipt.extracted"), payload: z.object({ inboxItemId: guid }) }),
  z.object({
    event: z.literal("receipt.match_confirmed"),
    payload: z.object({ inboxItemId: guid, transactionId: guid }),
  }),
  z.object({
    event: z.literal("receipt.unmatched"),
    payload: z.object({ inboxItemId: guid, transactionId: guid }),
  }),
  z.object({
    event: z.literal("merchant.merged"),
    payload: z.object({ loserId: guid, winnerId: guid }),
  }),
  z.object({ event: z.literal("duplicate.merged"), payload: pair }),
  z.object({ event: z.literal("duplicate.unmerged"), payload: pair }),
  z.object({
    event: z.literal("transaction.canonical_moved"),
    payload: pair.extend({ direction: z.enum(["forward", "undo"]).optional() }),
  }),
  z.object({
    event: z.literal("transaction.updated"),
    payload: z.object({ transactionId: guid, diff: z.array(z.object({ field: z.string() })) }),
  }),
  z.object({
    event: z.literal("import.undone"),
    payload: z.object({ importBatchId: guid, softDeletedIds: z.array(guid) }),
  }),
  z.object({
    event: z.literal("import.restored"),
    payload: z.object({ importBatchId: guid, restoredIds: z.array(guid) }),
  }),
]);

for (const schema of change.options) {
  registerActivityConsumer({
    id: "recurring.storage",
    kind: "inline",
    event: schema.shape.event.value,
    async run({ envelope: { spaceId }, event }, runtime) {
      const input = change.parse(event);
      const amountChanged =
        input.event === "transaction.updated" &&
        input.payload.diff.some(({ field }) => field === "amount_minor");
      if (
        input.event === "transaction.updated" &&
        !amountChanged &&
        !input.payload.diff.some(
          ({ field }) =>
            field === "status" ||
            field === "removed_at" ||
            field === "booked_date" ||
            field === "authorized_date",
        )
      )
        return;
      const payments = await runtime.transact((db) =>
        withRecurringWrite(db, spaceId, async (write) => {
          async function recheck(ids: string[], transactionId?: string) {
            const linked = await recheckInvoiceLinks(write, spaceId, ids);
            const undo =
              input.event === "transaction.canonical_moved" && input.payload.direction === "undo"
                ? input.payload
                : undefined;
            await recheckHistory(write, spaceId, transactionId, undo, amountChanged);
            return linked;
          }
          switch (input.event) {
            case "receipt.extracted":
            case "receipt.match_confirmed":
              return syncInvoice(write, spaceId, input.payload.inboxItemId);
            case "receipt.unmatched": {
              const linked = await syncInvoice(
                write,
                spaceId,
                input.payload.inboxItemId,
                input.payload.transactionId,
              );
              await recheckHistory(write, spaceId, input.payload.transactionId);
              return linked;
            }
            case "merchant.merged":
              return rekeyMerchant(write, spaceId, input.payload.loserId, input.payload.winnerId);
            case "transaction.updated":
              return recheck([input.payload.transactionId], input.payload.transactionId);
            case "duplicate.merged":
            case "duplicate.unmerged":
            case "transaction.canonical_moved":
              return recheck([input.payload.loserId, input.payload.canonicalId]);
            case "import.undone":
              return recheck(input.payload.softDeletedIds);
            case "import.restored":
              return recheck(input.payload.restoredIds);
            default: {
              const unknown: never = input;
              return unknown;
            }
          }
        }),
      );
      for (const { envelope, events } of payments ?? []) {
        const failures = await dispatchConsumers(envelope, events, runtime);
        if (failures.length) throw new ActivityConsumerFailureError(failures);
      }
    },
  });
}

registerActivityConsumer({
  event: "transaction.posted",
  id: "recurring.detect",
  kind: "task",
  payload: postedSource,
});
