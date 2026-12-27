import type { Meta, StoryObj } from "@storybook/react-vite";
import { SOURCE_LOCALE } from "@sumdoor/i18n/locales";
import owner from "@sumdoor/supabase/seed/owner-market.json" with { type: "json" };

import { BandBarChart } from "../charts/chart-shell";
import type { ChartDatum } from "../charts/data-table-twin";

const signedLabel = ({ amount, sign }: { amount: string; sign: "minus" | "plus" | "unsigned" }) =>
  sign === "minus" ? `minus ${amount}` : sign === "plus" ? `plus ${amount}` : amount;

const SERIES: readonly ChartDatum[] = [
  {
    id: "income",
    date: "2026-10-01",
    name: "Income",
    amountMinor: 420000,
    currency: owner.currency,
    basis: "accrual",
    source: "Gallery fixture",
  },
  {
    id: "essential",
    date: "2026-10-01",
    name: "Essential",
    amountMinor: 165000,
    currency: owner.currency,
    basis: "accrual",
    source: "Gallery fixture",
  },
  {
    id: "discretionary",
    date: "2026-10-01",
    name: "Discretionary",
    amountMinor: 78000,
    currency: owner.currency,
    basis: "accrual",
    source: "Gallery fixture",
  },
  {
    id: "savings",
    date: "2026-10-01",
    name: "Savings",
    amountMinor: 120000,
    currency: owner.currency,
    basis: "accrual",
    source: "Gallery fixture",
  },
];

const meta: Meta<typeof BandBarChart> = {
  title: "Charts/BandBarChart",
  component: BandBarChart,
};

export default meta;
type Story = StoryObj<typeof BandBarChart>;

export const Default: Story = {
  render: () => (
    <BandBarChart
      series={SERIES}
      summary={`Monthly allocation by band in ${owner.currency.code}`}
      locale={SOURCE_LOCALE}
      signedLabel={signedLabel}
    />
  ),
};
