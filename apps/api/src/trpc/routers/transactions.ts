import { afterMutation } from "../../api/after-mutation";
import { doorError } from "../../api/errors";
import {
  deleteTransactions,
  excludeTransactions,
  getTransaction,
  readTransactions,
  readTransactionsSearch,
  spaceOfTransaction,
  TRANSACTION_DETAIL,
  TRANSACTIONS_BULK_RESULT,
  TRANSACTIONS_DELETE,
  TRANSACTIONS_DELETE_RESULT,
  TRANSACTIONS_EXCLUDE,
  TRANSACTIONS_GET,
  TRANSACTIONS_QUERY,
  TRANSACTIONS_READ,
  TRANSACTIONS_SEARCH_QUERY,
  TRANSACTIONS_UPDATE,
  TRANSACTIONS_UPDATE_BULK,
  updateTransaction,
  updateTransactionsBulk,
} from "../../services/ledger/transactions";
import { router, rowScoped, spaceProcedure } from "../init";

export const transactionsRouter = router({
  list: spaceProcedure
    .meta({
      rest: { method: "GET", path: "/transactions", summary: "List the Transactions" },
      mcp: {
        tool: "transactions_list",
        title: "List the Transactions",
        description:
          "Lists the Transactions of the Space, newest effective date first, 50 to a page and at most 200. Prefer it to read a period, an Account or a status. A filter that takes a list keeps a row that matches any of its values. Amounts are integers in minor units beside their currency, negative for an outflow. An amount that is not known reads not_available with its reason, never 0. The answer is partial when the period starts before the complete history of a listed Account. Pass nextCursor as cursor to read the next page. When meta says truncated, repeat the call with a smaller limit. fxRate converts into the Base currency. Source: European Central Bank (ECB) euro foreign exchange reference rates",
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
  updateBulk: spaceProcedure
    .meta({
      rest: {
        method: "PATCH",
        path: "/transactions/bulk",
        summary: "Update Transactions in bulk",
      },
      mcp: {
        tool: "transactions_update_bulk",
        title: "Update Transactions in bulk",
        description:
          "Updates Category and Tags on 1 to 200 Transactions of the Space in one transaction. Prefer it when applying the same Category or Tag change to several rows at once. Pass categoryId (or null to clear) and/or addTags and removeTags by Tag name; missing Tag names in addTags are created in the same transaction. Only the fields given change, category_id joins locked_fields, and each row's flow_type is re-derived unless flow_type_override is set or flow_type is locked. On a split row, its Splits and their Flow types stay unchanged. Fails all-or-nothing if any id is missing or hidden, or if categoryId is unknown.",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
      },
      scope: "transactions.write",
    })
    .input(TRANSACTIONS_UPDATE_BULK)
    .output(TRANSACTIONS_BULK_RESULT)
    .mutation(async ({ ctx, input }) => {
      const updated = await updateTransactionsBulk(ctx.db, ctx.principal.spaceId, input);
      if (!updated.ok) throw doorError(updated.refusal);
      afterMutation(ctx, updated.events);
      return updated.result;
    }),
  exclude: spaceProcedure
    .meta({
      rest: {
        method: "POST",
        path: "/transactions/exclude",
        summary: "Exclude or restore Transactions",
      },
      mcp: {
        tool: "transactions_exclude",
        title: "Exclude or restore Transactions",
        description:
          "Marks 1 to 200 posted Transactions as excluded (excluded: true) or restores excluded Transactions to posted (excluded: false) in one transaction. Prefer it over transactions_delete when leaving out rows fed by a bank connection or keeping a row visible under its status. Fails all-or-nothing with not_posted if any row is not posted when excluded is true, or with not_excluded if any row is not excluded when excluded is false. Locks status, leaves removed_at null, and triggers a balance snapshot after commit.",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
      },
      scope: "transactions.write",
    })
    .input(TRANSACTIONS_EXCLUDE)
    .output(TRANSACTIONS_BULK_RESULT)
    .mutation(async ({ ctx, input }) => {
      const updated = await excludeTransactions(ctx.db, ctx.principal.spaceId, input, ctx);
      if (!updated.ok) throw doorError(updated.refusal);
      afterMutation(ctx, updated.events);
      return updated.result;
    }),
  delete: spaceProcedure
    .meta({
      rest: {
        method: "POST",
        path: "/transactions/delete",
        summary: "Remove Transactions",
      },
      mcp: {
        tool: "transactions_delete",
        title: "Remove Transactions",
        description:
          "Soft-removes 1 to 200 manual or imported Transactions by setting removed_at and locking removed_at. The first call removes nothing and returns the effect sentence with a confirmToken; call again with the confirmToken to apply. Refuses any row fed by a Provider (provider_txn_id) or marked synthetic with 409 not_removable before minting a token, all-or-nothing; use transactions_exclude for those rows. Removed rows leave every list, search and report and trigger a balance snapshot after commit.",
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        confirm: true,
      },
      scope: "transactions.write",
    })
    .input(TRANSACTIONS_DELETE)
    .output(TRANSACTIONS_DELETE_RESULT)
    .mutation(async ({ ctx, input }) => {
      const deleted = await deleteTransactions(
        ctx.db,
        ctx.principal.spaceId,
        input,
        ctx.confirmation.confirm,
        ctx,
      );
      if (!deleted.ok) throw doorError(deleted.refusal);
      afterMutation(ctx, deleted.events);
      return deleted.result;
    }),
  get: rowScoped(TRANSACTIONS_GET, spaceOfTransaction)
    .meta({
      rest: { method: "GET", path: "/transactions/{id}", summary: "Read a Transaction" },
      mcp: {
        tool: "transactions_get",
        title: "Read a Transaction",
        description:
          "Read one Transaction by id with its Splits, Tags and Attachments. Use transactions_list to find an id. Amounts are integer minor units beside their currency. Missing amounts read not_available with a reason. Source: European Central Bank (ECB) euro foreign exchange reference rates",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      },
      scope: "transactions.read",
    })
    .output(TRANSACTION_DETAIL)
    .query(async ({ ctx, input }) => {
      const transaction = await getTransaction(ctx.db, ctx.principal.spaceId, input.id);
      if (transaction === null) throw doorError({ code: "FORBIDDEN" });
      return transaction;
    }),
  update: rowScoped(TRANSACTIONS_UPDATE, spaceOfTransaction)
    .meta({
      rest: { method: "PATCH", path: "/transactions/{id}", summary: "Update a Transaction" },
      mcp: {
        tool: "transactions_update",
        title: "Update a Transaction",
        description:
          "Edit one Transaction by id. Pass null to clear categoryId, flowTypeOverride or notes. Tags replace the entire set by name and create missing Tags. Omitted fields stay unchanged. Use transactions_update_bulk to add or remove Tags across rows. Returns the Transaction with integer minor units beside their currency. Source: European Central Bank (ECB) euro foreign exchange reference rates",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
      },
      scope: "transactions.write",
    })
    .output(TRANSACTION_DETAIL)
    .mutation(async ({ ctx, input }) => {
      const updated = await updateTransaction(ctx.db, ctx.principal.spaceId, input);
      if (!updated.ok) throw doorError(updated.refusal);
      afterMutation(ctx, updated.events);
      return updated.result;
    }),
});
