import type { MessageKey } from "@sumdoor/i18n";

import type { Account, AccountKind, NetWorth, Wallet } from "./door-types";

export type AccountListRow =
  | {
      readonly type: "group";
      readonly id: string;
      readonly group: string;
    }
  | { readonly type: "wallet"; readonly id: string; readonly name: string }
  | { readonly type: "rest"; readonly id: string }
  | { readonly type: "account"; readonly id: string; readonly account: Account };

const rowOf = (account: Account): AccountListRow => ({ type: "account", id: account.id, account });

function walletRows(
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

export function groupAccounts(
  accounts: readonly Account[],
  wallets: readonly Wallet[],
  report?: NetWorth,
): readonly AccountListRow[] {
  if (!report) return walletRows(accounts, wallets);
  const membership = new Map(report.accounts?.map((row) => [row.accountId, row.group]));
  for (const day of report.series ?? []) {
    if (day.state === "not_available") continue;
    for (const row of day.accounts ?? []) {
      if (!membership.has(row.accountId)) membership.set(row.accountId, row.group);
    }
  }
  const groups = new Map<string, Account[]>();
  for (const account of accounts) {
    const group =
      account.connectionId === null ? (membership.get(account.id) ?? account.kind) : account.kind;
    const rows = groups.get(group);
    if (rows) rows.push(account);
    else groups.set(group, [account]);
  }
  return Array.from(groups).flatMap(([group, held]): AccountListRow[] => {
    return [
      { type: "group", group, id: "group-" + group },
      ...walletRows(held, wallets).map((row) =>
        row.type === "account" ? row : { ...row, id: group + "-" + row.id },
      ),
    ];
  });
}

export function groupName(
  group: string,
  kinds: readonly AccountKind[],
  t: (key: MessageKey) => string,
) {
  switch (group) {
    case "cash":
      return t("reports.netWorth.group.cash");
    case "investment":
      return t("reports.netWorth.group.investment");
    case "pension":
      return t("reports.netWorth.group.pension");
    default:
      return kinds.find((row) => row.kind === group)?.name ?? t("reports.netWorth.unknownGroup");
  }
}
