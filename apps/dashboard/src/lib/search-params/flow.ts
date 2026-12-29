import type { AppRouter } from "@sumdoor/api/trpc";
import type { inferRouterInputs, inferRouterOutputs } from "@trpc/server";
import {
  createParser,
  createSerializer,
  type inferParserType,
  parseAsBoolean,
  parseAsString,
  parseAsStringLiteral,
} from "nuqs/server";

import { isLedgerDate } from "./transactions";

export const FLOW_SHEET = "flow";
const periods = ["month", "quarter", "year", "custom"] as const;
const day = createParser({
  parse: (value) => (isLedgerDate(value) ? value : null),
  serialize: (value: string) => value,
});
export const FLOW_PARAMS = {
  period: parseAsStringLiteral(periods),
  from: day,
  to: day,
  basis: parseAsStringLiteral(["accrual", "cash"] as const),
  node: parseAsString,
  focus: parseAsString,
  sheet: parseAsString,
  id: parseAsString,
  mask: parseAsBoolean.withDefault(false),
};
export const flowHref = createSerializer(FLOW_PARAMS);
export type FlowParams = inferParserType<typeof FLOW_PARAMS>;
export type FlowRead = inferRouterOutputs<AppRouter>["reports"]["sankey"];
export type Graph = Extract<FlowRead, { state: "ready" }>["data"];
export type Period = NonNullable<FlowParams["period"]>;

export function periodOf({ period, from, to }: FlowParams): Period {
  return period ?? (from && to ? "custom" : "month");
}

export function flowQuery(params: FlowParams) {
  const { from, to, basis } = params;
  const period = periodOf(params);
  const range =
    period === "custom"
      ? from && to && from <= to
        ? { from, to }
        : {}
      : { period, ...(from ? { from } : {}) };
  return {
    ...range,
    ...(basis ? { basis } : {}),
  } satisfies inferRouterInputs<AppRouter>["reports"]["sankey"];
}

export function movePeriod(period: Period, { from, to }: Graph["period"], direction: -1 | 1) {
  const start = new Date(from);
  const end = new Date(to);
  if (period === "custom") {
    const shift = direction * (end.getTime() - start.getTime() + 86400000);
    start.setTime(start.getTime() + shift);
    end.setTime(end.getTime() + shift);
  } else {
    const months = { month: 1, quarter: 3, year: 12 }[period];
    start.setUTCMonth(start.getUTCMonth() + direction * months, 1);
    end.setTime(start.getTime());
    end.setUTCMonth(start.getUTCMonth() + months, 0);
  }
  const first = start.toISOString().split("T")[0];
  const last = end.toISOString().split("T")[0];
  return first && last && isLedgerDate(first) && isLedgerDate(last)
    ? { from: first, to: last }
    : null;
}
