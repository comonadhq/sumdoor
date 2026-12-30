"use client";

import { Button } from "@sumdoor/ui/components/button";
import { Checkbox } from "@sumdoor/ui/components/checkbox";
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
import { ReviewBulkBar } from "./bulk-bar";
import { AbsentWord, DateText, SignedMoney } from "./cells";
import type { ReviewCard } from "./door-types";
import { MergePreview, useMerge } from "./merge-preview";
import { OverlapEvidence } from "./overlap-evidence";
import { isShortcutBlocked } from "./shortcuts";
import { CashPrompt, TransferReview } from "./transfer-review";

type Pair = Extract<ReviewCard, { kind: "duplicate" }>;
type Tie = Extract<ReviewCard, { reason: "tie" }>;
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
  row: Pair["a"] | ReceiptMatch["document"] | Tie["ties"][number]["pending"];
  format: MoneyFormat;
  heading: string;
}) {
  const t = useTranslations("ledger.review");
  const { currency, amountMinor } = row;
  const receipt = "merchant" in row;
  const description = receipt ? row.merchant : row.description;
  const date = receipt ? row.date : "effectiveDate" in row ? row.effectiveDate : row.bookedDate;
  return (
    <div className="min-w-0 space-y-1">
      <p className="text-xs text-muted-foreground">{heading}</p>
      <p className="font-medium wrap-anywhere">{description ?? <AbsentWord />}</p>
      <div className="flex flex-wrap items-baseline justify-between gap-2 font-mono tabular-nums">
        {date ? <DateText date={date} locale={format.locale} /> : <AbsentWord />}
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

function preferredRows(pair: Pair) {
  return pair.a.importBatchId && !pair.b.importBatchId
    ? ([pair.b, pair.a] as const)
    : ([pair.a, pair.b] as const);
}

function usePairSelection(items: ReviewCard[], onChange: () => void) {
  const pairs = items.filter((card) => card.kind === "duplicate");
  const [choices, prefer] = useState(new Map<string, string>());
  const [selected, setSelected] = useState(new Set<string>());
  const anchor = useRef<string | null>(null);
  const choice = (pair: Pair) => choices.get(pair.version) ?? preferredRows(pair)[0].id;
  const index = (pair: Pair) => pairs.indexOf(pair);
  function toggle(pair: Pair, checked: boolean, range: boolean) {
    onChange();
    const start = pairs.findIndex((p) => p.version === anchor.current);
    const end = index(pair);
    const changed =
      range && start >= 0 ? pairs.slice(Math.min(start, end), Math.max(start, end) + 1) : [pair];
    const next = new Set(selected);
    for (const item of changed) {
      if (checked) next.add(item.version);
      else next.delete(item.version);
    }
    anchor.current = next.size ? pair.version : null;
    setSelected(next);
  }
  function clear() {
    onChange();
    setSelected(new Set());
    anchor.current = null;
  }
  const picked = pairs.filter((pair) => selected.has(pair.version));
  return {
    selected,
    toggle,
    clear,
    choice,
    index,
    stale: picked.length !== selected.size,
    selection: picked.map((pair) => ({ pair, choice: choice(pair) })),
    prefer: (pair: Pair, id: string) => prefer(new Map(choices).set(pair.version, id)),
  };
}
type Selection = ReturnType<typeof usePairSelection>;

function Duplicate({
  pair,
  format,
  action,
  selection,
}: {
  pair: Pair;
  format: MoneyFormat;
  action: Actions;
  selection: Selection;
}) {
  const t = useTranslations("ledger.review");
  const trpc = useTRPC();
  const dismiss = useMutation(trpc.duplicates.dismiss.mutationOptions());
  const rows = preferredRows(pair);
  const choice = selection.choice(pair);
  const busy = action.busy || dismiss.isPending;
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Checkbox
            aria-label={t("selectPair", { number: selection.index(pair) + 1 })}
            checked={selection.selected.has(pair.version)}
            disabled={busy}
            onCheckedChange={(checked, details) =>
              selection.toggle(
                pair,
                checked === true,
                details.reason === "press" && details.event?.shiftKey === true,
              )
            }
          />
          <h3 className="font-medium">{t("duplicate")}</h3>
        </div>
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
              onClick={() => selection.prefer(pair, row.id)}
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
          disabled={busy || selection.selected.size > 0}
          data-review-action="d"
          onClick={() => dismiss.mutate({ candidateId: pair.id })}
        >
          {t("dismiss")}
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={busy || selection.selected.size > 0}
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

function PendingMatches({
  ties,
  format,
  inspect,
  dismiss,
}: {
  ties: Tie["ties"];
  format: MoneyFormat;
  inspect: (id: string) => void;
  dismiss: ((candidateId: string) => void) | undefined;
}) {
  const t = useTranslations("ledger.review");
  return (
    <ul className="grid gap-3 md:grid-cols-2">
      {ties.map(({ candidateId, pending }, index) => (
        <li
          key={candidateId}
          data-slot="pending-match"
          className="min-w-0 space-y-3 rounded-md border border-border p-3"
        >
          <RowDetails
            row={pending}
            format={format}
            heading={t("pendingMatch", { number: index + 1 })}
          />
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="outline"
              aria-label={t("openPending", { number: index + 1 })}
              onClick={() => inspect(pending.id)}
            >
              {t("open")}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              aria-label={t("dismissPending", { number: index + 1 })}
              data-review-action="d"
              disabled={!dismiss}
              onClick={() => dismiss?.(candidateId)}
            >
              {t("dismiss")}
            </Button>
          </div>
        </li>
      ))}
    </ul>
  );
}

function ReviewReason({
  reason,
}: {
  reason: Extract<ReviewCard, { kind: "needs_review" | "splits_stale" }>["reason"];
}) {
  const t = useTranslations("ledger.review");
  switch (reason) {
    case "amount_changed":
      return t("amountChanged");
    case "missing_amount":
      return t("missingAmount");
    case "check_currency":
      return t("checkCurrency");
    case "tie":
      return t("tie");
    default: {
      const unseen: never = reason;
      return unseen;
    }
  }
}

function Card({
  dismissTie,
  card,
  format,
  action,
  selection,
}: {
  selection: Selection;
  dismissTie: ((candidateId: string) => void) | undefined;
  card: ReviewCard;
  format: MoneyFormat;
  action: Actions;
}) {
  const t = useTranslations("ledger.review");
  const [, open] = useQueryStates(TRANSACTION_SHEET_PARAMS);
  function inspect(id: string) {
    void open({ sheet: TRANSACTION_SHEET, id }, { history: "push" });
  }
  switch (card.kind) {
    case "transfer_pair":
      return <TransferReview proposal={card.proposal} format={format} />;
    case "duplicate":
      return <Duplicate selection={selection} pair={card} format={format} action={action} />;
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
            <ReviewReason reason={card.reason} />
          </p>
          <RowDetails
            row={card.transaction}
            format={format}
            heading={card.reason === "tie" ? t("posted") : t("transaction")}
          />
          <Button size="sm" variant="outline" onClick={() => inspect(card.id)}>
            {t("open")}
          </Button>
          {card.reason === "tie" && (
            <PendingMatches
              ties={card.ties}
              format={format}
              inspect={inspect}
              dismiss={dismissTie}
            />
          )}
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
        const card = items[index];
        const scope =
          card?.kind === "needs_review" && card.reason === "tie"
            ? list.current?.children[index]?.querySelector(
                '[data-slot="pending-match"]:focus-within',
              )
            : list.current?.children[index];
        const control = scope?.querySelector<HTMLButtonElement>(`[data-review-action="${e.key}"]`);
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
          {action.remaining > 1 ? t("undoRemaining", { count: action.remaining }) : t("merged")}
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
  const dismiss = useMutation(trpc.duplicates.dismiss.mutationOptions());
  function clearDismissError() {
    if (dismiss.isError) dismiss.reset();
  }
  const action = useMerge(finishSelection);
  const selection = usePairSelection(answer.data?.items ?? [], () => {
    clearDismissError();
    action.clearError();
  });
  const heading = useRef<HTMLHeadingElement>(null);
  function finishSelection() {
    selection.clear();
    requestAnimationFrame(() => heading.current?.focus());
  }
  function dismissTie(candidateId: string) {
    action.clearError();
    dismiss.mutate({ candidateId }, { onSuccess: finishSelection });
  }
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
    <section
      className={cn(
        "mx-auto max-w-4xl space-y-4 text-sm",
        selection.selected.size ? "pb-32" : "pb-6",
      )}
    >
      <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
        <h2 ref={heading} tabIndex={-1} className={cn("text-lg font-semibold", focusRing)}>
          {t("heading")}
        </h2>
        <span className="font-mono text-xs tabular-nums">
          {t("count", { count: summary.total })}
        </span>
        {summary.total > 0 && (
          <span className="text-xs text-muted-foreground">
            {t("affects", { count: summary.affectsFigures })}
          </span>
        )}
      </div>
      {!complete && (
        <p role="status">
          <StatusChip variant="warning" word={translate("status.partial")} /> {t("partial")}
        </p>
      )}
      {summary.byKind.duplicate > 1 && (
        <p className="text-xs text-muted-foreground">{t("shiftSelect")}</p>
      )}
      {dismiss.isError && <ActionFailed />}
      {reconnect && <p>{t("reconnect", reconnect)}</p>}
      <DecisionStatus action={action} />
      {complete && summary.total === 0 && items.length === 0 && nextOffset === null && (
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
                card.kind === "duplicate" && selection.selected.has(card.version)
                  ? "border-primary bg-muted"
                  : i === index
                    ? "border-ring"
                    : "border-border",
                focusRing,
              )}
            >
              <Card
                dismissTie={
                  action.busy || dismiss.isPending || selection.selected.size
                    ? undefined
                    : dismissTie
                }
                selection={selection}
                card={card}
                format={format}
                action={action}
              />
            </li>
          ))}
        </ul>
      )}
      {unallocated && (
        <CashPrompt format={format} withdrawal={unallocated} spaceId={profile.space.id} />
      )}
      <div className="flex flex-wrap gap-3">
        {offset > 0 && (
          <Button
            variant="outline"
            onClick={() => {
              selection.clear();
              void setOffset(null);
            }}
          >
            {t("start")}
          </Button>
        )}
        {nextOffset !== null && (
          <Button
            variant="outline"
            onClick={() => {
              selection.clear();
              void setOffset(nextOffset);
            }}
          >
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
      <ReviewBulkBar
        count={selection.selected.size}
        stale={selection.stale}
        busy={action.busy || dismiss.isPending}
        onClear={() => {
          const first = list.current?.querySelector<HTMLElement>(
            '[role="checkbox"][aria-checked="true"]',
          );
          selection.clear();
          (first ?? heading.current)?.focus();
        }}
        onMerge={() => {
          clearDismissError();
          action.previewSelection(selection.selection);
        }}
        onDismiss={() => {
          action.clearError();
          dismiss.mutate(
            {
              selection: selection.selection.map(({ pair }) => ({
                candidateId: pair.id,
                version: pair.version,
              })),
            },
            { onSuccess: finishSelection },
          );
        }}
      />
      <MergePreview action={action} format={format} timeZone={timeZone} />
    </section>
  );
}
