import type { Db } from "@sumdoor/db/queries/db";
import {
  type Leg,
  manualCashAccounts,
  transferPairs,
  transferRows,
} from "@sumdoor/db/queries/transfers";
import {
  transactions as t,
  transfers,
  transferSuggestions as suggestions,
} from "@sumdoor/db/schema";
import { TRANSFER_KINDS } from "@sumdoor/db/vocabularies";
import { isCandidate } from "@sumdoor/ledger/candidates";
import { planCashWithdrawal } from "@sumdoor/ledger/transfers";
import { and, asc, eq, inArray, isNull, lt, sql } from "drizzle-orm";
import { z } from "zod";

import { baseCurrency } from "../access/read-contracts";
import { systemCategoryBySlug } from "../enrichment/read-contracts";
import { MONEY } from "./accounts";
import { estimateOf } from "./read-contracts";
import { evidenceSchema } from "./transfers";

const LEG = MONEY.extend({
  id: z.guid(),
  accountId: z.guid(),
  accountName: z.string(),
  effectiveDate: z.iso.date(),
  description: z.string().nullable(),
});
const pair = { id: z.guid(), kind: z.enum(TRANSFER_KINDS) };
export const TRANSFER_DETAIL = z.object({
  ...pair,
  counterpart: LEG,
  fees: z.array(LEG),
  fxSpreadMinor: z.int().nullable(),
  fxSpreadCurrency: z.string().nullable(),
  estimate: z.discriminatedUnion("state", [
    z.object({ state: z.literal("ready"), data: z.object({ amount: MONEY }) }),
    z.object({
      state: z.literal("not_available"),
      reason: z.enum(["no_original_amount", "missing_rate"]),
    }),
    z.object({ state: z.literal("empty") }),
  ]),
});
export const SUGGESTIONS = z.object({
  items: z.array(
    z.object({
      ...pair,
      outgoing: LEG,
      incoming: LEG,
      score: z.string(),
      evidence: evidenceSchema,
    }),
  ),
  unallocated: LEG.nullable(),
});

function leg({
  id,
  accountId,
  accountName,
  effectiveDate,
  rawDescription: description,
  amountMinor,
  currency,
}: Leg) {
  return LEG.parse({
    id,
    accountId,
    accountName,
    effectiveDate,
    description,
    amountMinor,
    currency,
  });
}

export async function transferDetail(db: Db, spaceId: string, id: string, sourceId: string) {
  const [row] = await transferPairs(db, spaceId, eq(transfers.id, id));
  if (!row || (sourceId !== row.outflowTxnId && sourceId !== row.inflowTxnId)) return null;
  const { kind, fxSpreadMinor, fxSpreadCurrency, outflowTxnId, inflowTxnId, feeTxnIds } = row;
  const rows = await transferRows(
    db,
    spaceId,
    inArray(t.id, [outflowTxnId, inflowTxnId, ...feeTxnIds]),
  );
  const out = rows.find((r) => r.id === outflowTxnId);
  const incoming = rows.find((r) => r.id === inflowTxnId);
  if (!out || !incoming || out.transferId !== id || incoming.transferId !== id) return null;
  const base = await baseCurrency(db, spaceId);
  return {
    id,
    kind,
    fxSpreadMinor,
    fxSpreadCurrency,
    counterpart: leg(sourceId === out.id ? incoming : out),
    fees: rows.filter((r) => feeTxnIds.includes(r.id)).map(leg),
    estimate: estimateOf(row, out, incoming, base?.code),
  };
}

export function openSuggestions(db: Db, spaceId: string, id?: string) {
  return db
    .select()
    .from(suggestions)
    .where(
      and(
        eq(suggestions.spaceId, spaceId),
        eq(suggestions.status, "open"),
        id ? eq(suggestions.id, id) : undefined,
      ),
    )
    .orderBy(asc(suggestions.id));
}

export async function readSuggestions(db: Db, spaceId: string) {
  const proposals = await openSuggestions(db, spaceId);
  const ids = proposals.flatMap((row) => [row.aId, row.bId]);
  const rows = await transferRows(
    db,
    spaceId,
    sql`${inArray(t.id, ids)} and ${isNull(t.transferId)}`,
  );
  const legs = new Map(rows.filter(isCandidate).map((row) => [row.id, row]));
  const items = proposals.flatMap(({ id, kind, aId, bId, score, evidence }) => {
    const a = legs.get(aId),
      b = legs.get(bId);
    if (
      !a ||
      !b ||
      a.amountMinor === null ||
      b.amountMinor === null ||
      Math.sign(a.amountMinor) === Math.sign(b.amountMinor)
    )
      return [];
    const [outflow, inflow] = a.amountMinor < 0 ? [a, b] : [b, a];
    return [
      {
        id,
        kind,
        score,
        evidence: evidenceSchema.parse(evidence),
        outgoing: leg(outflow),
        incoming: leg(inflow),
      },
    ];
  });
  const withdrawals = await transferRows(
    db,
    spaceId,
    sql`${eq(t.method, "card_atm")} and ${lt(t.amountMinor, 0)} and ${isNull(t.transferId)}`,
  );
  if (!withdrawals.length) return { items, unallocated: null };
  const cash = await manualCashAccounts(db, spaceId);
  const categoryId = await systemCategoryBySlug(db, "cash");
  const first = withdrawals.find(
    (row) => planCashWithdrawal(row, cash, categoryId).action === "unallocated",
  );
  return { items, unallocated: first ? leg(first) : null };
}
