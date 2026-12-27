import { afterMutation } from "../../api/after-mutation";
import { doorError } from "../../api/errors";
import {
  ACCOUNT,
  ACCOUNT_CREATE,
  ACCOUNT_KINDS_READ,
  ACCOUNT_READ,
  ACCOUNT_ROW,
  ACCOUNT_UPDATE,
  ACCOUNTS_READ,
  changeAccount,
  createManualAccount,
  readAccount,
  readAccountKinds,
  readAccounts,
  spaceOfAccount,
} from "../../services/ledger/accounts";
import {
  readValuations,
  setValuation,
  VALUATION,
  VALUATION_SET,
  VALUATIONS_READ,
} from "../../services/ledger/valuations";
import { router, rowScoped, spaceProcedure } from "../init";

export const accountsRouter = router({
  list: spaceProcedure
    .meta({
      rest: { method: "GET", path: "/accounts", summary: "List the Accounts" },
      mcp: {
        tool: "accounts_list",
        title: "List the Accounts",
        description:
          "Lists every Account of the Space by name, disabled ones included. Amounts are integers in minor units beside their currency, and the balance of a liability is positive when it is owed. A figure that is not known reads not_available, never 0.",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      },
      scope: "accounts.read",
    })
    .output(ACCOUNTS_READ)
    .query(({ ctx }) => readAccounts(ctx.db, ctx.principal.spaceId)),
  kinds: spaceProcedure
    .meta({
      rest: { method: "GET", path: "/accounts/kinds", summary: "List the Account kinds" },
      mcp: {
        tool: "accounts_kinds",
        title: "List the Account kinds",
        description:
          "Lists each kind an Account can be, with its name in the home country of the Space. Send the kind, never the name, to the other Account tools.",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      },
      scope: "accounts.read",
    })
    .output(ACCOUNT_KINDS_READ)
    .query(({ ctx }) => readAccountKinds(ctx.db, ctx.principal.spaceId)),
  get: rowScoped(ACCOUNT_ROW, spaceOfAccount)
    .meta({
      rest: { method: "GET", path: "/accounts/{id}", summary: "Read an Account" },
      mcp: {
        tool: "accounts_get",
        title: "Read an Account",
        description:
          "Reads one Account by its id or its name. A figure that is not known reads not_available, never 0.",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      },
      scope: "accounts.read",
    })
    .output(ACCOUNT_READ)
    .query(async ({ ctx, input }) => {
      const account = await readAccount(ctx.db, ctx.principal.spaceId, input.id);
      if (account === null) throw doorError({ code: "FORBIDDEN" });
      return { state: "ready", data: account };
    }),
  createManual: spaceProcedure
    .meta({
      rest: { method: "POST", path: "/accounts", summary: "Create an Account by hand" },
      mcp: {
        tool: "accounts_create_manual",
        title: "Create an Account by hand",
        description:
          "Creates an Account that no Connection feeds. The currency never changes afterwards. The new Account has no balance. Set manual to true for an Account that the User keeps by hand; an Account of kind cash always is one.",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
      },
      scope: "accounts.write",
    })
    .input(ACCOUNT_CREATE)
    .output(ACCOUNT)
    .mutation(async ({ ctx, input }) => {
      const created = await createManualAccount(ctx.db, ctx.principal.spaceId, input);
      if (!created.ok) throw doorError(created.refusal);
      afterMutation(ctx, created.events);
      return created.account;
    }),
  update: rowScoped(ACCOUNT_ROW, spaceOfAccount)
    .meta({
      rest: { method: "PATCH", path: "/accounts/{id}", summary: "Update an Account" },
      mcp: {
        tool: "accounts_update",
        title: "Update an Account",
        description:
          "Changes the name, Wallet, kind or classification of an Account, or enables or disables it. Only the fields given change, and a null walletId takes the Account out of its Wallet. The classification is fixed once the Account holds Transactions or balances.",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
      },
      scope: "accounts.write",
    })
    .input(ACCOUNT_UPDATE)
    .output(ACCOUNT)
    .mutation(async ({ ctx, input: { id, ...patch } }) => {
      const updated = await changeAccount(ctx.db, ctx.principal.spaceId, id, patch);
      if (!updated.ok) throw doorError(updated.refusal);
      afterMutation(ctx, updated.events);
      return updated.account;
    }),
  valuations: rowScoped(ACCOUNT_ROW, spaceOfAccount)
    .meta({
      rest: {
        method: "GET",
        path: "/accounts/{id}/valuations",
        summary: "List the Valuations of an Account",
      },
      mcp: {
        tool: "accounts_valuations",
        title: "List the Valuations of an Account",
        description:
          "Lists the Valuations of one Account, latest date first, and asOf, the day that counts as today. A Valuation states the balance of the Account at the end of its day, in minor units.",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      },
      scope: "accounts.read",
    })
    .output(VALUATIONS_READ)
    .query(({ ctx, input }) => readValuations(ctx.db, ctx.principal.spaceId, input.id)),
  setValuation: rowScoped(ACCOUNT_ROW, spaceOfAccount)
    .meta({
      rest: {
        method: "PUT",
        path: "/accounts/{id}/valuations/{date}",
        summary: "Set the Valuation of an Account on a day",
      },
      mcp: {
        tool: "accounts_set_valuation",
        title: "Set the Valuation of an Account on a day",
        description:
          "States the balance of an Account at the end of a day, in minor units of its currency. A second Valuation on the same day replaces the first. The amount owed on a liability is positive. Only an Account that no Connection feeds takes one, and the date is never after asOf of accounts_valuations.",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
      },
      scope: "accounts.write",
    })
    .input(VALUATION_SET)
    .output(VALUATION)
    .mutation(async ({ ctx, input }) => {
      const written = await setValuation(ctx.db, ctx.principal.spaceId, input);
      if (!written.ok) throw doorError(written.refusal);
      afterMutation(ctx, written.events);
      return written.valuation;
    }),
});
