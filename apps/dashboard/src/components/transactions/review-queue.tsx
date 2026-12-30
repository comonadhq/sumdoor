"use client";

import { Button } from "@sumdoor/ui/components/button";
import { Kbd } from "@sumdoor/ui/components/kbd";
import { Skeleton } from "@sumdoor/ui/components/skeleton";
import { StatusChip } from "@sumdoor/ui/components/status-chip";
import { cn, focusRing } from "@sumdoor/ui/lib/utils";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useQueryState, useQueryStates } from "nuqs";
import { useEffect, useRef, useState } from "react";

import {
  reviewInput,
  reviewOffset,
  TRANSACTION_SHEET,
  TRANSACTION_SHEET_PARAMS,
} from "../../lib/search-params/transactions";
import { useTRPC } from "../../trpc/client";
import { LoadFailed } from "../accounts/load-failed";
import { MoneyOrNa } from "../accounts/money-or-na";
import { type MoneyFormat, useMoneyFormat } from "../accounts/use-money-format";
import { AbsentWord, DateText, SignedMoney } from "./cells";
import type { ReviewCard } from "./door-types";
import { MergePreview, useMerge } from "./merge-preview";
import { OverlapEvidence } from "./overlap-evidence";
import { isShortcutBlocked } from "./shortcuts";
import { CashPrompt, TransferReview } from "./transfer-review";

type Pair = Extract<ReviewCard, { kind: "duplicate" }>;
type ReceiptMatch = Extract<ReviewCard, { kind: "receipt_match" }>;
type Actions = ReturnType<typeof useMerge>;
const keys = [
  ["j", "ledger.review.key.j"],
  ["k", "ledger.review.key.k"],
  ["m", "ledger.review.key.m"],
  ["l", "ledger.review.key.l"],
  ["d", "ledger.review.key.d"],
  ["u", "ledger.review.key.u"],
] as const;

function RowDetails({
  row,
  format,
  heading,
}: {
  row: Pair["a"] | ReceiptMatch["document"];
  format: MoneyFormat;
  heading: string;
}) {
  const t = useTranslations("ledger.review");
  const { currency, amountMinor } = row;
  const receipt = "merchant" in row;
  const description = receipt ? row.merchant : row.description;
  const bookedDate = receipt ? row.date : row.bookedDate;
  return (
    <div className="min-w-0 space-y-1">
      <p className="text-xs text-muted-foreground">{heading}</p>
      <p className="font-medium wrap-anywhere">{description ?? <AbsentWord />}</p>
      <div className="flex flex-wrap items-baseline justify-between gap-2 font-mono tabular-nums">
        {bookedDate ? <DateText date={bookedDate} locale={format.locale} /> : <AbsentWord />}
        {currency && amountMinor !== null ? (
          receipt ? (
            <MoneyOrNa
              figure={{ state: "ready", data: { currency, amountMinor } }}
              format={format}
              reason={t("missingAmount")}
            />
          ) : (
            <SignedMoney
              figure={{ state: "ready", data: { currency, amountMinor } }}
              format={format}
            />
          )
        ) : (
          <AbsentWord />
        )}
      </div>
    </div>
  );
}

function ActionFailed() {
  const t = useTranslations("ledger.review");
  return (
    <p role="alert" className="text-destructive">
      {t("actionFailed")}
    </p>
  );
}

function Duplicate({ pair, format, action }: { pair: Pair; format: MoneyFormat; action: Actions }) {
  const t = useTranslations("ledger.review");
  const trpc = useTRPC();
  const dismiss = useMutation(trpc.duplicates.dismiss.mutationOptions());
  const rows =
    pair.a.importBatchId && !pair.b.importBatchId
      ? ([pair.b, pair.a] as const)
      : ([pair.a, pair.b] as const);
  const [choice, prefer] = useState(rows[0].id);
  const busy = action.busy || dismiss.isPending;
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-medium">{t("duplicate")}</h3>
        <OverlapEvidence tier={pair.tier} evidence={pair.evidence} />
      </div>
      <div className="grid gap-3 md:grid-cols-2">
        {rows.map((row) => (
          <div key={row.id} className="space-y-3 rounded-md border border-border p-3">
            <RowDetails
              row={row}
              format={format}
              heading={row.importBatchId ? t("statement") : t("existing")}
            />
            <Button
              size="sm"
              variant={choice === row.id ? "outline" : "ghost"}
              aria-pressed={choice === row.id}
              disabled={busy}
              onClick={() => prefer(row.id)}
            >
              {choice === row.id ? t("preferred") : t("keep")}
            </Button>
          </div>
        ))}
      </div>
      {dismiss.isError && <ActionFailed />}
      <div className="flex flex-wrap justify-end gap-2">
        <Button
          size="sm"
          variant="ghost"
          disabled={busy}
          data-review-action="d"
          onClick={() => dismiss.mutate({ candidateId: pair.id })}
        >
          {t("dismiss")}
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={busy}
          data-review-action="m"
          onClick={() => action.preview(pair, choice)}
        >
          {t("preview")}
        </Button>
      </div>
    </>
  );
}

function Receipt({ card, format }: { card: ReceiptMatch; format: MoneyFormat }) {
  const trpc = useTRPC();
  const accept = useMutation(trpc.inbox.confirmMatch.mutationOptions());
  const decline = useMutation(trpc.inbox.declineMatch.mutationOptions());
  const t = useTranslations("ledger.review");
  const receipt = card.document;
  const input = { id: receipt.id, suggestionId: card.id };
  const busy = accept.isPending || decline.isPending;
  return (
    <>
      <h3 className="font-medium">{t("receipt")}</h3>
      <div className="grid gap-4 md:grid-cols-2">
        <RowDetails row={receipt} format={format} heading={t("receiptTitle")} />
        <RowDetails row={card.transaction} format={format} heading={t("transaction")} />
      </div>
      {(decline.isError || accept.isError) && <ActionFailed />}
      <div className="flex flex-wrap justify-end gap-2">
        <Button
          size="sm"
          variant="ghost"
          disabled={busy}
          data-review-action="d"
          onClick={() => decline.mutate(input)}
        >
          {t("decline")}
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={busy}
          data-review-action="l"
          onClick={() => accept.mutate(input)}
        >
          {t("accept")}
        </Button>
      </div>
    </>
  );
}

function Card({
  card,
  format,
  action,
}: {
  card: ReviewCard;
  format: MoneyFormat;
  action: Actions;
}) {
  const t = useTranslations("ledger.review");
  const [, open] = useQueryStates(TRANSACTION_SHEET_PARAMS);
  switch (card.kind) {
    case "transfer_pair":
      return <TransferReview proposal={card.proposal} format={format} />;
    case "duplicate":
      return <Duplicate pair={card} format={format} action={action} />;
    case "receipt_match":
      return <Receipt card={card} format={format} />;
    case "needs_review":
    case "splits_stale":
      return (
        <>
          <StatusChip
            variant="warning"
            word={card.kind === "needs_review" ? t("needs") : t("splits")}
          />
          <p>
            {card.reason === "amount_changed"
              ? t("amountChanged")
              : card.reason === "missing_amount"
                ? t("missingAmount")
                : t("checkCurrency")}
          </p>
          <RowDetails row={card.transaction} format={format} heading={t("transaction")} />
          <Button
            size="sm"
            variant="outline"
            onClick={() =>
              void open({ sheet: TRANSACTION_SHEET, id: card.id }, { history: "push" })
            }
          >
            {t("open")}
          </Button>
        </>
      );
    case "recurring_suggestion":
      return (
        <>
          <h3 className="font-medium">{t("suggestion")}</h3>
          <p>{card.description}</p>
        </>
      );
    default: {
      const unseen: never = card;
      return unseen;
    }
  }
}

const keyOf = (card: ReviewCard) => card.kind + card.id;
function useCardKeys(items: ReviewCard[], action: Actions) {
  const [selected, select] = useState<string>();
  const active = items.findIndex((item) => keyOf(item) === selected);
  const index = Math.max(0, active);
  const list = useRef<HTMLUListElement>(null);
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (
        e.defaultPrevented ||
        e.repeat ||
        e.isComposing ||
        e.ctrlKey ||
        e.altKey ||
        e.metaKey ||
        e.shiftKey ||
        action.busy ||
        isShortcutBlocked(e.target, document)
      )
        return;
      if (e.key === "u" && action.lastMerge) {
        e.preventDefault();
        action.previewUndo(action.lastMerge);
        return;
      }
      if (!items.length) return;
      if (e.key === "j" || e.key === "k") {
        e.preventDefault();
        const next = Math.min(items.length - 1, Math.max(0, index + (e.key === "j" ? 1 : -1)));
        const target = list.current?.children[next];
        if (target instanceof HTMLElement) target.focus();
      } else if (e.key === "l" || e.key === "d" || e.key === "m") {
        const control = list.current?.children[index]?.querySelector<HTMLButtonElement>(
          `[data-review-action="${e.key}"]`,
        );
        if (control) {
          e.preventDefault();
          control.click();
        }
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [action, index, items]);
  return { index, list, select };
}

function DecisionStatus({ action }: { action: Actions }) {
  const t = useTranslations("ledger.review");
  const { lastMerge, failed, busy, previewUndo } = action;
  return (
    <>
      {failed && <ActionFailed />}
      {lastMerge && (
        <div
          role="status"
          className="flex items-center justify-between gap-2 rounded-md border border-border p-3"
        >
          {t("merged")}
          <Button
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => previewUndo(lastMerge)}
          >
            {t("undo")}
          </Button>
        </div>
      )}
    </>
  );
}

export function ReviewQueue() {
  const trpc = useTRPC();
  const t = useTranslations("ledger.review");
  const translate = useTranslations();
  const [offset, setOffset] = useQueryState("reviewOffset", reviewOffset);
  const answer = useQuery(trpc.duplicates.find.queryOptions(reviewInput(offset)));
  const { format, queries } = useMoneyFormat();
  const action = useMerge();
  const { index, list, select } = useCardKeys(answer.data?.items ?? [], action);
  const reads = [answer, ...queries];
  if (reads.some((q) => q.isError))
    return (
      <LoadFailed
        message={t("failed")}
        queries={reads}
        onRetry={() => void Promise.all(reads.map((q) => q.refetch()))}
      />
    );
  const profile = queries[0].data;
  if (!answer.data || !format || !profile) return <Skeleton className="h-24" />;
  const { items, checkedAt, complete, summary, unallocated, reconnect, nextOffset } = answer.data;
  const timeZone = profile.timezone ?? "UTC";
  return (
    <section className="mx-auto max-w-4xl space-y-4 pb-6 text-sm">
      <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
        <h2 className="text-lg font-semibold">{t("heading")}</h2>
        <span className="font-mono text-xs tabular-nums">
          {t("count", { count: summary.total })}
        </span>
        {summary.total > 0 && (
          <span className="text-xs text-muted-foreground">
            {t("affects", { count: summary.affectsFigures })}
          </span>
        )}
      </div>
      {!complete && <p role="status">{t("partial")}</p>}
      {reconnect && <p>{t("reconnect", reconnect)}</p>}
      <DecisionStatus action={action} />
      {complete && !summary.total && (
        <div className="space-y-1 rounded-md border border-border p-6 text-center">
          <h3 className="font-medium">{t("empty")}</h3>
          <p className="text-muted-foreground">
            {t("checked", {
              time: new Intl.DateTimeFormat(format.locale, { timeStyle: "short", timeZone }).format(
                new Date(checkedAt),
              ),
            })}
          </p>
          <p className="text-xs text-muted-foreground">{translate("ledger.transfer.none")}</p>
        </div>
      )}
      {items.length > 0 && (
        <ul ref={list} className="space-y-3">
          {items.map((card, i) => (
            <li
              key={keyOf(card)}
              tabIndex={-1}
              data-review-card={card.kind}
              onFocusCapture={() => select(keyOf(card))}
              className={cn(
                "space-y-3 rounded-md border bg-card p-4",
                i === index ? "border-ring" : "border-border",
                focusRing,
              )}
            >
              <Card card={card} format={format} action={action} />
            </li>
          ))}
        </ul>
      )}
      {unallocated && (
        <CashPrompt format={format} withdrawal={unallocated} spaceId={profile.space.id} />
      )}
      <div className="flex flex-wrap gap-3">
        {offset > 0 && (
          <Button variant="outline" onClick={() => void setOffset(null)}>
            {t("start")}
          </Button>
        )}
        {nextOffset !== null && (
          <Button variant="outline" onClick={() => void setOffset(nextOffset)}>
            {t("next")}
          </Button>
        )}
      </div>
      <footer className="flex flex-wrap gap-x-4 gap-y-2 text-xs text-muted-foreground">
        {keys.map(([key, label]) => (
          <span key={key} className="inline-flex items-center gap-1">
            <Kbd label={key}>{key}</Kbd>
            {translate(label)}
          </span>
        ))}
      </footer>
      <MergePreview action={action} format={format} timeZone={timeZone} />
    </section>
  );
}
