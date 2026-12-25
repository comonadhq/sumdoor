import { eq } from "drizzle-orm";

import { spaces } from "../schema";
import type { Db } from "./db";

/** Holds the Base currency of a Space until the transaction ends, beside other writers of a snapshot (ADR 0012 D2). */
export async function holdSpaceBaseCurrency(db: Db, spaceId: string): Promise<void> {
  await db.select({ id: spaces.id }).from(spaces).where(eq(spaces.id, spaceId)).for("share");
}

/** Waits for each open writer of a snapshot, then keeps new ones out until the transaction ends (ADR 0012 D2). */
export async function lockSpaceForSwitch(db: Db, spaceId: string): Promise<boolean> {
  const rows = await db
    .select({ id: spaces.id })
    .from(spaces)
    .where(eq(spaces.id, spaceId))
    .for("no key update");
  return rows.length === 1;
}

/** Writes the Base currency of a Space, in the last transaction of `ledger.recompute_base` only (ADR 0003 D4). */
export async function writeSpaceBaseCurrency(
  db: Db,
  spaceId: string,
  baseCurrency: string,
): Promise<void> {
  await db.update(spaces).set({ baseCurrency }).where(eq(spaces.id, spaceId));
}
