"use client";
import { Button } from "@sumdoor/ui/components/button";
import { StatusChip } from "@sumdoor/ui/components/status-chip";
import { useQuery } from "@tanstack/react-query";
import { useLocale, useTranslations } from "next-intl";
import { useQueryStates } from "nuqs";

import { RULE_SHEET, ruleSheetParams } from "../../lib/search-params/rules";
import { useTRPC } from "../../trpc/client";
import { calendarDate } from "../accounts/history-start";

export function RulesList() {
  const t = useTranslations("rules");
  const locale = useLocale();
  const trpc = useTRPC();
  const list = useQuery(trpc.rules.list.queryOptions({}));
  const [, setParams] = useQueryStates(ruleSheetParams);
  const open = (id: string | null) =>
    void setParams({ sheet: RULE_SHEET, id }, { history: "push" });
  return (
    <section className="max-w-4xl space-y-5">
      <div className="flex items-start justify-between gap-4">
        <div className="space-y-1">
          <h2 className="text-lg font-semibold">{t("heading")}</h2>
          <p className="text-sm text-muted-foreground">{t("intro")}</p>
        </div>
        <Button onClick={() => open(null)}>{t("create")}</Button>
      </div>
      {list.isError ? (
        <div role="alert">
          {t("failure")}{" "}
          <Button variant="outline" onClick={() => void list.refetch()}>
            {t("retry")}
          </Button>
        </div>
      ) : list.isPending ? (
        <p role="status">{t("loading")}</p>
      ) : !list.data.rules.length ? (
        <p className="rounded-md border border-border p-6 text-sm">{t("empty")}</p>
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
                  {t("effectiveFrom")}{" "}
                  <time dateTime={rule.effectiveFrom}>
                    {calendarDate(rule.effectiveFrom, locale)}
                  </time>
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
