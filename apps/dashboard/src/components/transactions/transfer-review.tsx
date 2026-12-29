"use client";

import type { AppRouter } from "@sumdoor/api/trpc";
import { Button } from "@sumdoor/ui/components/button";
import { EmptyState } from "@sumdoor/ui/components/empty-state";
import { Skeleton } from "@sumdoor/ui/components/skeleton";
import { StatusChip } from "@sumdoor/ui/components/status-chip";
import { useMutation, useQuery } from "@tanstack/react-query";
import type { inferRouterOutputs } from "@trpc/server";
import { useTranslations } from "next-intl";
import { useQueryStates } from "nuqs";
import { useState, useSyncExternalStore } from "react";

import { useSheet } from "../../hooks/use-sheet";
import { TRANSACTIONS_PARAMS } from "../../lib/search-params/transactions";
import { useTRPC } from "../../trpc/client";
import { LoadFailed } from "../accounts/load-failed";
import { type MoneyFormat, useMoneyFormat } from "../accounts/use-money-format";
import { KIND_MESSAGE_KEYS } from "./search-filter";
import { LegLink } from "./transfer-actions";

type Review = inferRouterOutputs<AppRouter>["transfers"]["suggestions"];
type Suggestion = Review["items"][number];

function Proposal({ proposal, format }: { proposal: Suggestion; format: MoneyFormat }) {
  const t = useTranslations("ledger.transfer");
  const copy = useTranslations();
  const trpc = useTRPC();
  const accept = useMutation(trpc.transfers.linkPair.mutationOptions());
  const reject = useMutation(trpc.transfers.reject.mutationOptions());
  const busy = accept.isPending || reject.isPending;
  const suggestionId = proposal.id;
  return (
    <li className="space-y-3 rounded-md border border-border bg-card p-4">
      <div className="flex flex-wrap items-center gap-2">
        <StatusChip variant="neutral" word={copy(KIND_MESSAGE_KEYS[proposal.kind])} />
        {Object.keys(proposal.evidence).map((signal) => (
          <span className="text-xs text-muted-foreground" key={signal}>
            {t("signals", { signal })}
          </span>
        ))}
      </div>
      <div className="grid gap-3 md:grid-cols-2 md:gap-10">
        {[proposal.outgoing, proposal.incoming].map((leg) => (
          <div key={leg.id}>
            <p className="wrap-anywhere">{leg.description}</p>
            <LegLink leg={leg} format={format} />
          </div>
        ))}
      </div>
      {accept.isError || reject.isError ? (
        <p role="alert" className="text-destructive">
          {t("failure")}
        </p>
      ) : null}
      <div className="flex flex-wrap justify-end gap-2">
        <Button
          size="sm"
          variant="ghost"
          disabled={busy}
          onClick={() => reject.mutate({ suggestionId })}
        >
          {reject.isPending ? t("busy") : t("reject")}
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => accept.mutate({ suggestionId })}
        >
          {accept.isPending ? t("busy") : t("accept")}
        </Button>
      </div>
    </li>
  );
}

function subscribe(notify: () => void) {
  window.addEventListener("storage", notify);
  return () => window.removeEventListener("storage", notify);
}

function alreadyDismissed(key: string) {
  try {
    return localStorage.getItem(key) === "dismissed";
  } catch {
    return false;
  }
}

export function TransferReview() {
  const trpc = useTRPC();
  const t = useTranslations("ledger.transfer");
  const { openCreateAccount } = useSheet();
  const [, update] = useQueryStates(TRANSACTIONS_PARAMS);
  const answer = useQuery(trpc.transfers.suggestions.queryOptions());
  const { format, queries } = useMoneyFormat();
  const profile = queries[0].data;
  const key = "cash-prompt-" + profile?.space.id;
  const dismissed = useSyncExternalStore(
    subscribe,
    () => alreadyDismissed(key),
    () => false,
  );
  const [hidden, hide] = useState(false);
  function dismiss() {
    hide(true);
    try {
      localStorage.setItem(key, "dismissed");
    } catch {
      return;
    }
  }
  const reads = [answer, ...queries];
  if (reads.some((q) => q.isLoadingError))
    return (
      <LoadFailed
        queries={reads}
        message={t("loadFailure")}
        onRetry={() => void Promise.all(reads.map((q) => q.refetch()))}
      />
    );
  if (!answer.data || !format) return <Skeleton className="h-24" />;
  const { items, unallocated } = answer.data;
  const withdrawal = !dismissed && !hidden ? unallocated : null;
  if (!items.length && !withdrawal)
    return (
      <EmptyState
        variant="none_yet"
        headingLevel="h2"
        title={t("none")}
        action={
          <Button variant="outline" onClick={() => void update({ view: null })}>
            {t("back")}
          </Button>
        }
      />
    );
  return (
    <section className="mx-auto max-w-3xl space-y-4 pb-6 text-sm">
      {items.length > 0 ? (
        <>
          <h2 className="font-medium">{t("title")}</h2>
          <ul className="space-y-3">
            {items.map((proposal) => (
              <Proposal key={proposal.id} proposal={proposal} format={format} />
            ))}
          </ul>
        </>
      ) : null}
      {withdrawal ? (
        <div className="space-y-2 rounded-md border border-border p-4">
          <h2 className="font-medium">{t("cash")}</h2>
          <LegLink leg={withdrawal} format={format} transfer={false} />
          <p className="text-muted-foreground">{t("cashHint")}</p>
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={dismiss}>
              {t("dismiss")}
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                dismiss();
                void openCreateAccount();
              }}
            >
              {t("cashAction")}
            </Button>
          </div>
        </div>
      ) : null}
    </section>
  );
}
