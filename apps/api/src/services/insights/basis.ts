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
  z.strictObject({ basis: basis.optional() }),
]);

export function resolvePeriod(input: unknown, today: string, preference: SankeyQuery["basis"]) {
  const query = REPORT_QUERY.parse(input);
  const selected = query.basis ?? preference;
  if ("to" in query) return { from: query.from, to: query.to, basis: selected };
  const width = "period" in query ? months[query.period] : months.month;
  const anchor = "from" in query ? query.from : undefined;
  const start = new Date(date.parse(anchor ?? today));
  const month = Math.floor(start.getUTCMonth() / width) * width;
  start.setUTCMonth(anchor ? month : month - width, 1);
  const from = date.parse(start.toISOString().slice(0, 10));
  start.setUTCMonth(start.getUTCMonth() + width, 0);
  return { from, to: date.parse(start.toISOString().slice(0, 10)), basis: selected };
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
