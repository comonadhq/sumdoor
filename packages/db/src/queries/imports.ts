import { eq } from "drizzle-orm";

import { importPresets } from "../schema";
import type { Db } from "./db";

export function listTransactionPresets(db: Db) {
  return db
    .select()
    .from(importPresets)
    .where(eq(importPresets.target, "transactions"))
    .orderBy(importPresets.slug);
}
