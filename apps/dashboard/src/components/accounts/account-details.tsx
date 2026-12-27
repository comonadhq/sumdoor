"use client";

import { Button } from "@sumdoor/ui/components/button";
import { Input } from "@sumdoor/ui/components/input";
import { Switch } from "@sumdoor/ui/components/switch";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { type ReactNode, useId, useState } from "react";

import { useTRPC } from "../../trpc/client";
import type { Account, AccountKind, Wallet } from "./door-types";
import { Field, FormMessage, SelectField } from "./field";
import { hasCurrency } from "./has-currency";
import { calendarDate } from "./history-start";
import { MoneyOrNa } from "./money-or-na";
import { refusalOf } from "./refusal";
import type { MoneyFormat } from "./use-money-format";
import { useWalletChoice, WalletField } from "./wallet-choice";

type Saved = { readonly kind: "saved" } | { readonly kind: "refused"; readonly reason?: string };

function Fact({ term, children }: { readonly term: string; readonly children: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4 py-1.5 text-sm">
      <dt className="text-muted-foreground">{term}</dt>
      <dd>{children}</dd>
    </div>
  );
}

export function AccountDetails({
  account,
  wallets,
  kinds,
  format,
}: {
  readonly account: Account;
  readonly wallets: readonly Wallet[];
  readonly kinds: readonly AccountKind[];
  readonly format: MoneyFormat;
}) {
  const t = useTranslations();
  const formId = useId();
  const trpc = useTRPC();
  const updateAccount = useMutation(trpc.accounts.update.mutationOptions());
  const toggleAccount = useMutation(trpc.accounts.update.mutationOptions());
  const valuations = useQuery(trpc.accounts.valuations.queryOptions({ id: account.id }));
  const wallet = useWalletChoice(account.walletId);

  const [name, setName] = useState(account.name);
  const [kind, setKind] = useState(account.kind);
  const [chosenClassification, setChosenClassification] = useState(account.classification);
  const [outcome, setOutcome] = useState<Saved | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  const isFed = account.connectionId !== null;
  const hasValuations = (valuations.data?.data.valuations.length ?? 0) > 0;
  const isClassificationFixed = isFed || hasValuations;
  const classification = isClassificationFixed ? account.classification : chosenClassification;
  const changes = {
    ...(name.trim() === account.name ? {} : { name: name.trim() }),
    ...(kind === account.kind ? {} : { kind }),
    ...(classification === account.classification ? {} : { classification }),
  };
  const isChanged = wallet.isChanged || Object.keys(changes).length > 0;

  const refusalText = (reason: string | undefined): string => {
    switch (reason) {
      case "account_has_rows":
        return t("ledger.sheet.classificationFixed");
      case "account_not_manual":
        return t("ledger.sheet.mustKeepByHand");
      case "connection_fed":
        return t("ledger.sheet.connectionFedError");
      default:
        return t("ledger.sheet.saveError");
    }
  };

  const save = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setOutcome(null);
    setIsSaving(true);
    try {
      await wallet.saveWithWallet((walletId) =>
        updateAccount.mutateAsync({
          id: account.id,
          ...changes,
          ...(wallet.isChanged ? { walletId } : {}),
        }),
      );
      setOutcome({ kind: "saved" });
    } catch (error) {
      setOutcome({ kind: "refused", reason: refusalOf(error)?.reason });
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      <dl className="divide-y divide-border rounded-md border border-border px-4 py-1">
        <Fact term={t("ledger.accounts.column.balance")}>
          <MoneyOrNa
            figure={account.current}
            reason={t("status.reason.noBalance")}
            format={format}
          />
        </Fact>
        <Fact term={t("ledger.field.currency")}>
          {hasCurrency(account) ? account.currency : t("ledger.sheet.notKnown")}
        </Fact>
        <Fact term={t("ledger.field.manual")}>
          {account.manual ? t("ledger.sheet.manualYes") : t("ledger.sheet.manualNo")}
        </Fact>
        {account.openedAt === null ? null : (
          <Fact term={t("ledger.field.openedAt")}>
            {calendarDate(account.openedAt, format.locale)}
          </Fact>
        )}
        <Fact term={t("ledger.field.historyFrom")}>
          {account.historyCompleteFrom === null
            ? t("ledger.sheet.notKnown")
            : calendarDate(account.historyCompleteFrom, format.locale)}
        </Fact>
      </dl>

      <div className="flex items-start justify-between gap-4">
        <Field
          id={`${formId}-enabled`}
          label={t("ledger.field.enabled")}
          hint={t("ledger.sheet.enabledHint")}
        >
          {null}
        </Field>
        <Switch
          id={`${formId}-enabled`}
          checked={account.enabled}
          disabled={toggleAccount.isPending}
          aria-describedby={`${formId}-enabled-hint`}
          onCheckedChange={(enabled) => toggleAccount.mutate({ id: account.id, enabled })}
        />
      </div>
      {toggleAccount.isError ? (
        <FormMessage tone="error">{t("ledger.sheet.saveError")}</FormMessage>
      ) : null}

      <form onSubmit={save} className="space-y-4">
        <Field id={`${formId}-name`} label={t("ledger.field.name")}>
          <Input
            id={`${formId}-name`}
            value={name}
            required
            disabled={isFed}
            onChange={(event) => setName(event.target.value)}
          />
        </Field>
        <WalletField id={`${formId}-wallet`} wallets={wallets} state={wallet} />
        <SelectField
          id={`${formId}-kind`}
          label={t("ledger.field.kind")}
          value={kind}
          disabled={isFed}
          onChange={setKind}
          items={kinds.map(({ kind: value, name: label }) => ({ value, label }))}
        />
        <SelectField
          id={`${formId}-classification`}
          label={t("ledger.field.classification")}
          hint={
            isFed
              ? t("ledger.sheet.connectionFed")
              : hasValuations
                ? t("ledger.sheet.classificationFixed")
                : t("ledger.sheet.classificationOpen")
          }
          value={classification}
          disabled={isClassificationFixed}
          onChange={setChosenClassification}
          items={[
            { value: "asset", label: t("ledger.classification.asset") },
            { value: "liability", label: t("ledger.classification.liability") },
          ]}
        />
        {outcome === null ? null : outcome.kind === "saved" ? (
          <FormMessage tone="saved">{t("ledger.sheet.saved")}</FormMessage>
        ) : (
          <FormMessage tone="error">{refusalText(outcome.reason)}</FormMessage>
        )}
        <Button
          type="submit"
          disabled={isSaving || !isChanged || name.trim() === "" || !wallet.isNamed}
        >
          {isSaving ? t("ledger.sheet.saving") : t("ledger.sheet.save")}
        </Button>
      </form>
    </div>
  );
}
