import { expect, mock, test } from "bun:test";

import type { AppRouter } from "@sumdoor/api/trpc";
import { enGB, selectClientMessages } from "@sumdoor/i18n";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createTRPCClient } from "@trpc/client";
import { createTRPCOptionsProxy } from "@trpc/tanstack-react-query";
import { createTranslator, NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";

import type { Graph } from "../../lib/search-params/flow";
import { TRPCProvider } from "../../trpc/client";
import { type ReportWidgetId, resolveHomeWidgets } from "../widgets/registry";
import { HomeGrid } from "./home-grid";
import { ReportCard } from "./report-card";

const t = createTranslator({ locale: "en-GB", messages: enGB });
mock.module("next-intl/server", () => ({ getTranslations: async () => t }));
const { WidgetSlot } = await import("../widgets/slot");

const dimensions = {
  period: { from: "2026-09-01", to: "2026-09-30" },
  basis: "accrual",
  baseCurrency: { code: "GBP", exponent: 2 },
  coverage: {
    status: "complete",
    reasons: [],
    countedRows: 2,
    omittedRows: 0,
    accounts: 1,
    coveredAccounts: 1,
    completeFrom: null,
  },
} satisfies Pick<Graph, "period" | "basis" | "baseCurrency" | "coverage">;

const graph: Graph = {
  ...dimensions,
  categories: [],
  merchants: [],
  impliedFxCostMinor: null,
  nodes: [
    { id: "source:income", column: "source", amountMinor: 500 },
    { id: "band:essential_regular", column: "band", amountMinor: 500 },
  ],
  links: [
    { source: "source:income", target: "band:essential_regular", amountMinor: 500, drill: "rent" },
  ],
  summary: {
    incomeMinor: 500,
    spendMinor: 500,
    sourcesMinor: 500,
    sinksMinor: 500,
    refundsMinor: 0,
    fromSavingsCreditMinor: 0,
    keptInAccountsMinor: 0,
    refundFxDeltaMinor: 0,
    bands: {
      essential_regular: 500,
      discretionary_irregular: 0,
      savings_investment: 0,
      fees_interest: 0,
      loan_principal: 0,
    },
  },
};

async function serverCard(id: ReportWidgetId) {
  const widget = resolveHomeWidgets().find((row) => row.id === id);
  if (!widget) throw new Error(id);
  const queryClient = new QueryClient();
  const trpcClient = createTRPCClient<AppRouter>({ links: [] });
  const { reports } = createTRPCOptionsProxy<AppRouter>({ client: trpcClient, queryClient });
  const input = { period: "month" } as const;
  queryClient.setQueryData(reports.sankey.queryKey(input), () => ({
    state: "ready" as const,
    data: graph,
  }));
  queryClient.setQueryData(reports.cashFlow.queryKey(input), {
    current: {
      state: "ready",
      data: { ...dimensions, summary: { incomeMinor: 300, spendMinor: 500, netMinor: -200 } },
    },
    previous: { state: "empty" },
  });
  queryClient.setQueryData(reports.spendingByCategory.queryKey(input), {
    current: {
      state: "ready",
      data: {
        ...dimensions,
        summary: { spendMinor: 500 },
        categories: [{ id: null, name: null, amountMinor: 500 }],
      },
    },
    previous: { state: "empty" },
  });
  const slot = await WidgetSlot({ widget: { ...widget, render: () => <ReportCard id={id} /> } });
  const html = renderToStaticMarkup(
    <NextIntlClientProvider locale="en-GB" timeZone="UTC" messages={selectClientMessages(enGB)}>
      <QueryClientProvider client={queryClient}>
        <TRPCProvider trpcClient={trpcClient} queryClient={queryClient}>
          <HomeGrid
            initial={[{ id, span: widget.defaultSpan, hidden: false }]}
            cards={[{ ...widget, title: t(widget.titleKey), slot }]}
          >
            {null}
          </HomeGrid>
        </TRPCProvider>
      </QueryClientProvider>
    </NextIntlClientProvider>,
  );
  const article = html.match(/<article\b.*?<\/article>/s)?.[0];
  if (!article) throw new Error("Missing report card");
  return article;
}

for (const id of ["money_flow", "cash_flow", "spending_by_category", "month_on_month"] as const) {
  test(`[control:HOME-SSR] ${id} reserves space and serves the table before hydration`, async () => {
    const html = await serverCard(id);
    expect(html).toContain('style="height:280px"');
    expect(html).toContain('data-slot="data-table-twin"');
    expect(html).not.toContain("<svg");
    expect(html).toContain('data-slot="skeleton"');
    expect(html).not.toContain('data-slot="band-bar"');
    expect(html).not.toContain('data-slot="report-bar"');
  });
}

for (const [id, title] of [
  ["money_flow", "Money flow"],
  ["cash_flow", "Cash flow"],
  ["spending_by_category", "Spending by category"],
  ["month_on_month", "Month on month"],
] as const) {
  test(`[control:HOME-NAMES] ${title} names its figure and table`, async () => {
    const html = await serverCard(id);
    expect(html.match(/<figure[^>]*aria-label="([^"]+)"/)?.[1]).toBe(title);
    expect(html.match(/aria-label="Data table: ([^"]+)"/)?.[1]).toBe(title);
    expect(html).toContain(`<span class="sr-only">${title}</span>`);
  });
}

test("[control:HOME-SIGN] the cash flow summary shows and announces a negative net amount", async () => {
  const html = await serverCard("cash_flow");
  const summary = html.match(/<ul\b.*?<\/ul>/s)?.[0];
  expect(summary).toContain('aria-hidden="true">−£2.00</span>');
  expect(summary).toContain('class="sr-only select-none">minus £2.00</span>');
  expect(summary).not.toContain("-£2.00");
});
