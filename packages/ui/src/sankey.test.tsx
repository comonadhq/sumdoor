import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { parseSync } from "oxc-parser";
import { renderToStaticMarkup } from "react-dom/server";

import { ChartShell, shouldAnimateChart } from "./charts/chart-shell";
import { RechartsSankey, Sankey, type SankeyProps } from "./sankey";
import { PrimaryLayout, topology } from "./sankey/layouts";
import { adjacentIds, canToggleMask, flowSeries, layoutData, nextStop } from "./sankey/view";

test("[control:S3-MASK] ChartShell masks the twin and its accessible amount", () => {
  const html = renderToStaticMarkup(
    <ChartShell
      series={[
        {
          id: "income",
          name: "Income",
          date: "2026-10-01",
          amountMinor: 345600,
          currency: { code: "GBP", exponent: 2 },
          basis: "cash",
          source: "Example",
        },
      ]}
      locale="en-GB"
      signedLabel={({ amount }) => amount}
      summary="October"
      mask
      maskedLabel="Hidden amount"
    >
      {() => null}
    </ChartShell>,
  );
  expect(html).not.toContain("3,456");
  expect(html).toContain("Hidden amount");
});

const example: SankeyProps = {
  nodes: [
    { id: "source:income", column: "source", amountMinor: 345600 },
    { id: "band:kept_in_accounts", column: "band", amountMinor: 345600 },
  ],
  links: [
    {
      source: "source:income",
      target: "band:kept_in_accounts",
      amountMinor: 345600,
      transactionIds: ["synthetic"],
    },
  ],
  period: { from: "2026-10-01", to: "2026-10-31" },
  basis: "cash",
  mask: false,
  partial: false,
  baseCurrency: { code: "GBP", exponent: 2 },
  locale: "en-GB",
  describe: (point) => ({
    name:
      point.kind === "link"
        ? "Income to surplus"
        : point.node.column === "source"
          ? "Income"
          : "Kept in accounts",
    href: point.kind === "link" ? "/transactions?drawer=synthetic" : "/flow?node=" + point.node.id,
    band: "band-kept",
    share: "100% of income",
    change: "Up 2%",
  }),
  words: {
    summary: "October cash flows of £3,456.00",
    maskedSummary: "Hidden October cash flows",
    masked: "Hidden amount",
    basis: "Cash",
    source: "Example",
    table: "Table",
    columns: {
      date: "Date",
      series: "Flow",
      value: "Amount",
      currency: "Currency",
      basis: "Basis",
      source: "Source",
    },
    empty: "No money moved in this period.",
    unavailable: "Not available",
    partial: "Partial",
    surplus: "Money that stayed in your current accounts this period.",
    drill: "Show details",
    drawer: "View transactions",
    instructions: "Use arrows to explore.",
  },
  onSelect: () => {},
};

test("[control:S3-SSR] both islands reserve space before hydration and serve the same complete twin", () => {
  const [primary, fallback] = [Sankey, RechartsSankey].map((Renderer) => {
    const html = renderToStaticMarkup(<Renderer {...example} />);
    expect(html).toMatch(/<section [^>]*aria-label="October cash flows of £3,456\.00"/);
    expect(html).toContain('data-slot="chart-skeleton"');
    expect(html).toMatch(/data-slot="chart-canvas"[^>]*height:([0-9]+)px/);
    expect(html).not.toContain("<svg");
    for (const name of ["Income", "Kept in accounts", "Income to surplus"])
      expect(html).toContain(">" + name + "<");
    expect(html.match(/data-slot="amount"/g)).toHaveLength(3);
    const masked = renderToStaticMarkup(<Renderer {...example} mask />);
    expect(masked).not.toMatch(/3,456|345600|100% of income|Up 2%/);
    expect(masked).toContain("Hidden October cash flows");
    expect(masked.match(/Hidden amount/g)).toHaveLength(3);
    return html;
  });
  expect(fallback).toMatch(/recharts-wrapper[^>]+width:\d+px;height:\d+px/);
  expect(primary?.split("<details")[1]).toBe(fallback?.split("<details")[1]);
});

test.each([
  ["50% of income", "", "50% of income"],
  ["", "", ""],
  ["", "Up 2%", "Up 2%"],
])(
  "flowSeries omits empty comparison parts for share %p and change %p",
  (share, change, expected) => {
    const [income] = flowSeries(
      { ...example, describe: (point) => ({ ...example.describe(point), share, change }) },
      false,
    );
    expect(income?.comparison).toBe(expected);
  },
);

test("[control:S3-NAV] one stop follows focus across nodes and drawer links, then wraps", () => {
  const rows = flowSeries(example, false);
  expect(rows.map((row) => row.id)).toEqual([
    "source:income",
    "band:kept_in_accounts",
    '["source:income","band:kept_in_accounts"]',
  ]);
  expect(nextStop("ArrowLeft", 0, 3)).toBe(2);
  expect(nextStop("ArrowDown", 2, 3)).toBe(0);
  expect(nextStop("Tab", 0, 3)).toBeUndefined();
  const link = rows[2];
  if (!link) throw new Error("Missing drawer link");
  expect(adjacentIds(link, example.links)).toEqual(new Set(rows.map((row) => row.id)));
  expect(link.href).toBe("/transactions?drawer=synthetic");
  expect(link.label).toContain("£3,456.00 · 100% of income · Up 2%");
  expect(link.surplus).toBe("Money that stayed in your current accounts this period.");
  const masked = flowSeries(example, true);
  expect(masked.map((row) => row.amount)).toEqual([
    "Hidden amount",
    "Hidden amount",
    "Hidden amount",
  ]);
  expect(masked.map((row) => row.label).join()).not.toMatch(/3,456|100%|2%/);
  for (const stop of rows) {
    const markup = renderToStaticMarkup(
      <PrimaryLayout
        rows={rows}
        width={480}
        animate={false}
        stop={stop.id}
        adjacent={undefined}
        onKeyDown={() => {}}
        onBlur={() => {}}
        onHover={() => {}}
        onFocus={() => {}}
        onSelect={() => {}}
      />,
    );
    expect(markup.match(/tabindex="0"/g)).toHaveLength(1);
    expect(markup).toContain(`href="${stop.href}"`);
    expect(markup).not.toMatch(/NaN|Infinity|stroke-width="-|opacity="0"/);
  }
});

test("[control:S3-MASK-KEY] m ignores modified keys, text editing and open dialogs", () => {
  const key = {
    key: "m",
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    repeat: false,
    defaultPrevented: false,
    isComposing: false,
  };
  const clear = { querySelector: () => null };
  expect(canToggleMask(key, null, clear)).toBe(true);
  expect(canToggleMask({ ...key, ctrlKey: true }, null, clear)).toBe(false);
  expect(canToggleMask({ ...key, isComposing: true }, null, clear)).toBe(false);
  const matching = {
    closest: () => {
      throw new Error("should ignore other keys");
    },
  };
  expect(canToggleMask({ ...key, key: "n" }, matching, clear)).toBe(false);
  for (const selector of ["input", "textarea", "[contenteditable]", '[role="dialog"]']) {
    const target = { closest: (query: string) => (query.includes(selector) ? {} : null) };
    expect(canToggleMask(key, target, clear)).toBe(false);
  }
  expect(canToggleMask(key, null, { querySelector: () => ({}) })).toBe(false);
});

test("[control:S3-COVERAGE] show coverage and keep missing reports distinct from empty periods", () => {
  for (const Renderer of [Sankey, RechartsSankey]) {
    const empty = { ...example, nodes: [], links: [] };
    const noRows = renderToStaticMarkup(<Renderer {...empty} />);
    expect(noRows).toContain("No money moved in this period.");
    const missing = renderToStaticMarkup(
      <Renderer {...empty} unavailable coverage="Missing rate" />,
    );
    expect(missing).toContain("Not available");
    expect(missing).toContain("Missing rate");
    expect(missing).not.toMatch(/£|No money moved/);
    const partial = renderToStaticMarkup(
      <Renderer {...example} partial coverage="2 of 5 accounts synced" />,
    );
    expect(partial).toContain("Partial");
    expect(partial).toContain("2 of 5 accounts synced");
    expect(partial).toContain("£3,456.00");
  }
});

test("[control:S3-MOTION] only amount changes preserve topology and only later paints can move", () => {
  const rows = flowSeries(example, false);
  expect(topology(rows)).toBe(
    topology(rows.map((row) => ({ ...row, amountMinor: 100 })).reverse()),
  );
  expect(topology(rows)).not.toBe(topology(rows.slice(0, 2)));
  expect(shouldAnimateChart({ isFirstPaint: true, prefersReducedMotion: false })).toBe(false);
  expect(shouldAnimateChart({ isFirstPaint: false, prefersReducedMotion: true })).toBe(false);
  expect(shouldAnimateChart({ isFirstPaint: false, prefersReducedMotion: false })).toBe(true);
});

test("[control:S3-CYCLE] a netted transfer cycle leaves just its forward allocation", () => {
  const rows = flowSeries(
    {
      ...example,
      nodes: [
        { id: "source:from_savings_credit", column: "source", amountMinor: 50 },
        { id: "band:savings_investment", column: "band", amountMinor: 50 },
      ],
      links: [
        {
          source: "source:from_savings_credit",
          target: "band:savings_investment",
          transactionIds: ["A-B", "B-C", "C-A"],
          amountMinor: 50,
        },
      ],
    },
    false,
  );
  const { nodes, links } = layoutData(rows);
  expect(nodes.map((n) => n.row.id)).toEqual([
    "source:from_savings_credit",
    "band:savings_investment",
  ]);
  expect(links.map(({ source, target, value }) => [source, target, value])).toEqual([[0, 1, 50]]);
  expect(() => layoutData(rows.slice(1))).toThrow("Unknown Sankey node");
});

function clientIsland(file: string, source: string) {
  const parsed = parseSync(file, source);
  if (parsed.errors.length) throw new Error(file + " failed to parse");
  const imports = [
    ...parsed.module.staticImports.map((i) => i.moduleRequest.value),
    ...parsed.module.staticExports.flatMap((e) => e.entries.map((i) => i.moduleRequest?.value)),
    ...parsed.module.dynamicImports.map(({ moduleRequest: r }) =>
      source.slice(r.start + 1, r.end - 1),
    ),
  ];
  if (
    !imports.some(
      (name) => name && /^(?:@visx\/sankey|d3-sankey|motion|recharts)(?:\/|$)/.test(name),
    )
  )
    return true;
  const first = parsed.program.body[0];
  return first?.type === "ExpressionStatement" && first.directive === "use client";
}

test("[control:S3-CLIENT] Sankey imports including subpaths require a leading client directive", () => {
  for (const lib of ["@visx/sankey", "d3-sankey", "motion", "motion/react", "@visx/sankey/lib"]) {
    expect(clientIsland("probe.ts", `import "${lib}"`)).toBe(false);
    expect(clientIsland("probe.ts", `import("${lib}")`)).toBe(false);
    expect(clientIsland("probe.ts", `"use client"; import "${lib}"`)).toBe(true);
  }
  const cwd = join(import.meta.dir, "sankey");
  const files = [...new Bun.Glob("**/*.{ts,tsx,mts,cts,js,jsx}").scanSync({ cwd })];
  expect(files).toContain("layouts.tsx");
  for (const file of files)
    expect(clientIsland(file, readFileSync(join(cwd, file), "utf8")), file).toBe(true);
});
