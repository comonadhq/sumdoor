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
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { createContext, type KeyboardEvent, type MouseEvent, useContext } from "react";

import { useTRPC } from "../../trpc/client";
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

const cellControl = {
  onClick: (event: MouseEvent) => event.stopPropagation(),
  onKeyDown: (event: KeyboardEvent) => {
    if (event.key === "Enter" || event.key === " ") event.stopPropagation();
  },
};

export function SignedMoney({
  figure,
  format,
  trailingDigits,
  muted = false,
  prominent = false,
  unicodeMinus = false,
}: {
  readonly prominent?: boolean;
  readonly unicodeMinus?: boolean;
  readonly figure: TransactionFigure;
  readonly format: MoneyFormat;
  readonly trailingDigits?: number;
  readonly muted?: boolean;
}) {
  const t = useTranslations();
  if (figure.state === "not_available") {
    return (
      <span className="relative" {...cellControl}>
        <MoneyOrNa
          figure={figure}
          reason={t(ABSENT_AMOUNT_KEYS[figure.reason])}
          format={format}
          tone="quiet"
        />
      </span>
    );
  }
  const { amountMinor, currency } = figure.data;
  return (
    <Amount
      amountMinor={amountMinor}
      currency={format.currencyOf(currency)}
      locale={format.locale}
      unicodeMinus={unicodeMinus}
      signedLabel={({ amount, sign }) =>
        t("ui.amount.signed", { amount, sign: sign === "minus" ? "minus" : "none" })
      }
      trailingDigits={trailingDigits}
      className={cn(
        amountMinor <= 0 && "text-foreground",
        muted && "text-muted-foreground",
        prominent && "text-2xl font-semibold",
      )}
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
      {transaction.logo || name === null ? null : <LogoImg name={name} size={LOGO_PX} />}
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
      <LockedFields transaction={transaction} />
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

const EDITABLE_LOCKS = {
  merchant_id: "ui.merchants.title",
  display_name: "ui.merchants.niceName",
  category_id: "ledger.transactions.column.category",
  flow_type_override: "ledger.transactions.detail.override",
  notes: "ledger.transactions.detail.notes",
} as const satisfies Record<string, MessageKey>;

export function LockedFields({
  transaction,
  expanded = false,
}: {
  readonly transaction: Transaction;
  readonly expanded?: boolean;
}) {
  const t = useTranslations();
  const locks = new Set(transaction.lockedFields);
  const fields = Object.entries(EDITABLE_LOCKS)
    .filter(([key]) => locks.has(key))
    .map(([, key]) => t(key));
  if (fields.length === 0) return null;
  const text = t("ledger.transactions.detail.locked", { fields: fields.join(", ") });
  return (
    <span
      data-slot="transaction-lock"
      title={text}
      className="inline-flex shrink-0 items-center gap-2 text-xs text-muted-foreground"
    >
      <span aria-hidden="true" className="size-1.5 rounded-full bg-foreground" />
      <span className={expanded ? "wrap-anywhere" : "sr-only"}>{text}</span>
    </span>
  );
}

export function useTransactionUpdate(id: string) {
  const trpc = useTRPC();
  const client = useQueryClient();
  return useMutation(
    trpc.transactions.update.mutationOptions({
      scope: { id: `transaction:${id}` },
      onSuccess: () => {
        // A Transaction edit leaves the hydrated Category directory valid during the router refresh.
        const key = trpc.categories.list.queryKey();
        client.setQueryData(key, (current) => current, {
          updatedAt: client.getQueryState(key)?.dataUpdatedAt,
        });
      },
    }),
  );
}

export function CategoryCell({
  transaction,
  placement = "cell",
}: {
  readonly transaction: Transaction;
  readonly placement?: "cell" | "sheet";
}) {
  const t = useTranslations("ledger.transactions.detail");
  const update = useTransactionUpdate(transaction.id);
  const tSplits = useTranslations("ledger.transactions.splits");
  if (transaction.splitCount > 0)
    return (
      <span className="font-medium" data-slot="split-count">
        {tSplits("count", { count: transaction.splitCount })}
      </span>
    );
  return (
    <div
      {...cellControl}
      className={
        placement === "cell" ? "relative md:-mx-1 md:[&_[data-placement=cell]]:h-row" : undefined
      }
    >
      {/* Unmount the closing popover before the mutation invalidates active queries. */}
      <CategoryPicker
        key={update.submittedAt}
        placement={placement}
        current={transaction.category}
        onSelect={(categoryId) => update.mutate({ id: transaction.id, categoryId })}
      />
      {update.isError ? (
        <span role="alert" className="text-xs text-destructive">
          {t("failed")}
        </span>
      ) : null}
    </div>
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
