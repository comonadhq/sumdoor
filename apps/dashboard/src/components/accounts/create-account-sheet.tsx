"use client";

import { Button } from "@sumdoor/ui/components/button";
import { Input } from "@sumdoor/ui/components/input";
import { SheetDescription, SheetHeader, SheetTitle } from "@sumdoor/ui/components/sheet";
import { Switch } from "@sumdoor/ui/components/switch";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useLocale, useTranslations } from "next-intl";
import { useEffect, useEffectEvent, useId, useMemo, useState, useTransition } from "react";

import { useSheet } from "../../hooks/use-sheet";
import { formatCurrencyOptions } from "../../lib/onboarding/country-suggestions";
import { useTRPC } from "../../trpc/client";
import { SheetLoading } from "../sheets/sheet-loading";
import type { AccountKind } from "./door-types";
import { Field, FormMessage, SelectField } from "./field";
import { calendarDate, HistoryStart, isAfter, LAST_DATE, movesHistoryStart } from "./history-start";
import { LoadFailed } from "./load-failed";
import { refusalOf } from "./refusal";
import { useMoneyFormat } from "./use-money-format";
import { useWalletChoice, WalletField } from "./wallet-choice";

type Failure = { readonly step: "wallet" | "account"; readonly reason?: string };

export function CreateAccountSheet() {
  const t = useTranslations("ledger");
  const formId = useId();
  const copyLocale = useLocale();
  const trpc = useTRPC();
  const { closeWithCreated } = useSheet();
  const kinds = useQuery(trpc.accounts.kinds.queryOptions());
  const wallets = useQuery(trpc.wallets.list.queryOptions());
  const { format, queries: formatQueries } = useMoneyFormat();
  const [, options] = formatQueries;
  const createAccount = useMutation(trpc.accounts.createManual.mutationOptions());
  const wallet = useWalletChoice(null);

  const [name, setName] = useState("");
  const [kind, setKind] = useState<AccountKind["kind"] | null>(null);
  const [currency, setCurrency] = useState<string | null>(null);
  const [wantsManual, setWantsManual] = useState(false);
  const [openedAt, setOpenedAt] = useState("");
  const [failure, setFailure] = useState<Failure | null>(null);
  const [isPending, startSaving] = useTransition();
  const createdId = createAccount.data?.id;
  const isSaving = isPending || createdId !== undefined;
  const finishCreate = useEffectEvent(closeWithCreated);

  // Next can still be refreshing when the mutation returns. If we traverse history then,
  // Next can start a second request that cancels the next Back navigation.
  useEffect(() => {
    if (!isPending && createdId !== undefined) void finishCreate(createdId);
  }, [isPending, createdId]);

  const currencyItems = useMemo(
    () =>
      formatCurrencyOptions(options.data?.currencies ?? [], copyLocale).map(
        ({ code, displayName }) => ({ value: code, label: `${displayName} (${code})` }),
      ),
    [copyLocale, options.data],
  );

  const isCash = kind === "cash";
  const manual = isCash || wantsManual;
  const isTooLate = isAfter(openedAt, LAST_DATE);
  const startsHistory = manual && !isTooLate && movesHistoryStart(openedAt, null);
  const queries = [kinds, wallets, ...formatQueries];

  const failureText = ({ step, reason }: Failure): string => {
    const field = reason?.split(":", 1)[0];
    if (step === "wallet") {
      return field === "name" ? t("create.walletNameRefused") : t("create.createError");
    }
    switch (field) {
      case "name":
        return t("create.nameRefused");
      case "currency":
        return t("create.currencyRefused");
      case "walletId":
        return t("create.walletRefused");
      default:
        return t("create.createError");
    }
  };

  const submit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (kind === null || currency === null) return;
    setFailure(null);
    startSaving(async () => {
      let step: Failure["step"] = "wallet";
      try {
        const walletId = await wallet.resolve();
        step = "account";
        await createAccount.mutateAsync({
          name: name.trim(),
          kind,
          currency,
          manual,
          walletId,
          ...(manual && openedAt !== "" ? { openedAt } : {}),
        });
      } catch (error) {
        setFailure({ step, reason: refusalOf(error)?.reason });
      }
    });
  };

  if (queries.some(({ isPending }) => isPending)) return <SheetLoading />;
  return (
    <div data-slot="account-create-sheet">
      <SheetHeader>
        <SheetTitle>{t("create.title")}</SheetTitle>
        <SheetDescription>{t("create.body")}</SheetDescription>
      </SheetHeader>
      {format === null || queries.some(({ isLoadingError }) => isLoadingError) ? (
        <div className="px-6">
          <LoadFailed
            message={t("create.loadError")}
            queries={queries}
            onRetry={() => void Promise.all(queries.map(({ refetch }) => refetch()))}
          />
        </div>
      ) : (
        <form onSubmit={submit} className="space-y-4 px-6 pb-6">
          <Field id={`${formId}-name`} label={t("field.name")}>
            <Input
              id={`${formId}-name`}
              value={name}
              required
              onChange={(event) => setName(event.target.value)}
            />
          </Field>
          <SelectField
            id={`${formId}-kind`}
            label={t("field.kind")}
            placeholder={t("create.kindPlaceholder")}
            value={kind}
            onChange={setKind}
            items={(kinds.data?.data ?? []).map(({ kind: value, name: label }) => ({
              value,
              label,
            }))}
          />
          <SelectField
            id={`${formId}-currency`}
            label={t("field.currency")}
            hint={t("create.currencyHint")}
            placeholder={t("create.currencyPlaceholder")}
            value={currency}
            onChange={setCurrency}
            items={currencyItems}
          />
          <WalletField
            id={`${formId}-wallet`}
            wallets={wallets.data?.state === "ready" ? wallets.data.data : []}
            state={wallet}
          />
          <div className="flex items-start justify-between gap-4">
            <Field
              id={`${formId}-manual`}
              label={t("field.manual")}
              hint={isCash ? t("create.manualCashHint") : t("create.manualHint")}
            >
              {null}
            </Field>
            <Switch
              id={`${formId}-manual`}
              checked={manual}
              disabled={isCash}
              aria-describedby={`${formId}-manual-hint`}
              onCheckedChange={setWantsManual}
            />
          </div>
          {manual ? (
            <Field
              id={`${formId}-opened`}
              label={t("field.openedAt")}
              hint={
                isTooLate ? (
                  <p id={`${formId}-opened-hint`} role="alert" className="text-xs text-danger-ink">
                    {t("valuation.dateTooLate", { date: calendarDate(LAST_DATE, format.locale) })}
                  </p>
                ) : startsHistory ? (
                  <HistoryStart
                    id={`${formId}-opened-hint`}
                    date={openedAt}
                    locale={format.locale}
                  />
                ) : undefined
              }
            >
              <Input
                id={`${formId}-opened`}
                type="date"
                value={openedAt}
                max={LAST_DATE}
                aria-invalid={isTooLate}
                aria-describedby={isTooLate || startsHistory ? `${formId}-opened-hint` : undefined}
                onChange={(event) => setOpenedAt(event.target.value)}
              />
            </Field>
          ) : null}
          {failure === null ? null : <FormMessage tone="error">{failureText(failure)}</FormMessage>}
          <Button
            type="submit"
            className="w-full"
            disabled={
              isSaving ||
              name.trim() === "" ||
              kind === null ||
              currency === null ||
              !wallet.isNamed
            }
          >
            {isSaving ? t("create.submitting") : t("create.submit")}
          </Button>
        </form>
      )}
    </div>
  );
}
