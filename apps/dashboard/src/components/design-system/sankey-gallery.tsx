"use client";

import { SOURCE_LOCALE } from "@sumdoor/i18n/locales";
import type { SankeyProps as ReportGraph } from "@sumdoor/ledger/sankey";
import market from "@sumdoor/supabase/seed/owner-market.json" with { type: "json" };
import { formatAmount } from "@sumdoor/ui/components/amount";
import { Button } from "@sumdoor/ui/components/button";
import { RechartsSankey, Sankey, type SankeyPoint, type SankeyProps } from "@sumdoor/ui/sankey";
import { useTranslations } from "next-intl";
import { useState } from "react";

const incomeMinor = 300000;
const { currency } = market;
const salary = "source:income:salary";
const essential = "band:essential_regular";
const flexible = "band:discretionary_irregular";
const kept = "band:kept_in_accounts";
const rent = "category:essential_regular:rent";
const food = "category:discretionary_irregular:food";

const months = [
  {
    from: "2026-08-01",
    to: "2026-08-31",
    rent: 180000,
    food: 120000,
    kept: 0,
    shares: ["60%", "40%", "0%"],
    changes: ["+5%", "−5%", "0%"],
  },
  {
    from: "2026-09-01",
    to: "2026-09-30",
    rent: 150000,
    food: 90000,
    kept: 60000,
    shares: ["50%", "30%", "20%"],
    changes: [
      "−17%",
      "−25%",
      formatAmount({ amountMinor: 60000, currency, locale: SOURCE_LOCALE }).text,
    ],
  },
  {
    from: "2026-10-01",
    to: "2026-10-31",
    rent: 150000,
    food: 60000,
    kept: 90000,
    shares: ["50%", "20%", "30%"],
    changes: ["0%", "−33%", "+50%"],
  },
] as const;

function example(month: (typeof months)[number]): ReportGraph {
  return {
    period: { from: month.from, to: month.to },
    basis: "accrual",
    mask: false,
    partial: false,
    nodes: (
      [
        { id: salary, column: "source", amountMinor: incomeMinor },
        { id: essential, column: "band", amountMinor: month.rent },
        { id: flexible, column: "band", amountMinor: month.food },
        { id: kept, column: "band", amountMinor: month.kept },
        { id: rent, column: "category", amountMinor: month.rent },
        { id: food, column: "category", amountMinor: month.food },
      ] satisfies ReportGraph["nodes"]
    ).filter((node) => node.amountMinor > 0),
    links: [
      { source: salary, target: essential, amountMinor: month.rent, transactionIds: ["rent"] },
      { source: salary, target: flexible, amountMinor: month.food, transactionIds: ["food"] },
      { source: salary, target: kept, amountMinor: month.kept, transactionIds: ["salary"] },
      { source: essential, target: rent, amountMinor: month.rent, transactionIds: ["rent"] },
      { source: flexible, target: food, amountMinor: month.food, transactionIds: ["food"] },
    ].filter((link) => link.amountMinor > 0),
  };
}

export function SankeyGallery() {
  const t = useTranslations("reports.sankey");
  const [month, setMonth] = useState<(typeof months)[number]>(months[2]);
  const [selection, setSelection] = useState<SankeyPoint | null>(null);
  const names = [t("august"), t("september"), t("october")];
  const monthName = names[months.indexOf(month)] ?? t("october");
  const { shares, changes } = month;
  const details = new Map<
    string,
    {
      name: string;
      band: ReturnType<SankeyProps["describe"]>["band"];
      share: string;
      change: string;
    }
  >([
    [salary, { name: t("salary"), band: "band-income", share: "100%", change: "0%" }],
    [
      essential,
      { name: t("essential"), band: "band-essential", share: shares[0], change: changes[0] },
    ],
    [
      flexible,
      { name: t("flexible"), band: "band-discretionary", share: shares[1], change: changes[1] },
    ],
    [kept, { name: t("kept"), band: "band-kept", share: shares[2], change: changes[2] }],
    [rent, { name: t("rent"), band: "band-essential", share: shares[0], change: changes[0] }],
    [food, { name: t("food"), band: "band-discretionary", share: shares[1], change: changes[1] }],
  ]);
  function detail(id: string) {
    const item = details.get(id);
    if (!item) throw new Error("Unknown gallery node");
    return item;
  }
  function describe(point: SankeyPoint) {
    const target = detail(point.kind === "node" ? point.node.id : point.link.target);
    return {
      ...target,
      name:
        point.kind === "node"
          ? target.name
          : t("link", { source: detail(point.link.source).name, target: target.name }),
      share: t("share", { share: target.share }),
      change: t("change", { delta: target.change }),
      href:
        point.kind === "node"
          ? "#allocation-" + point.node.id
          : "#transactions-" + point.link.transactionIds.join(","),
    };
  }
  const props = (renderer: string): SankeyProps => ({
    ...example(month),
    locale: SOURCE_LOCALE,
    baseCurrency: currency,
    describe,
    onSelect: setSelection,
    words: {
      summary: t("summary", {
        renderer,
        month: monthName,
        amount: formatAmount({
          amountMinor: incomeMinor,
          currency,
          locale: SOURCE_LOCALE,
          sign: "never",
        }).text,
      }),
      maskedSummary: t("maskedSummary", { renderer, month: monthName }),
      masked: t("hidden"),
      basis: t("accrual"),
      source: t("example"),
      table: t("table"),
      empty: t("empty"),
      unavailable: t("unavailable"),
      partial: t("partial"),
      surplus: t("surplus"),
      drill: t("drill"),
      drawer: t("drawer"),
      instructions: t("instructions"),
      columns: {
        date: t("columns.date"),
        series: t("columns.series"),
        value: t("columns.value"),
        currency: t("columns.currency"),
        basis: t("columns.basis"),
        source: t("columns.source"),
      },
    },
  });
  return (
    <section
      aria-labelledby="gallery-sankey-heading"
      className="space-y-4"
      data-testid="sankey-gallery"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="gallery-sankey-heading" className="text-base font-medium">
          {t("heading")}
        </h2>
        <div className="flex gap-1">
          {months.map((value, index) => (
            <Button
              key={value.from}
              type="button"
              size="sm"
              variant={value === month ? "outline" : "ghost"}
              aria-pressed={value === month}
              onClick={() => {
                setMonth(value);
                setSelection(null);
              }}
            >
              {names[index]}
            </Button>
          ))}
        </div>
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        <div className="min-w-0 space-y-2">
          <h3 className="text-sm font-medium">{t("primary")}</h3>
          <Sankey {...props(t("primary"))} />
        </div>
        <div className="min-w-0 space-y-2">
          <h3 className="text-sm font-medium">{t("fallback")}</h3>
          <RechartsSankey {...props(t("fallback"))} />
        </div>
      </div>
      <output className="text-sm">
        {selection && t("selected", { name: describe(selection).name })}
      </output>
    </section>
  );
}
