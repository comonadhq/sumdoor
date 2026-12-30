import { Button } from "@sumdoor/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@sumdoor/ui/components/dialog";
import { ScrollArea } from "@sumdoor/ui/components/scroll-area";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useRef, useState, useTransition } from "react";
import { z } from "zod";

import { useTRPC } from "../../trpc/client";
import type { MoneyFormat } from "../accounts/use-money-format";
import { AbsentWord, DateText, SignedMoney } from "./cells";
import type { ReviewCard } from "./door-types";
import { reviewChallenge } from "./review-challenge";

const fieldKeys = {
  authorizedDate: "ledger.review.fields.authorizedDate",
  baseAmountMinor: "ledger.review.fields.baseAmountMinor",
  baseCurrency: "ledger.review.fields.baseCurrency",
  bookedDate: "ledger.review.fields.bookedDate",
  categoryId: "ledger.review.fields.categoryId",
  counterpartyName: "ledger.review.fields.counterpartyName",
  countryCode: "ledger.review.fields.countryCode",
  countryConfidence: "ledger.review.fields.countryConfidence",
  countrySource: "ledger.review.fields.countrySource",
  displayName: "ledger.review.fields.displayName",
  feeOf: "ledger.review.fields.feeOf",
  flowType: "ledger.review.fields.flowType",
  flowTypeOverride: "ledger.review.fields.flowTypeOverride",
  fxRate: "ledger.review.fields.fxRate",
  fxRateDate: "ledger.review.fields.fxRateDate",
  kind: "ledger.review.fields.kind",
  merchantConfidence: "ledger.review.fields.merchantConfidence",
  merchantId: "ledger.review.fields.merchantId",
  merchantSource: "ledger.review.fields.merchantSource",
  notes: "ledger.review.fields.notes",
  pendingProviderId: "ledger.review.fields.pendingProviderId",
  providerBankRef: "ledger.review.fields.providerBankRef",
  providerMerchantId: "ledger.review.fields.providerMerchantId",
  providerTxnId: "ledger.review.fields.providerTxnId",
  rawDescription: "ledger.review.fields.rawDescription",
  reconciledAt: "ledger.review.fields.reconciledAt",
  recurringSeriesId: "ledger.review.fields.recurringSeriesId",
  splits: "ledger.review.fields.splits",
  transferId: "ledger.review.fields.transferId",
} as const;
function isField(field: string): field is keyof typeof fieldKeys {
  return Object.hasOwn(fieldKeys, field);
}
type Pair = Extract<ReviewCard, { kind: "duplicate" }>;
const split = z.object({
  id: z.guid(),
  amountMinor: z.int(),
  currency: z.string(),
  note: z.string().nullable(),
  categoryId: z.string().nullable(),
});
const value = z.union([z.string(), z.number(), z.null(), z.array(split)]);
const plan = z.object({
  candidateId: z.guid(),
  canonicalId: z.guid(),
  loserId: z.guid(),
  loserValues: z.object({ baseCurrency: z.string().nullable() }),
  survivingFields: z
    .object({
      baseCurrency: z.string().nullable(),
      rawDescription: z.string().nullable(),
      bookedDate: z.iso.date().nullable(),
      notes: z.string().nullable(),
      attachments: z.array(z.guid()),
      tags: z.array(z.guid()),
      splits: z.array(split),
    })
    .catchall(z.json()),
  conflicts: z.array(
    z.object({
      field: z.string().refine(isField),
      survivor: value,
      loser: value,
      winner: z.enum(["survivor", "loser", "derived"]),
    }),
  ),
});
type Plan = z.infer<typeof plan>;
type Selected = { pair: Pair; choice: string };
type Confirmation =
  | { kind: "selection"; selection: Selected[]; plans: Plan[]; token: string }
  | { kind: "merge"; pair: Pair; choice: string; plan: Plan; token: string }
  | { kind: "undo"; id: string; effect: string; token: string };

function readPlan(text: string, bulk: boolean) {
  try {
    const raw: unknown = JSON.parse(text);
    return bulk
      ? z.object({ decisions: z.array(plan) }).safeParse(raw).data?.decisions
      : [plan.parse(raw)];
  } catch {
    return undefined;
  }
}

const mergeInput = ({ pair, choice }: Selected) => ({
  candidateId: pair.id,
  version: pair.version,
  choice,
});

export function useMerge(onSelectionMerged: () => void) {
  const trpc = useTRPC();
  const [confirmation, show] = useState<Confirmation | null>(null);
  const [history, remember] = useState<string[]>([]);
  const trigger = useRef<Element | null>(null);
  const [failed, fail] = useState(false);
  const merge = useMutation(trpc.duplicates.merge.mutationOptions());
  const undo = useMutation(trpc.activities.undo.mutationOptions());
  const [reading, start] = useTransition();
  const busy = reading || merge.isPending || undo.isPending;
  function refuse() {
    show(null);
    fail(true);
  }
  function clearError() {
    fail(false);
  }
  function previewSelection(selection: Selected[], bulk = true) {
    const [first] = selection;
    if (busy || !first) return;
    trigger.current = document.activeElement;
    clearError();
    start(async () => {
      const response = await reviewChallenge(
        bulk
          ? { kind: "selection", selection: selection.map(mergeInput) }
          : { kind: "merge", candidateId: first.pair.id, choice: first.choice },
      ).catch(() => null);
      const plans = response && readPlan(response.reason, bulk);
      const plan = plans?.[0];
      if (
        !response ||
        !plans ||
        !plan ||
        plans.length !== selection.length ||
        plans.some((result, index) => {
          const pair = selection[index]?.pair;
          if (!pair || result.candidateId !== pair.id) return true;
          return !(
            (result.canonicalId === pair.a.id && result.loserId === pair.b.id) ||
            (result.canonicalId === pair.b.id && result.loserId === pair.a.id)
          );
        })
      )
        return refuse();
      const token = response.confirmToken;
      show(
        bulk
          ? { kind: "selection", selection, plans, token }
          : { kind: "merge", ...first, plan, token },
      );
    });
  }
  function previewUndo(id: string) {
    if (busy) return;
    trigger.current = document.activeElement;
    clearError();
    start(async () => {
      const response = await reviewChallenge({ kind: "undo", id }).catch(() => null);
      if (!response) refuse();
      else show({ kind: "undo", id, effect: response.reason, token: response.confirmToken });
    });
  }
  function confirm() {
    if (!confirmation || busy) return;
    const confirmToken = confirmation.token;
    if (confirmation.kind === "undo") {
      const input = { id: confirmation.id, confirmToken };
      undo.mutate(input, {
        onError: refuse,
        onSuccess: () => {
          show(null);
          remember((ids) => ids.filter((id) => id !== confirmation.id));
        },
      });
    } else {
      const input =
        confirmation.kind === "selection"
          ? { selection: confirmation.selection.map(mergeInput), confirmToken }
          : { candidateId: confirmation.pair.id, choice: confirmation.choice, confirmToken };
      merge.mutate(input, {
        onError: refuse,
        onSuccess: (result) => {
          show(null);
          const decisions = "decisions" in result ? result.decisions : [result];
          remember(decisions.map(({ activityId }) => activityId));
          if (confirmation.kind === "selection") onSelectionMerged();
        },
      });
    }
  }
  return {
    confirmation,
    busy,
    failed,
    clearError,
    lastMerge: history.at(-1) ?? null,
    remaining: history.length,
    preview: (pair: Pair, choice: string) => previewSelection([{ pair, choice }], false),
    previewSelection,
    finalFocus: () =>
      trigger.current instanceof HTMLElement && trigger.current.isConnected
        ? trigger.current
        : null,
    previewUndo,
    confirm,
    cancel: () => show(null),
  };
}

function Differences({
  result,
  format,
  timeZone,
}: {
  result: Plan;
  format: MoneyFormat;
  timeZone: string;
}) {
  const t = useTranslations("ledger.review");
  const translate = useTranslations();
  const trpc = useTRPC();
  const { data, isPending } = useQuery(
    trpc.categories.list.queryOptions(undefined, {
      enabled: result.conflicts.some(({ field }) => field === "categoryId" || field === "splits"),
    }),
  );
  const names = new Map(data?.state === "ready" ? data.data.map(({ id, name }) => [id, name]) : []);
  const categoryName = (id: string) =>
    names.get(id) ??
    (isPending
      ? translate("categories.loading")
      : translate("ledger.transactions.splits.categoryUnavailable"));
  const fields = result.survivingFields;
  const currencyChange = result.conflicts.find(({ field }) => field === "baseCurrency");
  const originalCurrency = currencyChange ? currencyChange.survivor : fields.baseCurrency;
  const display = (field: keyof typeof fieldKeys, v: unknown, currency: unknown) => {
    if (field === "baseAmountMinor")
      return typeof currency === "string" && typeof v === "number" ? (
        <SignedMoney
          figure={{ state: "ready", data: { amountMinor: v, currency } }}
          format={format}
        />
      ) : (
        <AbsentWord />
      );
    if (v == null || v === "") return <AbsentWord />;
    if (field === "categoryId") return typeof v === "string" ? categoryName(v) : <AbsentWord />;
    if (field === "bookedDate" || field === "authorizedDate" || field === "fxRateDate") {
      const date = z.iso.date().safeParse(v);
      return date.success ? <DateText date={date.data} locale={format.locale} /> : <AbsentWord />;
    }
    if (field === "reconciledAt") {
      if (typeof v !== "string") return <AbsentWord />;
      const instant = new Date(v);
      if (!Number.isFinite(instant.getTime())) return <AbsentWord />;
      return (
        <time dateTime={v}>
          {new Intl.DateTimeFormat(format.locale, {
            dateStyle: "medium",
            timeStyle: "short",
            timeZone,
          }).format(instant)}
        </time>
      );
    }
    if (typeof v === "number") return new Intl.NumberFormat(format.locale).format(v);
    if (typeof v !== "object") return String(v);
    const parts = z.array(split).parse(v);
    if (!parts.length) return t("missing");
    return parts.map(({ id, amountMinor, currency, note, categoryId }) => (
      <span key={id} className="block">
        <SignedMoney figure={{ state: "ready", data: { amountMinor, currency } }} format={format} />{" "}
        {note} {categoryId && categoryName(categoryId)}
      </span>
    ));
  };
  return (
    <div className="space-y-4 text-sm wrap-anywhere">
      <div className="rounded-md border border-border bg-muted p-3">
        <h3 className="font-semibold">{t("result")}</h3>
        <p>
          {fields.rawDescription ?? <AbsentWord />} ·{" "}
          {fields.bookedDate ? (
            <DateText date={fields.bookedDate} locale={format.locale} />
          ) : (
            <AbsentWord />
          )}
        </p>
        {fields.notes && <p>{fields.notes}</p>}
        <p className="text-xs text-muted-foreground">
          {t("combined", {
            tags: fields.tags.length,
            files: fields.attachments.length,
            splits: fields.splits.length,
          })}
        </p>
      </div>
      {result.conflicts.length ? (
        <section className="space-y-2">
          <h3 className="font-medium">{t("different")}</h3>
          <div className="grid grid-cols-2 gap-3 text-xs text-muted-foreground">
            <span>{t("kept")}</span>
            <span>{t("hidden")}</span>
          </div>
          {result.conflicts.map(({ field, survivor, loser, winner }) => (
            <div className="space-y-1 border-t border-border pt-2" key={field}>
              <h4 className="text-xs font-medium">{translate(fieldKeys[field])}</h4>
              <div className="grid grid-cols-2 gap-3">
                <span className={winner === "survivor" ? "font-semibold" : undefined}>
                  {display(field, survivor, originalCurrency)}
                </span>
                <span className={winner === "loser" ? "font-semibold" : undefined}>
                  {display(field, loser, result.loserValues.baseCurrency)}
                </span>
              </div>
              <p className="text-xs text-muted-foreground">
                {t("result")} ·{" "}
                <strong className="text-foreground">
                  {display(field, fields[field], fields.baseCurrency)}
                </strong>
              </p>
            </div>
          ))}
        </section>
      ) : (
        <p>{t("same")}</p>
      )}
    </div>
  );
}

export function MergePreview({
  action,
  format,
  timeZone,
}: {
  action: ReturnType<typeof useMerge>;
  format: MoneyFormat;
  timeZone: string;
}) {
  const t = useTranslations("ledger.review");
  const { confirmation, busy, confirm, cancel } = action;
  if (!confirmation) return null;
  const bulk = confirmation.kind === "selection";
  const merging = confirmation.kind !== "undo";
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) cancel();
      }}
    >
      <DialogContent
        finalFocus={action.finalFocus}
        className={
          bulk
            ? "grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden p-4 sm:max-w-2xl sm:p-6"
            : "sm:max-w-xl"
        }
        showCloseButton={!busy}
      >
        <DialogHeader>
          <DialogTitle>
            {bulk
              ? t("bulkTitle", { count: confirmation.plans.length })
              : merging
                ? t("mergeTitle")
                : t("undoTitle")}
          </DialogTitle>
          <DialogDescription>
            {bulk ? t("bulkHint") : merging ? t("mergeHint") : confirmation.effect}
          </DialogDescription>
        </DialogHeader>
        {confirmation.kind === "merge" && (
          <Differences result={confirmation.plan} format={format} timeZone={timeZone} />
        )}
        {bulk && (
          <ScrollArea className="min-h-0">
            <div className="space-y-5 px-1">
              {confirmation.plans.map((result, i) => {
                const pair = confirmation.selection[i]?.pair;
                const survivor = pair?.a.id === result.canonicalId ? pair.a : pair?.b;
                return (
                  <section key={result.candidateId} className="space-y-2">
                    <div className="flex flex-wrap items-baseline justify-between gap-2 text-sm font-semibold">
                      <h3>{t("pairNumber", { index: i + 1, count: confirmation.plans.length })}</h3>
                      {survivor && survivor.amountMinor !== null ? (
                        <SignedMoney
                          figure={{
                            state: "ready",
                            data: {
                              amountMinor: survivor.amountMinor,
                              currency: survivor.currency,
                            },
                          }}
                          format={format}
                        />
                      ) : (
                        <AbsentWord />
                      )}
                    </div>
                    <Differences result={result} format={format} timeZone={timeZone} />
                  </section>
                );
              })}
            </div>
          </ScrollArea>
        )}
        <DialogFooter>
          <Button disabled={busy} variant="ghost" onClick={cancel}>
            {t("cancel")}
          </Button>
          <Button disabled={busy} onClick={confirm}>
            {merging ? t("confirm") : t("confirmUndo")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
