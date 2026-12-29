"use client";

import { Button } from "@sumdoor/ui/components/button";
import { Input } from "@sumdoor/ui/components/input";
import { SheetDescription, SheetHeader, SheetTitle } from "@sumdoor/ui/components/sheet";
import { Textarea } from "@sumdoor/ui/components/textarea";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useId, useState } from "react";

import { useSheet } from "../../hooks/use-sheet";
import type { InboxDocument } from "../../lib/search-params/inbox";
import { useTRPC } from "../../trpc/client";
import { minorFromInput } from "../accounts/amount-input";
import { Field, SelectField } from "../accounts/field";
import { LoadFailed } from "../accounts/load-failed";
import { useMoneyFormat } from "../accounts/use-money-format";
import { SheetLoading } from "../sheets/sheet-loading";
import { DraftCategory } from "./draft-category";
export default function CreateTransactionSheet() {
  return <TransactionForm />;
}

export function TransactionForm({ document }: { readonly document?: InboxDocument }) {
  const inbox = useTranslations();
  const t = useTranslations("ledger.transactions.create");
  const id = useId();
  const trpc = useTRPC();
  const { close, openCreateAccount } = useSheet();
  const accounts = useQuery(trpc.accounts.list.queryOptions());
  const { format, queries } = useMoneyFormat();
  const onSuccess = async () => {
    await close();
  };
  const manualCreate = useMutation(trpc.transactions.create.mutationOptions({ onSuccess }));
  const linkedCreate = useMutation(trpc.inbox.createTransaction.mutationOptions({ onSuccess }));
  const create = document ? linkedCreate : manualCreate;
  const [accountId, chooseAccount] = useState<string | null>(null);
  const [description, setDescription] = useState(document?.merchantGuess ?? "");
  const [amount, setAmount] = useState("");
  const [bookedDate, setBookedDate] = useState(document?.date ?? "");
  const [categoryId, select] = useState<string | null>(null);
  const [notes, setNotes] = useState("");
  const reads = [accounts, ...queries];
  if (reads.some((query) => query.isLoadingError))
    return (
      <SheetHeader>
        <SheetTitle>{t("title")}</SheetTitle>
        <LoadFailed
          message={t("loadError")}
          queries={reads}
          onRetry={() => void Promise.all(reads.map((query) => query.refetch()))}
        />
      </SheetHeader>
    );
  if (!accounts.data || !format) return <SheetLoading />;
  const manual = accounts.data.data.filter(
    (account) => account.manual && (!document?.currency || document.currency === account.currency),
  );
  const account =
    manual.find((row) => row.id === accountId) ?? (manual.length === 1 ? manual[0] : undefined);
  const amountMinor = account
    ? minorFromInput(amount, format.locale, format.currencyOf(account.currency).exponent)
    : null;
  const canSave =
    account && amountMinor !== null && bookedDate && description.trim() && !create.isPending;
  return (
    <div data-slot="create-transaction-sheet" className="text-sm">
      <SheetHeader>
        <SheetTitle>{t("title")}</SheetTitle>
        <SheetDescription>
          {manual.length ? (document ? inbox("inbox.createHint") : t("intro")) : t("none")}
        </SheetDescription>
      </SheetHeader>
      {manual.length === 0 ? (
        <Button type="button" className="mx-6" onClick={() => void openCreateAccount()}>
          {t("add")}
        </Button>
      ) : (
        <form
          className="space-y-5 px-6 pb-6"
          onSubmit={(event) => {
            event.preventDefault();
            if (canSave && account && amountMinor !== null) {
              const values = {
                accountId: account.id,
                currency: account.currency,
                amountMinor,
                description,
                bookedDate,
                categoryId: categoryId ?? undefined,
                notes: notes || undefined,
              };
              if (document) linkedCreate.mutate({ id: document.id, ...values });
              else manualCreate.mutate(values);
            }
          }}
        >
          <SelectField
            id={id}
            label={t("account")}
            placeholder={t("pick")}
            items={manual.map((row) => ({ value: row.id, label: `${row.name} · ${row.currency}` }))}
            value={account?.id ?? null}
            onChange={chooseAccount}
          />
          <Field id={id + "-description"} label={t("description")}>
            <Input
              id={id + "-description"}
              required
              value={description}
              onChange={(event) => setDescription(event.currentTarget.value)}
            />
          </Field>
          <Field
            id={id + "-amount"}
            label={account ? t("amount", { currency: account.currency }) : t("amountPlain")}
            hint={t("hint")}
          >
            <Input
              id={id + "-amount"}
              required
              inputMode="decimal"
              className="font-mono tabular-nums"
              value={amount}
              onChange={(event) => setAmount(event.currentTarget.value)}
              aria-describedby={id + "-amount-hint"}
              aria-invalid={!!account && !!amount && amountMinor === null}
            />
          </Field>
          <Field id={id + "-date"} label={t("date")}>
            <Input
              id={id + "-date"}
              required
              type="date"
              min="1900-01-01"
              max="9999-12-31"
              value={bookedDate}
              onChange={(event) => setBookedDate(event.currentTarget.value)}
            />
          </Field>
          <div className="relative">
            <DraftCategory id={categoryId} select={select} />
            {categoryId ? (
              <Button
                type="button"
                variant="link"
                size="sm"
                className="absolute -top-2 right-0 px-0 text-xs"
                onClick={() => select(null)}
              >
                {t("clearCategory")}
              </Button>
            ) : null}
          </div>
          <Field id={id + "-notes"} label={t("notes")}>
            <Textarea
              id={id + "-notes"}
              value={notes}
              onChange={(event) => setNotes(event.currentTarget.value)}
            />
          </Field>
          {create.isError ? (
            <p role="alert" className="text-danger-ink">
              {t("failed")}
            </p>
          ) : null}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => void close()}>
              {t("cancel")}
            </Button>
            <Button type="submit" disabled={!canSave}>
              {document ? inbox("inbox.create") : t("submit")}
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}
