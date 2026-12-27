import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";

import {
  accounts,
  attachments,
  exports as jobs,
  tags,
  transactions as tx,
  transactionSplits as splits,
  transactionTags,
} from "../schema";
import type { ExportDelimiter } from "../vocabularies";
import type { Db } from "./db";
import { visibleTransactionsWhere } from "./transactions";

// B09/S7, Open questions 7–9. One task deadline also bounds a lost dispatch.
export const EXPORT_DURATION_SECONDS = 30 * 60;
// A build can cross the deadline inside one transaction, where now() would stay fixed.
const isLive = sql<boolean>`${jobs.createdAt} > clock_timestamp() - make_interval(secs => ${EXPORT_DURATION_SECONDS})`;
const liveRun = (id: string) => and(eq(jobs.id, id), eq(jobs.status, "running"), isLive);

export async function requestExport(
  db: Db,
  spaceId: string,
  transactionIds: string[],
  delimiter: ExportDelimiter,
) {
  const [row] = await db
    .insert(jobs)
    .values({ spaceId, kind: "transactions", transactionIds, delimiter })
    .returning({ id: jobs.id, kind: jobs.kind });
  if (!row) throw new Error("Missing export after insert");
  return row;
}

const resultColumns = {
  id: jobs.id,
  spaceId: jobs.spaceId,
  kind: jobs.kind,
  status: jobs.status,
  createdAt: jobs.createdAt,
  rowCount: jobs.rowCount,
};

export async function exportStatus(db: Db, spaceId: string, id: string) {
  const [row] = await db
    .select({ ...resultColumns, path: jobs.path })
    .from(jobs)
    .where(and(eq(jobs.spaceId, spaceId), eq(jobs.id, id)));
  return row;
}

export async function lockExport(db: Db, id: string) {
  const [row] = await db
    .select({ ...resultColumns, isLive })
    .from(jobs)
    .where(eq(jobs.id, id))
    .for("update");
  return row;
}

export async function runningExport(db: Db, id: string) {
  const [row] = await db.select().from(jobs).where(liveRun(id)).for("update");
  return row;
}

export async function canUploadExport(db: Db, id: string) {
  const [row] = await db.select({ id: jobs.id }).from(jobs).where(liveRun(id));
  return row !== undefined;
}

export async function startExport(db: Db, spaceId: string, id: string) {
  const [row] = await db
    .update(jobs)
    .set({ status: "running" })
    .where(and(eq(jobs.spaceId, spaceId), eq(jobs.id, id), eq(jobs.status, "pending"), isLive))
    .returning({ id: jobs.id });
  return row !== undefined;
}

export async function failExport(db: Db, id: string) {
  await db
    .update(jobs)
    .set({ status: "failed" })
    .where(and(eq(jobs.id, id), inArray(jobs.status, ["pending", "running"])));
}

export async function completeExport(db: Db, spaceId: string, id: string, rowCount: number) {
  const [row] = await db
    .update(jobs)
    .set({ status: "completed", rowCount, completedAt: sql`clock_timestamp()` })
    .where(and(eq(jobs.spaceId, spaceId), liveRun(id)))
    .returning(resultColumns);
  return row;
}

const selectedIds = (ids: string[]) => sql`any(${sql.param(ids, jobs.transactionIds)}::uuid[])`;

export async function visibleExportIds(db: Db, spaceId: string, ids: string[]) {
  const rows = await db
    .select({ id: tx.id })
    .from(tx)
    .where(and(eq(tx.spaceId, spaceId), visibleTransactionsWhere(), eq(tx.id, selectedIds(ids))))
    .orderBy(desc(tx.effectiveDate), desc(tx.id));
  return rows.map((row) => row.id);
}

function byTransaction<T extends { transactionId: string }>(rows: readonly T[]) {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const group = groups.get(row.transactionId);
    if (group) group.push(row);
    else groups.set(row.transactionId, [row]);
  }
  return groups;
}

export async function exportBatch(db: Db, spaceId: string, ids: string[]) {
  const rows = await db
    .select({
      id: tx.id,
      accountId: tx.accountId,
      accountName: accounts.name,
      effectiveDate: tx.effectiveDate,
      bookedDate: tx.bookedDate,
      authorizedDate: tx.authorizedDate,
      displayName: tx.displayName,
      rawDescription: tx.rawDescription,
      counterpartyName: tx.counterpartyName,
      amountMinor: tx.amountMinor,
      currency: tx.currency,
      originalAmountMinor: tx.originalAmountMinor,
      originalCurrency: tx.originalCurrency,
      baseAmountMinor: tx.baseAmountMinor,
      baseCurrency: tx.baseCurrency,
      fxRate: tx.fxRate,
      fxRateDate: tx.fxRateDate,
      status: tx.status,
      kind: tx.kind,
      flowType: tx.flowType,
      categoryId: tx.categoryId,
      notes: tx.notes,
      manual: tx.manual,
      synthetic: tx.synthetic,
    })
    .from(tx)
    .innerJoin(
      sql`unnest(${sql.param(ids, jobs.transactionIds)}::uuid[]) as selected(id)`,
      eq(tx.id, sql`selected.id`),
    )
    .innerJoin(accounts, and(eq(accounts.id, tx.accountId), eq(accounts.spaceId, tx.spaceId)))
    .where(and(eq(tx.spaceId, spaceId), visibleTransactionsWhere()))
    .orderBy(desc(tx.effectiveDate), desc(tx.id));
  const parts = await db
    .select()
    .from(splits)
    .where(and(eq(splits.spaceId, spaceId), eq(splits.transactionId, selectedIds(ids))))
    .orderBy(asc(splits.id));
  const labels = await db
    .select({ transactionId: transactionTags.transactionId, name: tags.name })
    .from(transactionTags)
    .innerJoin(
      tags,
      and(eq(tags.id, transactionTags.tagId), eq(tags.spaceId, transactionTags.spaceId)),
    )
    .where(
      and(
        eq(transactionTags.spaceId, spaceId),
        eq(transactionTags.transactionId, selectedIds(ids)),
      ),
    )
    .orderBy(asc(tags.name), asc(tags.id));
  const files = await db
    .select({
      transactionId: attachments.transactionId,
      id: attachments.id,
      path: attachments.path,
      kind: attachments.kind,
    })
    .from(attachments)
    .where(and(eq(attachments.spaceId, spaceId), eq(attachments.transactionId, selectedIds(ids))))
    .orderBy(asc(attachments.id));
  const splitRows = byTransaction(parts);
  const tagRows = byTransaction(labels);
  const fileRows = byTransaction(files);
  return rows.map((row) => ({
    ...row,
    splits: splitRows.get(row.id) ?? [],
    tags: (tagRows.get(row.id) ?? []).map((tag) => tag.name),
    attachments: fileRows.get(row.id) ?? [],
  }));
}
