import type { Db } from "@sumdoor/db/queries/db";
import {
  TRANSACTIONS_LIST_DEFAULT_LIMIT,
  TRANSACTIONS_LIST_MAX_LIMIT,
} from "@sumdoor/db/queries/transactions";
import {
  type Leg,
  manualCashAccounts,
  type Pair,
  transferPairs,
  transferRows,
  visibleTransferPage,
} from "@sumdoor/db/queries/transfers";
import {
  transactions as t,
  transfers,
  transferSuggestions as suggestions,
} from "@sumdoor/db/schema";
import { TRANSFER_KINDS, TRANSFER_STATUSES } from "@sumdoor/db/vocabularies";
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
const transferId = z.guid().toLowerCase();
export const TRANSFER_LIST = z
  .strictObject({
    id: transferId.optional(),
    accountId: transferId.optional(),
    kind: pair.kind.optional(),
    status: z.enum(TRANSFER_STATUSES).optional(),
    afterId: transferId.optional(),
    limit: z.int().min(1).max(TRANSACTIONS_LIST_MAX_LIMIT).optional(),
  })
  .default({});
const outflow = LEG.describe("The debit leg of the Transfer.");
const inflow = LEG.describe("The credit leg of the Transfer.");
export const TRANSFER_PAGE = z.object({
  items: z.array(
    TRANSFER_DETAIL.omit({ counterpart: true }).extend({
      outflow,
      inflow,
      status: z.enum(TRANSFER_STATUSES),
      score: z.string(),
      evidence: evidenceSchema,
    }),
  ),
  nextAfterId: transferId.nullable(),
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

async function readPairs(db: Db, spaceId: string, pairs: Pair[]) {
  if (!pairs.length) return [];
  const ids = pairs.flatMap((row) => [row.outflowTxnId, row.inflowTxnId, ...row.feeTxnIds]);
  const rows = await transferRows(db, spaceId, inArray(t.id, ids));
  const legs = new Map(rows.map((row) => [row.id, row]));
  const base = await baseCurrency(db, spaceId);
  return pairs.flatMap((row) => {
    const { id, kind, status, score, evidence, fxSpreadMinor, fxSpreadCurrency } = row;
    const debit = legs.get(row.outflowTxnId);
    const credit = legs.get(row.inflowTxnId);
    if (debit?.transferId !== id || credit?.transferId !== id) return [];
    const outflow = leg(debit);
    const inflow = leg(credit);
    const fees = row.feeTxnIds.flatMap((feeId) => {
      const fee = legs.get(feeId);
      return fee ? [leg(fee)] : [];
    });
    if (fees.length !== row.feeTxnIds.length) return [];
    return [
      {
        id,
        kind,
        status,
        score,
        evidence: evidenceSchema.parse(evidence),
        fxSpreadMinor,
        fxSpreadCurrency,
        outflow,
        inflow,
        fees,
        estimate: estimateOf(row, debit, credit, base?.code),
      },
    ];
  });
}

export async function listTransfers(
  db: Db,
  spaceId: string,
  input: z.output<typeof TRANSFER_LIST>,
) {
  const limit = input.limit ?? TRANSACTIONS_LIST_DEFAULT_LIMIT;
  const rows = await visibleTransferPage(db, spaceId, input, limit + 1);
  const page = rows.slice(0, limit);
  return {
    items: await readPairs(db, spaceId, page),
    nextAfterId: rows.length > limit ? (page.at(-1)?.id ?? null) : null,
  };
}

export async function transferDetail(db: Db, spaceId: string, id: string, sourceId: string) {
  const [row] = await readPairs(
    db,
    spaceId,
    await transferPairs(db, spaceId, eq(transfers.id, id)),
  );
  if (!row || (sourceId !== row.outflow.id && sourceId !== row.inflow.id)) return null;
  const { kind, fxSpreadMinor, fxSpreadCurrency, fees, estimate } = row;
  return {
    id,
    kind,
    fxSpreadMinor,
    fxSpreadCurrency,
    fees,
    estimate,
    counterpart: sourceId === row.outflow.id ? row.inflow : row.outflow,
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
  const items = proposals.flatMap(({ id, kind, aId, bId, score, evidence, createdAt }) => {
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
        createdAt,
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
