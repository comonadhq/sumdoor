"use client";

import { Button } from "@sumdoor/ui/components/button";
import { XIcon } from "@sumdoor/ui/components/icons";
import { Input } from "@sumdoor/ui/components/input";
import { Label } from "@sumdoor/ui/components/label";
import { LogoImg } from "@sumdoor/ui/components/logo-img";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@sumdoor/ui/components/select";
import { SheetDescription, SheetHeader, SheetTitle } from "@sumdoor/ui/components/sheet";
import { Textarea } from "@sumdoor/ui/components/textarea";
import { skipToken, useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { usePathname } from "next/navigation";
import { type ReactNode, useId, useLayoutEffect, useState } from "react";

import { useTRPC } from "../../trpc/client";
import { calendarDate } from "../accounts/history-start";
import { LoadFailed } from "../accounts/load-failed";
import { refusalOf } from "../accounts/refusal";
import { type MoneyFormat, useMoneyFormat } from "../accounts/use-money-format";
import { FlowTypeWord } from "../categories/flow-type-chip";
import { FLOW_TYPE_MESSAGE_KEYS, FLOW_TYPES } from "../categories/messages";
import type { SheetProps } from "../sheets/registry";
import { SheetLoading } from "../sheets/sheet-loading";
import { isStorableTagName } from "./bulk-bar";
import { CategoryCell, LockedFields, SignedMoney, useTransactionUpdate } from "./cells";
import type { TransactionDetail } from "./door-types";
import { rowsAt, TRANSACTION_PLACES, type TransactionPlaceRow } from "./registry";
import { restoreSheetFocus, SheetShortcutsFooter } from "./shortcuts";

type Detail = { readonly transaction: TransactionDetail };
type Section = Extract<TransactionPlaceRow, { place: "sheet_section" }>;

export function SheetSection({
  transaction,
  after,
  children,
  places = TRANSACTION_PLACES,
}: Detail & {
  readonly after: Section["after"];
  readonly children: ReactNode;
  readonly places?: readonly TransactionPlaceRow[];
}) {
  return (
    <>
      {children}
      {rowsAt("sheet_section", places)
        .filter((row) => row.after === after)
        .map(({ component: Row, id }) => (
          <Row key={id} transaction={transaction} />
        ))}
    </>
  );
}

function Amounts({ transaction, format }: Detail & { readonly format: MoneyFormat }) {
  const t = useTranslations("ledger.transactions");
  const { amountMinor, originalAmountMinor, baseAmountMinor } = transaction;
  return (
    <div className="space-y-2 border-b border-border pb-5" data-slot="transaction-amounts">
      <div className="flex flex-wrap items-baseline gap-2">
        <SignedMoney figure={amountMinor} format={format} prominent />
        {amountMinor.state === "ready" ? (
          <span className="text-sm font-normal text-muted-foreground">
            {amountMinor.data.currency}
          </span>
        ) : null}
      </div>
      {originalAmountMinor.state === "ready" ? (
        <div
          className="flex flex-wrap items-center justify-between gap-2"
          data-slot="original-amount"
        >
          <span className="text-muted-foreground">{t("detail.original")}</span>
          <span className="inline-flex items-baseline gap-2">
            <SignedMoney figure={originalAmountMinor} format={format} />
            {originalAmountMinor.data.currency}
          </span>
        </div>
      ) : null}
      <div className="flex flex-wrap items-center justify-between gap-2" data-slot="base-amount">
        <span className="text-muted-foreground">{t("column.baseAmount")}</span>
        <SignedMoney figure={baseAmountMinor} format={format} />
      </div>
      {baseAmountMinor.state === "not_available" && baseAmountMinor.reason === "missing_rate" ? (
        <p className="text-xs text-muted-foreground">{t("absent.missingRate")}</p>
      ) : null}
    </div>
  );
}

const AUTO = "automatic";
function Override({
  transaction,
  onChange,
}: Detail & { readonly onChange: (value: TransactionDetail["flowTypeOverride"]) => void }) {
  const t = useTranslations();
  const id = useId();
  const items = [
    { value: AUTO, label: t("ledger.transactions.detail.derived") },
    ...FLOW_TYPES.map((value) => ({ value, label: t(FLOW_TYPE_MESSAGE_KEYS[value]) })),
  ];
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{t("ledger.transactions.detail.override")}</Label>
      <Select
        items={items}
        value={transaction.flowTypeOverride ?? AUTO}
        onValueChange={(value) => {
          if (value !== null) onChange(FLOW_TYPES.find((flow) => flow === value) ?? null);
        }}
      >
        <SelectTrigger id={id} className="w-full">
          <SelectValue>
            <FlowTypeWord flowType={transaction.flowTypeOverride ?? transaction.flowType} />
            {transaction.flowTypeOverride === null ? (
              <span className="text-xs text-muted-foreground">
                {t("ledger.transactions.detail.derived")}
              </span>
            ) : null}
          </SelectValue>
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={AUTO}>{t("ledger.transactions.detail.derived")}</SelectItem>
          {FLOW_TYPES.map((value) => (
            <SelectItem key={value} value={value}>
              <FlowTypeWord flowType={value} />
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {transaction.splitCount > 0 ? (
        <p className="text-xs text-muted-foreground">{t("ledger.transactions.splits.override")}</p>
      ) : null}
    </div>
  );
}

function Tags({
  transaction,
  update,
}: Detail & { readonly update: ReturnType<typeof useTransactionUpdate> }) {
  const t = useTranslations("ledger.transactions");
  const trpc = useTRPC();
  const choices = useQuery(trpc.tags.list.queryOptions());
  const [draft, setDraft] = useState("");
  const input = useId();
  const names = transaction.tags.map((tag) => tag.name);
  const assigned = new Set(names);
  const query = draft.trim().toLowerCase();
  const suggestions =
    query && choices.data?.state === "ready"
      ? choices.data.data.filter(
          ({ name }) => !assigned.has(name) && name.toLowerCase().includes(query),
        )
      : [];
  const save = (tags: string[]) =>
    update.mutate({ id: transaction.id, tags }, { onSuccess: () => setDraft("") });
  return (
    <div className="space-y-2">
      <Label htmlFor={input}>{t("bulk.tags")}</Label>
      {names.length ? (
        <div className="flex flex-wrap gap-1.5">
          {names.map((name) => (
            <Button
              key={name}
              type="button"
              size="chip"
              variant="outline"
              disabled={update.isPending}
              aria-label={t("detail.removeTag", { name })}
              className="max-w-full"
              onClick={() => save(names.filter((value) => value !== name))}
            >
              <span className="truncate">{name}</span>
              <XIcon aria-hidden="true" />
            </Button>
          ))}
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">{t("detail.noTags")}</p>
      )}
      <form
        className="flex gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (!update.isPending && isStorableTagName(draft)) save([...names, draft.trim()]);
        }}
      >
        <Input
          id={input}
          value={draft}
          placeholder={t("detail.newTag")}
          disabled={update.isPending}
          onChange={(event) => setDraft(event.currentTarget.value)}
        />
        <Button
          type="submit"
          variant="outline"
          disabled={update.isPending || !isStorableTagName(draft)}
        >
          {t("detail.add")}
        </Button>
      </form>
      {choices.isError ? (
        <LoadFailed
          message={t("detail.tagError")}
          queries={[choices]}
          onRetry={() => void choices.refetch()}
        />
      ) : null}
      {suggestions.length ? (
        <div className="flex max-h-28 flex-wrap gap-1 overflow-y-auto">
          {suggestions.map(({ id, name }) => (
            <Button
              key={id}
              type="button"
              size="chip"
              variant="outline"
              className="max-w-full"
              disabled={update.isPending}
              onClick={() => save([...names, name])}
            >
              <span className="truncate">{name}</span>
            </Button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function Details({ transaction, format }: Detail & { readonly format: MoneyFormat }) {
  const t = useTranslations("ledger.transactions.detail");
  const path = usePathname();
  const update = useTransactionUpdate(transaction.id);
  const [draft, setDraft] = useState<string | undefined>();
  const notesId = useId();
  useLayoutEffect(restoreSheetFocus, [transaction, update.isPending]);
  const { id, category, notes, accountName, effectiveDate } = transaction;
  const name = transaction.displayName ?? transaction.rawDescription;
  return (
    <div
      data-slot="transaction-sheet"
      data-transaction-id={id}
      className="flex min-h-full flex-col text-sm"
    >
      <SheetHeader className="flex-row items-center gap-3 pr-14">
        {name === null ? null : <LogoImg {...transaction.logo} name={name} size={40} />}
        <div className="min-w-0 space-y-1">
          <SheetTitle className="text-base wrap-anywhere">{name ?? t("title")}</SheetTitle>
          <SheetDescription className="wrap-anywhere">
            {accountName} · {calendarDate(effectiveDate, format.locale)}
          </SheetDescription>
        </div>
      </SheetHeader>
      <div className="flex flex-1 flex-col gap-5 px-6 pb-6">
        <SheetSection transaction={transaction} after="amount">
          <Amounts transaction={transaction} format={format} />
        </SheetSection>
        <SheetSection transaction={transaction} after="category">
          <div className="relative">
            <CategoryCell transaction={transaction} placement="sheet" />
            {category === null || transaction.splitCount > 0 ? null : (
              <Button
                type="button"
                variant="link"
                className="absolute -top-2 right-0 px-0 text-xs"
                size="sm"
                disabled={update.isPending}
                onClick={() => update.mutate({ id, categoryId: null })}
              >
                {t("clear")}
              </Button>
            )}
          </div>
        </SheetSection>
        <SheetSection transaction={transaction} after="flow_type">
          <Override
            transaction={transaction}
            onChange={(flowTypeOverride) => update.mutate({ id, flowTypeOverride })}
          />
        </SheetSection>
        <SheetSection transaction={transaction} after="tags">
          <Tags transaction={transaction} update={update} />
        </SheetSection>
        <SheetSection transaction={transaction} after="notes">
          <div className="space-y-2">
            <Label htmlFor={notesId}>{t("notes")}</Label>
            <Textarea
              id={notesId}
              placeholder={t("notesPlaceholder")}
              value={draft ?? notes ?? ""}
              disabled={update.isPending}
              onChange={(event) => setDraft(event.currentTarget.value)}
            />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <LockedFields transaction={transaction} expanded />
              <Button
                type="button"
                className="ml-auto"
                disabled={update.isPending || draft === undefined || draft === (notes ?? "")}
                onClick={() =>
                  update.mutate(
                    { id, notes: draft || null },
                    { onSuccess: () => setDraft(undefined) },
                  )
                }
              >
                {t("save")}
              </Button>
            </div>
          </div>
        </SheetSection>
        {update.isError ? (
          <p role="alert" className="text-destructive">
            {t("failed")}
          </p>
        ) : null}
        <span role="status" className="sr-only">
          {update.isPending ? t("saving") : update.isSuccess ? t("saved") : null}
        </span>
        <div className="mt-auto">
          <SheetShortcutsFooter inList={path.endsWith("/transactions")} />
        </div>
      </div>
    </div>
  );
}

export default function TransactionSheet({ id }: SheetProps) {
  const t = useTranslations("ledger.transactions.detail");
  const trpc = useTRPC();
  const detail = useQuery({
    ...trpc.transactions.get.queryOptions(id === null ? skipToken : { id }),
    retry: false,
  });
  const { format, queries } = useMoneyFormat();
  const code = refusalOf(detail.error)?.code;
  if (id === null || code === "FORBIDDEN" || code === "BAD_REQUEST") {
    return (
      <SheetHeader>
        <SheetTitle>{t("title")}</SheetTitle>
        <SheetDescription>{t("notFound")}</SheetDescription>
      </SheetHeader>
    );
  }
  const reads = [detail, ...queries];
  if (reads.some((query) => query.isLoadingError)) {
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
  }
  if (detail.data === undefined || format === null) return <SheetLoading />;
  return <Details key={detail.data.id} transaction={detail.data} format={format} />;
}
