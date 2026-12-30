"use client";

import { Button } from "@sumdoor/ui/components/button";
import { EmptyState } from "@sumdoor/ui/components/empty-state";
import { Skeleton } from "@sumdoor/ui/components/skeleton";
import { useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useCallback } from "react";

import { useSheet } from "../../hooks/use-sheet";
import type { TableColumnSettings } from "../../lib/table-settings";
import { useTRPC } from "../../trpc/client";
import { AccountsTable } from "./accounts-table";
import { HeaderPlace } from "./header-place";
import { LoadFailed } from "./load-failed";
import { NetWorthSummary, useNetWorth } from "./net-worth-summary";
import { ACCOUNT_PLACES, type AccountPlaceFiller } from "./registry";
import { useAccountFormat } from "./use-money-format";

export function AccountsView({
  initialSettings,
  places = ACCOUNT_PLACES,
}: {
  readonly initialSettings: TableColumnSettings;
  readonly places?: readonly AccountPlaceFiller[];
}) {
  const t = useTranslations();
  const trpc = useTRPC();
  const { openAddData, openAccount } = useSheet();
  const onOpenAccount = useCallback((id: string) => void openAccount(id), [openAccount]);
  const report = useNetWorth().data;
  const accounts = useQuery(trpc.accounts.list.queryOptions());
  const wallets = useQuery(trpc.wallets.list.queryOptions());
  const kinds = useQuery(trpc.accounts.kinds.queryOptions());
  const { format, queries: formatQueries } = useAccountFormat();
  const queries = [accounts, wallets, kinds, ...formatQueries];

  const title = <h1 className="text-xl font-semibold tracking-tight">{t("shell.nav.accounts")}</h1>;
  const addData = (
    <Button type="button" onClick={() => void openAddData()}>
      {t("common.empty.noData.action")}
    </Button>
  );

  if (queries.some(({ isLoadingError }) => isLoadingError)) {
    return (
      <div className="space-y-6">
        {title}
        <LoadFailed
          message={t("ledger.accounts.loadError")}
          queries={queries}
          onRetry={() => void Promise.all(queries.map(({ refetch }) => refetch()))}
        />
      </div>
    );
  }
  if (
    accounts.data === undefined ||
    wallets.data === undefined ||
    kinds.data === undefined ||
    format === null
  ) {
    return (
      <div className="space-y-6" aria-busy="true">
        {title}
        <Skeleton className="h-60 w-full" />
      </div>
    );
  }

  const empty = { title: t("common.empty.noData.sentence"), action: addData };
  if (accounts.data.data.length === 0) {
    return (
      <div className="space-y-6">
        {title}
        <EmptyState variant="no_data" headingLevel="h2" {...empty} />
      </div>
    );
  }
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {title}
        {addData}
      </div>
      <HeaderPlace places={places}>
        <NetWorthSummary format={format} />
      </HeaderPlace>
      <AccountsTable
        report={report?.state === "ready" || report?.state === "partial" ? report.data : undefined}
        accounts={accounts.data.data}
        wallets={wallets.data.state === "ready" ? wallets.data.data : []}
        kinds={kinds.data.data}
        format={format}
        places={places}
        initialSettings={initialSettings}
        empty={empty}
        onOpenAccount={onOpenAccount}
      />
    </div>
  );
}
