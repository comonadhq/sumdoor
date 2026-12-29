"use client";

import { Button } from "@sumdoor/ui/components/button";
import { EmptyState } from "@sumdoor/ui/components/empty-state";
import { LogoImg } from "@sumdoor/ui/components/logo-img";
import { Skeleton } from "@sumdoor/ui/components/skeleton";
import { useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import Link from "next/link";

import { useTRPC } from "../../trpc/client";
import { calendarDate } from "../accounts/history-start";
import { LoadFailed } from "../accounts/load-failed";
import { MoneyOrNa } from "../accounts/money-or-na";
import { type MoneyFormat, useMoneyFormat } from "../accounts/use-money-format";
import { PartialBanner } from "../transactions/transactions-view";
import { useTransactions } from "../transactions/use-transactions";
import { directoryOf, paymentName, PAYMENTS } from "./directory";

function SelectedMerchant({ id }: { id: string }) {
  const t = useTranslations("ui.merchants");
  const trpc = useTRPC();
  const read = useQuery(trpc.merchants.get.queryOptions({ id }));
  if (read.isError)
    return (
      <LoadFailed queries={[read]} message={t("loadError")} onRetry={() => void read.refetch()} />
    );
  if (!read.data) return <Skeleton className="h-20" />;
  const { logo, displayName, canonicalName, domain } = read.data;
  return (
    <section className="flex flex-wrap items-center gap-3 rounded-md border border-border bg-card p-4">
      <LogoImg {...logo} size={40} />
      <div className="min-w-0 flex-1 wrap-anywhere">
        <h2 className="font-semibold">{displayName}</h2>
        {canonicalName !== displayName && <p className="text-sm">{canonicalName}</p>}
        {domain && <p className="text-xs text-muted-foreground">{domain}</p>}
      </div>
      <Button
        variant="outline"
        render={<Link href={`/transactions?q=${encodeURIComponent(displayName)}`} />}
      >
        {t("directory.view")}
      </Button>
    </section>
  );
}

function PaymentTable({
  groups,
  format,
  matched,
}: {
  groups: ReturnType<typeof directoryOf>["top"];
  format: MoneyFormat;
  matched: boolean;
}) {
  const t = useTranslations();
  return (
    <table
      className="w-full table-fixed text-left text-sm"
      aria-label={t(matched ? "ui.merchants.directory.top" : "ui.merchants.directory.unresolved")}
    >
      <thead className="text-xs text-muted-foreground">
        <tr className="h-9 border-b border-border">
          <th scope="col" className="font-medium">
            {t(matched ? "ui.merchants.title" : "ui.governance.description")}
          </th>
          <th scope="col" className="hidden w-36 font-medium md:table-cell">
            {t("ui.merchants.directory.latest")}
          </th>
          <th scope="col" className="w-12 text-right font-medium">
            {t("ui.merchants.directory.count")}
          </th>
          <th scope="col" className="w-28 text-right font-medium md:w-amount">
            {t("ui.merchants.directory.spend")}
          </th>
        </tr>
      </thead>
      <tbody className="divide-y divide-border">
        {groups.map(({ latest, count, spend }) => {
          const { logo, effectiveDate, id } = latest;
          const name = paymentName(latest, t("ledger.transactions.unnamed"));
          const date = calendarDate(effectiveDate, format.locale);
          return (
            <tr key={id} className="h-row">
              <th scope="row" className="py-1 pr-2 font-medium">
                <div className="flex items-center gap-2">
                  {logo && (
                    <span aria-hidden="true" className="inline-flex">
                      <LogoImg {...logo} size={24} />
                    </span>
                  )}
                  <div className="min-w-0">
                    <Button
                      variant="link"
                      size="sm"
                      className="h-auto min-h-8 max-w-full justify-start px-0 text-left whitespace-normal wrap-anywhere"
                      render={<Link href={`/transactions?sheet=transaction&id=${id}`} />}
                      aria-label={t("ui.merchants.directory.reviewPayment", { name })}
                    >
                      {name}
                    </Button>
                    <time
                      dateTime={effectiveDate}
                      className="block text-xs font-normal text-muted-foreground md:hidden"
                    >
                      {date}
                    </time>
                  </div>
                </div>
              </th>
              <td className="hidden text-muted-foreground md:table-cell">
                <time dateTime={effectiveDate}>{date}</time>
              </td>
              <td className="text-right font-mono tabular-nums">
                {count.toLocaleString(format.locale)}
              </td>
              <td className="text-right">
                <MoneyOrNa
                  figure={spend}
                  format={format}
                  tone="quiet"
                  reason={t("ui.merchants.directory.unavailable")}
                />
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function Payments() {
  const t = useTranslations();
  const list = useTransactions(PAYMENTS);
  const { format, queries } = useMoneyFormat();
  const reads = [list, ...queries];
  if (reads.some((query) => query.isLoadingError))
    return (
      <LoadFailed
        queries={reads}
        message={t("ui.merchants.loadError")}
        onRetry={() => {
          for (const query of reads) if (query.isLoadingError) void query.refetch();
        }}
      />
    );
  if (!list.data || !format) return <Skeleton className="h-40" />;
  const payments = list.data.pages.flatMap((page) =>
    page.state === "empty" ? [] : page.data.items,
  );
  const [first] = list.data.pages;
  const coverage = first?.state === "partial" && (
    <PartialBanner read={first} locale={format.locale} />
  );
  if (!payments.length)
    return (
      <>
        {coverage}
        <EmptyState
          headingLevel="h2"
          variant="none_yet"
          title={t("ui.merchants.directory.empty")}
          action={
            <Button render={<Link href="/import?next=%2Fmerchants" />}>{t("imports.title")}</Button>
          }
        />
      </>
    );
  const { top, unresolved } = directoryOf(payments);
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p role="status" className="text-sm text-muted-foreground">
          {t(
            list.hasNextPage ? "ui.merchants.directory.partial" : "ui.merchants.directory.history",
            { count: payments.length },
          )}
        </p>
        {list.hasNextPage && !list.isFetchNextPageError && (
          <Button
            variant="outline"
            disabled={list.isFetchingNextPage}
            onClick={() => void list.fetchNextPage()}
          >
            {t("ui.merchants.directory.more")}
          </Button>
        )}
      </div>
      {list.isFetchNextPageError && (
        <LoadFailed
          queries={[list]}
          message={t("ui.merchants.directory.moreError")}
          onRetry={() => void list.fetchNextPage()}
        />
      )}
      {coverage}
      <section className="space-y-2">
        <h2 className="text-base font-semibold">{t("ui.merchants.directory.top")}</h2>
        {top.length ? (
          <PaymentTable groups={top} matched format={format} />
        ) : (
          <p className="text-sm text-muted-foreground">{t("ui.merchants.directory.noMatches")}</p>
        )}
      </section>
      <section className="space-y-2 border-t border-border pt-5">
        <h2 className="text-base font-semibold">{t("ui.merchants.directory.unresolved")}</h2>
        <p className="text-sm text-muted-foreground">
          {t(
            unresolved.length
              ? "ui.merchants.directory.unresolvedInfo"
              : "ui.merchants.directory.allMatched",
          )}
        </p>
        {unresolved.length > 0 && (
          <PaymentTable groups={unresolved} matched={false} format={format} />
        )}
      </section>
    </>
  );
}

export function MerchantDirectory({ selected }: { selected: string | null }) {
  const t = useTranslations();
  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <h1 className="text-xl font-semibold tracking-tight">{t("shell.nav.merchants")}</h1>
      {selected && <SelectedMerchant id={selected} />}
      <Payments />
    </div>
  );
}
