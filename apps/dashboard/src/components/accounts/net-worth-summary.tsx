"use client";

import { Skeleton } from "@sumdoor/ui/components/skeleton";
import { useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useQueryState } from "nuqs";

import { NET_WORTH_PARAMS } from "../../lib/search-params/accounts";
import { useTRPC } from "../../trpc/client";
import { LoadFailed } from "./load-failed";
import { NetWorthAxis } from "./net-worth-axis";
import { NetWorthFigure, PartialBanner } from "./net-worth-figure";
import {
  AccessBalances,
  Decomposition,
  MaskButton,
  RangePicker,
  SwitchStatus,
} from "./net-worth-heading";
import { useAccountFormat } from "./use-money-format";
import type { MoneyFormat } from "./use-money-format";

export function useNetWorth() {
  const trpc = useTRPC();
  const [range] = useQueryState("range", NET_WORTH_PARAMS.range);
  return useQuery(trpc.reports.netWorth.queryOptions({ range }));
}

export function NetWorthHero() {
  const { format } = useAccountFormat();
  return format ? <NetWorthSummary format={format} /> : <Skeleton className="h-60" />;
}

export function NetWorthSummary({ format }: { readonly format: MoneyFormat }) {
  const t = useTranslations("ledger");
  const netWorth = useNetWorth();
  const read = netWorth.data;

  return (
    <section
      data-slot="net-worth"
      aria-labelledby="net-worth-title"
      className="min-w-0 space-y-3 rounded-md border border-border bg-card p-4 md:p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="net-worth-title" className="text-sm font-medium">
          {t("netWorth.title")}
        </h2>
        {read?.state !== "empty" && (
          <div className="flex flex-wrap items-center gap-2">
            <MaskButton />
            <RangePicker />
          </div>
        )}
      </div>
      {read && <SwitchStatus read={read} />}
      {netWorth.isLoadingError ? (
        <LoadFailed
          message={t("netWorth.loadError")}
          queries={[netWorth]}
          onRetry={() => void netWorth.refetch()}
        />
      ) : read === undefined ? (
        <Skeleton className="h-7 w-40" />
      ) : read.state === "empty" ? (
        <p className="text-sm text-muted-foreground">{t("empty.netWorth.sentence")}</p>
      ) : (
        <>
          <NetWorthFigure read={read} format={format} compact={false} />
          {read.state === "partial" ? <PartialBanner read={read} locale={format.locale} /> : null}
          {read.state !== "not_available" && (
            <>
              <NetWorthAxis data={read.data} format={format} compact={false} />
              <Decomposition data={read.data} format={format} />
              <AccessBalances data={read.data} format={format} />
            </>
          )}
        </>
      )}
    </section>
  );
}
