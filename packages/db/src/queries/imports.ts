import { and, eq, isNotNull, isNull } from "drizzle-orm";

import { importBatches, importPresets } from "../schema";
import type { ImportBatchSignage } from "../vocabularies";
import type { Db } from "./db";
import { validateImportMappingWrite } from "./import-batches";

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
