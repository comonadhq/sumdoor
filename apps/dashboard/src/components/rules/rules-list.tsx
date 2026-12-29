"use client";
import { Button } from "@sumdoor/ui/components/button";
import { EmptyState } from "@sumdoor/ui/components/empty-state";
import { Skeleton } from "@sumdoor/ui/components/skeleton";
import { StatusChip } from "@sumdoor/ui/components/status-chip";
import { useQuery } from "@tanstack/react-query";
import { useLocale, useTranslations } from "next-intl";
import { useQueryStates } from "nuqs";

import { RULE_SHEET, ruleSheetParams } from "../../lib/search-params/rules";
import { useTRPC } from "../../trpc/client";
import { calendarDate } from "../accounts/history-start";
import { LoadFailed } from "../accounts/load-failed";

export function RulesList() {
  const t = useTranslations("rules");
  const locale = useLocale();
  const trpc = useTRPC();
  const list = useQuery(trpc.rules.list.queryOptions({}));
  const [, setParams] = useQueryStates(ruleSheetParams);
  const open = (id: string | null) =>
    void setParams({ sheet: RULE_SHEET, id }, { history: "push" });
  const create = <Button onClick={() => open(null)}>{t("create")}</Button>;
  return (
    <section className="max-w-4xl space-y-5">
      <div className="flex items-start justify-between gap-4">
        <div className="space-y-1">
          <h2 className="text-lg font-semibold">{t("heading")}</h2>
          <p className="text-sm text-muted-foreground">{t("intro")}</p>
        </div>
        {list.data?.rules.length ? create : null}
      </div>
      {list.isError ? (
        <LoadFailed queries={[list]} message={t("failure")} onRetry={() => void list.refetch()} />
      ) : list.isPending ? (
        <Skeleton role="status" aria-label={t("loading")} className="h-24" />
      ) : !list.data.rules.length ? (
        <EmptyState variant="none_yet" title={t("emptyTitle")} body={t("empty")} action={create} />
      ) : (
        <ol className="divide-y divide-border rounded-md border border-border bg-card">
          {list.data.rules.map((rule) => (
            <li key={rule.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-4">
              <span
                className="font-mono text-sm tabular-nums text-muted-foreground"
                title={t("priority")}
              >
                {rule.priority}
              </span>
              <div className="min-w-32 flex-1 space-y-1">
                <h3 className="wrap-anywhere text-sm font-medium">{rule.name}</h3>
                <p className="text-xs text-muted-foreground">
                  {t.rich("availableFrom", {
                    value: calendarDate(rule.effectiveFrom, locale),
                    date: (chunks) => <time dateTime={rule.effectiveFrom}>{chunks}</time>,
                  })}
                </p>
              </div>
              <StatusChip
                variant={rule.active ? "positive" : "neutral"}
                word={rule.active ? t("active") : t("inactive")}
              />
              <Button size="sm" variant="outline" onClick={() => open(rule.id)}>
                {t("edit")}
              </Button>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
