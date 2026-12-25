import type { Db } from "@sumdoor/db/queries/db";
import { yearBefore } from "@sumdoor/ledger/balances";
import { convert, MoneyError } from "@sumdoor/ledger/money";
import type { Read } from "@sumdoor/permissions/read";
import { z } from "zod";

import { today } from "../../api/today";
import { baseCurrency, timeZone } from "../access/read-contracts";
import { type NetWorthPart, netWorthParts } from "../ledger/read-contracts";

const RANGE = z.enum(["1Y"]);
const START_OF_RANGE = { "1Y": yearBefore } as const satisfies Record<
  z.output<typeof RANGE>,
  (asOf: string) => string
>;

const CAUSES = ["missing_rate", "no_balance", "history_shallow"] as const;
type Cause = (typeof CAUSES)[number];

const NO_CURRENCY = "XXX";

const NET_WORTH = z.object({
  asOf: z.iso.date(),
  from: z.iso.date(),
  total: z.object({ amountMinor: z.int(), currency: z.string() }),
  earliestCompleteFrom: z.iso.date().optional(),
});

export const NET_WORTH_QUERY = z.strictObject({ range: RANGE.default("1Y") });

export const NET_WORTH_READ = z.discriminatedUnion("state", [
  z.object({ state: z.literal("ready"), data: NET_WORTH }),
  z.object({
    state: z.literal("partial"),
    data: NET_WORTH,
    completeFrom: z.iso.date().optional(),
    reason: z.enum(CAUSES),
    detail: z.string(),
  }),
  z.object({
    state: z.literal("not_available"),
    reason: z.enum(["missing_rate", "no_balance", "onboarding_incomplete"]),
    detail: z.string().optional(),
  }),
  z.object({ state: z.literal("empty") }),
]) satisfies z.ZodType<Read<z.output<typeof NET_WORTH>>>;

export type NetWorthRead = z.output<typeof NET_WORTH_READ>;

type Currency = { readonly code: string; readonly exponent: number };
type Axis = { readonly asOf: string; readonly from: string };

function signedInBase(part: NetWorthPart, base: Currency): bigint | null {
  const { currentMinor, exponent, classification, rate } = part;
  if (currentMinor === null || rate === null) return null;
  const converted = BigInt(convert(currentMinor, rate.rate, exponent, base.exponent));
  switch (classification) {
    case "asset":
      return converted;
    case "liability":
      return -converted;
    default: {
      const unknownClassification: never = classification;
      return unknownClassification;
    }
  }
}

function totalOf(figures: readonly bigint[]): number {
  const total = Number(figures.reduce((sum, figure) => sum + figure, 0n));
  if (!Number.isSafeInteger(total)) {
    throw new MoneyError("out_of_range", "net worth is outside the safe integer range");
  }
  return total;
}

const hasNoRate = ({ rate }: NetWorthPart) => rate === null;
const hasNoBalance = ({ currentMinor }: NetWorthPart) => currentMinor === null;

function countCauses(parts: readonly NetWorthPart[], reachesFrom: string | null) {
  const touches = {
    missing_rate: hasNoRate,
    no_balance: hasNoBalance,
    history_shallow: ({ historyCompleteFrom: start }) =>
      reachesFrom !== null && (start === null || start > reachesFrom),
  } as const satisfies Record<Cause, (part: NetWorthPart) => boolean>;
  const counted = CAUSES.map((cause) => ({ cause, count: parts.filter(touches[cause]).length }));
  const present = counted.filter(({ count }) => count > 0);
  return {
    first: present[0]?.cause,
    detail: present.map(({ cause, count }) => `${cause}: ${count}`).join(", "),
  };
}

export function netWorthOf(
  parts: readonly NetWorthPart[],
  base: Currency | null,
  { asOf, from }: Axis,
): NetWorthRead {
  const enabled = parts.filter((part) => part.enabled);
  if (enabled.length === 0) return { state: "empty" };
  if (base === null) return { state: "not_available", reason: "onboarding_incomplete" };

  const figures = enabled.flatMap((part) => signedInBase(part, base) ?? []);
  if (figures.length === 0) {
    return {
      state: "not_available",
      reason: enabled.some(hasNoRate) ? "missing_rate" : "no_balance",
      detail: countCauses(enabled, null).detail,
    };
  }

  const starts = enabled
    .flatMap(({ historyCompleteFrom: start }) => (start === null ? [] : [start]))
    .sort();
  const earliest = starts[0];
  const latest = starts.length === enabled.length ? starts.at(-1) : undefined;
  const data = {
    asOf,
    from,
    total: { amountMinor: totalOf(figures), currency: base.code },
    ...(earliest === undefined ? {} : { earliestCompleteFrom: earliest }),
  };
  const { first: reason, detail } = countCauses(enabled, from);
  if (reason === undefined) return { state: "ready", data };
  return {
    state: "partial",
    data,
    ...(latest === undefined ? {} : { completeFrom: latest }),
    reason,
    detail,
  };
}

export async function readNetWorth(
  db: Db,
  spaceId: string,
  { range }: z.output<typeof NET_WORTH_QUERY>,
): Promise<NetWorthRead> {
  const asOf = today(await timeZone(db, spaceId));
  const base = await baseCurrency(db, spaceId);
  const parts = await netWorthParts(db, spaceId, {
    baseCurrency: base?.code ?? NO_CURRENCY,
    date: asOf,
  });
  return netWorthOf(parts, base, { asOf, from: START_OF_RANGE[range](asOf) });
}
