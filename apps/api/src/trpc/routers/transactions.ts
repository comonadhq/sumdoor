import { doorError } from "../../api/errors";
import {
  readTransactions,
  readTransactionsSearch,
  TRANSACTIONS_QUERY,
  TRANSACTIONS_READ,
  TRANSACTIONS_SEARCH_QUERY,
} from "../../services/ledger/transactions";
import { router, spaceProcedure } from "../init";

export const transactionsRouter = router({
  list: spaceProcedure
    .meta({
      rest: { method: "GET", path: "/transactions", summary: "List the Transactions" },
      mcp: {
        tool: "transactions_list",
        title: "List the Transactions",
        description:
          "Lists the Transactions of the Space, newest effective date first, 50 to a page and at most 200. Prefer it to read a period, an Account, a status or synthetic rows. A filter that takes a list keeps a row that matches any of its values. Amounts are integers in minor units beside their currency, negative for an outflow. An amount that is not known reads not_available with its reason, never 0. The answer is partial when the period starts before the complete history of a listed Account. Pass nextCursor as cursor to read the next page. When meta says truncated, repeat the call with a smaller limit. fxRate converts into the Base currency. Source: European Central Bank (ECB) euro foreign exchange reference rates",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      },
      scope: "transactions.read",
    })
    .input(TRANSACTIONS_QUERY.default({}))
    .output(TRANSACTIONS_READ)
    .query(async ({ ctx, input }) => {
      const answered = await readTransactions(ctx.db, ctx.principal.spaceId, input);
      if (!answered.ok) throw doorError(answered.refusal);
      return answered.read;
    }),
  search: spaceProcedure
    .meta({
      rest: { method: "GET", path: "/transactions/search", summary: "Search the Transactions" },
      mcp: {
        tool: "transactions_search",
        title: "Search the Transactions",
        description:
          "Searches the Transactions of the Space by text across description, Nice name and counterparty with a trigram fallback on description, newest effective date first, with default limit 50 and max 200 subject to the MCP response-size cap. Prefer it when you have a search term; use transactions_list when you only filter by fields or period. Accepts the same filters as transactions_list, including synthetic. Amounts are integers in minor units beside their currency, negative for an outflow. An amount that is not known reads not_available with its reason, never 0. The answer is partial when the period starts before the complete history of a listed Account. Pass nextCursor as cursor to read the next page. When meta says truncated, repeat the call with a smaller limit. fxRate converts into the Base currency. Source: European Central Bank (ECB) euro foreign exchange reference rates",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      },
      scope: "transactions.read",
    })
    .input(TRANSACTIONS_SEARCH_QUERY)
    .output(TRANSACTIONS_READ)
    .query(async ({ ctx, input }) => {
      const answered = await readTransactionsSearch(ctx.db, ctx.principal.spaceId, input);
      if (!answered.ok) throw doorError(answered.refusal);
      return answered.read;
    }),
});
