"use client";

import { Button } from "@sumdoor/ui/components/button";
import { Input } from "@sumdoor/ui/components/input";
import { useMutation } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useId, useState } from "react";

import { useTRPC } from "../../trpc/client";
import { minorFromInput } from "./amount-input";
import type { Account, Valuation } from "./door-types";
import { Field, FormMessage, SelectField } from "./field";
import { calendarDate, HistoryStart, isAfter, movesHistoryStart } from "./history-start";
import type { MoneyFormat } from "./use-money-format";

const EXAMPLE_AMOUNT = 1234.5;

export function ValuationForm({
  account,
  asOf,
  format,
}: {
  readonly account: Account;
  readonly asOf: string;
  readonly format: MoneyFormat;
}) {
  const t = useTranslations("ledger.valuation");
  const formId = useId();
  const trpc = useTRPC();
  const setValuation = useMutation(trpc.accounts.setValuation.mutationOptions());

  const [chosenDate, setChosenDate] = useState<string | null>(null);
  const [amount, setAmount] = useState("");
  const [kind, setKind] = useState<Valuation["kind"]>("current_anchor");
  const [note, setNote] = useState("");
  const [isInvalid, setIsInvalid] = useState(false);

  const { currency, manual, historyCompleteFrom } = account;
  const { exponent } = format.currencyOf(currency);
  const date = chosenDate ?? asOf;
  const earliest = manual ? null : historyCompleteFrom;
  const dateProblem = isAfter(date, asOf)
    ? t("dateTooLate", { date: calendarDate(asOf, format.locale) })
    : earliest !== null && date !== "" && date < earliest
      ? t("dateTooEarly", { date: calendarDate(earliest, format.locale) })
      : null;
  const amountMinor = minorFromInput(amount, format.locale, exponent);
  const isAmountRefused = isInvalid && amountMinor === null;
  const startsHistory = manual && movesHistoryStart(date, historyCompleteFrom);
  const hasDateHint = dateProblem !== null || startsHistory;
  const hasAmountHint = isAmountRefused || account.classification === "liability";

  const save = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setValuation.reset();
    if (amountMinor === null) {
      setIsInvalid(true);
      return;
    }
    if (dateProblem !== null) return;
    setIsInvalid(false);
    const trimmedNote = note.trim();
    const saved = await setValuation
      .mutateAsync({
        id: account.id,
        date,
        value: { amountMinor, currency },
        kind,
        note: trimmedNote === "" ? null : trimmedNote,
      })
      .then(
        () => true,
        () => false,
      );
    if (!saved) return;
    setAmount("");
    setNote("");
  };

  return (
    <form onSubmit={save} noValidate className="space-y-4" data-slot="valuation-form">
      <Field
        id={`${formId}-date`}
        label={t("dateLabel")}
        hint={
          dateProblem !== null ? (
            <p id={`${formId}-date-hint`} role="alert" className="text-xs text-danger-ink">
              {dateProblem}
            </p>
          ) : startsHistory ? (
            <HistoryStart id={`${formId}-date-hint`} date={date} locale={format.locale} />
          ) : undefined
        }
      >
        <Input
          id={`${formId}-date`}
          type="date"
          value={date}
          max={asOf}
          min={earliest ?? undefined}
          required
          aria-invalid={dateProblem !== null}
          aria-describedby={hasDateHint ? `${formId}-date-hint` : undefined}
          onChange={(event) => setChosenDate(event.target.value)}
        />
      </Field>
      <Field
        id={`${formId}-amount`}
        label={t("amountLabel", { currency })}
        hint={
          isAmountRefused ? (
            <p id={`${formId}-amount-hint`} role="alert" className="text-xs text-danger-ink">
              {t("amountInvalid", {
                currency,
                example: new Intl.NumberFormat(format.locale, {
                  minimumFractionDigits: exponent,
                  maximumFractionDigits: exponent,
                }).format(EXAMPLE_AMOUNT),
              })}
            </p>
          ) : account.classification === "liability" ? (
            t("amountHint")
          ) : undefined
        }
      >
        <Input
          id={`${formId}-amount`}
          value={amount}
          required
          autoComplete="off"
          className="font-mono tabular-nums"
          aria-invalid={isAmountRefused}
          aria-describedby={hasAmountHint ? `${formId}-amount-hint` : undefined}
          onChange={(event) => setAmount(event.target.value)}
        />
      </Field>
      <SelectField
        id={`${formId}-kind`}
        label={t("kindLabel")}
        value={kind}
        onChange={setKind}
        items={[
          { value: "current_anchor", label: t("kindName.currentAnchor") },
          { value: "opening_anchor", label: t("kindName.openingAnchor") },
          { value: "reconciliation", label: t("kindName.reconciliation") },
        ]}
      />
      <Field id={`${formId}-note`} label={t("noteLabel")}>
        <Input
          id={`${formId}-note`}
          value={note}
          maxLength={500}
          onChange={(event) => setNote(event.target.value)}
        />
      </Field>
      {setValuation.isSuccess ? (
        <FormMessage tone="saved">{t("saved")}</FormMessage>
      ) : setValuation.isError ? (
        <FormMessage tone="error">{t("saveError")}</FormMessage>
      ) : null}
      <Button type="submit" variant="outline" disabled={setValuation.isPending || date === ""}>
        {setValuation.isPending ? t("saving") : t("save")}
      </Button>
    </form>
  );
}
