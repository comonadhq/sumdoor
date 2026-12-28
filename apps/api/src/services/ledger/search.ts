import { searchAccounts } from "@sumdoor/db/queries/accounts";
import type { Db } from "@sumdoor/db/queries/db";
import { normalizeSearchQuery } from "@sumdoor/db/queries/transactions";
import type { Read } from "@sumdoor/permissions/read";
import { z } from "zod";

import type { SpacePrincipal } from "../../api/resolve-principal";
import { holdsScope } from "../../api/scope";
import { MERCHANT, searchMerchants } from "../enrichment/read-contracts";
import { ACCOUNT, accountOf, type Refused } from "./accounts";
import { readTransactionsSearch, TRANSACTION, TRANSACTIONS_SEARCH_QUERY } from "./transactions";

export const SEARCH_GLOBAL = z.strictObject({
  query: TRANSACTIONS_SEARCH_QUERY.shape.query,
  limit: z.int().min(1).max(20).default(5),
});
const HITS = z.object({
  transactions: z.array(TRANSACTION),
  accounts: z.array(ACCOUNT),
  merchants: z.array(MERCHANT),
});
export const SEARCH_READ = z.discriminatedUnion("state", [
  z.object({ state: z.literal("empty") }),
  z.object({ state: z.literal("ready"), data: HITS }),
]) satisfies z.ZodType<Read<z.output<typeof HITS>>>;

export async function globalSearch(
  db: Db,
  principal: SpacePrincipal,
  { query, limit }: z.output<typeof SEARCH_GLOBAL>,
): Promise<{ ok: true; read: z.output<typeof SEARCH_READ> } | Refused> {
  const { spaceId } = principal;
  const answer = await readTransactionsSearch(db, spaceId, { query, limit });
  if (!answer.ok) return answer;
  const transactions = answer.read.state === "empty" ? [] : answer.read.data.items;
  const accounts = holdsScope(principal, "accounts.read")
    ? (await searchAccounts(db, spaceId, query, limit)).map(accountOf)
    : [];
  const text = normalizeSearchQuery(query);
  const merchants =
    text && holdsScope(principal, "merchants.read")
      ? await searchMerchants(db, spaceId, { query: text, limit })
      : [];
  if (!transactions.length && !accounts.length && !merchants.length)
    return { ok: true, read: { state: "empty" } };
  return { ok: true, read: { state: "ready", data: { transactions, accounts, merchants } } };
}
