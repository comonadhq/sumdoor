import { doorError } from "../../api/errors";
import { globalSearch, SEARCH_GLOBAL, SEARCH_READ } from "../../services/ledger/search";
import { router, spaceProcedure } from "../init";

export const searchRouter = router({
  global: spaceProcedure
    .meta({
      rest: { method: "GET", path: "/search/global", summary: "Search Transactions and Accounts" },
      mcp: {
        tool: "search_global",
        title: "Search Transactions and Accounts",
        description:
          "Find recent matching Transactions and, with accounts.read, Accounts by Account or Wallet name. Returns up to 5 hits per kind by default, at most 20. Use transactions_search for filters or pagination. Amounts use integer amountMinor and currency. Source: European Central Bank (ECB) euro foreign exchange reference rates",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      },
      scope: "transactions.read",
    })
    .input(SEARCH_GLOBAL)
    .output(SEARCH_READ)
    .query(async ({ ctx, input }) => {
      const answer = await globalSearch(ctx.db, ctx.principal, input);
      if (!answer.ok) throw doorError(answer.refusal);
      return answer.read;
    }),
});
