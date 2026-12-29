"use client";
import { formatAmount } from "@sumdoor/ui/components/amount";
import { Button } from "@sumdoor/ui/components/button";
import { SheetDescription, SheetHeader, SheetTitle } from "@sumdoor/ui/components/sheet";
import { useQuery } from "@tanstack/react-query";
import { useLocale, useTranslations } from "next-intl";
import Link from "next/link";
import { useQueryStates } from "nuqs";

import { FLOW_PARAMS, flowQuery, type Graph } from "../../lib/search-params/flow";
import { useTRPC } from "../../trpc/client";
import { calendarDate } from "../accounts/history-start";
import { LoadFailed } from "../accounts/load-failed";
import type { SheetProps } from "../sheets/registry";
import { SheetLoading } from "../sheets/sheet-loading";
import { useNodeName } from "./flow-nodes";

function residualCalculation(graph: Graph, locale: string, kept: boolean) {
  const currency = graph.baseCurrency;
  const sources = graph.nodes.filter(
    (node) => node.column === "source" && (kept || node.id !== "source:from_savings_credit"),
  );
  const allocations = graph.nodes.filter(
    (node) => node.column === "band" && (!kept || node.id !== "band:kept_in_accounts"),
  );
  const sum = (rows: Graph["nodes"]) => rows.reduce((total, row) => total + row.amountMinor, 0);
  const [total, deduct] = kept
    ? ([sum(sources), sum(allocations)] as const)
    : ([sum(allocations), sum(sources)] as const);
  const amount = (amountMinor: number) =>
    formatAmount({ amountMinor, currency, locale, sign: "never" }).text;
  return `${amount(total)} − ${amount(deduct)} = ${amount(total - deduct)}`;
}

export default function FlowSheet({ id }: SheetProps) {
  const [params] = useQueryStates(FLOW_PARAMS);
  const trpc = useTRPC();
  const t = useTranslations();
  const locale = useLocale();
  const read = useQuery(
    trpc.reports.sankey.queryOptions(
      { ...flowQuery(params), drill: id ?? undefined },
      { enabled: !!id },
    ),
  );
  const graph = read.data && "data" in read.data ? read.data.data : undefined;
  const edge = graph?.links.find((link) => link.drill === id);
  const name = useNodeName(graph);
  const category =
    edge &&
    [edge.source, edge.target]
      .find((key) => key.startsWith("category:") && key.includes(":id:"))
      ?.split(":")
      .at(-1);
  if (read.isLoading) return <SheetLoading />;
  const residual =
    edge?.target === "band:kept_in_accounts" || edge?.source === "source:from_savings_credit";
  return (
    <>
      <SheetHeader>
        <SheetTitle>
          {edge
            ? t("reports.sankey.link", { source: name(edge.source), target: name(edge.target) })
            : t("reports.flow.details")}
        </SheetTitle>
        <SheetDescription>
          {residual ? t("reports.flow.residual") : t("reports.flow.original")}
        </SheetDescription>
      </SheetHeader>
      <div className="space-y-4 px-6 pb-6">
        {graph?.drill && edge ? (
          <>
            <p className="font-mono text-xl tabular-nums">
              {params.mask
                ? t("reports.sankey.hidden")
                : formatAmount({
                    amountMinor: edge.amountMinor,
                    currency: graph.baseCurrency,
                    locale,
                    sign: "never",
                  }).text}
            </p>
            {residual && graph.summary && !params.mask && (
              <p className="font-mono text-sm tabular-nums">
                {residualCalculation(graph, locale, edge.target === "band:kept_in_accounts")}
              </p>
            )}
            <h3 className="text-sm font-medium">{t("reports.flow.details")}</h3>
            <ul className="divide-y divide-border">
              {graph.drill.rows.map((row) => (
                <li key={row.id} data-transaction={row.id}>
                  <Link
                    className="flex flex-wrap justify-between gap-2 py-3 text-sm underline-offset-4 hover:underline"
                    href={`/transactions?sheet=transaction&id=${row.id}`}
                  >
                    <span>
                      {t("reports.flow.transaction", {
                        date: calendarDate(row.effectiveDate, locale),
                      })}
                    </span>
                    <span className="font-mono tabular-nums">
                      {params.mask
                        ? t("reports.sankey.hidden")
                        : formatAmount({
                            amountMinor: row.amountMinor,
                            currency: { code: row.currency, exponent: row.exponent },
                            locale,
                          }).text}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
            {category && (
              <Button
                variant="outline"
                render={<Link href={`/transactions?category=${category}`} />}
              >
                {t("reports.flow.category")}
              </Button>
            )}
          </>
        ) : (
          <LoadFailed
            message={t("reports.flow.drillFailed")}
            queries={[read]}
            onRetry={() => void read.refetch()}
          />
        )}
      </div>
    </>
  );
}
