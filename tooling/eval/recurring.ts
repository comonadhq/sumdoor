import { isDeepStrictEqual } from "node:util";

import { z } from "zod";

import merchants from "../../packages/recurring/goldens/merchants.json";
import migration from "../../packages/recurring/goldens/migration.json";
import { detect, type HistoryRow, type Series } from "../../packages/recurring/src";

const caseId = z.string().regex(/^[MT][0-9]{2}$/);
const date = z.iso.date().refine((value) => value <= "2026-10-31");
const target = z.enum(["loan", "credit_card", "savings"]);
const subject = z.union([target, z.string().regex(/^m[0-9]+$/)]);
const cadence = z.enum(["weekly", "biweekly", "semi_monthly", "monthly", "quarterly", "annual"]);
const example = z.strictObject({
  id: caseId,
  asOf: date,
  streams: z.array(
    z.strictObject({
      id: z.string().regex(/^p[0-9]+$/),
      subject,
      amountMinor: z.string().regex(/^-?[1-9][0-9]*$/),
      dates: z.array(date).min(1),
      changePayer: z.boolean(),
    }),
  ),
  hints: z.array(
    z.strictObject({
      source: z.enum(["PaymentPlan", "scheduled_payment"]),
      targetAccountId: target,
      cadence,
    }),
  ),
  expected: z.array(
    z.strictObject({
      subject,
      cadence: cadence.or(z.literal("irregular")),
      status: z.enum(["early_detection", "mature", "tombstoned", "muted"]),
      count: z.int().min(2),
      payer: z.enum(["a1", "a2"]),
      corroborated: z.boolean(),
    }),
  ),
});

type Example = z.infer<typeof example>;
const scope = { spaceId: "s1", currency: "EUR" };

function payments({ streams }: Example) {
  const history: HistoryRow[] = [];
  for (const stream of streams) {
    for (const [i, bookedDate] of stream.dates.entries()) {
      const row = {
        ...scope,
        id: stream.id + "-" + i,
        bookedDate,
        authorizedDate: null,
        accountId: stream.changePayer && i === stream.dates.length - 1 ? "a2" : "a1",
        amountMinor: BigInt(stream.amountMinor),
        synthetic: false,
        nameKey: null,
        merchantId: null,
        status: "posted",
      } satisfies Omit<HistoryRow, "leg" | "targetAccountId">;
      if (stream.subject.startsWith("m")) {
        history.push({
          ...row,
          leg: "unpaired",
          targetAccountId: null,
          merchantId: stream.subject,
        });
      } else {
        history.push(
          { ...row, leg: "debit", targetAccountId: stream.subject },
          {
            ...row,
            id: row.id + "-credit",
            amountMinor: -row.amountMinor,
            accountId: stream.subject,
            leg: "credit",
            targetAccountId: null,
          },
        );
      }
    }
  }
  return history;
}

function outcome({ identity, cadence, status, memberIds, primaryAccountId, corroborated }: Series) {
  const key =
    identity.kind === "target"
      ? identity.targetAccountId
      : identity.kind === "merchant"
        ? identity.merchantId
        : identity.nameKey;
  return {
    subject: key,
    cadence,
    status,
    count: memberIds.length,
    payer: primaryAccountId,
    corroborated,
  };
}

function replay(fixture: Example) {
  const history = payments(fixture);
  const input = { asOf: fixture.asOf, hints: fixture.hints.map((hint) => ({ ...scope, ...hint })) };
  const baseline = detect({ ...input, history });
  if (!isDeepStrictEqual(baseline.map(outcome), fixture.expected)) return false;
  const reversed = [...history].reverse();
  const shuffled = [
    ...history.filter((_, i) => i % 2 === 1),
    ...history.filter((_, i) => i % 2 === 0),
  ];
  return [reversed, shuffled, [...shuffled, ...reversed]].every((rows) =>
    isDeepStrictEqual(detect({ ...input, history: rows }), baseline),
  );
}

export function evaluate(
  cases: readonly unknown[],
): { ok: true; lines: string[] } | { ok: false; id: string } {
  const lines: string[] = [];
  const ids = new Set<string>();
  for (const value of cases) {
    const tag = z.object({ id: caseId }).safeParse(value);
    if (!tag.success) return { ok: false, id: "invalid" };
    const { id } = tag.data;
    const parsed = example.safeParse(value);
    if (!parsed.success || ids.has(id) || !replay(parsed.data)) return { ok: false, id };
    ids.add(id);
    const labels = parsed.data.expected.map(
      ({ cadence, status, count, corroborated }) =>
        [cadence, status, count].join(":") + (corroborated ? "+hint" : ""),
    );
    lines.push(id + " " + (labels.join(" ") || "none"));
  }
  return lines.length ? { ok: true, lines } : { ok: false, id: "invalid" };
}

if (import.meta.main) {
  const result = evaluate([...merchants, ...migration]);
  if (result.ok) console.log(result.lines.join("\n"));
  else {
    console.error(result.id);
    process.exitCode = 1;
  }
}
