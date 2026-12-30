import type { Db } from "@sumdoor/db/queries/db";
import type { transactions } from "@sumdoor/db/schema";
import { sql } from "drizzle-orm";
import { z } from "zod";

type ProviderKey = {
  spaceId: string;
  accountId: string;
  provider: "plaid" | "saltedge";
  providerTxnId: string;
};

type Row = typeof transactions.$inferSelect;

const chainIds = z.array(z.object({ id: z.guid() }));

export async function providerChainIds(db: Db, key: ProviderKey) {
  const { spaceId, accountId, providerTxnId } = key;
  const rows = await db.execute(sql`
    with recursive chain as (
      select id, coalesce(merged_into_id, superseded_by_id) as successor
      from public.transactions
      where space_id = ${spaceId} and account_id = ${accountId}
        and provider_txn_id = ${providerTxnId}
        and (${key.provider} = 'plaid' or status <> 'pending')
      union
      select t.id, coalesce(t.merged_into_id, t.superseded_by_id)
      from public.transactions t join chain c on t.id = c.successor
      where t.space_id = ${spaceId} and t.account_id = ${accountId}
    ) select id from chain
  `);
  return chainIds.parse(rows).map(({ id }) => id);
}

export function canonicalRow(rows: readonly Row[], key: ProviderKey) {
  const byId = new Map(rows.map((row) => [row.id, row]));
  const visited = new Set<string>();
  let row = rows.find((candidate) => candidate.providerTxnId === key.providerTxnId);
  for (;;) {
    if (!row || row.spaceId !== key.spaceId || row.accountId !== key.accountId)
      throw new Error("Canonical target unavailable");
    if (visited.has(row.id)) throw new Error("Canonical cycle");
    if (row.mergedIntoId && row.supersededById) throw new Error("Ambiguous canonical target");
    if (row.removedAt || row.synthetic || row.manual || row.importBatchId) return null;
    if (row.status === "pending" && key.provider === "saltedge") return null;
    const next = row.mergedIntoId ?? row.supersededById;
    if (!next) return row;
    visited.add(row.id);
    row = byId.get(next);
  }
}
