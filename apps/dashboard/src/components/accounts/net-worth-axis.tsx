"use client";

import { READ_REASON_MESSAGE_KEYS } from "@sumdoor/i18n";
import { DataTableTwin } from "@sumdoor/ui/charts/data-table-twin";
import { cn, focusRing } from "@sumdoor/ui/lib/utils";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { type ReactNode, useId, useMemo, useRef, useState } from "react";

import type { NetWorth } from "./door-types";
import { calendarDate } from "./history-start";
import { MoneyOrNa } from "./money-or-na";
import { NetWorthPlot } from "./net-worth-plot";
import { datedSeries, type Day, hatchedShare, tableSeries } from "./net-worth-series";
import type { MoneyFormat } from "./use-money-format";

const sourceKeys = {
  provider: "reports.netWorth.source.provider",
  current: "reports.netWorth.source.current",
  valuation: "reports.netWorth.source.valuation",
  derived: "reports.netWorth.source.derived",
  reverse_derived: "reports.netWorth.source.reverseDerived",
  adjustment: "reports.netWorth.source.adjustment",
} as const;

function GapDescription({
  gap,
  locale,
}: {
  gap: Extract<Day, { state: "not_available" }>;
  locale: string;
}) {
  const t = useTranslations();
  const from = calendarDate(gap.date, locale);
  return (
    <>
      {gap.date === gap.through ? (
        <time dateTime={gap.date}>{from}</time>
      ) : (
        t("reports.netWorth.gap", { from, through: calendarDate(gap.through, locale) })
      )}{" "}
      {t(READ_REASON_MESSAGE_KEYS[gap.reason])}
    </>
  );
}

function DailyComposition({ day, format, code }: { day: Day; format: MoneyFormat; code: string }) {
  const t = useTranslations();
  return (
    <div
      data-slot="daily-composition"
      aria-live="polite"
      className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs"
    >
      {day.state === "not_available" ? (
        <span>
          <GapDescription gap={day} locale={format.locale} />
        </span>
      ) : (
        <>
          <time dateTime={day.date}>{calendarDate(day.date, format.locale)}</time>
          {day.state === "partial" && (
            <span className="text-warning-ink">{t("reports.netWorth.partial", day.coverage)}</span>
          )}
          {(["assetsMinor", "liabilitiesMinor", "netWorthMinor"] as const).map((key) => (
            <span key={key} className="inline-flex items-center gap-1.5">
              {key !== "netWorthMinor" && (
                <span
                  aria-hidden
                  className={cn(
                    "size-2.5",
                    key === "assetsMinor" ? "bg-band-savings" : "border border-band-debt",
                  )}
                  style={
                    key === "liabilitiesMinor" ? { background: "var(--liability)" } : undefined
                  }
                />
              )}
              {key === "assetsMinor"
                ? t("reports.netWorth.assets")
                : key === "liabilitiesMinor"
                  ? t("reports.netWorth.liabilities")
                  : t("ledger.netWorth.title")}
              <MoneyOrNa
                figure={{ state: "ready", data: { amountMinor: day[key], currency: code } }}
                format={format}
                reason=""
              />
            </span>
          ))}
        </>
      )}
    </div>
  );
}

function DailyPlot({
  data,
  format,
  target,
}: {
  data: NetWorth;
  format: MoneyFormat;
  target: string;
}) {
  const t = useTranslations();
  const ref = useRef<HTMLAnchorElement>(null);
  const points = useMemo(() => datedSeries(data), [data]);
  const days = data.series ?? [];
  const [index, setIndex] = useState<number | null>(null);
  const selected = index ?? days.length - 1;
  const day = days[selected] ?? days.at(-1);
  if (!day) return null;
  const start = Date.parse(data.from);
  const span = Date.parse(data.asOf) - start;
  const move = (next: number) => setIndex(Math.min(days.length - 1, Math.max(0, next)));
  return (
    <div className="space-y-2">
      <DailyComposition day={day} format={format} code={data.total.currency} />
      <a
        href={`#${target}`}
        ref={ref}
        aria-label={t("reports.netWorth.instructions")}
        className={cn("relative block rounded-md", focusRing)}
        onFocus={() => move(selected)}
        onBlur={() => setIndex(null)}
        onPointerLeave={() => {
          if (document.activeElement !== ref.current) setIndex(null);
        }}
        onPointerMove={(event) => {
          const bounds = event.currentTarget.getBoundingClientRect();
          const time = start + (span * (event.clientX - bounds.left)) / bounds.width;
          const next = points.findIndex((point) => point.time > time + 12 * 60 * 60 * 1000);
          move((next < 0 ? days.length : next) - 1);
        }}
        onClick={(event) => {
          event.preventDefault();
          const table = document.getElementById(target)?.querySelector("details");
          if (table) {
            table.open = true;
            const region = table.querySelector<HTMLElement>('[data-slot="table-container"]');
            region?.focus();
            const row = Array.from(table.querySelectorAll("tbody tr")).find(
              (row) => row.firstElementChild?.textContent === day.date,
            );
            (row ?? table).scrollIntoView({ block: "center" });
          }
        }}
        onKeyDown={(event) => {
          const next = {
            ArrowLeft: selected - 1,
            ArrowRight: selected + 1,
            Home: 0,
            End: days.length - 1,
          };
          switch (event.key) {
            case "Home":
            case "End":
            case "ArrowLeft":
            case "ArrowRight":
              event.preventDefault();
              move(next[event.key]);
              break;
          }
        }}
      >
        <NetWorthPlot
          points={points}
          from={data.from}
          asOf={data.asOf}
          height={208}
          compact={false}
          hatch={hatchedShare(data)}
        />
        {index !== null && (
          <span
            data-slot="net-worth-crosshair"
            className="pointer-events-none absolute inset-y-0 border-l border-dashed border-foreground"
            style={{ left: (span ? ((Date.parse(day.date) - start) / span) * 100 : 50) + "%" }}
          />
        )}
      </a>
    </div>
  );
}

export function NetWorthAxis({
  data,
  format,
  compact = true,
  children,
}: {
  readonly children?: ReactNode;
  readonly data: NetWorth;
  readonly format: MoneyFormat;
  readonly compact?: boolean;
}) {
  const t = useTranslations();
  const target = useId();
  const { locale, currencyOf, mask } = format;
  const { asOf, from, total } = data;
  const currency = currencyOf(total.currency);
  const dates = { from: calendarDate(from, locale), asOf: calendarDate(asOf, locale) };
  const axis = !data.earliestCompleteFrom
    ? t("ledger.netWorth.axis.hatchedWhole", dates)
    : data.earliestCompleteFrom <= from
      ? t("ledger.netWorth.axis.complete", dates)
      : t("ledger.netWorth.axis.hatched", {
          ...dates,
          date: calendarDate(data.earliestCompleteFrom, locale),
        });
  const summary = [t("reports.netWorth.summary", { ...dates, currency: currency.code }), axis].join(
    " ",
  );
  const series = tableSeries(
    data,
    currency,
    {
      net: t("ledger.netWorth.title"),
      assets: t("reports.netWorth.assets"),
      debt: t("reports.netWorth.liabilities"),
      current: t("ledger.netWorth.table.basisNow"),
      accounts: t("ledger.netWorth.table.sourceAccounts"),
    },
    (day) => ({
      basis: [
        t("reports.netWorth.basis"),
        ...day.rates
          .filter((rate) => rate.currency !== currency.code)
          .map((rate) =>
            t("reports.netWorth.rate", { currency: rate.currency, date: rate.rateDate }),
          ),
      ].join(" · "),
      source: [
        ...day.sources.map((source) => t(sourceKeys[source])),
        ...(day.state === "partial" ? [t("reports.netWorth.partial", day.coverage)] : []),
      ].join(" · "),
    }),
    compact,
  );
  const gaps = data.series?.filter((day) => day.state === "not_available") ?? [];
  return (
    <figure
      data-slot="net-worth-axis"
      aria-label={summary}
      className={cn("min-w-0", compact ? "space-y-0.5" : "space-y-2")}
    >
      {mask ? (
        <p className="text-xs">{t("reports.netWorth.masked")}</p>
      ) : compact ? (
        <Link
          href="/accounts"
          className={cn("block rounded-md", focusRing)}
          aria-label={t("reports.netWorth.accounts")}
        >
          <NetWorthPlot
            points={datedSeries(data)}
            from={from}
            asOf={asOf}
            height={40}
            compact
            hatch={hatchedShare(data)}
          />
        </Link>
      ) : series.length > 0 ? (
        <DailyPlot key={from} data={data} format={format} target={target} />
      ) : (
        <p className="text-xs">{t("reports.netWorth.noHistory")}</p>
      )}
      <div className="flex justify-between font-mono text-2xs text-muted-foreground tabular-nums">
        <time dateTime={from}>{dates.from}</time>
        <span>{total.currency}</span>
        <time dateTime={asOf}>{dates.asOf}</time>
      </div>
      {children}
      <div id={target} className="group text-xs text-muted-foreground">
        <div className={cn("space-y-1 mb-1", compact && "sr-only group-has-open:not-sr-only")}>
          {compact && data.liabilitiesMinor !== undefined && data.liabilitiesMinor !== 0 && (
            <p className="flex items-center gap-1.5 text-xs">
              <span
                aria-hidden
                className="size-2.5 border border-band-debt"
                style={{ background: "var(--liability)" }}
              />
              {t("reports.netWorth.debt")}
              <MoneyOrNa
                figure={{
                  state: "ready",
                  data: { amountMinor: data.liabilitiesMinor, currency: total.currency },
                }}
                format={format}
                reason=""
              />
            </p>
          )}
          {data.coverage && <p>{t("reports.netWorth.coverage", data.coverage)}</p>}
          {gaps.map((gap) => (
            <p key={gap.date} data-slot="net-worth-gap">
              <GapDescription gap={gap} locale={locale} />
            </p>
          ))}
        </div>
        {series.length > 0 && (
          <DataTableTwin
            series={series}
            locale={locale}
            summary={summary}
            mask={mask}
            maskedLabel={t("reports.sankey.hidden")}
            sign="negative"
            signedLabel={(value) => t("ui.amount.signed", value)}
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
        )}
      </div>
    </figure>
  );
}
