import type { Db } from "@sumdoor/db/queries/db";
import { joinTransactionUpdatedEvents } from "@sumdoor/db/queries/events";
import { holdSpaceBaseCurrency } from "@sumdoor/db/queries/space_base_currency";
import {
  applyMerchantProposals,
  ENRICHMENT_FIELDS,
  type EnrichmentRow,
  lockTransactionForRestore,
  lockVisibleTransactionsByIds,
  MERCHANT_COLUMNS,
  type MerchantProposal,
  restoreTransaction,
  updateTransactions,
} from "@sumdoor/db/queries/transactions";
import { transactions } from "@sumdoor/db/schema";
import {
  FLOW_TYPES,
  TRANSACTION_COUNTRY_SOURCES,
  TRANSACTION_MERCHANT_SOURCES,
} from "@sumdoor/db/vocabularies";
import { USER_CONFIDENCE } from "@sumdoor/merchants";
import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";

import { refused, UNDO_STALE } from "./accounts";
import { lockPurchaseCredits, type RefundLocks, withRefundRefusal } from "./refund-history";
import { classifyTransactions } from "./refunds";

export async function writeMerchantPatches(
  db: Db,
  spaceId: string,
  proposals: readonly MerchantProposal[],
  previous: readonly EnrichmentRow[] = [],
  locks?: RefundLocks,
) {
  await holdSpaceBaseCurrency(db, spaceId);
  const inputs = proposals.map(({ expected }) => expected);
  const ids = inputs.map((row) => row.id);
  const locked =
    locks ??
    (await lockPurchaseCredits(db, spaceId, ids, [
      ...proposals.flatMap(({ patch }) => patch.merchantId ?? []),
      ...previous.flatMap((row) => row.merchantId ?? []),
    ]));
  const saved = await applyMerchantProposals(db, spaceId, proposals);
  if (!saved.ok || saved.staleIds.length) return saved;
  const derived = await classifyTransactions(db, spaceId, ids, {
    locked,
    previous: [...inputs, ...previous],
  });
  if (!derived.length) return saved;
  const changed = new Set([
    ...saved.changed.map((row) => row.id),
    ...derived.map((event) => event.keyParts[0]),
  ]);
  const final = await db
    .select(ENRICHMENT_FIELDS)
    .from(transactions)
    .where(and(eq(transactions.spaceId, spaceId), inArray(transactions.id, [...changed])))
    .orderBy(transactions.id);
  const events = joinTransactionUpdatedEvents([...saved.events, ...derived]).map((event) => ({
    ...event,
    undo: null,
  }));
  return { ...saved, changed: final, events };
}

const snapshot = z.object({
  merchantId: z.guid().nullable(),
  merchantSource: z.enum(TRANSACTION_MERCHANT_SOURCES).nullable(),
  merchantConfidence: z.int().nullable(),
  displayName: z.string().nullable(),
  categoryId: z.guid().nullable(),
  flowType: z.enum(FLOW_TYPES),
  countryCode: z.string().nullable(),
  countrySource: z.enum(TRANSACTION_COUNTRY_SOURCES).nullable(),
  countryConfidence: z.int().nullable(),
  lockedFields: z.array(z.string()),
});
export const ASSIGNMENT_ROWS = z
  .array(z.strictObject({ id: z.guid(), before: snapshot, after: snapshot }))
  .min(1);
type AssignmentRows = z.output<typeof ASSIGNMENT_ROWS>;

function lockAssignmentRows(db: Db, spaceId: string, rows: AssignmentRows) {
  return lockPurchaseCredits(
    db,
    spaceId,
    rows.map((row) => row.id),
    rows.flatMap((row) => row.before.merchantId ?? []),
  );
}

export const checkAssignmentRows = withRefundRefusal(prepareAssignmentUndo);

async function prepareAssignmentUndo(db: Db, spaceId: string, rows: AssignmentRows) {
  await holdSpaceBaseCurrency(db, spaceId);
  const locked = await lockAssignmentRows(db, spaceId, rows);
  for (const row of rows)
    if (!(await lockTransactionForRestore(db, spaceId, row.id, row.after))) return UNDO_STALE;
  return { ok: true as const, prepared: locked };
}

export const restoreAssignmentRows = withRefundRefusal(restoreAssignment);

async function restoreAssignment(
  db: Db,
  spaceId: string,
  rows: AssignmentRows,
  scope?: RefundLocks,
) {
  await holdSpaceBaseCurrency(db, spaceId);
  const locked = scope ?? (await lockAssignmentRows(db, spaceId, rows));
  for (const row of rows)
    if (!(await restoreTransaction(db, spaceId, row.id, row.after, row.before))) return UNDO_STALE;
  await classifyTransactions(
    db,
    spaceId,
    rows.map((row) => row.id),
    { locked, previous: rows.map(({ id, after }) => ({ id, merchantId: after.merchantId })) },
  );
  return { ok: true as const, events: [] };
}

function unchangedDescriptor(a: EnrichmentRow, b: EnrichmentRow) {
  return (
    a.rawDescription === b.rawDescription &&
    a.counterpartyName === b.counterpartyName &&
    a.importBatchId === b.importBatchId &&
    a.countryCode === b.countryCode &&
    a.countrySource === b.countrySource
  );
}

export async function suggestName(
  db: Db,
  spaceId: string,
  source: EnrichmentRow,
  displayName: string,
) {
  const lock = await lockVisibleTransactionsByIds(db, spaceId, [source.id]);
  if (!lock.ok) return refused({ code: "FORBIDDEN" });
  if (!unchangedDescriptor(lock.rows[0], source))
    return refused({ code: "CONFLICT", reason: "descriptor_changed" });
  const saved = await updateTransactions(db, spaceId, {
    ids: [source.id],
    actor: "system",
    patch: { displayName },
  });
  if (!saved.ok) return refused({ code: "FORBIDDEN" });
  return { ok: true as const, displayName: saved.items[0].transaction.displayName };
}

export const assignRows = withRefundRefusal(assignMerchantToRows);

async function assignMerchantToRows(
  db: Db,
  spaceId: string,
  source: EnrichmentRow,
  merchantId: string,
  similar: readonly EnrichmentRow[],
  derive: (rows: EnrichmentRow[]) => Promise<MerchantProposal[]>,
) {
  await holdSpaceBaseCurrency(db, spaceId);
  const ids = [source.id, ...similar.map((r) => r.id)] as const;
  const locked = await lockPurchaseCredits(db, spaceId, ids, [merchantId]);
  const lock = await lockVisibleTransactionsByIds(db, spaceId, ids);
  if (!lock.ok) return refused({ code: "FORBIDDEN" });
  const expected = new Map([source, ...similar].map((row) => [row.id, row]));
  const before = new Map<string, z.output<typeof snapshot>>();
  const rows: EnrichmentRow[] = [];
  for (const row of lock.rows) {
    const original = expected.get(row.id);
    if (!original || !unchangedDescriptor(original, row))
      return refused({ code: "CONFLICT", reason: "descriptor_changed" });
    if (row.id !== source.id && MERCHANT_COLUMNS.some((key) => row.lockedFields.includes(key)))
      continue;
    before.set(row.id, snapshot.parse(row));
    if (row.id !== source.id) {
      rows.push(row);
      continue;
    }
    const saved = await updateTransactions(db, spaceId, {
      ids: [row.id],
      actor: "user",
      patch: { merchantId, merchantSource: "user", merchantConfidence: USER_CONFIDENCE },
    });
    if (!saved.ok) return refused({ code: "FORBIDDEN" });
    rows.push(saved.items[0].transaction);
  }
  const result = await writeMerchantPatches(db, spaceId, await derive(rows), [source], locked);
  if (!result.ok || result.staleIds.length)
    return refused({ code: "CONFLICT", reason: "assignment_changed" });
  const updated = new Map(result.changed.map((row) => [row.id, row]));
  return {
    ok: true as const,
    rows: rows.map((row) => ({
      id: row.id,
      before: snapshot.parse(before.get(row.id)),
      after: snapshot.parse(updated.get(row.id) ?? row),
    })),
  };
}
