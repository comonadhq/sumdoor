"use client";

import { Button } from "@sumdoor/ui/components/button";
import { EmptyState } from "@sumdoor/ui/components/empty-state";
import { Skeleton } from "@sumdoor/ui/components/skeleton";
import { cn, focusRing } from "@sumdoor/ui/lib/utils";
import { useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import Link from "next/link";

import { useTRPC } from "../../trpc/client";
import type { NetWorthRead } from "./door-types";
import { LoadFailed } from "./load-failed";
import { NetWorthAxis } from "./net-worth-axis";
import { NetWorthFigure, PartialBanner } from "./net-worth-figure";
import { MaskButton, SwitchStatus } from "./net-worth-heading";
import { NET_WORTH_INPUT } from "./net-worth-input";
import { type MoneyFormat, useAccountFormat } from "./use-money-format";

export function NetWorthWidgetContent({
  read,
  format,
}: {
  readonly read: NetWorthRead;
  readonly format: MoneyFormat;
}) {
  const t = useTranslations("ledger.empty.netWorth");
  const link = (
    <Link
      className={cn("text-xs underline underline-offset-2", focusRing)}
      href={format.mask ? "/accounts?mask=true" : "/accounts"}
    >
      {t("action")}
    </Link>
  );
  switch (read.state) {
    case "empty":
      return (
        <>
          <SwitchStatus read={read} />
          <EmptyState
            variant="none_yet"
            title={t("sentence")}
            action={
              <Button variant="outline" size="sm" render={<Link href="/accounts" />}>
                {t("action")}
              </Button>
            }
          />
        </>
      );
    case "not_available":
      return (
        <>
          <SwitchStatus read={read} />
          <NetWorthFigure read={read} format={format} /> {link}
        </>
      );
    case "partial":
    case "ready":
      return (
        <>
          <SwitchStatus read={read} />
          <NetWorthFigure read={read} format={format} />
          <div className="flex items-center justify-between">
            {link}
            <MaskButton />
          </div>
          <NetWorthAxis data={read.data} format={format} />
          {read.state === "partial" ? <PartialBanner read={read} locale={format.locale} /> : null}
        </>
      );
    default: {
      const unknownState: never = read;
      return unknownState;
    }
  }
}

export function NetWorthWidgetView() {
  const t = useTranslations("ledger.netWorth");
  const trpc = useTRPC();
  const netWorth = useQuery(trpc.reports.netWorth.queryOptions(NET_WORTH_INPUT));
  const { format, queries: formatQueries } = useAccountFormat();
  const queries = [netWorth, ...formatQueries];

  if (queries.some(({ isLoadingError }) => isLoadingError)) {
    return (
      <LoadFailed
        message={t("loadError")}
        queries={queries}
        onRetry={() => void Promise.all(queries.map(({ refetch }) => refetch()))}
      />
    );
  }
  if (netWorth.data === undefined || format === null) {
    return <Skeleton className="mt-4 min-h-0 flex-1" />;
  }
  return (
    <div
      data-slot="net-worth-widget"
      className="-mx-1 mt-1 -mb-1 min-h-0 flex-1 space-y-2 overflow-auto p-1"
    >
      <NetWorthWidgetContent read={netWorth.data} format={format} />
    </div>
  );
}
