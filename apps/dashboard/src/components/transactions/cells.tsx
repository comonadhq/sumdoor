"use client";

import {
  type MessageKey,
  TRANSACTION_STATUS_MESSAGE_KEYS,
  type TransactionStatus,
} from "@sumdoor/i18n";
import { Amount, formatAmount } from "@sumdoor/ui/components/amount";
import { InfoIcon } from "@sumdoor/ui/components/icons";
import { LogoImg } from "@sumdoor/ui/components/logo-img";
import { StatusChip, type StatusChipProps } from "@sumdoor/ui/components/status-chip";
import { Tooltip, TooltipContent, TooltipTrigger } from "@sumdoor/ui/components/tooltip";
import { cn, focusRingInset } from "@sumdoor/ui/lib/utils";
import { useTranslations } from "next-intl";
import { createContext, useContext } from "react";

import { calendarDate } from "../accounts/history-start";
import { MoneyOrNa } from "../accounts/money-or-na";
import type { MoneyFormat } from "../accounts/use-money-format";
import { CategoryPicker } from "../categories/category-picker";
import type { Transaction, TransactionFigure } from "./door-types";
import { PlaceSlot } from "./place-slot";
import type { TransactionPlaceRow } from "./registry";

const LOGO_PX = 24;

export type ColumnDigits = {
  readonly amountMinor: number;
  readonly baseAmountMinor: number;
};

export const ColumnDigitsContext = createContext<ColumnDigits>({
  amountMinor: 0,
  baseAmountMinor: 0,
});

const ABSENT_AMOUNT_KEYS = {
  needs_review: "ledger.transactions.absent.needsReview",
  missing_rate: "ledger.transactions.absent.missingRate",
  no_original_amount: "ledger.transactions.absent.noOriginalAmount",
} as const satisfies Record<
  Extract<TransactionFigure, { state: "not_available" }>["reason"],
  MessageKey
>;

const STATUS_CHIPS = {
  posted: { key: TRANSACTION_STATUS_MESSAGE_KEYS.posted, variant: "positive" },
  pending: { key: TRANSACTION_STATUS_MESSAGE_KEYS.pending, variant: "warning" },
  needs_review: { key: TRANSACTION_STATUS_MESSAGE_KEYS.needs_review, variant: "warning" },
  excluded: { key: TRANSACTION_STATUS_MESSAGE_KEYS.excluded, variant: "neutral" },
} as const satisfies Record<
  TransactionStatus,
  { readonly key: MessageKey; readonly variant: StatusChipProps["variant"] }
>;

const isPending = ({ status }: Transaction) => status === "pending";

export function digitsAfterUnits(figures: readonly TransactionFigure[], format: MoneyFormat) {
  return figures.reduce((most, figure) => {
    if (figure.state !== "ready") return most;
    const { amountMinor, currency } = figure.data;
    const { trailingDigits } = formatAmount({
      amountMinor,
      currency: format.currencyOf(currency),
      locale: format.locale,
    });
    return Math.max(most, trailingDigits);
  }, 0);
}

export function SignedMoney({
  figure,
  format,
  trailingDigits,
  muted = false,
}: {
  readonly figure: TransactionFigure;
  readonly format: MoneyFormat;
  readonly trailingDigits?: number;
  readonly muted?: boolean;
}) {
  const t = useTranslations();
  if (figure.state === "not_available") {
    return (
      <MoneyOrNa
        figure={figure}
        reason={t(ABSENT_AMOUNT_KEYS[figure.reason])}
        format={format}
        tone="quiet"
      />
    );
  }
  const { amountMinor, currency } = figure.data;
  return (
    <Amount
      amountMinor={amountMinor}
      currency={format.currencyOf(currency)}
      locale={format.locale}
      signedLabel={({ amount, sign }) =>
        t("ui.amount.signed", { amount, sign: sign === "minus" ? "minus" : "none" })
      }
      trailingDigits={trailingDigits}
      className={cn(amountMinor <= 0 && "text-foreground", muted && "text-muted-foreground")}
    />
  );
}

export function DateText({ date, locale }: { readonly date: string; readonly locale: string }) {
  return (
    <time dateTime={date} className="text-muted-foreground">
      {calendarDate(date, locale)}
    </time>
  );
}

export function AbsentWord() {
  const t = useTranslations("status");
  return <StatusChip word={t("notAvailable")} variant="neutral" tone="quiet" />;
}

export function NameText({ name, muted = false }: { name: string | null; muted?: boolean }) {
  if (name === null) return <AbsentWord />;
  return (
    <span className={cn("truncate font-medium", muted && "text-muted-foreground")}>{name}</span>
  );
}

export function NameCell({
  transaction,
  places,
}: {
  readonly transaction: Transaction;
  readonly places: readonly TransactionPlaceRow[];
}) {
  const { displayName, rawDescription } = transaction;
  const name = displayName ?? rawDescription;
  const shown = <NameText name={name} muted={isPending(transaction)} />;
  return (
    <span data-slot="transaction-name" className="flex min-w-0 items-center gap-2">
      {name === null ? null : <LogoImg name={name} size={LOGO_PX} />}
      <PlaceSlot place="name_cell" after="logo" places={places} transaction={transaction} />
      {displayName === null || rawDescription === null ? (
        shown
      ) : (
        <Tooltip>
          <TooltipTrigger
            className={cn("min-w-0 truncate rounded-md py-1 text-left", focusRingInset)}
          >
            {shown}
          </TooltipTrigger>
          <TooltipContent>{rawDescription}</TooltipContent>
        </Tooltip>
      )}
      <PlaceSlot place="name_cell" after="nice_name" places={places} transaction={transaction} />
    </span>
  );
}

export function SignalsCell({
  transaction,
  places,
}: {
  readonly transaction: Transaction;
  readonly places: readonly TransactionPlaceRow[];
}) {
  const t = useTranslations();
  const { key, variant } = STATUS_CHIPS[transaction.status];
  const isWashed = variant === "warning";
  return (
    <span data-slot="transaction-signals" className="flex items-center gap-2">
      <span className={cn("inline-flex", isWashed && "-mx-2")}>
        <StatusChip word={t(key)} variant={variant} tone="quiet" />
      </span>
      <PlaceSlot
        place="row_signal"
        after="status_badge"
        places={places}
        transaction={transaction}
      />
      {transaction.synthetic ? (
        <span
          role="img"
          aria-label={t("ledger.transactions.synthetic")}
          title={t("ledger.transactions.synthetic")}
          data-slot="synthetic-glyph"
          className="inline-flex text-muted-foreground"
        >
          <InfoIcon aria-hidden="true" />
        </span>
      ) : null}
      <PlaceSlot
        place="row_signal"
        after="synthetic_glyph"
        places={places}
        transaction={transaction}
      />
    </span>
  );
}

const keepStoredCategory = () => {};

export function CategoryCell({ transaction }: { readonly transaction: Transaction }) {
  return (
    <CategoryPicker placement="cell" current={transaction.category} onSelect={keepStoredCategory} />
  );
}

export function RowMoney({
  transaction,
  amount,
  format,
  trailingDigits,
}: {
  readonly transaction: Transaction;
  readonly amount: "amountMinor" | "baseAmountMinor";
  readonly format: MoneyFormat;
  readonly trailingDigits?: number;
}) {
  const digits = useContext(ColumnDigitsContext);
  return (
    <SignedMoney
      figure={transaction[amount]}
      format={format}
      trailingDigits={trailingDigits ?? digits[amount]}
      muted={isPending(transaction)}
    />
  );
}
