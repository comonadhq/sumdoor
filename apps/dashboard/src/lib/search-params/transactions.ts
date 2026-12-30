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
type ValueOf<K extends "status" | "kind" | "flowType"> = NonNullable<ListInput[K]>[number];

export const TRANSACTION_STATUS_VALUES =
  TRANSACTION_STATUSES satisfies readonly ValueOf<"status">[];

export const TRANSACTION_KIND_VALUES = [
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

export type TransactionKindValue = (typeof TRANSACTION_KIND_VALUES)[number];

export const TRANSACTION_FLOW_TYPE_VALUES = [
  "income",
  "essential_regular",
  "discretionary_irregular",
  "fees_interest",
  "savings_investment",
  "loan_principal",
  "refund",
  "transfer",
  "uncategorised",
] as const satisfies readonly ValueOf<"flowType">[];

export type TransactionFlowTypeValue = (typeof TRANSACTION_FLOW_TYPE_VALUES)[number];

const parsedWith = (schema: z.ZodType<string>) =>
  createParser({
    parse: (value) => {
      const parsed = schema.safeParse(value);
      return parsed.success ? parsed.data : null;
    },
    serialize: (value: string) => value,
  });

export const FIRST_LEDGER_DATE = "1900-01-01";
export const LAST_LEDGER_DATE = "9999-12-31";

const LEDGER_DATE = z.iso
  .date()
  .refine((date) => date >= FIRST_LEDGER_DATE && date <= LAST_LEDGER_DATE);

export function isLedgerDate(value: string): boolean {
  return LEDGER_DATE.safeParse(value).success;
}

const ID = parsedWith(z.guid());
const DAY = parsedWith(LEDGER_DATE);
const CURRENCY = parsedWith(z.string().regex(/^[A-Z]{3}$/));
const STRICT_BOOLEAN = createParser({
  parse: (value) => (value === "true" ? true : value === "false" ? false : null),
  serialize: (value: boolean) => (value ? "true" : "false"),
});

export const TRANSACTION_SHEET_PARAMS = { sheet: parseAsString, id: ID };
export const TRANSACTION_SHEET = "transaction";

export const LIST_VIEW = "list";
export const REVIEW_VIEW = "review";
export const reviewOffset = createParser({
  parse: (raw) => (/^\d+$/.test(raw) && Number.isSafeInteger(Number(raw)) ? Number(raw) : null),
  serialize: String,
}).withDefault(0);
export const reviewInput = (offset: number) => ({ offset });
const MAX_SEARCH_LENGTH = 200;
const MAX_FILTER_VALUES = 200;

const PERIOD_PARAMS = { from: DAY, to: DAY };

const FILTER_PARAMS = {
  q: parseAsString,
  account: parseAsArrayOf(ID),
  currency: parseAsArrayOf(CURRENCY),
  status: parseAsArrayOf(parseAsStringLiteral(TRANSACTION_STATUS_VALUES)),
  kind: parseAsArrayOf(parseAsStringLiteral(TRANSACTION_KIND_VALUES)),
  flowType: parseAsArrayOf(parseAsStringLiteral(TRANSACTION_FLOW_TYPE_VALUES)),
  category: parseAsArrayOf(ID),
  tag: parseAsArrayOf(ID),
  importBatch: ID,
  synthetic: STRICT_BOOLEAN,
  transfer: STRICT_BOOLEAN,
};

export const TRANSACTIONS_PARAMS = {
  view: parseAsString.withDefault(LIST_VIEW),
  ...PERIOD_PARAMS,
  ...FILTER_PARAMS,
};

export type TransactionsParams = inferParserType<typeof TRANSACTIONS_PARAMS>;

const listed = <T>(values: readonly T[] | null): T[] | undefined => {
  if (values === null || values.length === 0) return undefined;
  const unique = [...new Set(values)].slice(0, MAX_FILTER_VALUES);
  return unique.length === 0 ? undefined : unique;
};

export function searchTextOf(params: Pick<TransactionsParams, "q">): string {
  return (params.q ?? "").trim().slice(0, MAX_SEARCH_LENGTH);
}

export function transactionsQuery(params: TransactionsParams) {
  const inverted = params.from !== null && params.to !== null && params.from > params.to;
  return {
    dateFrom: inverted ? undefined : (params.from ?? undefined),
    dateTo: inverted ? undefined : (params.to ?? undefined),
    accountId: listed(params.account),
    currency: listed(params.currency),
    status: listed(params.status),
    kind: listed(params.kind),
    flowType: listed(params.flowType),
    categoryId: listed(params.category),
    tagId: listed(params.tag),
    importBatchId: params.importBatch ?? undefined,
    synthetic: params.synthetic ?? undefined,
    transfer: params.transfer ?? undefined,
  } satisfies ListInput;
}

export type TransactionsQuery = ReturnType<typeof transactionsQuery>;

export const isFiltered = (query: TransactionsQuery, searchText = "") =>
  searchText.trim().length > 0 || Object.values(query).some((value) => value !== undefined);

export const NO_FILTERS = {
  q: null,
  from: null,
  to: null,
  account: null,
  currency: null,
  status: null,
  kind: null,
  flowType: null,
  category: null,
  tag: null,
  importBatch: null,
  synthetic: null,
  transfer: null,
} as const satisfies Partial<Record<keyof TransactionsParams, null>>;
