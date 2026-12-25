"use client";

import { READ_REASON_MESSAGE_KEYS } from "@sumdoor/i18n";
import { Button } from "@sumdoor/ui/components/button";
import { StatusChip } from "@sumdoor/ui/components/status-chip";
import { useTranslations } from "next-intl";

import { useSheet } from "../../hooks/use-sheet";
import type { NetWorthRead } from "./door-types";
import { calendarDate } from "./history-start";
import { MoneyOrNa } from "./money-or-na";
import type { MoneyFormat } from "./use-money-format";

type PartialRead = Extract<NetWorthRead, { state: "partial" }>;

export function NetWorthFigure({
  read,
  format,
}: {
  readonly read: Exclude<NetWorthRead, { state: "empty" }>;
  readonly format: MoneyFormat;
}) {
  const t = useTranslations();
  if (read.state === "not_available") {
    return (
      <MoneyOrNa figure={read} reason={t(READ_REASON_MESSAGE_KEYS[read.reason])} format={format} />
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <MoneyOrNa
        figure={{ state: "ready", data: read.data.total }}
        reason=""
        format={format}
        className="text-xl font-medium"
      />
      {read.state === "partial" ? (
        <StatusChip word={t("status.partial")} variant="warning" />
      ) : null}
    </div>
  );
}

export function PartialBanner({
  read,
  locale,
}: {
  readonly read: PartialRead;
  readonly locale: string;
}) {
  const t = useTranslations();
  const { openAddData } = useSheet();
  const { completeFrom, reason, data } = read;
  const isHistoryIncomplete = completeFrom === undefined || completeFrom > data.from;
  return (
    <div data-slot="partial-banner" className="space-y-1 text-xs text-warning-ink">
      {reason === "history_shallow" ? null : <p>{t("ledger.netWorth.leftOut")}</p>}
      {isHistoryIncomplete ? (
        <p>
          {completeFrom === undefined
            ? t("common.state.partial.historyUndated")
            : t("common.state.partial.history", { date: calendarDate(completeFrom, locale) })}{" "}
          <Button
            type="button"
            variant="link"
            className="h-auto min-h-6 p-0 text-xs text-warning-ink underline"
            onClick={() => void openAddData()}
          >
            {t("common.state.partial.historyAction")}
          </Button>
        </p>
      ) : null}
    </div>
  );
}
