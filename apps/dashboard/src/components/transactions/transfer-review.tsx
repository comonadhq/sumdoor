"use client";

import type { AppRouter } from "@sumdoor/api/trpc";
import { Button } from "@sumdoor/ui/components/button";
import { StatusChip } from "@sumdoor/ui/components/status-chip";
import { useMutation } from "@tanstack/react-query";
import type { inferRouterOutputs } from "@trpc/server";
import { useTranslations } from "next-intl";
import { useState, useSyncExternalStore } from "react";

import { useSheet } from "../../hooks/use-sheet";
import { useTRPC } from "../../trpc/client";
import type { MoneyFormat } from "../accounts/use-money-format";
import { KIND_MESSAGE_KEYS } from "./search-filter";
import { LegLink } from "./transfer-actions";

type Review = inferRouterOutputs<AppRouter>["transfers"]["suggestions"];
type Suggestion = Review["items"][number];

export function TransferReview({
  proposal,
  format,
}: {
  proposal: Suggestion;
  format: MoneyFormat;
}) {
  const t = useTranslations("ledger.transfer");
  const copy = useTranslations();
  const trpc = useTRPC();
  const accept = useMutation(trpc.transfers.linkPair.mutationOptions());
  const reject = useMutation(trpc.transfers.reject.mutationOptions());
  const busy = accept.isPending || reject.isPending;
  const suggestionId = proposal.id;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="font-medium">{t("title")}</h3>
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
          data-review-action="d"
          onClick={() => reject.mutate({ suggestionId })}
        >
          {reject.isPending ? t("busy") : t("reject")}
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={busy}
          data-review-action="l"
          onClick={() => accept.mutate({ suggestionId })}
        >
          {accept.isPending ? t("busy") : t("accept")}
        </Button>
      </div>
    </div>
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

export function CashPrompt({
  spaceId,
  format,
  withdrawal,
}: {
  spaceId: string;
  format: MoneyFormat;
  withdrawal: NonNullable<Review["unallocated"]>;
}) {
  const t = useTranslations("ledger.transfer");
  const { openCreateAccount } = useSheet();
  const key = "cash-prompt-" + spaceId;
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
  if (hidden || dismissed) return null;
  return (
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
  );
}
