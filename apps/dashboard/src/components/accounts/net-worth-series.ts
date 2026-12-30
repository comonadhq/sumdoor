import type { ChartDatum } from "@sumdoor/ui/charts/data-table-twin";

import type { NetWorth } from "./door-types";

export type Day = NonNullable<NetWorth["series"]>[number];
type Position = Exclude<Day, { state: "not_available" }>;
type Point = { readonly date: string; readonly time: number };

export type PlotPoint = Point & {
  readonly assets: number | null;
  readonly debt: number | null;
  readonly net: number | null;
};

export function hatchedShare({ asOf, from, earliestCompleteFrom }: NetWorth): number {
  if (!earliestCompleteFrom || earliestCompleteFrom > asOf) return 1;
  if (earliestCompleteFrom <= from) return 0;
  const start = Date.parse(from);
  return (Date.parse(earliestCompleteFrom) - start) / (Date.parse(asOf) - start);
}

export function datedSeries(data: NetWorth, accountId?: string): PlotPoint[] {
  return (data.series ?? []).map((day) => {
    const point = { date: day.date, time: Date.parse(day.date) };
    if (day.state === "not_available") return { ...point, assets: null, debt: null, net: null };
    return {
      ...point,
      assets: day.assetsMinor,
      debt: -day.liabilitiesMinor,
      net:
        accountId === undefined
          ? day.netWorthMinor
          : (day.accounts?.find((row) => row.accountId === accountId)?.amountMinor ?? null),
    };
  });
}

export function tableSeries(
  data: NetWorth,
  currency: ChartDatum["currency"],
  names: { net: string; assets: string; debt: string; current: string; accounts: string },
  describe: (day: Position) => Pick<ChartDatum, "source" | "basis">,
  compact: boolean,
): ChartDatum[] {
  const rows: ChartDatum[] = [];
  for (const day of data.series ?? []) {
    if (day.state === "not_available") continue;
    const row = { date: day.date, currency, ...describe(day) };
    rows.push({ ...row, id: day.date, name: names.net, amountMinor: day.netWorthMinor });
    if (!compact) {
      rows.push(
        { ...row, id: day.date + "-assets", name: names.assets, amountMinor: day.assetsMinor },
        { ...row, id: day.date + "-debt", name: names.debt, amountMinor: day.liabilitiesMinor },
      );
    }
  }
  if (!rows.length && compact) {
    rows.push({
      id: "current",
      date: data.asOf,
      currency,
      name: names.net,
      amountMinor: data.total.amountMinor,
      basis: names.current,
      source: names.accounts,
    });
  }
  return rows;
}
