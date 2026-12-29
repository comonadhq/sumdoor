"use client";

import { READ_REASON_MESSAGE_KEYS } from "@sumdoor/i18n";
import { Button, buttonVariants } from "@sumdoor/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@sumdoor/ui/components/dialog";
import { ArrowLeftRightIcon } from "@sumdoor/ui/components/icons";
import { Input } from "@sumdoor/ui/components/input";
import { Skeleton } from "@sumdoor/ui/components/skeleton";
import { StatusChip } from "@sumdoor/ui/components/status-chip";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useQueryStates } from "nuqs";
import { useId, useState } from "react";

import { TRANSACTION_SHEET, TRANSACTION_SHEET_PARAMS } from "../../lib/search-params/transactions";
import { useTRPC } from "../../trpc/client";
import { minorFromInput } from "../accounts/amount-input";
import { Field, SelectField } from "../accounts/field";
import { LoadFailed } from "../accounts/load-failed";
import { MoneyOrNa } from "../accounts/money-or-na";
import { type MoneyFormat, useMoneyFormat } from "../accounts/use-money-format";
import { DateText, SignedMoney } from "./cells";
import type { Transaction, TransactionDetail } from "./door-types";
import type { BulkActionPlaceProps } from "./registry";
import { KIND_MESSAGE_KEYS } from "./search-filter";

type Pair = NonNullable<TransactionDetail["transfer"]>;
type Leg = Pair["counterpart"];

export function TransferSignal({ transaction }: { transaction: Transaction }) {
  const t = useTranslations();
  if (!transaction.transferId) return null;
  return (
    <span className="inline-flex items-center gap-1 text-muted-foreground">
      <ArrowLeftRightIcon size="row" aria-hidden="true" />
      <StatusChip variant="neutral" tone="quiet" word={t(KIND_MESSAGE_KEYS[transaction.kind])} />
    </span>
  );
}

export function LegLink({
  leg,
  format,
  transfer = true,
}: {
  leg: Leg;
  format: MoneyFormat;
  transfer?: boolean;
}) {
  const [, open] = useQueryStates(TRANSACTION_SHEET_PARAMS);
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
      <div className="min-w-0">
        <Button
          type="button"
          variant="link"
          className="h-auto max-w-full whitespace-normal p-0 text-left wrap-anywhere"
          onClick={() => void open({ sheet: TRANSACTION_SHEET, id: leg.id }, { history: "push" })}
        >
          {leg.accountName}
        </Button>
        <div className="font-mono tabular-nums text-xs text-muted-foreground">
          <DateText date={leg.effectiveDate} locale={format.locale} />
        </div>
      </div>
      <SignedMoney figure={{ state: "ready", data: leg }} format={format} muted={transfer} />
    </div>
  );
}

export function PairDetail({ pair, format }: { pair: Pair; format: MoneyFormat }) {
  const t = useTranslations("ledger.transfer");
  const copy = useTranslations();
  return (
    <div className="space-y-3">
      <LegLink leg={pair.counterpart} format={format} />
      {pair.fees.length > 0 || pair.estimate.state !== "empty" ? (
        <div className="space-y-2 border-t border-border pt-3">
          <h3 className="text-xs font-medium text-muted-foreground">{t("fees")}</h3>
          {pair.fees.map((fee) => (
            <div key={fee.id}>
              <p className="wrap-anywhere">{fee.description}</p>
              <LegLink leg={fee} format={format} transfer={false} />
            </div>
          ))}
          {pair.estimate.state !== "empty" ? (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span>{t("cost")}</span>
              <MoneyOrNa
                format={format}
                tone="quiet"
                reason={
                  pair.estimate.state === "not_available"
                    ? copy(READ_REASON_MESSAGE_KEYS[pair.estimate.reason])
                    : ""
                }
                figure={
                  pair.estimate.state === "ready"
                    ? { state: "ready", data: pair.estimate.data.amount }
                    : pair.estimate
                }
              />
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

type Action =
  | { kind: "pair"; first: Transaction; second: Transaction }
  | { kind: "mirror"; source: Transaction }
  | { kind: "reject" | "unlink"; transferId: string };
type ActionProps = { action: Action; disabled?: boolean; onSuccess?: () => void };
function useActionCopy(kind: Action["kind"]) {
  const t = useTranslations("ledger.transfer");
  return {
    pair: { title: t("mark"), prompt: t("pair") },
    mirror: { title: t("mark"), prompt: t("mirror") },
    reject: { title: t("reject"), prompt: t("rejectPrompt") },
    unlink: { title: t("unlinkPair"), prompt: t("unlinkPrompt") },
  }[kind];
}

function Counterpart({
  source,
  format,
  done,
}: {
  source: Transaction;
  format: MoneyFormat;
  done: () => void;
}) {
  const t = useTranslations("ledger.transfer");
  const id = useId();
  const trpc = useTRPC();
  const accounts = useQuery(trpc.accounts.list.queryOptions());
  const mark = useMutation(trpc.transactions.markTransfer.mutationOptions({ onSuccess: done }));
  const [accountId, choose] = useState<string | null>(null);
  const [amount, setAmount] = useState("");
  const manual =
    accounts.data?.data.filter((a) => a.manual && a.enabled && a.id !== source.accountId) ?? [];
  const target = manual.find((a) => a.id === accountId);
  const minor = target
    ? minorFromInput(amount, format.locale, format.currencyOf(target.currency).exponent)
    : null;
  const current = source.amountMinor.state === "ready" ? source.amountMinor.data.amountMinor : null;
  const signed = current && minor && minor > 0 ? (current < 0 ? minor : -minor) : null;
  if (accounts.isError)
    return (
      <LoadFailed
        queries={[accounts]}
        message={t("failure")}
        onRetry={() => void accounts.refetch()}
      />
    );
  return (
    <>
      <SelectField
        id={id}
        label={t("counterpart")}
        items={manual.map((a) => ({ value: a.id, label: a.name }))}
        value={accountId}
        onChange={(value) => {
          choose(value);
          setAmount("");
        }}
        disabled={mark.isPending}
      />
      {target ? (
        <Field id={id + "-amount"} label={t("amount", { currency: target.currency })}>
          <Input
            id={id + "-amount"}
            className="font-mono tabular-nums"
            inputMode="decimal"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            disabled={mark.isPending}
          />
        </Field>
      ) : null}
      {mark.isError ? (
        <p role="alert" className="text-destructive">
          {t("failure")}
        </p>
      ) : null}
      <DialogFooter>
        <Button
          disabled={!signed || !target || mark.isPending}
          onClick={() => {
            if (signed && target)
              mark.mutate({ id: source.id, accountId: target.id, amountMinor: signed });
          }}
        >
          {mark.isPending ? t("busy") : t("mark")}
        </Button>
      </DialogFooter>
    </>
  );
}

function Confirmation({ action, done }: { action: Action; done: () => void }) {
  const trpc = useTRPC();
  const t = useTranslations("ledger.transfer");
  const { title } = useActionCopy(action.kind);
  const { format } = useMoneyFormat();
  const link = useMutation(trpc.transfers.linkPair.mutationOptions({ onSuccess: done }));
  const unlink = useMutation(trpc.transfers.unlink.mutationOptions({ onSuccess: done }));
  const reject = useMutation(trpc.transfers.reject.mutationOptions({ onSuccess: done }));
  if (!format) return <Skeleton className="h-16" />;
  if (action.kind === "mirror")
    return <Counterpart source={action.source} format={format} done={done} />;
  const busy = link.isPending || unlink.isPending || reject.isPending;
  function confirm() {
    if (action.kind === "pair") {
      const [out, incoming] = orderedLegs(action.first, action.second);
      link.mutate({ outflowId: out.id, inflowId: incoming.id });
    } else if (action.kind === "unlink") unlink.mutate({ id: action.transferId });
    else if (action.kind === "reject") reject.mutate({ transferId: action.transferId });
  }
  return (
    <>
      {action.kind === "pair"
        ? orderedLegs(action.first, action.second).map((row) => (
            <div key={row.id} className="flex items-center justify-between gap-2">
              <span className="wrap-anywhere">{row.accountName}</span>
              <SignedMoney figure={row.amountMinor} format={format} muted />
            </div>
          ))
        : null}
      {link.isError || unlink.isError || reject.isError ? (
        <p role="alert" className="text-destructive">
          {t("failure")}
        </p>
      ) : null}
      <DialogFooter>
        <Button type="button" disabled={busy} onClick={confirm}>
          {busy ? t("busy") : title}
        </Button>
      </DialogFooter>
    </>
  );
}

function TransferAction({ action, disabled, onSuccess }: ActionProps) {
  const { title, prompt } = useActionCopy(action.kind);
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger
        className={buttonVariants({ variant: "outline", size: "sm" })}
        disabled={disabled}
      >
        {title}
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{prompt}</DialogDescription>
        </DialogHeader>
        {open ? (
          <Confirmation
            action={action}
            done={() => {
              setOpen(false);
              onSuccess?.();
            }}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

export function orderedLegs(a: Transaction, b: Transaction): [Transaction, Transaction] {
  return a.amountMinor.state === "ready" && a.amountMinor.data.amountMinor < 0 ? [a, b] : [b, a];
}

export function TransferBulk({ rows, ids, disabled, onClearSelection }: BulkActionPlaceProps) {
  const [first, second] = rows;
  if (!first || rows.length !== ids.length || rows.length > 2) return null;
  const shared = { disabled, onSuccess: onClearSelection };
  if (first.transferId && (!second || first.transferId === second.transferId)) {
    const transferId = first.transferId;
    return (
      <>
        <TransferAction
          key={"unlink" + transferId}
          action={{ kind: "unlink", transferId }}
          {...shared}
        />
        <TransferAction
          key={"reject" + transferId}
          action={{ kind: "reject", transferId }}
          {...shared}
        />
      </>
    );
  }
  if (
    rows.some(
      (row) =>
        row.transferId ||
        row.synthetic ||
        row.amountMinor.state !== "ready" ||
        (row.status !== "pending" && row.status !== "posted"),
    )
  )
    return null;
  if (!second)
    return <TransferAction key={first.id} action={{ kind: "mirror", source: first }} {...shared} />;
  const [out, incoming] = orderedLegs(first, second);
  if (
    out.accountId === incoming.accountId ||
    out.amountMinor.state !== "ready" ||
    out.amountMinor.data.amountMinor >= 0 ||
    incoming.amountMinor.state !== "ready" ||
    incoming.amountMinor.data.amountMinor <= 0
  )
    return null;
  return (
    <TransferAction key={ids.join(",")} action={{ kind: "pair", first, second }} {...shared} />
  );
}

export function TransferSection({ transaction }: { transaction: TransactionDetail }) {
  const { format } = useMoneyFormat();
  const copy = useTranslations();
  return (
    <section className="space-y-3" data-slot="transfer-section">
      <div className="flex flex-wrap items-center justify-between gap-2">
        {transaction.transferId ? (
          <TransferSignal transaction={transaction} />
        ) : (
          <StatusChip word={copy(KIND_MESSAGE_KEYS[transaction.kind])} variant="neutral" />
        )}
        <TransferBulk
          rows={[transaction]}
          ids={[transaction.id]}
          disabled={false}
          overCeiling={false}
          onClearSelection={() => {}}
        />
      </div>
      {transaction.transfer && format ? (
        <PairDetail pair={transaction.transfer} format={format} />
      ) : null}
    </section>
  );
}
