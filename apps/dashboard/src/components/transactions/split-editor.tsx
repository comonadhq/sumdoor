"use client";

import { allocate, minorToDecimal } from "@sumdoor/ledger/money";
import { Button } from "@sumdoor/ui/components/button";
import { XIcon } from "@sumdoor/ui/components/icons";
import { Input } from "@sumdoor/ui/components/input";
import { StatusChip } from "@sumdoor/ui/components/status-chip";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useState } from "react";

import { useTRPC } from "../../trpc/client";
import { minorFromInput } from "../accounts/amount-input";
import { Field } from "../accounts/field";
import { type MoneyFormat, useMoneyFormat } from "../accounts/use-money-format";
import { FlowTypeChip } from "../categories/flow-type-chip";
import { SignedMoney } from "./cells";
import type { TransactionDetail } from "./door-types";
import { DraftCategory } from "./draft-category";

type Detail = { readonly transaction: TransactionDetail };
type Line = {
  readonly id: string;
  readonly amount: string;
  readonly categoryId: string | null;
  readonly note: string;
};

function draftLine(amount = "", categoryId: string | null = null, note = ""): Line {
  return { id: crypto.randomUUID(), amount, categoryId, note };
}

export function SplitAmount({
  amountMinor,
  currency,
  format,
  difference = false,
}: {
  readonly amountMinor: number;
  readonly currency: string;
  readonly format: MoneyFormat;
  readonly difference?: boolean;
}) {
  const t = useTranslations("ledger.transactions.splits");
  const amount = (
    <SignedMoney
      figure={{ state: "ready", data: { amountMinor, currency } }}
      format={format}
      unicodeMinus
    />
  );
  return difference ? t.rich("difference", { amount: () => amount }) : amount;
}

export function updateSplitLine(
  lines: readonly Line[],
  key: string,
  patch: Partial<Omit<Line, "id">>,
) {
  return lines.map((line) => (line.id === key ? { ...line, ...patch } : line));
}

function SplitRows({ transaction, format }: Detail & { readonly format: MoneyFormat }) {
  const t = useTranslations();
  const trpc = useTRPC();
  const { splits } = transaction;
  const { data, isPending } = useQuery(
    trpc.categories.list.queryOptions(undefined, {
      enabled: splits.some((row) => row.categoryId !== null),
    }),
  );
  const names = new Map(data?.state === "ready" ? data.data.map(({ id, name }) => [id, name]) : []);
  const missing = isPending
    ? t("categories.loading")
    : t("ledger.transactions.splits.categoryUnavailable");
  return (
    <ul className="divide-y divide-border" data-slot="split-rows">
      {splits.map((row) => (
        <li key={row.id} className="space-y-1 py-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="min-w-0 wrap-anywhere font-medium">
              {row.categoryId === null
                ? t("categories.flowType.uncategorised")
                : (names.get(row.categoryId) ?? missing)}
            </span>
            <SplitAmount amountMinor={row.amountMinor} currency={row.currency} format={format} />
          </div>
          {row.flowType === null ? (
            <span className="text-xs text-muted-foreground">
              {t("ledger.transactions.splits.flowUnavailable")}
            </span>
          ) : (
            <FlowTypeChip flowType={row.flowType} />
          )}
          {row.note ? (
            <p className="whitespace-pre-wrap wrap-anywhere text-muted-foreground">{row.note}</p>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

function SplitForm({
  transaction,
  format,
  total,
}: { readonly format: MoneyFormat; readonly total: number } & Detail) {
  const t = useTranslations("ledger.transactions.splits");
  const trpc = useTRPC();
  const detail = useTranslations("ledger.transactions.detail");
  const { currency, id, splits } = transaction;
  const { exponent } = format.currencyOf(currency);
  const decimal =
    new Intl.NumberFormat(format.locale, { numberingSystem: "latn" })
      .formatToParts(1.1)
      .find((part) => part.type === "decimal")?.value ?? ".";
  const amountText = (amount: number) => minorToDecimal(amount, exponent).replace(".", decimal);
  const [draft, setDraft] = useState<Line[] | null>(null);
  const save = useMutation(
    trpc.transactions.split.mutationOptions({
      scope: { id: `transaction:${id}` },
      onSuccess: () => setDraft(null),
    }),
  );
  const begin = () => {
    save.reset();
    setDraft(
      splits.length
        ? splits.map((row) =>
            draftLine(amountText(row.amountMinor), row.categoryId, row.note ?? ""),
          )
        : allocate(total, [1, 1]).map((amount) =>
            draftLine(amountText(amount), transaction.category?.id),
          ),
    );
  };
  if (!draft)
    return (
      <>
        {splits.length > 0 ? <SplitRows transaction={transaction} format={format} /> : null}
        <Button type="button" variant="outline" size="sm" onClick={begin}>
          {splits.length ? t("edit") : t("start")}
        </Button>
      </>
    );
  const update = (key: string, patch: Partial<Omit<Line, "id">>) =>
    setDraft((lines) => lines && updateSplitLine(lines, key, patch));
  const parsed = draft.flatMap((line) => {
    const amountMinor = minorFromInput(line.amount, format.locale, exponent);
    return amountMinor === null || amountMinor === 0
      ? []
      : [{ amountMinor, categoryId: line.categoryId, note: line.note || null }];
  });
  const difference =
    BigInt(total) - parsed.reduce((sum, line) => sum + BigInt(line.amountMinor), 0n);
  const valid = parsed.length >= 2 && parsed.length === draft.length;
  const balanced = valid && difference === 0n;
  const submit = () => {
    if (balanced && !save.isPending) save.mutate({ id, splits: parsed });
  };
  return (
    <fieldset className="min-w-0 space-y-3" disabled={save.isPending} data-slot="split-editor">
      <legend className="sr-only">{t("title")}</legend>
      <div className="flex items-center justify-between gap-2">
        <span>{t("total")}</span>
        <SplitAmount amountMinor={total} currency={currency} format={format} />
      </div>
      {draft.map((line, index) => {
        const number = index + 1;
        return (
          <fieldset key={line.id} className="min-w-0 space-y-2 rounded-md border border-border p-3">
            <legend className="px-1 text-xs font-medium">{t("line", { index: number })}</legend>
            <div className="grid grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)_auto] items-end gap-2">
              <DraftCategory
                id={line.categoryId}
                select={(categoryId) => update(line.id, { categoryId })}
              />
              <Field id={line.id} label={t("amount", { currency })}>
                <Input
                  id={line.id}
                  className="text-right font-mono tabular-nums"
                  inputMode="decimal"
                  value={line.amount}
                  onChange={(event) => update(line.id, { amount: event.currentTarget.value })}
                />
              </Field>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={t("remove", { index: number })}
                onClick={() => setDraft(draft.filter((row) => row.id !== line.id))}
              >
                <XIcon aria-hidden="true" />
              </Button>
            </div>
            <div className="flex items-center gap-2">
              <Input
                aria-label={t("note")}
                placeholder={t("note")}
                value={line.note}
                onChange={(event) => update(line.id, { note: event.currentTarget.value })}
              />
              {line.categoryId !== null ? (
                <Button
                  type="button"
                  variant="link"
                  size="sm"
                  className="px-0 text-xs"
                  onClick={() => update(line.id, { categoryId: null })}
                >
                  {detail("clear")}
                </Button>
              ) : null}
            </div>
          </fieldset>
        );
      })}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => setDraft([...draft, draftLine()])}
        >
          {t("new")}
        </Button>
        <span role="status">
          {balanced ? (
            <StatusChip word={t("balanced")} variant="positive" />
          ) : valid && Number.isSafeInteger(Number(difference)) ? (
            <span className="text-sm">
              <SplitAmount
                amountMinor={Number(difference)}
                currency={currency}
                format={format}
                difference
              />
            </span>
          ) : (
            t("invalid")
          )}
        </span>
      </div>
      {save.isError ? (
        <p role="alert" className="text-danger-ink">
          {t("failed")}
        </p>
      ) : null}
      <div className="flex flex-wrap justify-end gap-2">
        {splits.length > 0 ? (
          <Button
            type="button"
            className="mr-auto"
            variant="link"
            onClick={() => save.mutate({ id, splits: [] })}
          >
            {t("clear")}
          </Button>
        ) : null}
        <Button type="button" variant="ghost" onClick={() => setDraft(null)}>
          {t("cancel")}
        </Button>
        <Button type="button" disabled={!balanced || save.isPending} onClick={submit}>
          {t("save")}
        </Button>
      </div>
    </fieldset>
  );
}

export function SplitEditor({ transaction }: Detail) {
  const t = useTranslations("ledger.transactions.splits");
  const { format } = useMoneyFormat();
  if (!format) return null;
  return (
    <div className="space-y-3" data-slot="split-section">
      {transaction.splitsStale ? (
        <div role="status" className="space-y-1 rounded-md border border-border p-3">
          <StatusChip word={t("stale")} variant="warning" />
          <p>{t("review")}</p>
        </div>
      ) : null}
      {transaction.amountMinor.state === "ready" ? (
        <SplitForm
          key={transaction.id}
          transaction={transaction}
          total={transaction.amountMinor.data.amountMinor}
          format={format}
        />
      ) : (
        <>
          {transaction.splits.length > 0 ? (
            <SplitRows transaction={transaction} format={format} />
          ) : null}
          <p className="text-xs text-muted-foreground">{t("unknown")}</p>
        </>
      )}
    </div>
  );
}
