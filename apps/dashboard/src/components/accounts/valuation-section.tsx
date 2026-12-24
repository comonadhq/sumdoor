"use client";

import type { MessageKey } from "@sumdoor/i18n";
import { Skeleton } from "@sumdoor/ui/components/skeleton";
import { useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";

import { useTRPC } from "../../trpc/client";
import type { Account, Valuation } from "./door-types";
import { hasCurrency } from "./has-currency";
import { useCalendarDate } from "./history-start";
import { LoadFailed } from "./load-failed";
import { MoneyOrNa } from "./money-or-na";
import type { MoneyFormat } from "./use-money-format";
import { ValuationForm } from "./valuation-form";

export const VALUATION_KIND_KEYS = {
  current_anchor: "ledger.valuation.kindName.currentAnchor",
  opening_anchor: "ledger.valuation.kindName.openingAnchor",
  reconciliation: "ledger.valuation.kindName.reconciliation",
} as const satisfies Record<Valuation["kind"], MessageKey>;

export function ValuationSection({
  account,
  format,
}: {
  readonly account: Account;
  readonly format: MoneyFormat;
}) {
  const t = useTranslations();
  const trpc = useTRPC();
  const calendarDate = useCalendarDate();
  const isFed = account.connectionId !== null;
  const read = useQuery(trpc.accounts.valuations.queryOptions({ id: account.id }));

  return (
    <section className="space-y-4" data-slot="valuations">
      <div className="space-y-1">
        <h3 className="text-sm font-semibold">{t("ledger.valuation.heading")}</h3>
        <p className="text-sm text-muted-foreground">
          {isFed
            ? t("ledger.valuation.unavailable")
            : hasCurrency(account)
              ? t("ledger.valuation.body")
              : t("ledger.valuation.noCurrency")}
        </p>
      </div>
      {read.isLoadingError ? (
        <LoadFailed
          message={t("ledger.valuation.loadError")}
          queries={[read]}
          onRetry={() => void read.refetch()}
        />
      ) : read.data === undefined ? (
        <Skeleton className="h-40 w-full" />
      ) : (
        <>
          {!isFed && hasCurrency(account) ? (
            <ValuationForm account={account} asOf={read.data.data.asOf} format={format} />
          ) : null}
          {read.data.data.valuations.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("ledger.valuation.empty")}</p>
          ) : (
            <ul
              aria-label={t("ledger.valuation.listAria")}
              className="divide-y divide-border border-y border-border"
            >
              {read.data.data.valuations.map(({ date, value, kind, note }) => (
                <li key={date} className="flex items-start justify-between gap-4 py-2 text-sm">
                  <div className="min-w-0">
                    <p>{calendarDate(date)}</p>
                    <p className="text-xs text-muted-foreground">{t(VALUATION_KIND_KEYS[kind])}</p>
                    {note === null ? null : (
                      <p className="text-xs text-muted-foreground wrap-anywhere">{note}</p>
                    )}
                  </div>
                  <MoneyOrNa
                    figure={{ state: "ready", data: value }}
                    reason={t("status.reason.noBalance")}
                    format={format}
                  />
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}
