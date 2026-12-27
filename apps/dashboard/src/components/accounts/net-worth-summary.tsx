"use client";

import { Skeleton } from "@sumdoor/ui/components/skeleton";
import { useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";

import { useTRPC } from "../../trpc/client";
import { LoadFailed } from "./load-failed";
import { NetWorthFigure, PartialBanner } from "./net-worth-figure";
import { NET_WORTH_INPUT } from "./net-worth-input";
import type { MoneyFormat } from "./use-money-format";

export function NetWorthSummary({ format }: { readonly format: MoneyFormat }) {
  const t = useTranslations("ledger");
  const trpc = useTRPC();
  const netWorth = useQuery(trpc.reports.netWorth.queryOptions(NET_WORTH_INPUT));
  const read = netWorth.data;

  return (
    <section data-slot="net-worth" aria-labelledby="net-worth-title" className="space-y-2">
      <h2 id="net-worth-title" className="text-sm font-medium">
        {t("netWorth.title")}
      </h2>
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
          <NetWorthFigure read={read} format={format} />
          {read.state === "partial" ? <PartialBanner read={read} locale={format.locale} /> : null}
        </>
      )}
    </section>
  );
}
