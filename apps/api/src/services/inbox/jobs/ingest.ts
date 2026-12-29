import { inboxDelivery } from "@sumdoor/db/queries/inbox";
import { TASK_PAYLOADS, type TaskPayload } from "@sumdoor/jobs";
import { z } from "zod";

import { ActivityConsumerFailureError, dispatchConsumers, type DomainEvent } from "../../emission";
import type { ExplicitJobContext } from "../../jobs/context";
import { deferredNotices, emitNotice } from "../../notifications/events";

export const INGEST_PROCEDURE = "inbox.ingestEmail";
export const ingestResult = z
  .strictObject({
    spaceId: z.guid(),
    itemIds: z.array(z.guid()),
    failedCount: z.int().positive().optional(),
  })
  .nullable();

export function receiptEnvelope(spaceId: string, inboxItemId: string) {
  return { spaceId, correlationId: inboxItemId, actorKind: "system", door: "job" } as const;
}

type Delivery = Awaited<ReturnType<typeof inboxDelivery>>;
type Receipt = Omit<NonNullable<Delivery>, "status" | "extractedHash">;

export function receiptEvent(row: Receipt, extractedHash: string): DomainEvent {
  const { id: inboxItemId, type, amountMinor, currency, date, dueDate, merchantGuess } = row;
  return {
    event: "receipt.extracted",
    keyParts: [inboxItemId, extractedHash],
    undo: null,
    payload: {
      inboxItemId,
      type,
      ...(amountMinor !== null && currency && { amount: { amountMinor, currency } }),
      ...(date && { date }),
      ...(dueDate && { dueDate }),
      ...(merchantGuess && { merchantGuess }),
      lineItems: z.array(z.json()).nullable().parse(row.lineItems),
    },
  };
}

export function canDeliver(
  row: Delivery,
): row is NonNullable<Delivery> & { extractedHash: string } {
  return (
    row?.status === "pending" &&
    (row.type === "receipt" || row.type === "invoice") &&
    !!row.extractedHash
  );
}

async function deliver(spaceId: string, row: Delivery, ctx: ExplicitJobContext) {
  ctx.signal.throwIfAborted();
  if (!canDeliver(row)) return;
  const envelope = receiptEnvelope(spaceId, row.id);
  const events = [receiptEvent(row, z.hash("sha256").parse(row.extractedHash))];
  const notices = deferredNotices(envelope, events);
  if (notices.length)
    await ctx.withTransaction(async (db) => {
      for (const notice of notices) await emitNotice(db, notice);
    });
  const failures = await dispatchConsumers(envelope, events, {
    transact: (work) => ctx.withTransaction((db) => work(db)),
    log: ctx.log,
    triggerChildrenAndWait: ctx.triggerChildrenAndWait,
  });
  if (failures.length) throw new ActivityConsumerFailureError(failures);
}

export async function run(payload: TaskPayload<"inbox.ingest">, ctx: ExplicitJobContext) {
  ctx.signal.throwIfAborted();
  const input = TASK_PAYLOADS["inbox.ingest"].parse(payload);
  const { spaceId, inboxItemId } = input;
  if (spaceId && inboxItemId) {
    const row = await ctx.withTransaction((db) => inboxDelivery(db, spaceId, inboxItemId));
    if (row?.status !== "processing") return deliver(spaceId, row, ctx);
  }
  ctx.signal.throwIfAborted();
  const result = ingestResult.parse(await ctx.callApi(INGEST_PROCEDURE, input));
  if (!result) return;
  if (
    spaceId &&
    (result.spaceId !== spaceId || result.itemIds.length !== 1 || result.itemIds[0] !== inboxItemId)
  )
    throw new Error("Unexpected Inbox item");
  let failure: Error | undefined;
  for (const id of result.itemIds) {
    ctx.signal.throwIfAborted();
    try {
      const row = await ctx.withTransaction((db) => inboxDelivery(db, result.spaceId, id));
      await deliver(result.spaceId, row, ctx);
    } catch (error) {
      ctx.signal.throwIfAborted();
      failure ??=
        error instanceof ActivityConsumerFailureError ? error : new Error("delivery_unavailable");
    }
  }
  if (failure) throw failure;
  if (result.failedCount) throw new Error("ingest_unavailable");
}
