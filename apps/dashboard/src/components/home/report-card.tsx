"use client";

import type { AppRouter } from "@sumdoor/api/trpc";
import { READ_REASON_MESSAGE_KEYS } from "@sumdoor/i18n";
import { type ChartDatum, DataTableTwin } from "@sumdoor/ui/charts/data-table-twin";
import { seriesColor } from "@sumdoor/ui/charts/palette";
import { formatAmount } from "@sumdoor/ui/components/amount";
import { Button } from "@sumdoor/ui/components/button";
import { Skeleton } from "@sumdoor/ui/components/skeleton";
import { StatusChip } from "@sumdoor/ui/components/status-chip";
import { useQuery } from "@tanstack/react-query";
import type { inferRouterOutputs } from "@trpc/server";
import { useLocale, useTranslations } from "next-intl";
import Link from "next/link";
import { useSyncExternalStore } from "react";

import { flowHref } from "../../lib/search-params/flow";
import { useTRPC } from "../../trpc/client";
import { calendarDate } from "../accounts/history-start";
import { LoadFailed } from "../accounts/load-failed";
import { useNodeName } from "../reports/flow-nodes";
import type { ReportWidgetId } from "../widgets/registry";
import { useHomePeriod } from "./home-grid";
import { flowColour, MiniFlow } from "./mini-flow";

type Reports = inferRouterOutputs<AppRouter>["reports"];
type Read =
  Reports["sankey"] | Reports["cashFlow"]["current"] | Reports["spendingByCategory"]["current"];
type Figures = Extract<Read, { state: "ready" }>["data"];

function Coverage({ read }: { read: Read }) {
  const t = useTranslations();
  const locale = useLocale();
  const report = "data" in read ? read.data : read;
  const run = report.currencySwitch;
  const shallow =
    report.coverage?.reasons?.includes("history_shallow") ||
    ("reason" in read && read.reason === "history_shallow");
  const start = report.coverage?.completeFrom;
  return (
    <div
      className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground"
      data-state={read.state}
    >
      {report.period && (
        <span>
          {t("reports.home.dates", {
            from: calendarDate(report.period.from, locale),
            to: calendarDate(report.period.to, locale),
          })}
        </span>
      )}
      {report.basis && (
        <span>
          {report.basis === "cash" ? t("reports.flow.cash") : t("reports.sankey.accrual")}
        </span>
      )}
      {run && (
        <StatusChip
          variant={run.status === "updating" ? "info" : "danger"}
          word={run.status === "updating" ? t("status.updating") : t("reports.flow.failed")}
        />
      )}
      {read.state === "empty" && <span>{t("reports.sankey.empty")}</span>}
      {read.state === "partial" && <StatusChip variant="warning" word={t("status.partial")} />}
      {(read.state === "not_enabled" || read.state === "not_available") && (
        <StatusChip
          variant="neutral"
          word={read.state === "not_enabled" ? t("status.notEnabled") : t("status.notAvailable")}
        />
      )}
      {"reason" in read && !(read.reason === "history_shallow" && start) && (
        <span>{t(READ_REASON_MESSAGE_KEYS[read.reason])}</span>
      )}
      {report.coverage?.reasons?.includes("statement_gap") && (
        <span>{t("reports.flow.statement")}</span>
      )}
      {report.coverage?.reasons?.includes("split_unavailable") && (
        <span>{t("reports.flow.split")}</span>
      )}
      {shallow && (
        <div className="w-full">
          <div aria-hidden className="h-2" style={{ backgroundImage: "var(--hatch)" }} />
          {start && t("reports.flow.history", { date: calendarDate(start, locale) })}
        </div>
      )}
    </div>
  );
}

function useSeries(id: ReportWidgetId, current: Read, previous?: Read) {
  const t = useTranslations();
  const name = useNodeName("data" in current && "nodes" in current.data ? current.data : undefined);
  const rows: ChartDatum[] = [];
  function add(report: Figures, key: string, label: string, amountMinor: number) {
    rows.push({
      id: key,
      date: report.period.to,
      name: label,
      amountMinor,
      currency: report.baseCurrency,
      basis: report.basis === "cash" ? t("reports.flow.cash") : t("reports.sankey.accrual"),
      source: t("reports.home.source"),
    });
  }
  if (!("data" in current)) return rows;
  const report = current.data;
  if ("nodes" in report) {
    for (const node of report.nodes)
      if (node.column === "source" || node.column === "band")
        add(report, node.id, name(node.id), node.amountMinor);
  } else if ("categories" in report) {
    for (const category of report.categories)
      add(
        report,
        category.id ?? "uncategorised",
        category.name ?? t("reports.flow.uncategorised"),
        category.amountMinor,
      );
  } else if (id === "month_on_month") {
    if (current.state === "ready" || report.summary.spendMinor !== 0)
      add(report, "current", t("reports.home.current"), report.summary.spendMinor);
    if (
      current.state === "ready" &&
      previous?.state === "ready" &&
      previous.data.baseCurrency.code === report.baseCurrency.code &&
      previous.data.summary
    )
      add(previous.data, "previous", t("reports.flow.previous"), previous.data.summary.spendMinor);
  } else {
    const { incomeMinor, spendMinor, netMinor } = report.summary;
    for (const [key, word, value] of [
      ["income", t("reports.flow.income"), incomeMinor],
      ["spend", t("reports.flow.spend"), spendMinor],
      ["net", t("reports.home.net"), netMinor],
    ] as const) {
      if (current.state === "ready" || value !== 0) add(report, key, word, value);
    }
  }
  return rows;
}

const subscribeToNothing = () => () => {};

function FiguresView({
  id,
  current,
  previous,
}: {
  id: ReportWidgetId;
  current: Read;
  previous?: Read;
}) {
  const t = useTranslations();
  const locale = useLocale();
  const hydrated = useSyncExternalStore(
    subscribeToNothing,
    () => true,
    () => false,
  );
  const rows = useSeries(id, current, previous);
  const graph = "data" in current && "nodes" in current.data ? current.data : undefined;
  const max = rows.reduce((largest, row) => Math.max(largest, Math.abs(row.amountMinor)), 0);
  return (
    <>
      <Coverage read={current} />
      {id === "month_on_month" && previous && (
        <>
          <Coverage read={previous} />
          {!rows.some((row) => row.id === "previous") && (
            <p className="text-xs">{t("reports.flow.noComparison")}</p>
          )}
        </>
      )}
      {!rows.length && current.state === "ready" && (
        <p className="text-sm">{t("reports.sankey.empty")}</p>
      )}
      {rows.length > 0 && (
        <figure data-report-id={id} aria-label={t("reports.flow.allocation")} className="space-y-2">
          <div className={graph ? "grid items-center gap-3 md:grid-cols-2" : undefined}>
            {graph && <MiniFlow graph={graph} hydrated={hydrated} />}
            <ul className="space-y-1 text-xs">
              {rows.map((row, index) => (
                <li key={row.id}>
                  <div className="flex items-center gap-2">
                    {graph && (
                      <span
                        aria-hidden
                        className="size-2 shrink-0 rounded-full"
                        style={{ backgroundColor: flowColour(row.id) }}
                      />
                    )}
                    <span className="min-w-0 break-words">{row.name}</span>
                    <span className="ml-auto font-mono tabular-nums">
                      {
                        formatAmount({
                          amountMinor: row.amountMinor,
                          currency: row.currency,
                          locale,
                          sign: "negative",
                        }).text
                      }
                    </span>
                  </div>
                  {!graph && max > 0 && (
                    <div aria-hidden className="mt-1 h-1 bg-muted">
                      {hydrated ? (
                        <div
                          data-slot="report-bar"
                          className="h-full"
                          style={{
                            backgroundColor: seriesColor(index),
                            width: (100 * Math.abs(row.amountMinor)) / max + "%",
                          }}
                        />
                      ) : (
                        <Skeleton className="h-full" />
                      )}
                    </div>
                  )}
                </li>
              ))}
            </ul>
          </div>
          <DataTableTwin
            series={rows}
            locale={locale}
            compact
            sign="negative"
            summary={t("reports.flow.allocation")}
            signedLabel={(value) => t("ui.amount.signed", value)}
            heading={t("reports.sankey.table")}
            columns={{
              date: t("reports.sankey.columns.date"),
              series: t("reports.sankey.columns.series"),
              value: t("reports.sankey.columns.value"),
              currency: t("reports.sankey.columns.currency"),
              basis: t("reports.sankey.columns.basis"),
              source: t("reports.sankey.columns.source"),
            }}
          />
        </figure>
      )}
    </>
  );
}

export function ReportCard({ id }: { id: ReportWidgetId }) {
  const { period, choose } = useHomePeriod();
  const t = useTranslations();
  const trpc = useTRPC();
  const input = { period };
  const money = useQuery(trpc.reports.sankey.queryOptions(input, { enabled: id === "money_flow" }));
  const cash = useQuery(
    trpc.reports.cashFlow.queryOptions(input, {
      enabled: id === "cash_flow" || id === "month_on_month",
    }),
  );
  const spending = useQuery(
    trpc.reports.spendingByCategory.queryOptions(input, { enabled: id === "spending_by_category" }),
  );
  const query = id === "money_flow" ? money : id === "spending_by_category" ? spending : cash;
  const data = query.data;
  const current = data && "current" in data ? data.current : data;
  const previous = data && "previous" in data ? data.previous : undefined;
  const selected = current && ("data" in current ? current.data : current);
  const dates = selected?.period;
  return (
    <div data-slot="home-report" className="-mx-1 mt-1 min-h-0 flex-1 space-y-2 overflow-auto p-1">
      <div
        className="flex flex-wrap items-center gap-1"
        role="group"
        aria-label={t("reports.flow.range")}
      >
        <Button
          size="chip"
          variant={period === "month" ? "outline" : "ghost"}
          aria-pressed={period === "month"}
          onClick={() => choose("month")}
        >
          {t("reports.home.last")}
        </Button>
        <Button
          size="chip"
          variant={period === "this_month" ? "outline" : "ghost"}
          aria-pressed={period === "this_month"}
          onClick={() => choose("this_month")}
        >
          {t("reports.home.thisMonth")}
        </Button>
        {id === "money_flow" && dates && (
          <Button
            size="chip"
            variant="link"
            className="ml-auto"
            render={
              <Link
                href={flowHref("/flow", { period: "custom", ...dates, basis: selected.basis })}
              />
            }
          >
            {t("reports.flow.full")}
          </Button>
        )}
      </div>
      {query.isError ? (
        <LoadFailed
          queries={[query]}
          onRetry={() => void query.refetch()}
          message={t("reports.home.failed")}
        />
      ) : current ? (
        <FiguresView id={id} current={current} previous={previous} />
      ) : (
        <Skeleton className="h-28" aria-label={t("ui.loading")} />
      )}
    </div>
  );
}
