import type { Account, Wallet } from "./door-types";

export type AccountListRow =
  | { readonly type: "wallet"; readonly id: string; readonly name: string }
  | { readonly type: "rest"; readonly id: "without-wallet" }
  | { readonly type: "account"; readonly id: string; readonly account: Account };

const rowOf = (account: Account): AccountListRow => ({ type: "account", id: account.id, account });

export function groupAccounts(
  accounts: readonly Account[],
  wallets: readonly Wallet[],
): readonly AccountListRow[] {
  const grouped = wallets.flatMap(({ id, name }): AccountListRow[] => {
    const held = accounts.filter(({ walletId }) => walletId === id);
    return held.length === 0 ? [] : [{ type: "wallet", id, name }, ...held.map(rowOf)];
  });
  const walletIds = new Set(wallets.map(({ id }) => id));
  const rest = accounts.filter(({ walletId }) => walletId === null || !walletIds.has(walletId));
  if (grouped.length === 0 || rest.length === 0) return [...grouped, ...rest.map(rowOf)];
  return [...grouped, { type: "rest", id: "without-wallet" }, ...rest.map(rowOf)];
}
