import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { renderToStaticMarkup } from "react-dom/server";

import { BandBarChart, ChartShell, shouldAnimateChart } from "./chart-shell";
import { type ChartDatum, DataTableTwin, type DataTableTwinColumns } from "./data-table-twin";
import {
  ALLOWED_CHART_PAINTS,
  CHART_OVERFLOW_VAR,
  CHART_SERIES_VARS,
  seriesColor,
} from "./palette";

const SAMPLE_SERIES: readonly ChartDatum[] = [
  {
    id: "income",
    date: "2026-10-01",
    name: "Income",
    amountMinor: 420000,
    currency: { code: "GBP", exponent: 2 },
    basis: "accrual",
    source: "Synthetic fixture",
  },
  {
    id: "essential",
    date: "2026-10-01",
    name: "Essential",
    amountMinor: -185000,
    currency: { code: "GBP", exponent: 2 },
    basis: "accrual",
    source: "Synthetic fixture",
  },
];

const signedLabel = ({ amount, sign }: { amount: string; sign: "minus" | "plus" | "unsigned" }) =>
  sign === "minus" ? `minus ${amount}` : sign === "plus" ? `plus ${amount}` : amount;

const COLUMNS: DataTableTwinColumns = {
  date: "Datum",
  series: "Reihe",
  value: "Wert",
  currency: "Währung",
  basis: "Basis",
  source: "Quelle",
};

const valueCells = (html: string) =>
  [
    ...html.matchAll(
      /<span data-slot="amount" class="([^"]*)"[^>]*><span aria-hidden="true">([^<]*)<\/span><span[^>]*>([^<]*)</g,
    ),
  ].map(([, classes, visible, hidden]) => ({
    visible,
    hidden,
    inflow: classes?.split(" ").includes("text-inflow"),
  }));

const headerCells = (html: string) =>
  [...html.matchAll(/<th [^>]*>([^<]*)</g)].map(([, text]) => text);

describe("charts kit [control:chart-kit]", () => {
  test("seriesColor maps indices 0..7 to chart-1..8 and folds index 8+ into --band-kept", () => {
    for (const [index, expected] of CHART_SERIES_VARS.entries()) {
      expect(seriesColor(index)).toBe(expected);
      expect(ALLOWED_CHART_PAINTS.has(seriesColor(index))).toBe(true);
    }
    expect(seriesColor(8)).toBe(CHART_OVERFLOW_VAR);
    expect(seriesColor(15)).toBe(CHART_OVERFLOW_VAR);
    expect(() => seriesColor(-1)).toThrow(RangeError);
  });

  test("ChartShell renders DataTableTwin, sets accessible summary name, and omits role='img'", () => {
    const html = renderToStaticMarkup(
      <BandBarChart
        series={SAMPLE_SERIES}
        summary="Monthly cash allocation across bands in GBP"
        locale="en-GB"
        signedLabel={signedLabel}
      />,
    );
    expect(html).toContain('data-slot="chart-shell"');
    expect(html).toMatch(/aria-label="Monthly cash allocation across bands in GBP"/);
    expect(html).toContain('data-slot="data-table-twin"');
    expect(html).toContain("Income");
    expect(html).toContain("Essential");
    expect(html).toContain("minus £1,850.00");
    expect(html).not.toContain('role="img"');
  });

  test("DataTableTwin shows flows with a sign by default and balances with a minus only", () => {
    const twin = (sign?: "negative") =>
      renderToStaticMarkup(
        <DataTableTwin
          series={SAMPLE_SERIES}
          summary="Balances in GBP"
          locale="en-GB"
          signedLabel={signedLabel}
          sign={sign}
        />,
      );
    expect(valueCells(twin())).toEqual([
      { visible: "+£4,200.00", hidden: "plus £4,200.00", inflow: true },
      { visible: "-£1,850.00", hidden: "minus £1,850.00", inflow: false },
    ]);
    expect(valueCells(twin("negative"))).toEqual([
      { visible: "£4,200.00", hidden: "£4,200.00", inflow: false },
      { visible: "-£1,850.00", hidden: "minus £1,850.00", inflow: false },
    ]);
  });

  test("the compact caption separates the summary from the date heading", () => {
    const html = renderToStaticMarkup(
      <DataTableTwin
        compact
        series={SAMPLE_SERIES}
        summary="Cash flow of £3,000.00."
        locale="en-GB"
        signedLabel={signedLabel}
        columns={{ ...COLUMNS, date: "Period end" }}
      />,
    );
    const caption = /<caption[^>]*>(.*?)<\/caption>/.exec(html)?.[1];
    expect(caption?.replace(/<[^>]+>/g, "")).toContain("£3,000.00. Period end");
  });

  test("ChartShell gives its twin the sign and the column names of the caller", () => {
    const shell = (props: { sign?: "negative"; twinColumns?: DataTableTwinColumns }) =>
      renderToStaticMarkup(
        <ChartShell
          series={SAMPLE_SERIES}
          summary="Balances in GBP"
          locale="en-GB"
          signedLabel={signedLabel}
          {...props}
        >
          {() => <div />}
        </ChartShell>,
      );
    const custom = shell({ sign: "negative", twinColumns: COLUMNS });
    expect(headerCells(custom)).toEqual(["Datum", "Reihe", "Wert", "Währung", "Basis", "Quelle"]);
    expect(valueCells(custom).map(({ visible }) => visible)).toEqual(["£4,200.00", "-£1,850.00"]);
    const plain = shell({});
    expect(headerCells(plain)).toEqual(["Date", "Series", "Value", "Currency", "Basis", "Source"]);
    expect(valueCells(plain).map(({ visible }) => visible)).toEqual(["+£4,200.00", "-£1,850.00"]);
  });

  test("the scroll region of the twin takes focus and has a name that differs from its chart", () => {
    const html = renderToStaticMarkup(
      <ChartShell
        series={SAMPLE_SERIES}
        summary="Balances in GBP"
        locale="en-GB"
        signedLabel={signedLabel}
        twinHeading="Datentabelle"
      >
        {() => <div />}
      </ChartShell>,
    );
    expect(html).toMatch(/<section data-slot="chart-shell" aria-label="Balances in GBP"/);
    const container = /<div data-slot="table-container"[^>]*>/.exec(html)?.[0] ?? "";
    expect(container).toContain('tabindex="0"');
    expect(container).toContain('role="region"');
    expect(container).toMatch(/ aria-label="Datentabelle: Balances in GBP"/);
  });

  test("ChartShell rejects an empty summary", () => {
    expect(() =>
      renderToStaticMarkup(
        <ChartShell series={SAMPLE_SERIES} summary="   " locale="en-GB" signedLabel={signedLabel}>
          {() => <div />}
        </ChartShell>,
      ),
    ).toThrow("ChartShell requires a non-empty summary");
  });

  test("reduced-motion and first-paint motion guard disables tweening", () => {
    expect(shouldAnimateChart({ isFirstPaint: true, prefersReducedMotion: false })).toBe(false);
    expect(shouldAnimateChart({ isFirstPaint: false, prefersReducedMotion: true })).toBe(false);
    expect(shouldAnimateChart({ isFirstPaint: true, prefersReducedMotion: true })).toBe(false);
    expect(shouldAnimateChart({ isFirstPaint: false, prefersReducedMotion: false })).toBe(true);
  });

  test("charts and Sankey paint only with charts/palette.ts", () => {
    const files = [".", "../sankey"]
      .flatMap((dir) =>
        readdirSync(join(import.meta.dir, dir), { recursive: true, encoding: "utf8" }).map((name) =>
          join(dir, name),
        ),
      )
      .filter((name) => /\.(?:ts|tsx)$/.test(name) && !name.includes(".test."));
    const bad: string[] = [];
    for (const file of files) {
      const source = readFileSync(join(import.meta.dir, file), "utf8");
      for (const match of source.matchAll(/var\((--[a-z0-9-]+)\)/g)) {
        const token = match[0];
        if (token !== "var(--radius)" && !ALLOWED_CHART_PAINTS.has(token)) {
          bad.push(`${file}: ${token}`);
        }
      }
      if (/#[0-9a-f]{3,8}\b/i.test(source)) {
        bad.push(`${file}: raw hex paint`);
      }
    }
    expect(bad).toEqual([]);
  });
});
