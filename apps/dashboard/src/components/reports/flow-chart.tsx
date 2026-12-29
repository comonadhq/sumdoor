"use client";

import { CHART_BAND_VARS } from "@sumdoor/ui/charts/palette";
import { formatAmount } from "@sumdoor/ui/components/amount";
import { Button } from "@sumdoor/ui/components/button";
import { RechartsSankey, Sankey, type SankeyPoint, type SankeyProps } from "@sumdoor/ui/sankey";
import { useQuery } from "@tanstack/react-query";
import { useLocale, useTranslations } from "next-intl";
import { useQueryStates } from "nuqs";
import { useEffect, useRef } from "react";

import {
  FLOW_PARAMS,
  FLOW_SHEET,
  flowHref,
  type Graph,
  movePeriod,
  periodOf,
} from "../../lib/search-params/flow";
import { useRouterRefresh, useTRPC } from "../../trpc/client";
import { calendarDate } from "../accounts/history-start";

type Colour = ReturnType<SankeyProps["describe"]>["band"];
const bands: Record<string, Colour> = {
  income: "band-income",
  essential_regular: "band-essential",
  discretionary_irregular: "band-discretionary",
  fees_interest: "band-fees",
  savings_investment: "band-savings",
  loan_principal: "band-debt",
  kept_in_accounts: "band-kept",
  from_savings_credit: "band-debt",
  refunds: "band-refunds",
  income_reversal: "band-refunds",
};

export function useNodeName(graph: Graph | undefined) {
  const t = useTranslations();
  const words: Record<string, string> = {
    income: t("reports.flow.income"),
    essential_regular: t("reports.sankey.essential"),
    discretionary_irregular: t("reports.sankey.flexible"),
    fees_interest: t("reports.flow.fees"),
    savings_investment: t("reports.flow.savings"),
    loan_principal: t("reports.flow.debt"),
    kept_in_accounts: t("reports.sankey.kept"),
    from_savings_credit: t("reports.flow.withdrawal"),
    refunds: t("reports.flow.refunds"),
    income_reversal: t("reports.flow.reversal"),
    uncategorised: t("reports.flow.uncategorised"),
    unresolved: t("reports.flow.unresolved"),
    other: t("reports.flow.other"),
    savings: t("reports.flow.savingsAccount"),
    debt: t("reports.flow.debt"),
    investment: t("reports.flow.investments"),
  };
  return (id: string) => {
    const parts = id.split(":");
    const key = parts.at(-1) ?? "";
    const dimension = parts[0] === "merchant" ? graph?.merchants : graph?.categories;
    const name = dimension?.find((row) => row.id === key)?.name;
    if (parts[1] === "income" && !name) return t("reports.flow.income");
    return name ?? words[key] ?? t("reports.flow.uncategorised");
  };
}

function neighbourhood(graph: Graph, node: string | null) {
  const links = graph.links.filter((edge) => edge.source === node || edge.target === node);
  if (!links.length) return graph;
  const amounts = new Map(
    links.map((edge) => [edge.source === node ? edge.target : edge.source, edge.amountMinor]),
  );
  return {
    links,
    nodes: graph.nodes.flatMap((row) => {
      if (row.id === node) return [row];
      const amountMinor = amounts.get(row.id);
      return amountMinor === undefined ? [] : [{ ...row, amountMinor }];
    }),
  };
}

const edgeId = (edge: { source: string; target: string }) =>
  JSON.stringify([edge.source, edge.target]);

export function FlowChart({
  graph,
  custom,
  coverage,
}: {
  graph: Graph;
  custom: boolean;
  coverage?: string;
}) {
  const [params, set] = useQueryStates(FLOW_PARAMS, { history: "push" });
  const { node, mask } = params;
  const locale = useLocale();
  const t = useTranslations();
  const name = useNodeName(graph);
  const trpc = useTRPC();
  const refresh = useRouterRefresh();
  const before = movePeriod(periodOf(params), graph.period, -1);
  const previous = useQuery(
    trpc.reports.sankey.queryOptions({ ...before, basis: graph.basis }, { enabled: !!before }),
  );
  const prior =
    previous.data?.state === "ready" &&
    previous.data.data.baseCurrency.code === graph.baseCurrency.code
      ? previous.data.data
      : undefined;
  const amounts = new Map([
    ...(prior?.nodes.map((row) => [row.id, row.amountMinor] as const) ?? []),
    ...(prior?.links.map((row) => [edgeId(row), row.amountMinor] as const) ?? []),
  ]);
  const total = graph.summary?.sourcesMinor;
  const currency = graph.baseCurrency;
  const money = (amountMinor: number) =>
    formatAmount({ amountMinor, currency, locale, sign: "never" }).text;
  const summary = {
    basis: graph.basis === "cash" ? t("reports.flow.cash") : t("reports.sankey.accrual"),
    from: calendarDate(graph.period.from, locale),
    to: calendarDate(graph.period.to, locale),
  };
  const edges = new Map(graph.links.map((link) => [edgeId(link), link]));
  const view = neighbourhood(graph, node);
  const share = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 1 });
  const selected = view !== graph ? node : null;
  function target(point: SankeyPoint | null) {
    if (!point) return { node: null };
    if (point.kind === "node") return { node: point.node.id };
    return { sheet: FLOW_SHEET, id: edges.get(edgeId(point.link))?.drill };
  }
  function describe(point: SankeyPoint) {
    const id = point.kind === "node" ? point.node.id : point.link.target;
    const key = point.kind === "node" ? id : edgeId(point.link);
    const value = point.kind === "node" ? point.node.amountMinor : point.link.amountMinor;
    const last = amounts.get(key);
    return {
      name:
        point.kind === "node"
          ? name(id)
          : t("reports.sankey.link", { source: name(point.link.source), target: name(id) }),
      band: bands[id.split(":")[1] ?? ""] ?? "band-income",
      href: flowHref("/flow", {
        ...params,
        focus: point.kind === "link" ? edges.get(key)?.drill : null,
        ...target(point),
      }),
      share: total ? t("reports.flow.totalShare", { share: share.format(value / total) }) : "",
      change:
        last !== undefined && !selected && !coverage
          ? t("reports.flow.comparison", {
              change: formatAmount({ amountMinor: value - last, currency, locale }).text,
            })
          : t("reports.flow.noComparison"),
    };
  }
  const root = useRef<HTMLDivElement>(null);
  const remembered = view.links.find((edge) => edge.drill === params.focus);
  const focusId = remembered ? edgeId(remembered) : selected;
  async function navigate(point: SankeyPoint | null) {
    if (point?.kind === "link") {
      const focus = edges.get(edgeId(point.link))?.drill;
      if (!focus) return;
      await set({ focus }, { history: "replace" });
      // Next restores the opener's server query after a reload. Commit the focused report first.
      const opener = window.location.href;
      refresh.request();
      await refresh.wait();
      if (!root.current || window.location.href !== opener) return;
      await set({ sheet: FLOW_SHEET, id: focus });
    } else {
      await set({ node: point?.node.id ?? null, focus: null });
    }
  }
  useEffect(() => {
    const id = focusId;
    const chart = root.current;
    if (!id || !chart || params.sheet) return;

    const observer = new MutationObserver(focus);
    function focus() {
      const anchor = chart?.querySelector<SVGAElement>(`a[data-flow-id="${CSS.escape(id ?? "")}"]`);
      if (!anchor || document.querySelector('[role="dialog"]:not([hidden])')) return;
      observer.disconnect();
      anchor.focus({ preventScroll: true });
    }
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["hidden"],
    });
    focus();
    return () => observer.disconnect();
  }, [params.sheet, focusId]);
  const Renderer = custom ? Sankey : RechartsSankey;
  return (
    <div
      ref={root}
      className="min-w-0 space-y-3 max-md:[&_svg_a:not(:focus):not(:hover)_text]:hidden"
      data-renderer={custom ? "visx" : "recharts"}
    >
      {selected && (
        <nav aria-label={t("reports.flow.allocation")} className="flex items-center gap-2 text-sm">
          <Button size="sm" variant="link" onClick={() => void navigate(null)}>
            {t("reports.flow.full")}
          </Button>
          <span aria-hidden="true">/</span>
          <span aria-current="page">{name(selected)}</span>
        </nav>
      )}
      <ul
        className="flex flex-wrap gap-x-4 gap-y-1 text-xs md:hidden"
        aria-label={t("reports.flow.allocation")}
      >
        {view.nodes
          .filter((row) => row.column === "source" || row.column === "band")
          .map((row) => (
            <li key={row.id} className="inline-flex items-center gap-1.5">
              <span
                className="size-2 rounded-full"
                aria-hidden
                style={{
                  backgroundColor:
                    CHART_BAND_VARS[bands[row.id.split(":")[1] ?? ""] ?? "band-income"],
                }}
              />
              {name(row.id)}
            </li>
          ))}
      </ul>
      <Renderer
        nodes={view.nodes}
        links={view.links.map((link) => ({ ...link, transactionIds: [] }))}
        period={graph.period}
        basis={graph.basis}
        baseCurrency={currency}
        locale={locale}
        mask={mask}
        partial={!!coverage}
        coverage={coverage}
        describe={describe}
        onSelect={(point) => void navigate(point)}
        words={{
          summary: t("reports.flow.summary", {
            ...summary,
            amount: total === undefined ? t("status.notAvailable") : money(total),
          }),
          maskedSummary: t("reports.flow.masked", summary),
          masked: t("reports.sankey.hidden"),
          basis: summary.basis,
          source: t("reports.sankey.heading"),
          table: t("reports.sankey.table"),
          empty: t("reports.sankey.empty"),
          unavailable: t("status.notAvailable"),
          partial: t("status.partial"),
          surplus: t("reports.sankey.surplus"),
          drill: t("reports.sankey.drill"),
          drawer: t("reports.sankey.drawer"),
          instructions: t("reports.sankey.instructions"),
          columns: {
            date: t("reports.sankey.columns.date"),
            series: t("reports.sankey.columns.series"),
            value: t("reports.sankey.columns.value"),
            currency: t("reports.sankey.columns.currency"),
            basis: t("reports.sankey.columns.basis"),
            source: t("reports.sankey.columns.source"),
          },
        }}
      />
    </div>
  );
}
