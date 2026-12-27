import type { AppRouter } from "@sumdoor/api/trpc";
import { TRANSACTION_STATUSES } from "@sumdoor/i18n";
import type { inferRouterInputs } from "@trpc/server";
import {
  createParser,
  type inferParserType,
  parseAsArrayOf,
  parseAsString,
  parseAsStringLiteral,
} from "nuqs/server";
import { z } from "zod";

type ListInput = Exclude<inferRouterInputs<AppRouter>["transactions"]["list"], void | undefined>;
type ValueOf<K extends "status" | "kind"> = NonNullable<ListInput[K]>[number];

const STATUSES = TRANSACTION_STATUSES satisfies readonly ValueOf<"status">[];
const KINDS = [
  "standard",
  "transfer",
  "cc_payment",
  "cash_advance",
  "balance_transfer",
  "loan_payment",
  "cash_withdrawal",
  "refund",
  "loan_interest",
  "adjustment",
] as const satisfies readonly ValueOf<"kind">[];

const parsedWith = (schema: z.ZodType<string>) =>
  createParser({
    parse: (value) => {
      const parsed = schema.safeParse(value);
      return parsed.success ? parsed.data : null;
    },
    serialize: (value: string) => value,
  });

const ID = parsedWith(z.guid());
const DAY = parsedWith(z.iso.date());
const CURRENCY = parsedWith(z.string().regex(/^[A-Z]{3}$/));

export const LIST_VIEW = "list";

const PERIOD_PARAMS = { from: DAY, to: DAY };

const FILTER_PARAMS = {
  account: parseAsArrayOf(ID),
  currency: parseAsArrayOf(CURRENCY),
  status: parseAsArrayOf(parseAsStringLiteral(STATUSES)),
  kind: parseAsArrayOf(parseAsStringLiteral(KINDS)),
  tag: parseAsArrayOf(ID),
  importBatch: ID,
};

export const TRANSACTIONS_PARAMS = {
  view: parseAsString.withDefault(LIST_VIEW),
  ...PERIOD_PARAMS,
  ...FILTER_PARAMS,
};

export type TransactionsParams = inferParserType<typeof TRANSACTIONS_PARAMS>;

const listed = <T>(values: readonly T[] | null): T[] | undefined =>
  values === null || values.length === 0 ? undefined : [...values];

export function transactionsQuery(params: TransactionsParams) {
  const inverted = params.from !== null && params.to !== null && params.from > params.to;
  return {
    dateFrom: inverted ? undefined : (params.from ?? undefined),
    dateTo: inverted ? undefined : (params.to ?? undefined),
    accountId: listed(params.account),
    currency: listed(params.currency),
    status: listed(params.status),
    kind: listed(params.kind),
    tagId: listed(params.tag),
    importBatchId: params.importBatch ?? undefined,
  } satisfies ListInput;
}

export type TransactionsQuery = ReturnType<typeof transactionsQuery>;

export const isFiltered = (query: TransactionsQuery) =>
  Object.values(query).some((value) => value !== undefined);

export const NO_FILTERS = {
  from: null,
  to: null,
  account: null,
  currency: null,
  status: null,
  kind: null,
  tag: null,
  importBatch: null,
} as const satisfies Partial<Record<keyof TransactionsParams, null>>;
