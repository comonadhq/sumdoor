import type { Db } from "@sumdoor/db/queries/db";
import { sql } from "drizzle-orm";

import { serviceContextStatement } from "../../api/roles";
import { spaceOwnerId } from "../access/read-contracts";

export async function withRecurringWrite<T>(
  db: Db,
  spaceId: string,
  work: (write: Db) => Promise<T>,
) {
  if (!(await spaceOwnerId(db, spaceId))) throw new Error("Space unavailable");
  const [role] = await db.execute(sql`select current_user = 'authenticated' as scoped`);
  if (!role?.scoped) return work(db);
  try {
    return await db.transaction(async (write) => {
      await write.execute(serviceContextStatement(null));
      return work(write);
    });
  } finally {
    await db.execute(sql`set local role authenticated`);
  }
}
