import { describe, expect, spyOn, test } from "bun:test";

import { enGB, selectClientMessages, TRANSACTION_STATUSES } from "@sumdoor/i18n";

const leftOutStatus = TRANSACTION_STATUSES[2];
if (leftOutStatus === undefined) throw new Error("TRANSACTION_STATUSES has no third value");
import { QueryClientProvider } from "@tanstack/react-query";
import { createTRPCClient } from "@trpc/client";
import { NextIntlClientProvider } from "next-intl";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import { createLoader } from "nuqs/server";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import {
  searchTextOf,
  TRANSACTIONS_PARAMS,
  transactionsQuery,
} from "../../lib/search-params/transactions";
import { sanitizeTableSettings } from "../../lib/table-settings";
import * as trpc from "../../trpc/client";
import { apiLinks } from "../../trpc/links";
import { makeQueryClient } from "../../trpc/query-client";
import { createRefreshQueue } from "../../trpc/refresh-queue";
import type { Transaction, TransactionFigure } from "./door-types";
import { TRANSACTION_PLACES, type TransactionPlace, type TransactionPlaceRow } from "./registry";
import { type PreviewRow, TransactionsTable } from "./transactions-table";
import { TRANSACTIONS_TABLE_DEFAULTS } from "./transactions-table-config";
import { TransactionsView } from "./transactions-view";

const FORMAT = {
  locale: "en-GB",
  currencyOf: (code: string) => ({ code, exponent: 2 }),
};
const SETTINGS = sanitizeTableSettings(undefined, TRANSACTIONS_TABLE_DEFAULTS);
const load = createLoader(TRANSACTIONS_PARAMS);

const money = (amountMinor: number, currency = "GBP"): TransactionFigure => ({
  state: "ready",
  data: { amountMinor, currency },
});

const transaction = (id: string, change: Partial<Transaction> = {}): Transaction => ({
  id,
  accountId: "a",
  accountName: "Everyday",
  effectiveDate: "2026-10-05",
  bookedDate: "2026-10-05",
  authorizedDate: null,
  status: "posted",
  kind: "standard",
  flowType: "uncategorised",
  category: null,
  displayName: null,
  rawDescription: `RAW ${id}`,
  counterpartyName: null,
  currency: "GBP",
  amountMinor: money(-1250),
  baseAmountMinor: { state: "not_available", reason: "missing_rate" },
  originalAmountMinor: { state: "not_available", reason: "no_original_amount" },
  fxRate: null,
  fxRateDate: null,
  manual: true,
  synthetic: false,
  ...change,
});

const inCatalogue = (children: ReactNode) => (
  <NextIntlClientProvider locale="en-GB" timeZone="UTC" messages={selectClientMessages(enGB)}>
    {children}
  </NextIntlClientProvider>
);

function pageOf(
  rows: readonly Transaction[],
  places: readonly TransactionPlaceRow[],
  search = "",
  extra: {
    readonly accounts?: readonly {
      readonly id: string;
      readonly name: string;
      readonly currency: string;
    }[];
    readonly tags?: readonly { readonly id: string; readonly name: string }[];
    readonly partial?: { readonly completeFrom?: string };
  } = {},
): string {
  const client = makeQueryClient();
  const trpcClient = createTRPCClient({
    links: apiLinks({ headers: () => Promise.resolve({}), postQueries: new Set() }),
  });
  const key = (path: string, input?: object) => [
    path.split("."),
    { ...(input === undefined ? {} : { input }), type: "query" },
  ];
  const read =
    extra.partial !== undefined
      ? {
          state: "partial",
          data: { items: rows, nextCursor: null },
          reason: "history_shallow",
          ...(extra.partial.completeFrom === undefined
            ? {}
            : { completeFrom: extra.partial.completeFrom }),
        }
      : rows.length === 0
        ? { state: "empty" }
        : { state: "ready", data: { items: rows, nextCursor: null } };
  const params = load(new URLSearchParams(search.replace(/^\?/, "")));
  const query = transactionsQuery(params);
  const searchText = searchTextOf(params);
  if (searchText.length > 0) {
    client.setQueryData(key("transactions.search", { ...query, query: searchText }), read);
  } else {
    client.setQueryData(key("transactions.list", query), read);
  }
  client.setQueryData(key("accounts.list"), { state: "ready", data: extra.accounts ?? [] });
  client.setQueryData(
    key("tags.list"),
    (extra.tags ?? []).length === 0
      ? { state: "empty" }
      : { state: "ready", data: extra.tags ?? [] },
  );
  client.setQueryData(key("profile.get"), { locale: "en-GB" });
  client.setQueryData(key("profile.options"), { currencies: [{ code: "GBP", exponent: 2 }] });
  const queue = createRefreshQueue(() => {});
  const refresh = spyOn(trpc, "useRouterRefresh").mockImplementation(() => queue);
  try {
    return renderToStaticMarkup(
      inCatalogue(
        <NuqsTestingAdapter searchParams={search}>
          <QueryClientProvider client={client}>
            <trpc.TRPCProvider trpcClient={trpcClient} queryClient={client}>
              <TransactionsView initialSettings={SETTINGS} places={places} />
            </trpc.TRPCProvider>
          </QueryClientProvider>
        </NuqsTestingAdapter>,
      ),
    );
  } finally {
    refresh.mockRestore();
  }
}

const PLANTED = {
  view: {
    id: "review",
    block: "B21",
    place: "view",
    after: "list",
    titleKey: "status.needsReview",
    component: () => <i data-planted="view" />,
  },
  name_cell: {
    id: "merchant",
    block: "B18",
    place: "name_cell",
    after: "nice_name",
    component: ({ transaction: { id } }) => <i data-planted="name_cell">{id}</i>,
  },
  row_signal: {
    id: "transfer",
    block: "B14",
    place: "row_signal",
    after: "status_badge",
    component: ({ transaction: { id } }) => <i data-planted="row_signal">{id}</i>,
  },
  empty: {
    id: "empty-view",
    block: "B09",
    place: "empty",
    after: "no_data",
    component: ({ sentenceKey, actionKey }) => (
      <i data-planted="empty">{`${sentenceKey} ${actionKey}`}</i>
    ),
  },
  filter_chip: {
    id: "country",
    block: "B28",
    place: "filter_chip",
    after: "currency",
    component: ({ query, searchText }) => (
      <i data-planted="filter_chip">{`${query.currency?.join(",") ?? ""}|${searchText}`}</i>
    ),
  },
  list_action: {
    id: "export",
    block: "B09",
    place: "list_action",
    after: "filters",
    component: ({ query, searchText }) => (
      <i data-planted="list_action">{`${JSON.stringify(query)}|${searchText}`}</i>
    ),
  },
} as const satisfies { [P in TransactionPlace]: Extract<TransactionPlaceRow, { place: P }> };

const plantedIn = (html: string) =>
  Object.keys(PLANTED).filter((place) => html.includes(`data-planted="${place}"`));

describe("the places of /transactions", () => {
  const rows = [transaction("t1", { synthetic: true })];

  test("[control:B09-S1-PLACES] a planted row renders in its own place, after the element it names, and is gone when it is removed", () => {
    expect(plantedIn(pageOf(rows, [PLANTED.view], "?view=review"))).toEqual(["view"]);
    expect(plantedIn(pageOf(rows, [PLANTED.view]))).toEqual([]);
    expect(pageOf(rows, [PLANTED.name_cell])).toMatch(
      /RAW t1<\/span><i data-planted="name_cell">t1/,
    );
    expect(pageOf(rows, [PLANTED.row_signal])).toMatch(
      /Posted<\/span><\/span><i data-planted="row_signal">t1<\/i><span[^>]*data-slot="synthetic-glyph"/,
    );
    expect(plantedIn(pageOf(rows, TRANSACTION_PLACES, "?view=review"))).toEqual([]);
  });

  test("[control:B09-S1-PLACE-EMPTY] a planted empty row stands in place of no_data and gets the none_yet keys", () => {
    const filled = pageOf([], [PLANTED.empty]);
    expect(filled).toContain("ledger.empty.transactions.sentence ledger.empty.transactions.action");
    expect(filled).not.toContain('data-variant="no_data"');
    expect(pageOf([], TRANSACTION_PLACES)).toContain('data-variant="no_data"');
  });

  test("[control:B09-S1-PERIOD-NO-MATCH] a period that matches 0 rows with no partial shows no_match", () => {
    const html = pageOf([], TRANSACTION_PLACES, "?from=2026-11-01&to=2026-11-30");
    expect(html).toContain('data-variant="no_match"');
    expect(html).not.toContain('data-variant="no_data"');
  });

  test("[control:B09-S2-PLACES] planted filter_chip sits immediately after the currency chip, list_action renders with query and searchText, and both vanish when removed", () => {
    const html = pageOf(
      rows,
      [PLANTED.filter_chip, PLANTED.list_action],
      "?currency=GBP&flowType=income&q=waitrose",
    );
    expect(plantedIn(html)).toEqual(["filter_chip", "list_action"]);
    expect(html).toMatch(
      /data-filter-chip="currency" data-filter-value="GBP"[^>]*><span>GBP<\/span><button[^>]*>[\s\S]*?<\/button><\/span><i data-planted="filter_chip">GBP\|waitrose<\/i><span[^>]*data-filter-chip="flow_type"/,
    );
    expect(html).toContain(
      '<i data-planted="list_action">{&quot;currency&quot;:[&quot;GBP&quot;],&quot;flowType&quot;:[&quot;income&quot;]}|waitrose</i>',
    );
    expect(
      plantedIn(pageOf(rows, TRANSACTION_PLACES, "?currency=GBP&flowType=income&q=waitrose")),
    ).toEqual([]);
  });

  test("[control:B09-S2-CHIPS-AND-PARTIAL] active chips reuse FlowTypeChip, show importBatch copy, render kbd footer and partial banners", () => {
    const accountId = "00000000-0000-4000-8002-000000000001";
    const tagId = "00000000-0000-4000-8005-000000000001";
    const batchId = "00000000-0000-4000-8006-000000000001";
    const html = pageOf(
      rows,
      TRANSACTION_PLACES,
      `?from=2025-10-01&to=2025-11-15&account=${accountId}&currency=GBP&flowType=income&kind=refund&status=${leftOutStatus}&tag=${tagId}&synthetic=true&importBatch=${batchId}&q=coffee`,
      {
        accounts: [{ id: accountId, name: "Everyday account", currency: "GBP" }],
        tags: [{ id: tagId, name: "Lisbon trip" }],
        partial: { completeFrom: "2025-11-01" },
      },
    );
    expect(html).toContain('data-slot="flow-type-chip"');
    expect(html).toContain('data-filter-chip="import_batch"');
    expect(html).toContain(enGB.ledger.transactions.filter.importBatchChip);
    expect(html).toContain("Everyday account");
    expect(html).toContain("Lisbon trip");
    expect(html).toContain(enGB.status[leftOutStatus]);
    expect(html).toContain("Added by Sumdoor");
    expect(html).toContain("History before 1 Nov 2025 is incomplete");
    expect(html).toContain('data-slot="transactions-shortcuts"');
    expect(html).toContain(">[</kbd>");
    expect(html).toContain(">]</kbd>");

    const undated = pageOf([], TRANSACTION_PLACES, "?from=2025-10-01&to=2025-10-31", {
      partial: {},
    });
    expect(undated).toContain(enGB.common.state.partial.historyUndated);
    expect(undated).toContain('data-variant="no_match"');
    expect(undated).not.toContain('data-variant="no_data"');
  });
});

const tableOf = (html: string) => html.split('data-slot="transaction-cards"')[0] ?? "";

describe("a row of the list", () => {
  const rowsOf = (html: string) => tableOf(html).split('data-slot="data-table-row"').slice(1);

  test("[control:B09-S1-ROW-WORDS] each status has its word, and an amount that is not known has no digit", () => {
    const html = pageOf(
      [
        transaction("posted"),
        transaction("pending", { status: "pending" }),
        transaction("left-out", { status: leftOutStatus }),
        transaction("held", {
          status: "needs_review",
          amountMinor: { state: "not_available", reason: "needs_review" },
        }),
      ],
      TRANSACTION_PLACES,
    );
    const words = [
      enGB.status.posted,
      enGB.status.pending,
      enGB.status[leftOutStatus],
      enGB.status.needsReview,
    ];
    expect(
      rowsOf(html).map((row) => words.filter((word) => row.includes(`</span>${word}</span>`))),
    ).toEqual(words.map((word) => [word]));
    const held = rowsOf(html)[3] ?? "";
    expect(held.split("Not available").length - 1).toBe(2);
    expect(held).not.toContain('data-slot="amount"');
  });

  test("the Nice name stands before the raw descriptor, which stands in when there is none", () => {
    const html = pageOf(
      [transaction("t1", { displayName: "Corner shop" }), transaction("t2")],
      TRANSACTION_PLACES,
    );
    const [named, raw] = rowsOf(html);
    expect(named).toContain("Corner shop");
    expect(raw).toContain("RAW t2");
  });
});

describe("the preview mode", () => {
  const line = (at: number, change: Partial<Pick<PreviewRow, "counterparty">> = {}) => ({
    line: at,
    bookedDate: "2026-10-05",
    description: `Line ${at}`,
    counterparty: "Greta Shop",
    amountMinor: at === 2 ? 500 : -500,
    currency: "GBP",
    ...change,
  });
  const previewOf = (rows: readonly PreviewRow[]) =>
    renderToStaticMarkup(
      inCatalogue(<TransactionsTable mode="preview" rows={rows} format={FORMAT} />),
    );
  const headersOf = (html: string) =>
    [...html.matchAll(/<th[^>]*data-column-id="([^"]+)"/g)].map(([, id]) => id);

  test("[control:B09-S1-PREVIEW] shows the given rows with no provider of requests, no selection control and no cell action", () => {
    const html = previewOf([line(1), line(2), line(3, { counterparty: null })]);
    const table = tableOf(html);
    const body = table.slice(table.indexOf("<tbody"));
    expect(["Line 1", "Line 2", "Line 3"].filter((name) => body.includes(name))).toHaveLength(3);
    expect(body.split("Not available").length - 1).toBe(1);
    expect(headersOf(html)).toEqual(["date", "name", "amount", "counterparty"]);
    expect(html).not.toContain('role="checkbox"');
    expect(body).not.toContain("<button");
    const listed = tableOf(pageOf([transaction("t1")], TRANSACTION_PLACES));
    expect(listed.slice(listed.indexOf("<tbody"))).toContain("<button");
    expect(html.split('data-slot="transaction-card"').length - 1).toBe(3);
  });

  test("the original amount has a column only when a row holds one, and no counterparty has none", () => {
    const foreign = { originalAmountMinor: -700, originalCurrency: "USD" };
    const html = previewOf([
      { ...line(1, { counterparty: null }), ...foreign },
      line(2, { counterparty: null }),
    ]);
    expect(headersOf(html)).toEqual(["date", "name", "amount", "original_amount"]);
    expect(tableOf(html)).toContain("-US$7.00");
  });
});
