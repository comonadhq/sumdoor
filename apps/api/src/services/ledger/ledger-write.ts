import type { Db } from "@sumdoor/db/queries/db";
import { sql } from "drizzle-orm";

import { serviceContextStatement } from "../../api/roles";
import { spaceOwnerId } from "../access/read-contracts";

export async function withLedgerWrite<T>(db: Db, spaceId: string, work: (write: Db) => Promise<T>) {
  const [role] = await db.execute(sql`select current_user as role`);
  if (role?.role === "sumdoor_service" || role?.role === "sumdoor_jobs") return work(db);
  if (role?.role !== "authenticated" || !(await spaceOwnerId(db, spaceId)))
    throw new Error("Space unavailable");
  try {
    return await db.transaction(async (write) => {
      await write.execute(serviceContextStatement(null));
      return work(write);
    });
  } finally {
    await db.execute(sql`set local role authenticated`);
  }
}
