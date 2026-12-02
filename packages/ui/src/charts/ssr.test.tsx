import { describe, expect, test } from "bun:test";

import { renderToStaticMarkup } from "react-dom/server";

import { BandBarChart } from "./chart-shell";
import type { ChartDatum } from "./data-table-twin";

const FIXTURE: readonly ChartDatum[] = [
  {
    id: "income",
    date: "2026-10-01",
    name: "Income",
    amountMinor: 325000,
    currency: { code: "GBP", exponent: 2 },
    basis: "accrual",
    source: "SSR check",
  },
  {
    id: "savings",
    date: "2026-10-01",
    name: "Savings",
    amountMinor: 85000,
    currency: { code: "GBP", exponent: 2 },
    basis: "accrual",
    source: "SSR check",
  },
];

const signedLabel = ({ amount, sign }: { amount: string; sign: "minus" | "plus" | "unsigned" }) =>
  sign === "minus" ? `minus ${amount}` : sign === "plus" ? `plus ${amount}` : amount;

describe("Recharts 3.x SSR contract (R7)", () => {
  test("responsive BandBarChart renders a sized .recharts-wrapper, pre-hydration skeleton, and DataTableTwin on the server", () => {
    const html = renderToStaticMarkup(
      <BandBarChart
        series={FIXTURE}
        summary="Allocation bands SSR test"
        locale="en-GB"
        signedLabel={signedLabel}
        heightPx={240}
      />,
    );
    expect(html).toContain("recharts-wrapper");
    expect(html).toMatch(/height:\s*240px/);
    expect(html).toContain('data-slot="chart-skeleton"');
    expect(html).toContain('data-slot="data-table-twin"');
    expect(html).toContain("3,250.00");
  });
});
