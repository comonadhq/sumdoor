import { z } from "zod";

import { afterMutation } from "../../api/after-mutation";
import { doorError } from "../../api/errors";
import { holdsScope, requireScope } from "../../api/scope";
import {
  RECONCILIATION,
  reconciliationStatus,
  START,
  startReconciliation,
} from "../../services/ledger/reconcile";
import { router, spaceProcedure } from "../init";

const balanceProcedure = spaceProcedure.use(({ ctx, next }) => {
  requireScope(ctx.principal, "accounts.read");
  return next();
});

export const reconcileRouter = router({
  start: balanceProcedure
    .meta({
      rest: {
        method: "POST",
        path: "/reconciliations",
        summary: "Compare a statement with the Ledger",
      },
      mcp: {
        tool: "reconcile_start",
        title: "Compare a statement with the Ledger",
        description:
          "Supply the closing balance in Account minor units. Enter debt as positive. Agreement marks covered Transactions. Reuse the input to retry or supply a fresh requestId for a new check. Requires transactions.write and accounts.read. An optional statement ID requires inbox.read.",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
      },
      scope: "transactions.write",
    })
    .input(START)
    .output(RECONCILIATION)
    .mutation(async ({ ctx, input }) => {
      if (input.inboxItemId && !holdsScope(ctx.principal, "inbox.read"))
        throw doorError({ code: "SCOPE_REQUIRED", requiredScope: "inbox.read" });
      const change = await startReconciliation(ctx.db, ctx.principal.spaceId, input);
      if (!change.ok) throw doorError(change.refusal);
      const { result } = change;
      afterMutation(
        ctx,
        change.created
          ? [
              {
                event: "reconciliation.started",
                keyParts: [result.id],
                payload: { reconciliationId: result.id, accountId: result.accountId },
              },
            ]
          : [],
      );
      return result;
    }),
  status: balanceProcedure
    .meta({
      rest: {
        method: "GET",
        path: "/reconciliations/{id}",
        summary: "Read a statement comparison",
      },
      mcp: {
        tool: "reconcile_status",
        title: "Read a statement comparison",
        description:
          "Read the stored balances, signed difference or reason the comparison was unavailable. Requires transactions.read and accounts.read. The statement ID requires inbox.read.",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      },
      scope: "transactions.read",
    })
    .input(z.strictObject({ id: z.guid().toLowerCase() }))
    .output(RECONCILIATION)
    .query(async ({ ctx, input }) => {
      const result = await reconciliationStatus(ctx.db, ctx.principal.spaceId, input.id);
      if (!result) throw doorError({ code: "FORBIDDEN" });
      return holdsScope(ctx.principal, "inbox.read") ? result : { ...result, inboxItemId: null };
    }),
});
