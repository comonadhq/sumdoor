import { z } from "zod";

import { afterMutation } from "../../api/after-mutation";
import { doorError } from "../../api/errors";
import { RefundInputsChangedError } from "../../services/ledger/refund-history";
import {
  confirmPair,
  DETACHED,
  LINK_PAIR,
  LINKED,
  REJECT,
  rejectPair,
  UNLINK,
} from "../../services/ledger/transfer-actions";
import {
  listTransfers,
  readSuggestions,
  SUGGESTIONS,
  TRANSFER_LIST,
  TRANSFER_PAGE,
} from "../../services/ledger/transfer-reads";
import { TransferRefusal, unlink } from "../../services/ledger/transfers";
import { router, spaceProcedure } from "../init";

export function transferError(error: unknown): never {
  if (error instanceof TransferRefusal)
    throw doorError(
      error.code === "FORBIDDEN"
        ? { code: error.code }
        : { code: error.code, reason: "invalid_transfer" },
    );
  if (error instanceof RefundInputsChangedError)
    throw doorError({ code: error.code, reason: error.reason });
  throw error;
}

export const transfersRouter = router({
  list: spaceProcedure
    .meta({
      rest: { method: "GET", path: "/transfers", summary: "List Transfers" },
      mcp: {
        tool: "transfers_list",
        title: "List Transfers",
        description:
          "Read both legs, fees, evidence and the FX estimate in Transfer ID order. Filter by id, accountId, kind or status. If the result is truncated, repeat the request with a smaller limit. Pass nextAfterId as afterId for the next page.",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      },
      scope: "transfers.read",
    })
    .input(TRANSFER_LIST)
    .output(TRANSFER_PAGE)
    .query(({ ctx, input }) => listTransfers(ctx.db, ctx.principal.spaceId, input)),
  suggestions: spaceProcedure
    .meta({
      rest: {
        method: "GET",
        path: "/transfers/suggestions",
        summary: "Review suggested Transfers",
      },
      mcp: {
        tool: "transfers_suggestions",
        title: "Review suggested Transfers",
        description: "List open pairs with evidence and the first unallocated cash withdrawal.",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      },
      scope: "transfers.read",
    })
    .input(z.strictObject({}).default({}))
    .output(SUGGESTIONS)
    .query(({ ctx }) => readSuggestions(ctx.db, ctx.principal.spaceId)),
  linkPair: spaceProcedure
    .meta({
      rest: { method: "POST", path: "/transfers/link-pair", summary: "Link two Transactions" },
      mcp: {
        tool: "transfers_link_pair",
        title: "Link two Transactions",
        description:
          "Confirm a suggestionId or supply outflowId and inflowId. Include feeTxnIds for real fees.",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
      },
      scope: "transfers.write",
    })
    .input(LINK_PAIR)
    .output(LINKED)
    .mutation(async ({ ctx, input }) => {
      const event = await confirmPair(ctx.db, ctx.principal.spaceId, input).catch(transferError);
      afterMutation(ctx, [event]);
      return LINKED.parse(event.payload);
    }),
  unlink: spaceProcedure
    .meta({
      rest: { method: "POST", path: "/transfers/{id}/unlink", summary: "Unlink a Transfer" },
      mcp: {
        tool: "transfers_unlink",
        title: "Unlink a Transfer",
        description: "Detach both legs by Transfer id and restore their classifications.",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
      },
      scope: "transfers.write",
    })
    .input(UNLINK)
    .output(DETACHED)
    .mutation(async ({ ctx, input }) => {
      const event = await unlink(ctx.db, ctx.principal.spaceId, input.id, ctx).catch(transferError);
      afterMutation(ctx, [event]);
      return DETACHED.parse(event.payload);
    }),
  reject: spaceProcedure
    .meta({
      rest: {
        method: "POST",
        path: "/transfers/reject",
        summary: "Reject a Transfer or suggestion",
      },
      mcp: {
        tool: "transfers_reject",
        title: "Reject a Transfer or suggestion",
        description:
          "Supply transferId or suggestionId to remember that the Transactions do not form a pair.",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
      },
      scope: "transfers.write",
    })
    .input(REJECT)
    .output(DETACHED)
    .mutation(async ({ ctx, input }) => {
      const event = await rejectPair(ctx.db, ctx.principal.spaceId, input, ctx).catch(
        transferError,
      );
      afterMutation(ctx, [event]);
      return DETACHED.parse(event.payload);
    }),
});
