"use client";

import { DataTableTwin } from "@sumdoor/ui/charts/data-table-twin";
import { Skeleton } from "@sumdoor/ui/components/skeleton";
import { useTranslations } from "next-intl";
import { useSyncExternalStore } from "react";

import type { NetWorth } from "./door-types";
import { calendarDate } from "./history-start";
import type { MoneyFormat } from "./use-money-format";

const AXIS_HEIGHT_PX = 40;

const subscribeToNothing = () => () => {};

export function hatchedShare({ asOf, from, earliestCompleteFrom }: NetWorth): number {
  if (earliestCompleteFrom === undefined) return 1;
  const [start, end, complete] = [from, asOf, earliestCompleteFrom].map(Date.parse);
  if (start === undefined || end === undefined || complete === undefined) return 1;
  return Math.min(1, Math.max(0, (complete - start) / (end - start)));
}

function useAxisSummary(data: NetWorth, locale: string): string {
  const t = useTranslations("ledger.netWorth.axis");
  const { asOf, from, earliestCompleteFrom: complete } = data;
  const range = { from: calendarDate(from, locale), asOf: calendarDate(asOf, locale) };
  if (complete === undefined) return t("hatchedWhole", range);
  if (complete <= from) return t("complete", range);
  return t("hatched", { ...range, date: calendarDate(complete, locale) });
}

export function NetWorthAxis({
  data,
  format,
}: {
  readonly data: NetWorth;
  readonly format: MoneyFormat;
}) {
  const t = useTranslations();
  const isHydrated = useSyncExternalStore(
    subscribeToNothing,
    () => true,
    () => false,
  );
  const { locale, currencyOf } = format;
  const { asOf, from, total } = data;
  const summary = useAxisSummary(data, locale);
  const share = hatchedShare(data);

  return (
    <figure
      data-slot="net-worth-axis"
      aria-label={summary}
      className="space-y-2 **:data-[slot=data-table-twin]:min-w-max **:data-[slot=table-container]:overflow-visible"
    >
      <div className="relative border-b border-border" style={{ height: AXIS_HEIGHT_PX }}>
        {isHydrated ? (
          share > 0 && (
            <div
              data-slot="net-worth-hatch"
              className="absolute inset-y-0 left-0"
              style={{ width: `${share * 100}%`, backgroundImage: "var(--hatch)" }}
            />
          )
        ) : (
          <Skeleton aria-hidden="true" className="absolute inset-0" />
        )}
      </div>
      <div className="flex justify-between font-mono text-2xs text-muted-foreground tabular-nums">
        <time dateTime={from}>{calendarDate(from, locale)}</time>
        <time dateTime={asOf}>{calendarDate(asOf, locale)}</time>
      </div>
      <DataTableTwin
        series={[
          {
            id: "net-worth",
            date: asOf,
            name: t("ledger.netWorth.title"),
            amountMinor: total.amountMinor,
            currency: currencyOf(total.currency),
            basis: t("ledger.netWorth.table.basisNow"),
            source: t("ledger.netWorth.table.sourceAccounts"),
          },
        ]}
        locale={locale}
        summary={summary}
        signedLabel={({ amount, sign }) =>
          t("ui.amount.signed", { amount, sign: sign === "minus" ? "minus" : "none" })
        }
        heading={t("ledger.netWorth.table.heading")}
        columns={{
          date: t("ledger.netWorth.table.date"),
          series: t("ledger.netWorth.table.series"),
          value: t("ledger.netWorth.table.value"),
          currency: t("ledger.netWorth.table.currency"),
          basis: t("ledger.netWorth.table.basis"),
          source: t("ledger.netWorth.table.source"),
        }}
      />
    </figure>
  );
}
