"use client";
import { READ_REASON_MESSAGE_KEYS } from "@sumdoor/i18n";
import { formatAmount } from "@sumdoor/ui/components/amount";
import { Button } from "@sumdoor/ui/components/button";
import { ChevronLeftIcon, ChevronRightIcon } from "@sumdoor/ui/components/icons";
import { Input } from "@sumdoor/ui/components/input";
import { Skeleton } from "@sumdoor/ui/components/skeleton";
import { StatusChip } from "@sumdoor/ui/components/status-chip";
import { useQuery } from "@tanstack/react-query";
import { useLocale, useTranslations } from "next-intl";
import { useQueryStates } from "nuqs";
import { useEffect, useRef, useState } from "react";

import { useSheet } from "../../hooks/use-sheet";
import {
  FLOW_PARAMS,
  flowQuery,
  type Graph,
  movePeriod,
  type Period,
  periodOf,
} from "../../lib/search-params/flow";
import { isLedgerDate } from "../../lib/search-params/transactions";
import { useTRPC } from "../../trpc/client";
import { Field } from "../accounts/field";
import { calendarDate } from "../accounts/history-start";
import { LoadFailed } from "../accounts/load-failed";
import { EmptyView } from "../empty/empty-view";
import { FlowChart } from "./flow-chart";

function focusStartDate() {
  document.getElementById("flow-from")?.focus();
}

function CustomDates({
  period,
  apply,
}: {
  period: Graph["period"];
  apply: (dates: Graph["period"]) => void;
}) {
  const t = useTranslations("reports.flow");
  const [dates, change] = useState(period);
  const valid = isLedgerDate(dates.from) && isLedgerDate(dates.to) && dates.from <= dates.to;
  return (
    <form
      className="flex flex-wrap items-end gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (valid) apply(dates);
      }}
    >
      <Field id="flow-from" label={t("from")}>
        <Input
          id="flow-from"
          type="date"
          value={dates.from}
          onChange={(event) => change({ ...dates, from: event.target.value })}
        />
      </Field>
      <Field id="flow-to" label={t("to")}>
        <Input
          id="flow-to"
          type="date"
          value={dates.to}
          onChange={(event) => change({ ...dates, to: event.target.value })}
        />
      </Field>
      <Button type="submit" disabled={!valid}>
        {t("apply")}
      </Button>
      {!valid && <p role="alert">{t("invalid")}</p>}
    </form>
  );
}

function FlowEmpty({ choose }: { choose: () => void }) {
  const { openAddData } = useSheet();
  return (
    <EmptyView
      loadErrorKey="reports.flow.loadFailed"
      noData={{
        sentenceKey: "common.empty.noData.sentence",
        actionKey: "common.empty.noData.action",
        action: (word) => <Button onClick={() => void openAddData()}>{word}</Button>,
      }}
      noneYet={{
        sentenceKey: "reports.sankey.empty",
        actionKey: "reports.flow.choose",
        action: (word) => <Button onClick={choose}>{word}</Button>,
      }}
    />
  );
}

function Totals({ graph, mask }: { graph: Graph; mask: boolean }) {
  const t = useTranslations();
  const locale = useLocale();
  const totals = graph.summary;
  if (!totals) return null;
  const items = [
    [t("reports.flow.income"), totals.incomeMinor],
    [t("reports.flow.spend"), totals.spendMinor],
    [t("reports.flow.sources"), totals.sourcesMinor],
    [t("reports.flow.sinks"), totals.sinksMinor],
  ] as const;
  return (
    <dl className="grid grid-cols-2 gap-4 rounded-md border border-border bg-card p-4 sm:grid-cols-4">
      {items.map(([title, value]) => (
        <div key={title}>
          <dt className="text-xs text-muted-foreground">{title}</dt>
          <dd className="mt-1 break-all font-mono text-lg font-medium tabular-nums">
            {mask
              ? t("reports.sankey.hidden")
              : formatAmount({
                  amountMinor: value,
                  locale,
                  currency: graph.baseCurrency,
                  sign: "negative",
                }).text}
          </dd>
        </div>
      ))}
    </dl>
  );
}

export function FlowView({ custom }: { custom: boolean }) {
  const t = useTranslations();
  const locale = useLocale();
  const trpc = useTRPC();
  const [params, set] = useQueryStates(FLOW_PARAMS, { history: "push" });
  const query = useQuery(trpc.reports.sankey.queryOptions(flowQuery(params)));
  const read = query.data;
  const report = read && "data" in read ? read.data : read;
  const graph = read && "data" in read ? read.data : undefined;
  const period = periodOf(params);
  const dates = report?.period;
  const run = report?.currencySwitch;
  const basis = report?.basis;
  const date = (day: string) => calendarDate(day, locale);
  const focusAfterMount = useRef(false);
  useEffect(() => {
    if (!focusAfterMount.current || !dates) return;
    focusAfterMount.current = false;
    if (period === "custom") focusStartDate();
  }, [period, dates]);

  function choose(next: Period) {
    void set({
      period: next,
      node: null,
      focus: null,
      from: dates?.from ?? null,
      to: next === "custom" ? (dates?.to ?? null) : null,
    });
  }
  function move(direction: -1 | 1) {
    const next = dates && movePeriod(period, dates, direction);
    if (next)
      void set({
        period,
        from: next.from,
        to: period === "custom" ? next.to : null,
        node: null,
        focus: null,
      });
  }
  const toggle = () => void set({ mask: !params.mask }, { history: "replace" });
  useEffect(() => {
    function key(event: KeyboardEvent) {
      if (
        event.repeat ||
        event.isComposing ||
        event.defaultPrevented ||
        event.altKey ||
        event.metaKey ||
        event.ctrlKey ||
        params.sheet ||
        (event.target instanceof Element &&
          event.target.closest(
            'input,textarea,select,[contenteditable],[role="textbox"],[role="combobox"],[role="searchbox"],[role="dialog"],dialog',
          )) ||
        document.querySelector(
          'dialog[open],[role="dialog"]:not([hidden],[aria-hidden="true"]),[role="alertdialog"]:not([hidden])',
        )
      )
        return;
      if (event.key === "m") {
        event.preventDefault();
        toggle();
      }
      if (event.key === "[") move(-1);
      if (event.key === "]") move(1);
      if (
        event.key === "Escape" &&
        params.node &&
        !(event.target instanceof Element && event.target.closest("[data-flow-id]"))
      )
        void set({ node: null, focus: null });
    }
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  });
  const coverage = graph?.coverage;
  const gaps = report?.coverage?.reasons ?? [];
  const partial =
    read?.state === "partial" && coverage
      ? [
          t("reports.flow.accounts", {
            covered: coverage.coveredAccounts,
            total: coverage.accounts,
          }),
          ...gaps.map((gap) => {
            if (gap === "statement_gap") return t("reports.flow.statement");
            if (gap === "split_unavailable") return t("reports.flow.split");
            if (gap === "history_shallow" && coverage.completeFrom)
              return t("reports.flow.history", { date: date(coverage.completeFrom) });
            return t(READ_REASON_MESSAGE_KEYS[gap]);
          }),
        ].join(" ")
      : undefined;
  const unavailable = read?.state === "not_available" || read?.state === "not_enabled";
  const periods = [
    ["month", t("reports.flow.month")],
    ["quarter", t("reports.flow.quarter")],
    ["year", t("reports.flow.year")],
    ["custom", t("reports.flow.custom")],
  ] as const;
  return (
    <div className="mx-auto w-full max-w-6xl space-y-4 md:space-y-5 md:p-6" data-slot="flow">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold tracking-tight">{t("reports.sankey.heading")}</h1>
        <Button size="sm" variant="outline" aria-pressed={params.mask} onClick={toggle}>
          {params.mask ? t("reports.flow.show") : t("reports.flow.hide")}
        </Button>
      </header>
      {dates && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex gap-1" role="group" aria-label={t("reports.flow.range")}>
              {periods.map(([key, title]) => (
                <Button
                  key={key}
                  size="sm"
                  variant={period === key ? "default" : "ghost"}
                  aria-pressed={period === key}
                  onClick={() => choose(key)}
                >
                  {title}
                </Button>
              ))}
            </div>
            <div className="flex gap-1" role="group" aria-label={t("reports.flow.changeBasis")}>
              {(["accrual", "cash"] as const).map((key) => (
                <Button
                  key={key}
                  size="sm"
                  variant={basis === key ? "default" : "outline"}
                  aria-pressed={basis === key}
                  onClick={() => void set({ basis: key, node: null, focus: null })}
                >
                  {key === "cash" ? t("reports.flow.cash") : t("reports.sankey.accrual")}
                </Button>
              ))}
            </div>
          </div>
          <div className="flex items-center gap-2">
            <Button
              size="icon-sm"
              variant="outline"
              aria-label={t("reports.flow.previous")}
              disabled={!movePeriod(period, dates, -1)}
              onClick={() => move(-1)}
            >
              <ChevronLeftIcon />
            </Button>
            <span className="text-sm font-medium tabular-nums" aria-live="polite">
              {date(dates.from)} – {date(dates.to)}
            </span>
            <Button
              size="icon-sm"
              variant="outline"
              aria-label={t("reports.flow.next")}
              disabled={!movePeriod(period, dates, 1)}
              onClick={() => move(1)}
            >
              <ChevronRightIcon />
            </Button>
            <span className="ml-auto text-xs text-muted-foreground">
              {report?.baseCurrency?.code}
            </span>
          </div>
          {period === "custom" && (
            <CustomDates
              key={dates.from + dates.to}
              period={dates}
              apply={(range) => void set({ ...range, node: null, focus: null })}
            />
          )}
        </div>
      )}
      {run && report.baseCurrency && (
        <div className="flex items-center gap-2 text-sm">
          <StatusChip
            variant={run.status === "updating" ? "info" : "danger"}
            word={run.status === "updating" ? t("status.updating") : t("reports.flow.failed")}
          />
          {run.status === "updating"
            ? t("reports.flow.switchCurrency", { from: report.baseCurrency.code, to: run.to })
            : t("reports.flow.failedCurrency", { from: report.baseCurrency.code, to: run.to })}
        </div>
      )}
      {query.isLoading && <Skeleton className="h-[336px]" aria-label={t("ui.loading")} />}
      {query.isRefetching && <StatusChip variant="info" word={t("status.updating")} />}
      {query.isError && (
        <LoadFailed
          queries={[query]}
          onRetry={() => void query.refetch()}
          message={t("reports.flow.loadFailed")}
        />
      )}
      {unavailable && (
        <div className="flex items-center gap-3 text-sm">
          <StatusChip
            variant="neutral"
            word={read.state === "not_enabled" ? t("status.notEnabled") : t("status.notAvailable")}
          />
          {t(READ_REASON_MESSAGE_KEYS[read.reason])}
        </div>
      )}
      {unavailable && gaps.includes("statement_gap") && <p>{t("reports.flow.statement")}</p>}
      {gaps.includes("history_shallow") && (
        <div
          data-slot="pre-history"
          aria-hidden
          className="h-2 rounded-md bg-[repeating-linear-gradient(135deg,var(--border)_0_2px,transparent_2px_5px)]"
        />
      )}
      {graph && graph.nodes.length > 0 && (
        <>
          <Totals graph={graph} mask={params.mask} />
          <FlowChart graph={graph} custom={custom} coverage={partial} />
          {graph.impliedFxCostMinor !== 0 && (
            <p className="text-sm">
              {t("reports.flow.fx")}{" "}
              <span className="font-mono tabular-nums">
                {graph.impliedFxCostMinor === null ? (
                  <StatusChip variant="neutral" word={t("status.notAvailable")} />
                ) : params.mask ? (
                  t("reports.sankey.hidden")
                ) : (
                  formatAmount({
                    amountMinor: graph.impliedFxCostMinor,
                    currency: graph.baseCurrency,
                    locale,
                    sign: "negative",
                  }).text
                )}
              </span>
            </p>
          )}
        </>
      )}
      {graph && !graph.nodes.length && partial && (
        <p>
          <StatusChip variant="warning" word={t("status.partial")} /> {partial}
        </p>
      )}
      {(read?.state === "empty" || (graph && !graph.nodes.length && !partial)) && (
        <FlowEmpty
          choose={() => {
            if (period === "custom") return focusStartDate();
            focusAfterMount.current = true;
            choose("custom");
          }}
        />
      )}
    </div>
  );
}
