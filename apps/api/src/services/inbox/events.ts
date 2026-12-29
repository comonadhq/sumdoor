import { LANE_C_ACTIVITY_TYPES } from "@sumdoor/db/vocabularies";
import type { MessageKey } from "@sumdoor/i18n";
import { z } from "zod";

import {
  emit,
  emitNotice,
  registerActivityConsumer,
  registerActivityEvents,
} from "../notifications/events";
import { matchUndo } from "./decisions";
import { expireCanonicalSuggestions, expireImport, match, withInboxWrite } from "./match";

export const MATCH_ACTIVITY_COPY = {
  inbox_deleted: "inbox.activity.deleted",
  inbox_no_match: "inbox.activity.noMatch",
  inbox_transaction_created: "inbox.activity.created",
  inbox_sender_block_changed: "inbox.activity.sender",
  receipt_match_expired: "inbox.activity.expired",
  receipt_match_suggested: "inbox.activity.suggested",
  receipt_matched: "inbox.activity.matched",
  receipt_match_declined: "inbox.activity.declined",
  receipt_unmatched: "inbox.activity.unmatched",
} as const satisfies Record<string, MessageKey>;

registerActivityEvents(LANE_C_ACTIVITY_TYPES, [
  {
    event: "inbox.deleted",
    activities: [{ type: "inbox_deleted", band: "audit", priority: 4 }],
  },
  {
    event: "inbox.no_match",
    activities: [{ type: "inbox_no_match", band: "audit", priority: 4 }],
  },
  {
    event: "inbox.transaction_created",
    activities: [{ type: "inbox_transaction_created", band: "audit", priority: 4 }],
  },
  {
    event: "inbox.sender_block_changed",
    activities: [{ type: "inbox_sender_block_changed", band: "audit", priority: 4 }],
  },
  {
    event: "inbox.address_rotated",
    activities: [
      { type: "inbox_address_rotated", band: "audit", priority: 4 },
      { type: "inbox_address_rotated", band: "notify", priority: 2 },
    ],
  },
  {
    event: "inbox.received",
    includeCorrelationIdInKey: true,
    activities: [{ type: "inbox_received", band: "audit", priority: 4 }],
  },
  {
    event: "receipt.extracted",
    activities: [{ type: "receipt_extracted", band: "audit", priority: 4 }],
  },
  {
    event: "receipt.match_expired",
    activities: [{ type: "receipt_match_expired", band: "audit", priority: 4 }],
  },
  {
    event: "receipt.match_suggested",
    activities: [
      { type: "receipt_match_suggested", band: "audit", priority: 4 },
      { type: "receipt_match_suggested", band: "notify", priority: 3 },
    ],
  },
  {
    event: "receipt.match_confirmed",
    handler: matchUndo("confirm"),
    activities: [
      { type: "receipt_matched", band: "audit", priority: 4 },
      { type: "receipt_matched", band: "notify", priority: 3 },
    ],
  },
  {
    event: "receipt.match_declined",
    handler: matchUndo("decline"),
    activities: [{ type: "receipt_match_declined", band: "audit", priority: 4 }],
  },
  {
    event: "receipt.unmatched",
    handler: matchUndo("unmatch"),
    activities: [{ type: "receipt_unmatched", band: "audit", priority: 4 }],
  },
]);

registerActivityConsumer({
  event: "receipt.extracted",
  id: "inbox.match",
  kind: "task",
  payload: ({ envelope, event }) => ({
    spaceId: envelope.spaceId,
    inboxItemId: z.guid().parse(event.payload.inboxItemId),
  }),
});

registerActivityConsumer({
  event: "transaction.posted",
  id: "inbox.match",
  kind: "task",
  payload({ envelope: { spaceId }, event: { payload } }) {
    const { importBatchId, syncRunId, transactionId, postedIds } = payload;
    if ([importBatchId, syncRunId, transactionId].filter((id) => id !== undefined).length > 1)
      throw new Error("Ambiguous posted Transaction source");
    if (importBatchId !== undefined)
      return { spaceId, importBatchId: z.string().parse(importBatchId) };
    if (syncRunId !== undefined) return { spaceId, syncRunId: z.string().parse(syncRunId) };
    return {
      spaceId,
      transactionId: z
        .string()
        .parse(
          transactionId ??
            (Array.isArray(postedIds) && postedIds.length === 1 ? postedIds[0] : undefined),
        ),
    };
  },
});

registerActivityConsumer({
  event: "import.undone",
  id: "inbox.match",
  kind: "inline",
  async run({ envelope: { spaceId }, event, idempotencyKey }, runtime) {
    const { importBatchId, softDeletedIds } = z
      .object({ importBatchId: z.guid(), softDeletedIds: z.array(z.guid()) })
      .parse(event.payload);
    await runtime.transact((db) =>
      withInboxWrite(db, spaceId, (write) =>
        expireImport(write, spaceId, importBatchId, softDeletedIds, idempotencyKey),
      ),
    );
  },
});

registerActivityConsumer({
  event: "import.restored",
  id: "inbox.match",
  kind: "inline",
  async run({ envelope, event, idempotencyKey }, runtime) {
    const source = z
      .object({ importBatchId: z.guid(), restoredIds: z.array(z.guid()) })
      .parse(event.payload);
    const { spaceId } = envelope;
    const notices: Parameters<typeof emitNotice>[1][] = [];
    await runtime.transact((db) =>
      withInboxWrite(db, spaceId, async (write) => {
        const events = await match(write, spaceId, { source, restoreKey: idempotencyKey });
        if (events?.length) await emit(write, envelope, events, (notice) => notices.push(notice));
      }),
    );
    if (notices.length)
      await runtime.transact(async (db) => {
        for (const notice of notices) await emitNotice(db, notice);
      });
  },
});

registerActivityConsumer({
  event: "transaction.canonical_moved",
  id: "inbox.match",
  kind: "inline",
  async run({ envelope, event }, runtime) {
    const { canonicalId, loserId } = z
      .object({ canonicalId: z.guid(), loserId: z.guid() })
      .parse(event.payload);
    await runtime.transact((db) =>
      withInboxWrite(db, envelope.spaceId, async (write) => {
        const expired = await expireCanonicalSuggestions(
          write,
          envelope.spaceId,
          canonicalId,
          loserId,
        );
        if (expired.length) await emit(write, envelope, expired);
      }),
    );
  },
});
