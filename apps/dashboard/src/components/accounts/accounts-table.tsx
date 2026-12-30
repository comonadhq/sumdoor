"use client";

import type { MessageKey } from "@sumdoor/i18n";
import { Button } from "@sumdoor/ui/components/button";
import { StatusChip } from "@sumdoor/ui/components/status-chip";
import { cn, focusRingInset } from "@sumdoor/ui/lib/utils";
import type { ColumnDef } from "@tanstack/react-table";
import { useTranslations } from "next-intl";
import { useMemo } from "react";

import type { TableColumnSettings } from "../../lib/table-settings";
import { DATA_TABLE_ROW_HEIGHT_PX, DataTable, type DataTableEmptyConfig } from "../tables/core";
import {
  ACCOUNTS_TABLE_ID,
  accountsTableDefaults,
  filledRowPlaces,
  type RowPlace,
} from "./accounts-table-config";
import type { Account, AccountKind, NetWorth, Wallet } from "./door-types";
import { type AccountListRow, groupAccounts, groupName } from "./group-accounts";
import { balanceDigitsAfterUnits, MoneyOrNa } from "./money-or-na";
import { AccountHistory } from "./net-worth-sparkline";
import { PlaceSlot } from "./place-slot";
import type { AccountPlaceFiller } from "./registry";
import type { MoneyFormat } from "./use-money-format";

const HEADER_HEIGHT_PX = 37;
const BORDERS_HEIGHT_PX = 2;
const MAX_VIEWPORT_HEIGHT_PX = 720;

const PLACE_COLUMN_KEYS = {
  sparkline: "ledger.accounts.column.sparkline",
  last_synced: "ledger.accounts.column.lastSynced",
  row_signal: "ledger.accounts.column.signals",
} as const satisfies Record<RowPlace, MessageKey>;

const CLASSIFICATION_KEYS = {
  asset: "ledger.classification.asset",
  liability: "ledger.classification.liability",
} as const satisfies Record<Account["classification"], MessageKey>;

function markHydratedOpener(button: HTMLButtonElement | null) {
  if (button) button.setAttribute("data-testid", "account-open");
}

export function AccountsTable({
  report,
  accounts,
  wallets,
  kinds,
  format,
  places,
  initialSettings,
  empty,
  onOpenAccount,
}: {
  readonly report?: NetWorth;
  readonly accounts: readonly Account[];
  readonly wallets: readonly Wallet[];
  readonly kinds: readonly AccountKind[];
  readonly format: MoneyFormat;
  readonly places: readonly AccountPlaceFiller[];
  readonly initialSettings: TableColumnSettings;
  readonly empty: DataTableEmptyConfig;
  readonly onOpenAccount: (accountId: string) => void;
}) {
  const t = useTranslations();
  const rows = useMemo(() => groupAccounts(accounts, wallets, report), [accounts, wallets, report]);
  const defaults = useMemo(() => accountsTableDefaults(places), [places]);

  const trailingDigits = Math.max(
    0,
    ...accounts.map(({ current }) => balanceDigitsAfterUnits(current, format)),
  );

  const columns = useMemo<ColumnDef<AccountListRow, unknown>[]>(() => {
    const kindNames = new Map(kinds.map(({ kind, name }) => [kind, name]));
    const accountCell =
      (render: (account: Account) => React.ReactNode) =>
      ({ row }: { readonly row: { readonly original: AccountListRow } }) =>
        row.original.type === "account" ? render(row.original.account) : null;

    return [
      {
        id: "name",
        header: t("ledger.accounts.column.name"),
        meta: { sticky: true, canHide: false, label: t("ledger.accounts.column.name") },
        cell: ({ row: { original } }) => {
          switch (original.type) {
            case "group": {
              return (
                <span data-slot="account-group" className="font-semibold">
                  {groupName(original.group, kinds, t)}
                </span>
              );
            }
            case "wallet":
              return (
                <span data-slot="wallet-group" className="text-xs font-medium">
                  {original.name}
                </span>
              );
            case "rest":
              return (
                <span data-slot="wallet-group" className="text-xs font-medium">
                  {t("ledger.accounts.withoutWallet")}
                </span>
              );
            case "account":
              return (
                <Button
                  type="button"
                  unstyled
                  ref={markHydratedOpener}
                  onClick={() => onOpenAccount(original.account.id)}
                  className={cn(
                    "block w-full cursor-pointer truncate rounded-md py-1 text-left underline-offset-3 hover:underline",
                    focusRingInset,
                  )}
                >
                  {original.account.name}
                </Button>
              );
            default: {
              const unknownRow: never = original;
              return unknownRow;
            }
          }
        },
      },
      {
        id: "amount",
        header: t("ledger.accounts.column.balance"),
        meta: { numeric: true, canHide: false, label: t("ledger.accounts.column.balance") },
        cell: accountCell(({ current }) => (
          <MoneyOrNa
            figure={current}
            reason={t("status.reason.noBalance")}
            format={format}
            tone="quiet"
            trailingDigits={trailingDigits}
          />
        )),
      },
      {
        id: "kind",
        header: t("ledger.accounts.column.kind"),
        meta: { label: t("ledger.accounts.column.kind") },
        cell: accountCell(({ kind }) => kindNames.get(kind) ?? null),
      },
      {
        id: "classification",
        header: t("ledger.accounts.column.classification"),
        meta: { label: t("ledger.accounts.column.classification") },
        cell: accountCell(({ classification }) => t(CLASSIFICATION_KEYS[classification])),
      },
      {
        id: "status",
        header: t("ledger.accounts.column.status"),
        meta: { label: t("ledger.accounts.column.status") },
        cell: accountCell(({ enabled }) => (
          <StatusChip
            tone="quiet"
            variant={enabled ? "positive" : "neutral"}
            word={
              enabled ? t("ledger.accounts.statusEnabled") : t("ledger.accounts.statusDisabled")
            }
          />
        )),
      },
      ...filledRowPlaces(places).map((place): ColumnDef<AccountListRow, unknown> => {
        const label = t(PLACE_COLUMN_KEYS[place]);
        return {
          id: place,
          header: label,
          meta: { label },
          cell: accountCell((account) => (
            <PlaceSlot place={place} places={places} account={account} />
          )),
        };
      }),
    ];
  }, [format, kinds, onOpenAccount, places, t, trailingDigits]);

  const history = useMemo(
    () => (format.mask || !report ? undefined : { data: report, locale: format.locale }),
    [format.mask, format.locale, report],
  );
  return (
    <AccountHistory value={history}>
      <DataTable
        tableId={ACCOUNTS_TABLE_ID}
        ariaLabel={t("ledger.accounts.tableAria")}
        data={rows}
        columns={columns}
        getRowId={({ id }) => id}
        initialSettings={initialSettings}
        defaults={defaults}
        emptyNoneYet={empty}
        emptyNoMatch={empty}
        enableRowSelection={false}
        viewportHeightPx={Math.min(
          HEADER_HEIGHT_PX + BORDERS_HEIGHT_PX + rows.length * DATA_TABLE_ROW_HEIGHT_PX,
          MAX_VIEWPORT_HEIGHT_PX,
        )}
      />
    </AccountHistory>
  );
}
