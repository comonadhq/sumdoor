import { afterMutation } from "../../api/after-mutation";
import { doorError } from "../../api/errors";
import {
  readWallets,
  upsertWallet,
  WALLET,
  WALLET_UPSERT,
  WALLETS_READ,
} from "../../services/ledger/wallets";
import { router, spaceProcedure } from "../init";

export const walletsRouter = router({
  list: spaceProcedure
    .meta({
      rest: { method: "GET", path: "/wallets", summary: "List the Wallets" },
      mcp: {
        tool: "wallets_list",
        title: "List the Wallets",
        description:
          "Lists the Wallets of the Space by name. A Wallet groups Accounts for display and holds no balance.",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      },
      scope: "accounts.read",
    })
    .output(WALLETS_READ)
    .query(({ ctx }) => readWallets(ctx.db, ctx.principal.spaceId)),
  upsert: spaceProcedure
    .meta({
      rest: { method: "POST", path: "/wallets", summary: "Create or rename a Wallet" },
      mcp: {
        tool: "wallets_upsert",
        title: "Create or rename a Wallet",
        description:
          "Creates a Wallet, or renames the Wallet whose id is given. To put an Account in a Wallet, update the Account.",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
      },
      scope: "accounts.write",
    })
    .input(WALLET_UPSERT)
    .output(WALLET)
    .mutation(async ({ ctx, input }) => {
      const written = await upsertWallet(ctx.db, ctx.principal.spaceId, input);
      if (!written.ok) throw doorError(written.refusal);
      afterMutation(ctx, written.events);
      return written.wallet;
    }),
});
