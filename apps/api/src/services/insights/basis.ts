import { defaultClassification } from "@sumdoor/ledger/accounts";
import { type SankeyQuery, sankeySchemas } from "@sumdoor/ledger/sankey";
import { z } from "zod";

const date = z.iso.date().refine((day) => !day.startsWith("0000-"));
export const SANKEY = sankeySchemas(z);
const basis = SANKEY.query.shape.basis;
const months = { month: 1, quarter: 3, year: 12 } as const;

export const REPORT_QUERY = z.union([
  z
    .strictObject({
      period: z.literal("custom").optional(),
      from: date,
      to: date,
      basis: basis.optional(),
    })
    .refine(({ from, to }) => from <= to),
  z.strictObject({
    period: z.enum(["month", "quarter", "year"]),
    from: date.optional(),
    basis: basis.optional(),
  }),
  z.strictObject({ period: z.literal("this_month").optional(), basis: basis.optional() }),
]);

export function resolvePeriod(input: unknown, today: string, preference: SankeyQuery["basis"]) {
  const query = REPORT_QUERY.parse(input);
  const selected = query.basis ?? preference;
  if ("to" in query) return { from: query.from, to: query.to, basis: selected };
  if (query.period === "this_month")
    return { from: today.slice(0, 8) + "01", to: today, basis: selected };
  const width = months[query.period ?? "month"];
  const anchor = "from" in query ? query.from : undefined;
  const start = new Date(date.parse(anchor ?? today));
  const month = Math.floor(start.getUTCMonth() / width) * width;
  start.setUTCMonth(anchor ? month : month - width, 1);
  const from = date.parse(start.toISOString().slice(0, 10));
  start.setUTCMonth(start.getUTCMonth() + width, 0);
  return { from, to: date.parse(start.toISOString().slice(0, 10)), basis: selected };
}

export function previousPeriod(
  { from, to, basis }: ReturnType<typeof resolvePeriod>,
  period: z.output<typeof REPORT_QUERY>["period"],
) {
  const start = new Date(from);
  const end = new Date(from);
  end.setUTCDate(0);
  if (period === "custom") {
    end.setTime(start.getTime() - 86400000);
    start.setTime(end.getTime() - (new Date(to).getTime() - start.getTime()));
  } else {
    start.setUTCMonth(
      start.getUTCMonth() - (period === "this_month" ? 1 : months[period ?? "month"]),
      1,
    );
    if (period === "this_month")
      end.setUTCDate(Math.min(end.getUTCDate(), new Date(to).getUTCDate()));
  }
  if (start.getUTCFullYear() < 1) return null;
  return { from: start.toISOString().slice(0, 10), to: end.toISOString().slice(0, 10), basis };
}

export function statementEvidence({ basis, rows, transfers, statements }: SankeyQuery) {
  if (basis === "accrual" || !statements?.length) return [];
  const payments = new Set(
    transfers?.filter((pair) => pair.kind === "cc_payment").map((pair) => pair.outflowId),
  );
  const payers = new Set<string>();
  for (const row of rows) {
    if (
      payments.has(row.id) &&
      (row.classification ?? defaultClassification(row.accountKind)) === "asset"
    )
      payers.add(row.id);
  }
  for (const { paymentId } of statements) {
    if (!payers.has(paymentId)) throw new RangeError("orphan Statement");
  }
  return statements;
}
