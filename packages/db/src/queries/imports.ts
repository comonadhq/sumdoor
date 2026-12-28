import { and, eq, isNotNull, isNull, sql } from "drizzle-orm";

import { currencies, importBatches, importPresets, transactions } from "../schema";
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
