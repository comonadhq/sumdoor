"use client";

import { Button } from "@sumdoor/ui/components/button";
import { EmptyState } from "@sumdoor/ui/components/empty-state";
import { FileTextIcon, ReceiptIcon } from "@sumdoor/ui/components/icons";
import { Skeleton } from "@sumdoor/ui/components/skeleton";
import { StatusChip, type StatusChipProps } from "@sumdoor/ui/components/status-chip";
import { cn, focusRingInset } from "@sumdoor/ui/lib/utils";
import { useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useQueryStates } from "nuqs";

import {
  INBOX_PARAMS,
  INBOX_PREVIEW,
  type InboxDocument,
  inboxQuery,
  STATUSES,
} from "../../lib/search-params/inbox";
import { shellSheetIdParser, shellSheetParser } from "../../lib/search-params/shell";
import { useTRPC } from "../../trpc/client";
import { SelectField } from "../accounts/field";
import { calendarDate } from "../accounts/history-start";
import { LoadFailed } from "../accounts/load-failed";
import { MoneyOrNa } from "../accounts/money-or-na";
import { useMoneyFormat } from "../accounts/use-money-format";
import { Address, CopyAddress, RotateAddress } from "./address";
import { Senders } from "./senders";
import { Upload } from "./upload";

export function useDocumentWords() {
  const t = useTranslations("inbox");
  return {
    type: {
      receipt: t("type.receipt"),
      invoice: t("type.invoice"),
      statement: t("type.statement"),
      other: t("type.other"),
    },
    status: {
      processing: t("status.processing"),
      pending: t("status.pending"),
      suggested: t("status.suggested"),
      matched: t("status.matched"),
      no_match: t("status.noMatch"),
      archived: t("status.archived"),
    },
  };
}
const variants = {
  processing: "info",
  pending: "warning",
  suggested: "warning",
  matched: "positive",
  no_match: "warning",
  archived: "neutral",
} as const satisfies Record<InboxDocument["status"], StatusChipProps["variant"]>;

export function InboxView({ spaceId }: { readonly spaceId: string }) {
  const t = useTranslations("inbox");
  const words = useDocumentWords();
  const trpc = useTRPC();
  const [filters, setFilters] = useQueryStates(INBOX_PARAMS, { history: "push" });
  const [, setSheet] = useQueryStates(
    { sheet: shellSheetParser, id: shellSheetIdParser },
    { history: "push" },
  );
  const open = (id: string) => void setSheet({ sheet: INBOX_PREVIEW, id });
  const list = useQuery(trpc.inbox.list.queryOptions(inboxQuery(filters)));
  const address = useQuery(trpc.inbox.address.queryOptions());
  const { format, queries } = useMoneyFormat();
  const reads = [list, address, ...queries];
  if (reads.some((q) => q.isLoadingError))
    return (
      <LoadFailed
        queries={reads}
        message={t("loadError")}
        onRetry={() => void Promise.all(reads.map((q) => q.refetch()))}
      />
    );
  if (!list.data || !address.data || !format) return <Skeleton className="h-40" />;
  const { items, blocklist, next } = list.data;
  const current = address.data.address;
  const empty = !items.length && !filters.status && !filters.after;
  return (
    <div className="space-y-6 text-sm">
      <h1 className="text-xl font-semibold tracking-tight">{t("title")}</h1>
      <div className="grid items-start gap-6 xl:grid-cols-3">
        <div className="min-w-0 space-y-5 xl:col-span-2">
          <Upload spaceId={spaceId} open={open} />
          {empty ? (
            <EmptyState
              headingLevel="h2"
              variant="none_yet"
              title={t("empty", { address: current })}
              action={<CopyAddress address={current} />}
            />
          ) : (
            <section className="space-y-3">
              <div className="flex items-end justify-between gap-2">
                <h2 className="pb-2 font-medium">{t("documents")}</h2>
                <SelectField
                  id="inbox-status"
                  label={t("filter")}
                  items={[
                    { value: "all", label: t("all") },
                    ...STATUSES.map((value) => ({ value, label: words.status[value] })),
                  ]}
                  value={filters.status ?? "all"}
                  onChange={(value) =>
                    void setFilters({ status: value === "all" ? null : value, after: null })
                  }
                />
              </div>
              {items.length === 0 ? (
                <EmptyState
                  headingLevel="h3"
                  variant="no_match"
                  title={t("noResults")}
                  action={
                    <Button variant="outline" onClick={() => void setFilters(null)}>
                      {t("clear")}
                    </Button>
                  }
                />
              ) : (
                <ul className="divide-y divide-border border-y border-border">
                  {items.map((item) => {
                    const Icon = item.type === "receipt" ? ReceiptIcon : FileTextIcon;
                    const type = item.type ? words.type[item.type] : t("document");
                    const title = item.merchantGuess ?? item.subject ?? type;
                    return (
                      <li key={item.id}>
                        <Button
                          unstyled
                          className={cn(
                            "grid w-full grid-cols-[auto_1fr_auto] items-center gap-x-3 gap-y-1 py-4 text-left hover:bg-muted sm:grid-cols-[auto_1fr_auto_8rem]",
                            focusRingInset,
                          )}
                          onClick={() => open(item.id)}
                        >
                          <Icon size="nav" className="text-muted-foreground" />
                          <span className="min-w-0">
                            <span className="block truncate font-medium">{title}</span>
                            <span className="mt-1 block text-xs text-muted-foreground">
                              {t("summary", {
                                type,
                                date: item.date
                                  ? calendarDate(item.date, format.locale)
                                  : t("dateUnknown"),
                              })}
                            </span>
                          </span>
                          <span className="col-start-2 sm:col-start-auto">
                            <StatusChip
                              word={words.status[item.status]}
                              variant={variants[item.status]}
                              tone="quiet"
                            />
                          </span>
                          <span className="col-start-3 row-start-1 justify-self-end sm:col-start-auto sm:row-start-auto">
                            {item.currency && item.amountMinor !== null ? (
                              <MoneyOrNa
                                format={format}
                                reason={t("missingAmount")}
                                figure={{
                                  state: "ready",
                                  data: { amountMinor: item.amountMinor, currency: item.currency },
                                }}
                              />
                            ) : (
                              <span className="text-xs text-muted-foreground">
                                {t("unavailable")}
                              </span>
                            )}
                          </span>
                        </Button>
                      </li>
                    );
                  })}
                </ul>
              )}
              <div className="flex justify-end gap-2">
                {filters.after && (
                  <Button variant="outline" onClick={() => void setFilters({ after: null })}>
                    {t("first")}
                  </Button>
                )}
                {next && (
                  <Button variant="outline" onClick={() => void setFilters({ after: next })}>
                    {t("next")}
                  </Button>
                )}
              </div>
            </section>
          )}
        </div>
        <aside aria-label={t("address")} className="min-w-0 space-y-4">
          <section className="space-y-3 rounded-md border border-border bg-card p-4">
            <div className="flex flex-wrap items-center justify-between gap-1">
              <h2 className="font-medium">{t("address")}</h2>
              <RotateAddress />
            </div>
            {!empty && <Address address={current} />}
            <p className="text-xs text-muted-foreground">{t("forward")}</p>
          </section>
          <Senders blocks={blocklist} />
        </aside>
      </div>
    </div>
  );
}
