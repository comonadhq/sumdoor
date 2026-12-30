import { and, desc, eq, isNotNull, isNull, sql } from "drizzle-orm";

import { accounts, currencies, importBatches, importPresets, transactions } from "../schema";
import type { ImportBatchSignage } from "../vocabularies";
import type { Db } from "./db";
import { validateImportMappingWrite } from "./import-batches";
import { visibleTransactionsWhere } from "./transactions";

export function listTransactionPresets(db: Db) {
  return db
    .select()
    .from(importPresets)
    .where(eq(importPresets.target, "transactions"))
    .orderBy(importPresets.slug);
}

export async function storeImportMapping(
  db: Db,
  spaceId: string,
  batchId: string,
  mapping: Readonly<Record<string, unknown>>,
  signage: ImportBatchSignage,
) {
  const input = validateImportMappingWrite(spaceId, batchId, mapping, signage);
  const [saved] = await db
    .update(importBatches)
    .set({ mapping: input.mapping, signage: input.signage })
    .where(
      and(
        eq(importBatches.spaceId, input.spaceId),
        eq(importBatches.id, input.batchId),
        eq(importBatches.status, "pending"),
        eq(importBatches.source, "csv"),
        isNotNull(importBatches.filePath),
        isNull(importBatches.undoneAt),
      ),
    )
    .returning({ mapping: importBatches.mapping, signage: importBatches.signage });
  return saved ?? null;
}

export async function importCurrencies(db: Db) {
  const rows = await db
    .select({ code: currencies.code, exponent: currencies.exponent })
    .from(currencies);
  return new Map(rows.map(({ code, exponent }) => [code, exponent]));
}

export async function csvBatch(db: Db, id: string) {
  const [row] = await db
    .select()
    .from(importBatches)
    .where(and(eq(importBatches.id, id), eq(importBatches.source, "csv")));
  return row;
}

export async function serializeImport(db: Db, accountId: string, sha: string) {
  const key = `import:${accountId.toLowerCase()}:${sha}`;
  await db.execute(sql`select pg_advisory_xact_lock(hashtextextended(${key},0))`);
}

export async function lockImport(db: Db, id: string) {
  const batch = await csvBatch(db, id);
  if (!batch) return;
  await serializeImport(db, batch.accountId, batch.fileSha256);
  const [locked] = await db
    .select()
    .from(importBatches)
    .where(
      and(
        eq(importBatches.id, id),
        eq(importBatches.source, "csv"),
        eq(importBatches.accountId, batch.accountId),
        eq(importBatches.fileSha256, batch.fileSha256),
        eq(importBatches.spaceId, batch.spaceId),
      ),
    )
    .for("update");
  return locked;
}

export async function startImport(db: Db, id: string) {
  const [row] = await db
    .update(importBatches)
    .set({ status: "running", startedAt: sql`clock_timestamp()` })
    .where(and(eq(importBatches.id, id), eq(importBatches.status, "pending")))
    .returning();
  return row;
}

export async function failImport(db: Db, id: string) {
  const batch = await lockImport(db, id);
  if (!batch || (batch.status !== "pending" && batch.status !== "running")) return;
  await db
    .update(importBatches)
    .set({ status: "failed", rowCount: 0, invalidRows: [] })
    .where(and(eq(importBatches.id, id), eq(importBatches.status, batch.status)));
}

export async function countImportRepeats(
  db: Db,
  spaceId: string,
  accountId: string,
  rows: readonly { bookedDate: string; fingerprint: string | null }[],
) {
  const candidates = rows.filter((row) => row.fingerprint !== null);
  if (!candidates.length) return 0;
  const [result] = await db.execute(sql`select count(*)::int as repeats
    from jsonb_to_recordset(${JSON.stringify(candidates)}::jsonb) as candidate("bookedDate" date, fingerprint text)
    where exists (select 1 from ${transactions}
      where ${transactions.spaceId}=${spaceId} and ${transactions.accountId}=${accountId}
        and ${transactions.bookedDate}=candidate."bookedDate" and ${transactions.fingerprint}=candidate.fingerprint
        and ${visibleTransactionsWhere()})`);
  if (typeof result?.repeats !== "number") throw new Error("Missing import repeat count");
  return result.repeats;
}

export function importHistory(db: Db, spaceId: string) {
  return db
    .select({
      id: importBatches.id,
      account: { id: accounts.id, name: accounts.name, currency: accounts.currency },
      status: importBatches.status,
      startedAt: importBatches.startedAt,
      row_count: importBatches.rowCount,
      invalid_row_count: sql<number>`jsonb_array_length(${importBatches.invalidRows})`,
      undoneAt: importBatches.undoneAt,
      createdAt: importBatches.createdAt,
    })
    .from(importBatches)
    .innerJoin(
      accounts,
      and(eq(accounts.spaceId, importBatches.spaceId), eq(accounts.id, importBatches.accountId)),
    )
    .where(eq(importBatches.spaceId, spaceId))
    .orderBy(desc(importBatches.createdAt), desc(importBatches.id));
}

export async function importSpace(db: Db, { id }: { id: string }) {
  const [batch] = await db
    .select({ spaceId: importBatches.spaceId })
    .from(importBatches)
    .where(eq(importBatches.id, id));
  return batch?.spaceId;
}

export async function claimImportUndo(db: Db, spaceId: string, id: string, undoneAt: string) {
  const [claimed] = await db
    .update(importBatches)
    .set({ undoneAt })
    .where(
      and(
        eq(importBatches.spaceId, spaceId),
        eq(importBatches.id, id),
        eq(importBatches.status, "completed"),
        isNull(importBatches.undoneAt),
      ),
    )
    .returning({ id: importBatches.id });
  return claimed !== undefined;
}

export async function markImportRows(
  db: Db,
  spaceId: string,
  batchId: string,
  undoneAt: string,
  members: readonly string[] = [],
) {
  const batch = sql`t.space_id = ${spaceId} and t.import_batch_id = ${batchId}`;
  const live = sql`${batch} and t.removed_at is null`;
  // ADR 0014 D6. Read links in a fresh snapshot after waiting for edits and foreign key checks.
  await db.execute(
    sql`select t.id from public.transactions t where ${batch} order by t.id for update`,
  );
  return db.execute(sql`
    with reviewed as (
      select t.id, case
        when cardinality(t.locked_fields) > 0 then 'locked_fields'
        when t.flow_type_override is not null then 'flow_type_override'
        when t.notes <> '' then 'notes'
        when exists (select from public.transaction_tags where transaction_id = t.id and space_id = t.space_id) then 'tags'
        when exists (select from public.attachments where transaction_id = t.id and space_id = t.space_id) then 'attachments'
        when exists (select from public.transaction_splits where transaction_id = t.id and space_id = t.space_id) then 'splits'
        when t.transfer_id is not null or exists (
          select from public.transfers p where p.space_id = t.space_id and p.fee_txn_ids @> array[t.id]
        ) then 'transfer_id'
        when t.merged_into_id is not null then 'merged_into_id'
        when exists (select from public.transactions m where m.space_id = t.space_id
          and (m.merged_into_id = t.id or m.superseded_by_id = t.id)) then 'canonical'
        when t.superseded_by_id is not null then 'superseded_by_id'
        when t.reconciled_at is not null then 'reconciled_at'
        when t.recurring_series_id is not null then 'recurring_series_id'
        when t.id = any(${sql.param(members)}::uuid[]) then 'recurring_membership'
      end as reason
      from public.transactions t where ${live}
    ), marked as (
      update public.transactions t set removed_at = ${undoneAt}
      from reviewed r where t.id = r.id and r.reason is null and ${live}
      returning t.id
    )
    select id, null as reason from marked
    union all select id, reason from reviewed where reason is not null
    order by id`);
}

function importMark(spaceId: string, batchId: string, undoneAt: string) {
  return and(
    eq(importBatches.spaceId, spaceId),
    eq(importBatches.id, batchId),
    eq(importBatches.undoneAt, undoneAt),
  );
}

export async function hasImportMark(db: Db, spaceId: string, batchId: string, undoneAt: string) {
  const [batch] = await db
    .select({ id: importBatches.id })
    .from(importBatches)
    .where(importMark(spaceId, batchId, undoneAt));
  return batch !== undefined;
}

export async function restoreImportRows(
  db: Db,
  spaceId: string,
  batchId: string,
  undoneAt: string,
  transactionIds: readonly string[],
) {
  const [claimed] = await db
    .update(importBatches)
    .set({ undoneAt: null })
    .where(importMark(spaceId, batchId, undoneAt))
    .returning({ id: importBatches.id });
  if (!claimed) return null;
  const restored = await db
    .update(transactions)
    .set({ removedAt: null })
    .where(
      and(
        eq(transactions.spaceId, spaceId),
        eq(transactions.importBatchId, batchId),
        eq(transactions.removedAt, undoneAt),
        isNull(transactions.mergedIntoId),
        isNull(transactions.supersededById),
        sql`${transactions.id} in (select value::uuid from jsonb_array_elements_text(${JSON.stringify(transactionIds)}::jsonb))`,
      ),
    )
    .returning({ id: transactions.id });
  return restored.map(({ id }) => id).sort();
}
