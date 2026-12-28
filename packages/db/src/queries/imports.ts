import { and, eq, isNotNull } from "drizzle-orm";

import { importBatches, importPresets } from "../schema";
import type { ImportBatchSignage } from "../vocabularies";
import type { Db } from "./db";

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
  const [saved] = await db
    .update(importBatches)
    .set({ mapping, signage })
    .where(
      and(
        eq(importBatches.spaceId, spaceId),
        eq(importBatches.id, batchId),
        eq(importBatches.status, "pending"),
        eq(importBatches.source, "csv"),
        isNotNull(importBatches.filePath),
      ),
    )
    .returning({ mapping: importBatches.mapping, signage: importBatches.signage });
  return saved ?? null;
}
