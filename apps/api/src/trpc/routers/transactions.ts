import { z } from "zod";

import { afterMutation } from "../../api/after-mutation";
import { doorError } from "../../api/errors";
import { holdsScope } from "../../api/scope";
import { inboxSuggestions, SUGGESTION } from "../../services/inbox/read-contracts";
import {
  ATTACHMENT_RESULT,
  attachTransaction,
  detachTransaction,
  TRANSACTIONS_ATTACH,
  TRANSACTIONS_DETACH,
} from "../../services/ledger/transaction-attachments";
import {
  createTransaction,
  deleteTransactions,
  excludeTransactions,
  getTransaction,
  readTransactions,
  readTransactionsSearch,
  spaceOfTransaction,
  splitTransaction,
  TRANSACTION_DETAIL,
  TRANSACTIONS_BULK_RESULT,
  TRANSACTIONS_CREATE,
  TRANSACTIONS_DELETE,
  TRANSACTIONS_DELETE_RESULT,
  TRANSACTIONS_EXCLUDE,
  TRANSACTIONS_GET,
  TRANSACTIONS_QUERY,
  TRANSACTIONS_READ,
  TRANSACTIONS_SEARCH_QUERY,
  TRANSACTIONS_SPLIT,
  TRANSACTIONS_UPDATE,
  TRANSACTIONS_UPDATE_BULK,
  updateTransaction,
  updateTransactionsBulk,
} from "../../services/ledger/transactions";
import { LINKED, MARK_TRANSFER, markTransfer } from "../../services/ledger/transfer-actions";
import { router, rowScoped, spaceProcedure } from "../init";
import { transferError } from "./transfers";

export const transactionsRouter = router({
  list: spaceProcedure
    .meta({
      rest: { method: "GET", path: "/transactions", summary: "List the Transactions" },
      mcp: {
        tool: "transactions_list",
        title: "List the Transactions",
        description:
          "Lists the Transactions of the Space, newest effective date first, 50 to a page and at most 200. Prefer it to read a period, an Account or a status. A filter that takes a list keeps a row that matches any of its values. categoryId matches the Transaction or any Split once. Amounts are integers in minor units beside their currency, negative for an outflow. An amount that is not known reads not_available with its reason, never 0. The answer is partial when the period starts before the complete history of a listed Account. Pass nextCursor as cursor to read the next page. When meta says truncated, repeat the call with a smaller limit. fxRate converts into the Base currency. Source: European Central Bank (ECB) euro foreign exchange reference rates",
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
          "Searches the Transactions of the Space by text across description, Nice name and counterparty with a trigram fallback on description, newest effective date first, with default limit 50 and max 200 subject to the MCP response-size cap. Prefer it when you have a search term; use transactions_list when you only filter by fields or period. Accepts the same filters as transactions_list, including synthetic and categoryId on Transactions and Splits. Amounts are integers in minor units beside their currency, negative for an outflow. An amount that is not known reads not_available with its reason, never 0. The answer is partial when the period starts before the complete history of a listed Account. Pass nextCursor as cursor to read the next page. When meta says truncated, repeat the call with a smaller limit. fxRate converts into the Base currency. Source: European Central Bank (ECB) euro foreign exchange reference rates",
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
  markTransfer: spaceProcedure
    .meta({
      scope: "transactions.write",
      rest: {
        method: "POST",
        path: "/transactions/{id}/mark-transfer",
        summary: "Mark a Transaction as a Transfer",
      },
      mcp: {
        tool: "transactions_mark_transfer",
        title: "Mark a Transaction as a Transfer",
        description:
          "Pair this Transaction with counterpartId and optional feeTxnIds, or supply accountId and a signed amountMinor to create a manual counterpart.",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
      },
    })
    .input(MARK_TRANSFER)
    .output(LINKED)
    .mutation(async ({ ctx, input }) => {
      const event = await markTransfer(ctx.db, ctx.principal.spaceId, input, ctx).catch(
        transferError,
      );
      afterMutation(ctx, [event]);
      return LINKED.parse(event.payload);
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
    .output(TRANSACTION_DETAIL.extend({ suggestions: z.array(SUGGESTION).optional() }))
    .query(async ({ ctx, input }) => {
      const transaction = await getTransaction(ctx.db, ctx.principal.spaceId, input.id);
      if (transaction === null) throw doorError({ code: "FORBIDDEN" });
      if (!holdsScope(ctx.principal, "inbox.read")) return transaction;
      const suggestions = await inboxSuggestions(ctx.db, ctx.principal.spaceId, {
        transactionId: input.id,
      });
      return suggestions.length || transaction.attachments.some((file) => file.inboxItemId)
        ? { ...transaction, suggestions }
        : transaction;
    }),
  update: rowScoped(TRANSACTIONS_UPDATE, spaceOfTransaction)
    .meta({
      rest: { method: "PATCH", path: "/transactions/{id}", summary: "Update a Transaction" },
      mcp: {
        tool: "transactions_update",
        title: "Update a Transaction",
        description:
          "Edit one Transaction by id. Setting or clearing flowTypeOverride updates every Split. Pass null to clear categoryId, flowTypeOverride or notes. Tags replace the entire set by name and create missing Tags. Omitted fields stay unchanged. Use transactions_update_bulk to add or remove Tags across rows. Returns the Transaction with integer minor units beside their currency. Source: European Central Bank (ECB) euro foreign exchange reference rates",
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
  split: rowScoped(TRANSACTIONS_SPLIT, spaceOfTransaction)
    .meta({
      rest: {
        method: "POST",
        path: "/transactions/{id}/split",
        summary: "Replace the Splits of a Transaction",
      },
      mcp: {
        tool: "transactions_split",
        title: "Replace the Splits of a Transaction",
        description:
          "Replace the Splits of a Transaction. Supply at least two nonzero amounts in minor units that sum to the parent, or an empty list to clear all Splits. A Flow type override applies to every Split. Source: European Central Bank (ECB) euro foreign exchange reference rates",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
      },
      scope: "transactions.write",
    })
    .output(TRANSACTION_DETAIL)
    .mutation(async ({ ctx, input }) => {
      const written = await splitTransaction(ctx.db, ctx.principal.spaceId, input);
      if (!written.ok) throw doorError(written.refusal);
      afterMutation(ctx, written.events);
      return written.result;
    }),
  attach: rowScoped(TRANSACTIONS_ATTACH, spaceOfTransaction)
    .meta({
      rest: {
        method: "POST",
        path: "/transactions/{id}/attach",
        summary: "Attach a file to a Transaction",
      },
      mcp: {
        tool: "transactions_attach",
        title: "Attach a file to a Transaction",
        description:
          "Attach a PDF, PNG, JPEG or WebP up to 10 MiB. Pass exactly one of file (base64) and uploadPath (a path under uploads/ in your Space). The default kind is receipt. Read the resulting path with transactions_get.",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
      },
      scope: "transactions.write",
    })
    .output(ATTACHMENT_RESULT)
    .mutation(async ({ ctx, input }) => {
      const written = await attachTransaction(
        ctx.db,
        ctx.principal.spaceId,
        input,
        ctx.onAfterCommit,
      );
      if (!written.ok) throw doorError(written.refusal);
      afterMutation(ctx, written.events);
      return written.result;
    }),
  create: spaceProcedure
    .meta({
      rest: { method: "POST", path: "/transactions", summary: "Add a Transaction by hand" },
      mcp: {
        tool: "transactions_create",
        title: "Add a Transaction by hand",
        description:
          "Add a Transaction by hand. Use a manual Account and its currency. Pass signed integer minor units, negative for an outflow, the booked date and a description. A missing rate leaves the base amount unavailable. Source: European Central Bank (ECB) euro foreign exchange reference rates",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
      },
      scope: "transactions.write",
    })
    .input(TRANSACTIONS_CREATE)
    .output(TRANSACTION_DETAIL)
    .mutation(async ({ ctx, input }) => {
      const written = await createTransaction(ctx.db, ctx.principal.spaceId, input, ctx);
      if (!written.ok) throw doorError(written.refusal);
      afterMutation(ctx, written.events);
      return written.result;
    }),
  detach: rowScoped(TRANSACTIONS_DETACH, spaceOfTransaction)
    .meta({
      rest: {
        method: "POST",
        path: "/transactions/{id}/detach",
        summary: "Remove an Attachment from a Transaction",
      },
      mcp: {
        tool: "transactions_detach",
        title: "Remove an Attachment from a Transaction",
        description:
          "Remove an Attachment from a Transaction. Permanently delete the file and remove the Attachment. The first call gives the effect and a confirmToken. Repeat with that token to remove it.",
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        confirm: true,
      },
      scope: "transactions.write",
    })
    .output(ATTACHMENT_RESULT)
    .mutation(async ({ ctx, input }) => {
      const written = await detachTransaction(
        ctx.db,
        ctx.principal.spaceId,
        input,
        ctx.confirmation.confirm,
      );
      if (!written.ok) throw doorError(written.refusal);
      afterMutation(ctx, written.events);
      return written.result;
    }),
});
