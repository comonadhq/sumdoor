"use client";

import { useFormatter, useTranslations } from "next-intl";

export function useCalendarDate() {
  const format = useFormatter();
  return (date: string) =>
    format.dateTime(new Date(`${date}T00:00:00Z`), { dateStyle: "medium", timeZone: "UTC" });
}

export const LAST_DATE = "9999-12-31";

export function isAfter(date: string, limit: string): boolean {
  return date.length > limit.length || date > limit;
}

export function movesHistoryStart(date: string, historyCompleteFrom: string | null): boolean {
  return date !== "" && (historyCompleteFrom === null || date < historyCompleteFrom);
}

export function HistoryStart({ id, date }: { readonly id: string; readonly date: string }) {
  const t = useTranslations("ledger");
  const calendarDate = useCalendarDate();
  return (
    <p id={id} data-slot="history-start" className="text-xs text-muted-foreground">
      {t("historyStart", { date: calendarDate(date) })}
    </p>
  );
}
