"use client";

import { useTranslations } from "next-intl";

export function calendarDate(date: string, locale: string): string {
  return new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: "UTC" }).format(
    new Date(`${date}T00:00:00Z`),
  );
}

export const LAST_DATE = "9999-12-31";

export function isAfter(date: string, limit: string): boolean {
  return date.length > limit.length || date > limit;
}

export function movesHistoryStart(date: string, historyCompleteFrom: string | null): boolean {
  return date !== "" && (historyCompleteFrom === null || date < historyCompleteFrom);
}

export function HistoryStart({
  id,
  date,
  locale,
}: {
  readonly id: string;
  readonly date: string;
  readonly locale: string;
}) {
  const t = useTranslations("ledger");
  return (
    <p id={id} data-slot="history-start" className="text-xs text-muted-foreground">
      {t("historyStart", { date: calendarDate(date, locale) })}
    </p>
  );
}
