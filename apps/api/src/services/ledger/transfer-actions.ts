import type { Db } from "@sumdoor/db/queries/db";
import { TRANSACTIONS_LIST_MAX_LIMIT } from "@sumdoor/db/queries/transactions";
import { transferRows } from "@sumdoor/db/queries/transfers";
import { transactions } from "@sumdoor/db/schema";
import { inArray } from "drizzle-orm";
import { z } from "zod";

import type { WriteHooks } from "./snapshot-trigger";
import { openSuggestions } from "./transfer-reads";
import { linkMirror, linkPair, reject, TransferRefusal } from "./transfers";

const id = z.guid().toLowerCase();
const feeTxnIds = z.array(id).max(TRANSACTIONS_LIST_MAX_LIMIT).optional();
export const MARK_TRANSFER = z
  .strictObject({
    id,
    counterpartId: id.optional(),
    accountId: id.optional(),
    amountMinor: z.int().optional(),
    feeTxnIds,
  })
  .refine((input) =>
    input.counterpartId !== undefined
      ? input.accountId === undefined && input.amountMinor === undefined
      : input.accountId !== undefined &&
        input.amountMinor !== undefined &&
        input.feeTxnIds === undefined,
  )
  .meta({
    oneOf: [
      {
        required: ["counterpartId"],
        not: { anyOf: [{ required: ["accountId"] }, { required: ["amountMinor"] }] },
      },
      {
        required: ["accountId", "amountMinor"],
        not: { anyOf: [{ required: ["counterpartId"] }, { required: ["feeTxnIds"] }] },
      },
    ],
  });
export const LINK_PAIR = z
  .strictObject({
    suggestionId: id.optional(),
    outflowId: id.optional(),
    inflowId: id.optional(),
    feeTxnIds,
  })
  .refine((input) =>
    input.suggestionId !== undefined
      ? input.outflowId === undefined && input.inflowId === undefined
      : input.outflowId !== undefined && input.inflowId !== undefined,
  )
  .meta({
    oneOf: [
      {
        required: ["suggestionId"],
        not: { anyOf: [{ required: ["outflowId"] }, { required: ["inflowId"] }] },
      },
      { required: ["outflowId", "inflowId"], not: { required: ["suggestionId"] } },
    ],
  });
export const REJECT = z
  .strictObject({
    transferId: id.optional(),
    suggestionId: id.optional(),
    reason: z.string().trim().min(1).optional(),
  })
  .refine((input) => (input.transferId !== undefined) !== (input.suggestionId !== undefined))
  .meta({ oneOf: [{ required: ["transferId"] }, { required: ["suggestionId"] }] });
export const UNLINK = z.strictObject({ id });
export const LINKED = z.object({ transferId: id, outflowId: id, inflowId: id });
export const DETACHED = z.object({ aId: id, bId: id });

async function linkLegs(
  db: Db,
  spaceId: string,
  aId: string,
  bId: string,
  fees?: string[],
  suggestionId?: string,
) {
  const legs = await transferRows(db, spaceId, inArray(transactions.id, [aId, bId]));
  if (legs.length !== 2) throw new TransferRefusal("Transfer leg unavailable");
  const out = legs.find((row) => row.amountMinor !== null && row.amountMinor < 0);
  const incoming = legs.find((row) => row.amountMinor !== null && row.amountMinor > 0);
  if (!out || !incoming) throw new TransferRefusal("Invalid Transfer legs", "CONFLICT");
  return linkPair(db, spaceId, {
    outflowId: out.id,
    inflowId: incoming.id,
    feeTxnIds: fees,
    suggestionId,
  });
}

export async function confirmPair(db: Db, spaceId: string, input: z.output<typeof LINK_PAIR>) {
  const { suggestionId, feeTxnIds, outflowId, inflowId } = input;
  if (outflowId && inflowId) return linkLegs(db, spaceId, outflowId, inflowId, feeTxnIds);
  if (suggestionId) {
    const [row] = await openSuggestions(db, spaceId, suggestionId);
    if (row) return linkLegs(db, spaceId, row.aId, row.bId, feeTxnIds, suggestionId);
  }
  throw new TransferRefusal("Suggestion unavailable");
}

export async function markTransfer(
  db: Db,
  spaceId: string,
  input: z.output<typeof MARK_TRANSFER>,
  hooks: WriteHooks,
) {
  const { id, accountId, amountMinor, counterpartId, feeTxnIds } = input;
  if (counterpartId) return linkLegs(db, spaceId, id, counterpartId, feeTxnIds);
  if (!accountId || amountMinor === undefined) throw new TransferRefusal("Missing counterpart");
  return linkMirror(db, spaceId, { transactionId: id, accountId, amountMinor }, hooks);
}

export async function rejectPair(
  db: Db,
  spaceId: string,
  input: z.output<typeof REJECT>,
  hooks: WriteHooks,
) {
  const { transferId, suggestionId, reason } = input;
  if (suggestionId) return reject(db, spaceId, { suggestionId }, hooks, reason);
  if (transferId) return reject(db, spaceId, { transferId }, hooks, reason);
  throw new TransferRefusal("Missing pair");
}
