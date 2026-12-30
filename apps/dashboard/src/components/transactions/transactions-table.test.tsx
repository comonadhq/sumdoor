import { describe, expect, mock, setSystemTime, spyOn, test } from "bun:test";

import type { AppRouter } from "@sumdoor/api/trpc";
import { enGB, selectClientMessages, TRANSACTION_STATUSES } from "@sumdoor/i18n";
import * as browser from "@sumdoor/supabase/clients/browser";
import * as amounts from "@sumdoor/ui/components/amount";
import * as chips from "@sumdoor/ui/components/status-chip";

const leftOutStatus = TRANSACTION_STATUSES[2];
if (leftOutStatus === undefined) throw new Error("TRANSACTION_STATUSES has no third value");
import { focusManager, QueryClientProvider, QueryObserver } from "@tanstack/react-query";
import type { RowSelectionState } from "@tanstack/react-table";
import { createTRPCClient, getUntypedClient } from "@trpc/client";
import type { inferRouterOutputs } from "@trpc/server";
import { createTRPCOptionsProxy } from "@trpc/tanstack-react-query";
import { NextIntlClientProvider, useTranslations } from "next-intl";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import { createLoader } from "nuqs/server";
import { act, type ReactNode, type SetStateAction } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";

import {
  searchTextOf,
  TRANSACTIONS_PARAMS,
  transactionsQuery,
} from "../../lib/search-params/transactions";
import { sanitizeTableSettings } from "../../lib/table-settings";
import { createMountedRoot, createTestDom, DomEvent } from "../../test/dom";
import * as trpc from "../../trpc/client";
import { apiLinks } from "../../trpc/links";
import { makeQueryClient } from "../../trpc/query-client";
import { createRefreshQueue } from "../../trpc/refresh-queue";
import { SimilarAction } from "../rules/similar-action";
import {
  type BulkErrorState,
  type BulkRequestOrigin,
  type BulkRequests,
  type BulkSelectionBinding,
  classifyBulkError,
  type DetachedBulkAlert,
  isStorableTagName,
  type PendingDelete,
  reconcileBulkErrorState,
  reconcileDetachedBulkAlert,
  reconcilePendingDelete,
  sameSelectionBinding,
  sortedSelectionIds,
} from "./bulk-bar";
import type {
  Review,
  ReviewCard,
  Transaction,
  TransactionDetail,
  TransactionFigure,
} from "./door-types";
import { MergePreview, type useMerge } from "./merge-preview";
import { TRANSACTION_PLACES, type TransactionPlace, type TransactionPlaceRow } from "./registry";
import * as challenge from "./review-challenge";
import { ReviewQueue } from "./review-queue";
import { SplitAmount, SplitEditor, updateSplitLine } from "./split-editor";
import { TransactionFiles } from "./transaction-files";
import { SheetSection } from "./transaction-sheet";
import {
  type PreviewRow,
  reconcileSelectionState,
  type ScopedSelectionState,
  TransactionsTable,
} from "./transactions-table";
import { TRANSACTIONS_TABLE_DEFAULTS } from "./transactions-table-config";
import { TransactionsView, useBulkRequests } from "./transactions-view";
import { LegLink, orderedLegs, PairDetail, TransferBulk } from "./transfer-actions";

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
  splitCount: 0,
  id,
  accountId: "a",
  accountName: "Everyday",
  effectiveDate: "2026-10-05",
  bookedDate: "2026-10-05",
  authorizedDate: null,
  status: "posted",
  kind: "standard",
  flowType: "uncategorised",
  lockedFields: [],
  category: null,
  merchantId: null,
  logo: null,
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
  transferId: null,
  ...change,
});

const inCatalogue = (children: ReactNode) => (
  <NextIntlClientProvider locale="en-GB" timeZone="UTC" messages={selectClientMessages(enGB)}>
    {children}
  </NextIntlClientProvider>
);

const checkedAt = "2026-10-30T12:00:00.000Z";

function transferQueue({
  items,
  unallocated,
}: inferRouterOutputs<AppRouter>["transfers"]["suggestions"]): Review {
  return reviewQueue(
    items.map((proposal) => ({
      kind: "transfer_pair",
      id: proposal.id,
      proposal,
      createdAt: checkedAt,
    })),
    unallocated,
  );
}

function reviewQueue(items: ReviewCard[], unallocated: Review["unallocated"] = null): Review {
  const byKind = {
    duplicate: 0,
    transfer_pair: 0,
    needs_review: 0,
    splits_stale: 0,
    receipt_match: 0,
    recurring_suggestion: 0,
  };
  for (const item of items) byKind[item.kind]++;
  return {
    items,
    summary: {
      total: items.length,
      affectsFigures: items.length - byKind.receipt_match - byKind.recurring_suggestion,
      oldestAt: items.length ? checkedAt : null,
      byKind,
    },
    unallocated,
    complete: true,
    checkedAt,
    reconnect: null,
    nextOffset: null,
  };
}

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
    readonly suggestions?: inferRouterOutputs<AppRouter>["transfers"]["suggestions"];
    readonly initialSelection?: RowSelectionState;
    readonly initialBulkAlert?: string;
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
  if (extra.suggestions)
    client.setQueryData(key("duplicates.find", { offset: 0 }), transferQueue(extra.suggestions));
  client.setQueryData(key("accounts.list"), { state: "ready", data: extra.accounts ?? [] });
  client.setQueryData(
    key("tags.list"),
    (extra.tags ?? []).length === 0
      ? { state: "empty" }
      : { state: "ready", data: extra.tags ?? [] },
  );
  client.setQueryData(key("profile.get"), { locale: "en-GB", space: { id: "owner" } });
  client.setQueryData(key("profile.options"), { currencies: [{ code: "GBP", exponent: 2 }] });
  const queue = createRefreshQueue(() => {});
  const refresh = spyOn(trpc, "useRouterRefresh").mockImplementation(() => queue);
  try {
    return renderToStaticMarkup(
      inCatalogue(
        <NuqsTestingAdapter searchParams={search}>
          <QueryClientProvider client={client}>
            <trpc.TRPCProvider trpcClient={trpcClient} queryClient={client}>
              <TransactionsView
                initialSettings={SETTINGS}
                places={places}
                initialSelection={extra.initialSelection}
                initialBulkAlert={extra.initialBulkAlert}
              />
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
  sheet_section: {
    id: "transfer-link",
    block: "B14",
    place: "sheet_section",
    after: "flow_type",
    component: ({ transaction }) => <i data-planted="sheet_section">{transaction.notes}</i>,
  },
  bulk_action: {
    id: "export-selection",
    block: "B09",
    place: "bulk_action",
    after: "delete",
    component: ({ ids, disabled, overCeiling }) => (
      <i data-planted="bulk_action">{`${ids.join(",")}|${String(disabled)}|${String(overCeiling)}`}</i>
    ),
  },
} as const satisfies { [P in TransactionPlace]: Extract<TransactionPlaceRow, { place: P }> };

const plantedIn = (html: string) =>
  Object.keys(PLANTED).filter((place) => html.includes(`data-planted="${place}"`));

test("[control:B14-BULK] both selection orders give the same outflow and inflow", () => {
  const out = transaction("out"),
    incoming = transaction("in", { amountMinor: money(1250) });
  expect(orderedLegs(incoming, out)).toEqual([out, incoming]);
  expect(orderedLegs(out, incoming)).toEqual([out, incoming]);
  const linked = pageOf(
    [{ ...out, kind: "transfer", transferId: "pair" }],
    TRANSACTION_PLACES,
    "?transfer=true",
  );
  expect(linked).toContain('data-filter-chip="transfer"');
  expect(linked).toContain("Linked transfers");
});

const incomingLeg = {
  id: "in",
  accountId: "reserve",
  accountName: "Reserve",
  effectiveDate: "2026-10-05",
  amountMinor: 1250,
  currency: "GBP",
  description: "Deposit",
};
const outgoingLeg = { ...incomingLeg, id: "out", accountId: "current", amountMinor: -1250 };

test("Transfer review shows the suggested card payment as a neutral Kind", () => {
  const chip = spyOn(chips, "StatusChip");
  try {
    pageOf([], TRANSACTION_PLACES, "?view=review", {
      suggestions: {
        items: [
          {
            id: "proposal",
            kind: "cc_payment",
            score: "0.8500",
            evidence: { exact_amount: true },
            outgoing: outgoingLeg,
            incoming: incomingLeg,
          },
        ],
        unallocated: null,
      },
    });
    const kind = chip.mock.calls.find(
      ([props]) => props.word === enGB.ledger.transactions.kind.ccPayment,
    );
    expect(kind?.[0].variant).toBe("neutral");
  } finally {
    chip.mockRestore();
  }
});

describe("Transfer money", () => {
  const render = (child: ReactNode) =>
    renderToStaticMarkup(inCatalogue(<NuqsTestingAdapter>{child}</NuqsTestingAdapter>));
  const detail = (estimate: NonNullable<TransactionDetail["transfer"]>["estimate"]) =>
    render(
      <PairDetail
        format={FORMAT}
        pair={{
          id: "pair",
          kind: "transfer",
          counterpart: incomingLeg,
          fees: [{ ...outgoingLeg, id: "fee", amountMinor: -30, description: "Fee" }],
          estimate,
          fxSpreadMinor: estimate.state === "ready" ? estimate.data.amount.amountMinor : null,
          fxSpreadCurrency: estimate.state === "ready" ? "GBP" : null,
        }}
      />,
    );

  test("a positive FX cost has no plus sign or inflow colour", () => {
    const amount = spyOn(amounts, "Amount");
    try {
      const html = detail({
        state: "ready",
        data: { amount: { amountMinor: 248, currency: "GBP" } },
      });
      expect(html).toContain(enGB.ledger.transfer.cost);
      expect(html).toContain('aria-hidden="true">£2.48</span>');
      expect(amount.mock.calls.find(([props]) => props.amountMinor === 248)?.[0]).toMatchObject({
        sign: "negative",
        className: "text-foreground",
      });
      expect(html).not.toContain("text-inflow");
    } finally {
      amount.mockRestore();
    }
  });

  test("an unavailable estimate has a chip with a reason popover and a distinct fee", () => {
    const html = detail({ state: "not_available", reason: "missing_rate" });
    expect(html).toContain('data-slot="popover-trigger"');
    expect(html).toContain(enGB.status.notAvailable);
    expect(html).toMatch(/data-slot="amount" class="[^"]*text-foreground"[^>]*><span[^>]*>-£0.30/);
  });

  for (const leg of [incomingLeg, outgoingLeg])
    test(`the ${leg.id} leg uses the Transfer colour`, () => {
      const html = render(<LegLink leg={leg} format={FORMAT} />);
      expect(html).toMatch(/data-slot="amount" class="[^"]*text-muted-foreground"/);
      expect(html).not.toContain("text-inflow");
    });
});

describe("the places of /transactions", () => {
  const rows = [transaction("t1", { synthetic: true })];

  test("[control:B09-S4-SECTIONS] a sheet row follows only the named field and disappears on removal", () => {
    const detail = {
      ...transaction("t1"),
      notes: "note",
      tags: [],
      attachments: [],
      splits: [],
      splitsStale: false,
      transfer: null,
      flowTypeOverride: null,
    };
    const render = (places: readonly TransactionPlaceRow[]) =>
      renderToStaticMarkup(
        <>
          <SheetSection transaction={detail} after="category" places={places}>
            <b>category</b>
          </SheetSection>
          <SheetSection transaction={detail} after="flow_type" places={places}>
            <b>flow</b>
          </SheetSection>
          <SheetSection transaction={detail} after="tags" places={places}>
            <b>tags</b>
          </SheetSection>
        </>,
      );
    expect(render([PLANTED.sheet_section])).toBe(
      '<b>category</b><b>flow</b><i data-planted="sheet_section">note</i><b>tags</b>',
    );
    expect(render([])).toBe("<b>category</b><b>flow</b><b>tags</b>");
    const shown = pageOf(
      [transaction("t1", { lockedFields: ["category_id", "flow_type", "notes", "status"] })],
      [],
    );
    expect(shown).toContain("Locked: Category, Notes");
    expect(
      pageOf([transaction("t1", { lockedFields: ["flow_type", "status"] })], []),
    ).not.toContain('data-slot="transaction-lock"');
  });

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

  test("[control:B09-S3-BULK-PLACES] planted bulk_action renders after each after-slot, bar hides without selection, Restore shows when all selected rows are left out, and 201 rows show the ceiling sentence", () => {
    const unselected = pageOf(rows, [PLANTED.bulk_action]);
    expect(unselected).not.toContain('data-slot="table-bulk-bar"');
    expect(plantedIn(unselected)).toEqual([]);

    const plantedSlots: readonly TransactionPlaceRow[] = [
      {
        id: "after-category",
        block: "B14",
        place: "bulk_action",
        after: "category",
        component: ({ ids }) => <i data-planted-slot="after-category">{ids.join(",")}</i>,
      },
      {
        id: "after-tags",
        block: "B14",
        place: "bulk_action",
        after: "tags",
        component: ({ ids }) => <i data-planted-slot="after-tags">{ids.join(",")}</i>,
      },
      {
        id: "after-exclude",
        block: "B21",
        place: "bulk_action",
        after: "exclude",
        component: ({ ids }) => <i data-planted-slot="after-exclude">{ids.join(",")}</i>,
      },
      PLANTED.bulk_action,
    ];
    const selected = pageOf(rows, plantedSlots, "", { initialSelection: { t1: true } });
    const bar = selected.split('data-slot="table-bulk-bar"')[1]?.split("</section>")[0] ?? "";
    expect(bar).toContain('data-placement="bulk"');
    expect(bar).toContain('data-testid="bulk-action-exclude"');
    expect(bar).toContain(enGB.ledger.transactions.bulk.exclude);
    expect(bar).not.toContain('data-slot="bulk-ceiling"');

    const posCategory = bar.indexOf('data-slot="bulk-action-category"');
    const posAfterCategory = bar.indexOf('data-planted-slot="after-category"');
    const posTags = bar.indexOf('data-slot="bulk-action-tags"');
    const posAfterTags = bar.indexOf('data-planted-slot="after-tags"');
    const posExclude = bar.indexOf('data-testid="bulk-action-exclude"');
    const posAfterExclude = bar.indexOf('data-planted-slot="after-exclude"');
    const posDelete = bar.indexOf('data-testid="bulk-action-delete"');
    const posAfterDelete = bar.indexOf('data-planted="bulk_action"');
    expect(posCategory).toBeGreaterThan(-1);
    expect(posAfterCategory).toBeGreaterThan(posCategory);
    expect(posTags).toBeGreaterThan(posAfterCategory);
    expect(posAfterTags).toBeGreaterThan(posTags);
    expect(posExclude).toBeGreaterThan(posAfterTags);
    expect(posAfterExclude).toBeGreaterThan(posExclude);
    expect(posDelete).toBeGreaterThan(posAfterExclude);
    expect(posAfterDelete).toBeGreaterThan(posDelete);
    expect(bar).toContain('<i data-planted="bulk_action">t1|false|false</i>');

    const withoutPlanted = pageOf(rows, TRANSACTION_PLACES, "", { initialSelection: { t1: true } });
    expect(withoutPlanted).toContain('data-slot="table-bulk-bar"');
    expect(withoutPlanted).not.toContain("data-planted-slot");
    expect(plantedIn(withoutPlanted)).toEqual([]);

    const leftOutRows = [
      transaction("e1", { status: leftOutStatus }),
      transaction("e2", { status: leftOutStatus }),
    ];
    const restoreHtml = pageOf(leftOutRows, TRANSACTION_PLACES, "", {
      initialSelection: { e1: true, e2: true },
    });
    const restoreBar =
      restoreHtml.split('data-slot="table-bulk-bar"')[1]?.split("</section>")[0] ?? "";
    expect(restoreBar).toContain('data-restore="true"');
    expect(restoreBar).toContain(enGB.ledger.transactions.bulk.restore);

    const manyRows = Array.from({ length: 201 }, (_, index) => transaction(`row-${index + 1}`));
    const manySelection: RowSelectionState = Object.fromEntries(
      manyRows.map((row) => [row.id, true]),
    );
    const overCeilingHtml = pageOf(manyRows, [PLANTED.bulk_action], "", {
      initialSelection: manySelection,
    });
    const overBar =
      overCeilingHtml.split('data-slot="table-bulk-bar"')[1]?.split("</section>")[0] ?? "";
    expect(overBar).toContain('data-slot="bulk-ceiling"');
    expect(overBar).toContain("Select at most 200 transactions for one action.");
    expect(overBar).toContain('data-testid="bulk-category-disabled"');
    expect(overBar).toContain("|true|true</i>");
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

describe("bulk delete confirmation binding", () => {
  test("discards delayed responses and pending confirmation whenever selection generation, scope, or sorted ids change", () => {
    const bindingA: BulkSelectionBinding = {
      userSelectionGeneration: 1,
      scopeKey: "october",
      sortedIds: sortedSelectionIds(["b", "a"]),
    };
    const sameOrderIndependent: BulkSelectionBinding = {
      userSelectionGeneration: 1,
      scopeKey: "october",
      sortedIds: sortedSelectionIds(["a", "b"]),
    };
    const bindingB: BulkSelectionBinding = {
      userSelectionGeneration: 3,
      scopeKey: "october",
      sortedIds: sortedSelectionIds(["c"]),
    };
    const bindingOtherScope: BulkSelectionBinding = {
      userSelectionGeneration: 1,
      scopeKey: "september",
      sortedIds: sortedSelectionIds(["a", "b"]),
    };
    const bindingSameIdsNewGen: BulkSelectionBinding = {
      userSelectionGeneration: 2,
      scopeKey: "october",
      sortedIds: sortedSelectionIds(["a", "b"]),
    };

    expect(sameSelectionBinding(bindingA, sameOrderIndependent)).toBe(true);
    expect(sameSelectionBinding(bindingA, bindingB)).toBe(false);
    expect(sameSelectionBinding(bindingA, bindingOtherScope)).toBe(false);
    expect(sameSelectionBinding(bindingA, bindingSameIdsNewGen)).toBe(false);

    const pending: PendingDelete = {
      ids: ["b", "a"],
      effect: "Removes 2 transactions from Everyday; they leave every list, search and report.",
      confirmToken: "sumdoor_cfm_test",
      binding: bindingA,
    };
    expect(reconcilePendingDelete(pending, sameOrderIndependent)).toBe(pending);
    expect(reconcilePendingDelete(pending, bindingB)).toBeNull();
    expect(reconcilePendingDelete(pending, bindingOtherScope)).toBeNull();
    expect(reconcilePendingDelete(pending, bindingSameIdsNewGen)).toBeNull();
  });
});

const NO_BULK_REQUESTS: BulkRequests = {
  beginBulkRequest: () => 0,
  isLatestBulkRequest: () => false,
  settleBulkSuccess: () => {},
  settleBulkWarning: () => {},
};

describe("scoped selection and placeholder disabling", () => {
  test("reconciles selection and error state across filter round trips without restoring stale entries", () => {
    const octoberSelected: ScopedSelectionState = {
      scope: "october",
      selection: { t1: true },
      userSelectionGeneration: 1,
    };
    const octoberError: BulkErrorState = {
      scopeKey: "october",
      userSelectionGeneration: 1,
      idsKey: "t1",
      message: "Cannot remove",
    };

    // Same scope keeps selection and error
    expect(reconcileSelectionState(octoberSelected, "october")).toBe(octoberSelected);
    expect(
      reconcileBulkErrorState(octoberError, {
        userSelectionGeneration: 1,
        scopeKey: "october",
        sortedIds: ["t1"],
      }),
    ).toBe(octoberError);

    // Switching to September clears selection and advances generation
    const september = reconcileSelectionState(octoberSelected, "september");
    expect(september).toEqual({ scope: "september", selection: {}, userSelectionGeneration: 2 });
    const clearedError = reconcileBulkErrorState(octoberError, {
      userSelectionGeneration: september.userSelectionGeneration,
      scopeKey: september.scope,
      sortedIds: [],
    });
    expect(clearedError).toBeNull();

    // Returning to October never restores old selection or old generation
    const backToOctober = reconcileSelectionState(september, "october");
    expect(backToOctober).toEqual({ scope: "october", selection: {}, userSelectionGeneration: 3 });
    expect(
      reconcileBulkErrorState(octoberError, {
        userSelectionGeneration: backToOctober.userSelectionGeneration,
        scopeKey: backToOctober.scope,
        sortedIds: ["t1"],
      }),
    ).toBeNull();
  });

  test("disables table and card checkboxes and hides bulk bars while selectionDisabled is true", () => {
    const client = makeQueryClient();
    const trpcClient = createTRPCClient({
      links: apiLinks({ headers: () => Promise.resolve({}), postQueries: new Set() }),
    });
    const html = renderToStaticMarkup(
      inCatalogue(
        <QueryClientProvider client={client}>
          <trpc.TRPCProvider trpcClient={trpcClient} queryClient={client}>
            <TransactionsTable
              mode="list"
              rows={[transaction("t1")]}
              format={FORMAT}
              loading={false}
              initialSettings={SETTINGS}
              places={TRANSACTION_PLACES}
              onNearEnd={() => {}}
              selectionDisabled
              selectionState={{
                scope: "september",
                selection: { t1: true },
                userSelectionGeneration: 0,
              }}
              onSelectionStateChange={() => {}}
              bulkRequests={NO_BULK_REQUESTS}
            />
          </trpc.TRPCProvider>
        </QueryClientProvider>,
      ),
    );
    expect(html).not.toContain('data-slot="table-bulk-bar"');
    expect(html).not.toContain('data-slot="mobile-table-bulk-bar"');
    const checkboxes = [...html.matchAll(/<button[^>]*role="checkbox"[^>]*>/g)].map((m) => m[0]);
    expect(checkboxes.length).toBeGreaterThanOrEqual(3);
    for (const checkbox of checkboxes) {
      expect(checkbox).toContain("disabled");
    }
  });
});

describe("post-commit jobs_unavailable classification", () => {
  test("distinguishes jobs_unavailable from confirm_unavailable and preserves detached notice until scope or selection changes", () => {
    expect(
      classifyBulkError({ data: { code: "SERVICE_UNAVAILABLE", reason: "jobs_unavailable" } }),
    ).toEqual({
      messageKey: "errorJobsUnavailable",
      refreshReads: true,
      persistAfterRefresh: true,
    });
    expect(
      classifyBulkError({ data: { code: "SERVICE_UNAVAILABLE", reason: "confirm_unavailable" } }),
    ).toEqual({
      messageKey: "errorUnavailable",
      refreshReads: false,
      persistAfterRefresh: false,
    });
    expect(classifyBulkError(new Error("network drop"))).toEqual({
      messageKey: "errorUncertain",
      refreshReads: true,
      persistAfterRefresh: true,
    });
    expect(classifyBulkError({ data: { httpStatus: 500 } })).toEqual({
      messageKey: "errorUncertain",
      refreshReads: true,
      persistAfterRefresh: true,
    });
    expect(classifyBulkError({ data: { httpStatus: 502 } })).toEqual({
      messageKey: "errorUncertain",
      refreshReads: true,
      persistAfterRefresh: true,
    });
    expect(classifyBulkError({ data: { code: "SERVICE_UNAVAILABLE" } })).toEqual({
      messageKey: "errorUncertain",
      refreshReads: true,
      persistAfterRefresh: true,
    });
    expect(classifyBulkError({ data: { httpStatus: 504 } })).toEqual({
      messageKey: "errorUncertain",
      refreshReads: true,
      persistAfterRefresh: true,
    });
    expect(classifyBulkError({ meta: { response: { status: 502 } } })).toEqual({
      messageKey: "errorUncertain",
      refreshReads: true,
      persistAfterRefresh: true,
    });
    expect(classifyBulkError({ data: { code: "BAD_REQUEST", httpStatus: 400 } })).toEqual({
      messageKey: "errorGeneric",
      refreshReads: false,
      persistAfterRefresh: false,
    });
    expect(classifyBulkError({ data: { code: "TOO_MANY_REQUESTS", httpStatus: 429 } })).toEqual({
      messageKey: "errorGeneric",
      refreshReads: false,
      persistAfterRefresh: false,
    });
    expect(classifyBulkError({ meta: { response: { status: 400 } } })).toEqual({
      messageKey: "errorGeneric",
      refreshReads: false,
      persistAfterRefresh: false,
    });
    expect(classifyBulkError({ data: { code: "CONFLICT", reason: "not_removable" } })).toEqual({
      messageKey: "errorNotRemovable",
      refreshReads: false,
      persistAfterRefresh: false,
    });

    const refusal: BulkErrorState = {
      scopeKey: "all",
      userSelectionGeneration: 1,
      idsKey: "t1,t2",
      message: enGB.ledger.transactions.bulk.errorNotRemovable,
    };
    const selected = { userSelectionGeneration: 1, scopeKey: "all", sortedIds: ["t1", "t2"] };
    expect(reconcileBulkErrorState(refusal, selected)).toBe(refusal);
    for (const changed of [
      { ...selected, sortedIds: ["t2"] },
      { ...selected, sortedIds: [] },
      { ...selected, userSelectionGeneration: 2 },
      { ...selected, scopeKey: "september" },
    ]) {
      expect(reconcileBulkErrorState(refusal, changed)).toBeNull();
    }

    const detachedAlert: DetachedBulkAlert = {
      scopeKey: "posted",
      userSelectionGeneration: 1,
      message: enGB.ledger.transactions.bulk.errorJobsUnavailable,
    };
    expect(reconcileDetachedBulkAlert(detachedAlert, "posted", 1)).toBe(detachedAlert);
    expect(reconcileDetachedBulkAlert(detachedAlert, "posted", 2)).toBeNull();
    expect(reconcileDetachedBulkAlert(detachedAlert, "all", 1)).toBeNull();
    expect(reconcileDetachedBulkAlert(null, "posted", 1)).toBeNull();
  });
});

describe("the post-commit warning while a refresh changes the selected rows", () => {
  const { errorJobsUnavailable, errorUncertain } = enGB.ledger.transactions.bulk;
  const countOf = (html: string, text: string) => html.split(text).length - 1;
  const TABLE = 'data-table-id="transactions"';

  test.each([
    { left: "all", rows: ["t1", "t2", "t3"], count: "2 rows selected", list: TABLE },
    { left: "some", rows: ["t2", "t3"], count: "1 row selected", list: TABLE },
    { left: "none", rows: ["t3"], count: null, list: TABLE },
    { left: "none (and no other row)", rows: [], count: null, list: 'data-variant="no_match"' },
  ])("shows once above the list when $left of the selected rows stay", ({ rows, count, list }) => {
    for (const warning of [errorUncertain, errorJobsUnavailable]) {
      const html = pageOf(
        rows.map((id) => transaction(id)),
        TRANSACTION_PLACES,
        "?status=posted",
        { initialSelection: { t1: true, t2: true }, initialBulkAlert: warning },
      );
      expect(countOf(html, 'data-slot="bulk-error"')).toBe(1);
      expect(countOf(html, warning)).toBe(1);
      expect(html.indexOf(warning)).toBeLessThan(html.indexOf(list));
      const [, shownCount = null] = html.match(/data-slot="table-bulk-count"[^>]*>([^<]*)</) ?? [];
      expect(shownCount).toBe(count);
    }
  });
});

describe("the order of bulk requests that overlap", () => {
  const { errorJobsUnavailable, errorUncertain } = enGB.ledger.transactions.bulk;
  type OpenRequest = BulkRequestOrigin & { readonly id: number };

  function openBulkView(scope: string, selection: RowSelectionState) {
    let selectionState: ScopedSelectionState = { scope, selection, userSelectionGeneration: 1 };
    let alert: DetachedBulkAlert | null = null;
    const mounted: ReturnType<typeof useBulkRequests>[] = [];
    const render = (nextScope = selectionState.scope) => {
      selectionState = reconcileSelectionState(selectionState, nextScope);
      alert = reconcileDetachedBulkAlert(alert, nextScope, selectionState.userSelectionGeneration);
    };
    const setSelectionState = (next: SetStateAction<ScopedSelectionState>) => {
      selectionState = typeof next === "function" ? next(selectionState) : next;
      render();
    };
    const setDetachedAlert = (next: SetStateAction<DetachedBulkAlert | null>) => {
      alert = typeof next === "function" ? next(alert) : next;
      render();
    };
    function Probe() {
      mounted.push(useBulkRequests(setSelectionState, setDetachedAlert));
      return null;
    }
    renderToStaticMarkup(<Probe />);
    const [handlers] = mounted;
    if (handlers === undefined) throw new Error("useBulkRequests returned no handlers");
    const { bulkRequests, changeSelection, dismissBulkAlert } = handlers;
    return {
      navigate: render,
      dismiss: dismissBulkAlert,
      select: (next: RowSelectionState) =>
        changeSelection((state) => ({
          ...state,
          selection: next,
          userSelectionGeneration: state.userSelectionGeneration + 1,
        })),
      begin: (): OpenRequest => ({
        id: bulkRequests.beginBulkRequest(),
        scopeKey: selectionState.scope,
        userSelectionGeneration: selectionState.userSelectionGeneration,
      }),
      isLatest: ({ id }: OpenRequest) => bulkRequests.isLatestBulkRequest(id),
      succeed: ({ id, ...origin }: OpenRequest) => bulkRequests.settleBulkSuccess(id, origin),
      warn: ({ id, ...origin }: OpenRequest, message: string) =>
        bulkRequests.settleBulkWarning(id, { ...origin, message }),
      shown: () => ({ selection: selectionState.selection, warning: alert?.message ?? null }),
    };
  }

  const BOTH = { t1: true, t2: true };

  test("a dropped older answer does not replace the warning of a newer request on the same selection", () => {
    const view = openBulkView("tag-a", BOTH);
    const older = view.begin();
    const newer = view.begin();
    view.warn(newer, errorJobsUnavailable);
    view.warn(older, errorUncertain);
    expect(view.shown()).toEqual({ selection: BOTH, warning: errorJobsUnavailable });
  });

  test("a dropped older answer shows no warning after Dismiss", () => {
    const view = openBulkView("tag-a", BOTH);
    const older = view.begin();
    const newer = view.begin();
    view.warn(newer, errorJobsUnavailable);
    view.dismiss();
    view.warn(older, errorUncertain);
    view.warn(newer, errorJobsUnavailable);
    expect(view.shown()).toEqual({ selection: BOTH, warning: null });
  });

  test("a late HTTP 200 keeps the newer selection and its warning, on a new filter and on the same one", () => {
    for (const scope of ["all", "tag-a"]) {
      const view = openBulkView("tag-a", BOTH);
      const older = view.begin();
      view.navigate(scope);
      view.select({ t3: true });
      const newer = view.begin();
      view.warn(newer, errorJobsUnavailable);
      view.succeed(older);
      expect(view.shown()).toEqual({ selection: { t3: true }, warning: errorJobsUnavailable });
    }
    const view = openBulkView("tag-a", BOTH);
    const older = view.begin();
    view.warn(view.begin(), errorJobsUnavailable);
    view.succeed(older);
    expect(view.shown()).toEqual({ selection: BOTH, warning: errorJobsUnavailable });
  });

  test("the latest request still shows its warning, clears it when a new request starts, and clears the selection on success", () => {
    const view = openBulkView("tag-a", BOTH);
    view.warn(view.begin(), errorUncertain);
    expect(view.shown()).toEqual({ selection: BOTH, warning: errorUncertain });
    const retry = view.begin();
    expect(view.isLatest(retry)).toBe(true);
    expect(view.shown()).toEqual({ selection: BOTH, warning: null });
    view.succeed(retry);
    expect(view.shown()).toEqual({ selection: {}, warning: null });
  });

  test("an answer has no effect after the User changes the selection or leaves the filter and returns", () => {
    const edited = openBulkView("tag-a", BOTH);
    const beforeEdit = edited.begin();
    edited.select({ t2: true });
    expect(edited.isLatest(beforeEdit)).toBe(false);
    edited.warn(beforeEdit, errorUncertain);
    edited.succeed(beforeEdit);
    expect(edited.shown()).toEqual({ selection: { t2: true }, warning: null });

    const returned = openBulkView("tag-a", BOTH);
    const beforeLeave = returned.begin();
    returned.navigate("all");
    returned.warn(beforeLeave, errorUncertain);
    expect(returned.shown()).toEqual({ selection: {}, warning: null });
    returned.navigate("tag-a");
    returned.warn(beforeLeave, errorUncertain);
    const left = returned.shown();
    returned.succeed(beforeLeave);
    expect(returned.shown()).toEqual({ selection: {}, warning: null });
    expect(returned.shown().selection).toBe(left.selection);
  });
});

describe("client-side Tag name validation", () => {
  test("accepts visible storable Tag names including 101-character names and rejects blank, format, NUL, and lone surrogate input", () => {
    expect(isStorableTagName("a".repeat(101))).toBe(true);
    expect(isStorableTagName("  Café trip  ")).toBe(true);
    expect(isStorableTagName("")).toBe(false);
    expect(isStorableTagName("   ")).toBe(false);
    expect(isStorableTagName("\u200B")).toBe(false);
    expect(isStorableTagName("\u0007")).toBe(false);
    expect(isStorableTagName("bad\u0000tag")).toBe(false);
    expect(isStorableTagName("bad\uD800tag")).toBe(false);
    expect(
      classifyBulkError({ data: { code: "BAD_REQUEST", reason: "addTags.0: invalid" } }),
    ).toEqual({
      messageKey: "tagsInvalidName",
      refreshReads: false,
      persistAfterRefresh: false,
    });
  });
});

test("[control:B09-S5-MONEY] the Split difference has a signed, grouped amount and a spoken sign", () => {
  const html = renderToStaticMarkup(
    inCatalogue(<SplitAmount amountMinor={-123456} currency="GBP" format={FORMAT} difference />),
  );
  expect(html).toContain("Difference ");
  expect(html).toContain('aria-hidden="true">−£1,234.56');
  expect(html).toContain("minus £1,234.56");
});

test("[control:B09-S5-COPY] the file name and action use the kind identifier", () => {
  function Files() {
    const t = useTranslations("ledger.transactions.files");
    return ["receipt", "invoice", "statement", "unknown"].map((kind, i) => (
      <span key={kind} aria-label={t("open", { kind, index: i + 1 })}>
        {t("name", { kind, index: i + 1 })}
      </span>
    ));
  }
  const html = renderToStaticMarkup(inCatalogue(<Files />));
  expect(html).toContain('"Open receipt 1">Receipt 1');
  expect(html).toContain('"Open invoice 2">Invoice 2');
  expect(html).toContain('"Open statement 3">Statement 3');
  expect(html).toContain('"Open file 4">File 4');
});

test("[control:B09-S5-FOCUS] the sheet refreshes a stale Attachment link when the tab regains focus", async () => {
  const client = makeQueryClient();
  const trpcClient = createTRPCClient<AppRouter>({ links: [] });
  const path = "space/receipt.pdf";
  const detail = {
    ...transaction("t1"),
    notes: null,
    tags: [],
    attachments: [
      { id: "file", inboxItemId: null, path, name: "receipt.pdf", kind: "receipt" as const },
    ],
    splits: [],
    splitsStale: false,
    transfer: null,
    flowTypeOverride: null,
  };
  const render = () =>
    renderToStaticMarkup(
      inCatalogue(
        <QueryClientProvider client={client}>
          <trpc.TRPCProvider trpcClient={trpcClient} queryClient={client}>
            <TransactionFiles transaction={detail} />
          </trpc.TRPCProvider>
        </QueryClientProvider>,
      ),
    );
  render();
  const query = client.getQueryCache().find({ queryKey: ["transaction-attachment", path] });
  if (!query) throw new Error("Missing Attachment query");
  const observer = new QueryObserver(client, { ...query.options, queryKey: query.queryKey });
  const original = { ...browser };
  const createSignedUrl = mock()
    .mockResolvedValueOnce({ data: { signedUrl: "https://example.com/first" }, error: null })
    .mockResolvedValueOnce({ data: { signedUrl: "https://example.com/second" }, error: null });
  await mock.module("@sumdoor/supabase/clients/browser", () => ({
    createBrowserSupabase: () => ({ storage: { from: () => ({ createSignedUrl }) } }),
  }));
  client.mount();
  try {
    observer.subscribe(() => {});
    await query.promise;
    const refocus = async (minutes: number) => {
      focusManager.setFocused(false);
      setSystemTime(new Date(query.state.dataUpdatedAt + minutes * 60_000));
      focusManager.setFocused(true);
      await new Promise<void>((resolve) => setImmediate(resolve));
      return {
        calls: createSignedUrl.mock.calls.length,
        href: render().match(/<a [^>]*href="([^"]+)"/)?.[1],
      };
    };
    expect(await refocus(29)).toEqual({ calls: 1, href: "https://example.com/first" });
    expect(await refocus(61)).toEqual({ calls: 2, href: "https://example.com/second" });
  } finally {
    observer.destroy();
    client.unmount();
    client.clear();
    focusManager.setFocused(undefined);
    setSystemTime();
    await mock.module("@sumdoor/supabase/clients/browser", () => original);
  }
});

test("[control:B09-S5-ROWS] the sheet shows each saved Split with its Category, amount, Flow type and note", () => {
  const client = makeQueryClient();
  const trpcClient = createTRPCClient({
    links: apiLinks({ headers: () => Promise.resolve({}), postQueries: new Set() }),
  });
  const cache = (path: string, data: unknown) =>
    client.setQueryData([path.split("."), { type: "query" }], data);
  cache("profile.get", { locale: "en-GB" });
  cache("profile.options", { currencies: [{ code: "GBP", exponent: 2 }] });
  cache("categories.list", { state: "ready", data: [{ id: "rent", name: "Rent" }] });
  const detail = {
    ...transaction("t1", { splitCount: 2 }),
    notes: null,
    tags: [],
    attachments: [],
    splitsStale: false,
    transfer: null,
    flowTypeOverride: null,
    splits: [
      {
        id: "a",
        categoryId: "rent",
        amountMinor: -1500,
        currency: "GBP",
        flowType: "essential_regular" as const,
        note: "Room",
      },
      {
        id: "b",
        categoryId: null,
        amountMinor: 250,
        currency: "GBP",
        flowType: "refund" as const,
        note: null,
      },
    ],
  };
  const html = renderToStaticMarkup(
    inCatalogue(
      <QueryClientProvider client={client}>
        <trpc.TRPCProvider trpcClient={trpcClient} queryClient={client}>
          <SplitEditor transaction={detail} />
        </trpc.TRPCProvider>
      </QueryClientProvider>,
    ),
  );
  expect(html).toContain("Edit splits");
  expect(html).toContain("Rent");
  expect(html).toContain("Room");
  expect(html).toContain("−£15.00");
  expect(html).toContain("+£2.50");
  expect(html).toContain("Refund");
  expect(html).toContain("Uncategorised");
  expect(html.match(/data-slot="flow-type-chip"/g)).toHaveLength(2);
});

test("clearing a Split Category leaves the other line and both amounts and notes intact", () => {
  const first = { id: "a", categoryId: "food", amount: "-12", note: "Tea" };
  const second = { id: "b", categoryId: "rent", amount: "-50", note: "Room" };
  expect(updateSplitLine([first, second], "b", { categoryId: null })).toEqual([
    first,
    { ...second, categoryId: null },
  ]);
});

function actionDialog() {
  const queryClient = makeQueryClient();
  const client = createTRPCClient<AppRouter>({ links: [] });
  const api = createTRPCOptionsProxy<AppRouter>({ client, queryClient });
  queryClient.setQueryData([["profile", "get"], { type: "query" }], {
    locale: "en-GB",
    space: { id: "owner" },
  });
  queryClient.setQueryData(api.profile.options.queryKey(), {
    countries: [],
    currencies: [
      { code: "GBP", exponent: 2 },
      { code: "EUR", exponent: 2 },
    ],
  });
  queryClient.setQueryData(api.rules.list.queryKey({}), { rules: [], run: null });
  const source = {
    ...transaction("source", { displayName: "Orchard" }),
    notes: null,
    tags: [],
    attachments: [],
    splits: [],
    splitsStale: false,
    transfer: null,
    flowTypeOverride: null,
  };
  const match = { ...source, id: "match" };
  queryClient.setQueryData(api.transactions.get.queryKey({ id: match.id }), match);
  const runId = "run";
  const query = spyOn(getUntypedClient(client), "query");
  const mutation = spyOn(getUntypedClient(client), "mutation");
  const invalidate = spyOn(queryClient, "invalidateQueries");
  const routerRefresh = mock(() => {});
  const queue = createRefreshQueue(routerRefresh);
  const refresh = spyOn(trpc, "useRouterRefresh").mockReturnValue(queue);
  const dom = createTestDom();
  const previousLocation = Object.getOwnPropertyDescriptor(globalThis, "location");
  Reflect.set(globalThis, "location", new URL("https://app.sumdoor.invalid/transactions"));
  const container = dom.doc.createElement("div");
  dom.doc.body?.appendChild(container);
  const root = createMountedRoot(createRoot, container);
  const tick = () =>
    act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  const click = async (word: string, within?: string, index = 0) => {
    const scope = within
      ? dom.doc.querySelectorAll(within)[index]
      : (dom.doc.querySelector('[role="dialog"]') ?? dom.doc);
    const node =
      word === "checkbox"
        ? dom.doc.querySelector('[role="checkbox"]')
        : scope?.querySelectorAll("button").find((button) => button.textContent === word);
    if (!node) throw new Error("Missing " + word + " in " + dom.doc.body?.textContent);
    await act(async () => {
      node.dispatchEvent(new DomEvent("click", { bubbles: true }));
    });
    await tick();
  };
  const render = async (child: ReactNode) => {
    await act(async () =>
      root.render(
        inCatalogue(
          <NuqsTestingAdapter>
            <QueryClientProvider client={queryClient}>
              <trpc.TRPCProvider trpcClient={client} queryClient={queryClient}>
                {child}
              </trpc.TRPCProvider>
            </QueryClientProvider>
          </NuqsTestingAdapter>,
        ),
      ),
    );
  };
  async function close() {
    await act(async () => root.unmount());
    if (previousLocation) Object.defineProperty(globalThis, "location", previousLocation);
    else Reflect.deleteProperty(globalThis, "location");
    dom.restore();
    refresh.mockRestore();
    invalidate.mockRestore();
    mutation.mockRestore();
    query.mockRestore();
    queryClient.clear();
  }
  const openSimilar = async () => {
    await render(<SimilarAction transaction={source} />);
    await click(enGB.rules.similar);
  };
  const checkAlert = (message: string) => {
    const alert = dom.doc.querySelector('[role="alert"]');
    expect(alert?.textContent).toBe(message);
    expect(alert?.getAttribute("class") ?? "").toContain("text-destructive");
  };
  return {
    queryClient,
    api,
    query,
    mutation,
    invalidate,
    routerRefresh,
    queue,
    runId,
    match,
    click,
    tick,
    doc: dom.doc,
    render,
    openSimilar,
    checkAlert,
    close,
  };
}

const purchase = {
  id: "10000000-0000-4000-8000-000000000001",
  accountId: "10000000-0000-4000-8000-000000000002",
  importBatchId: null,
  description: "Harbour tram",
  bookedDate: "2026-10-29",
  currency: "EUR",
  amountMinor: -1000,
};
const receiptMatch = {
  kind: "receipt_match",
  id: "10000000-0000-4000-8000-000000000003",
  createdAt: checkedAt,
  confidence: 95,
  transaction: purchase,
  document: {
    id: "10000000-0000-4000-8000-000000000004",
    merchant: "Harbour",
    date: purchase.bookedDate,
    currency: "EUR",
    amountMinor: 1000,
  },
} satisfies ReviewCard;

test("receipt review shows an unsigned total beside the signed purchase", async () => {
  const { queryClient, api, render, doc, close } = actionDialog();
  try {
    queryClient.setQueryData(
      api.duplicates.find.queryKey({ offset: 0 }),
      reviewQueue([receiptMatch]),
    );
    await render(<ReviewQueue />);
    const [receipt, payment] = doc.querySelectorAll('[data-slot="amount"]');
    expect(payment?.querySelector('[aria-hidden="true"]')?.textContent).toBe("-€10.00");
    expect(receipt?.querySelector('[aria-hidden="true"]')?.textContent).toBe("€10.00");
    expect(receipt?.className).toContain("text-foreground");
    expect(receipt?.className).not.toContain("text-inflow");
  } finally {
    await close();
  }
});

test("review shows a neutral status for a missing Transaction amount", async () => {
  const { queryClient, api, render, doc, close } = actionDialog();
  try {
    queryClient.setQueryData(
      api.duplicates.find.queryKey({ offset: 0 }),
      reviewQueue([
        {
          id: purchase.id,
          kind: "needs_review",
          createdAt: checkedAt,
          reason: "missing_amount",
          transaction: { ...purchase, amountMinor: null },
        },
      ]),
    );
    await render(<ReviewQueue />);
    const card = doc.querySelector('[data-review-card="needs_review"]');
    expect(card?.textContent).toContain(enGB.status.notAvailable);
    const chip = card
      ?.querySelectorAll('[data-slot="status-chip"]')
      .find((node) => node.textContent === enGB.status.notAvailable);
    expect(chip?.className ?? "").toContain("text-neutral-ink");
  } finally {
    await close();
  }
});

const pendingMatch = {
  id: purchase.id,
  kind: "needs_review",
  reason: "tie",
  createdAt: checkedAt,
  transaction: purchase,
  ties: [
    {
      candidateId: "10000000-0000-4000-8000-000000000009",
      pending: {
        ...purchase,
        id: "10000000-0000-4000-8000-000000000010",
        description: "PENDING Harbour",
        bookedDate: null,
        effectiveDate: "2026-10-27",
      },
      evidence: { reason: "tie", sameAmount: true, daysApart: 2, descriptorSimilarity: 1 },
    },
    {
      candidateId: "10000000-0000-4000-8000-000000000011",
      pending: {
        ...purchase,
        id: "10000000-0000-4000-8000-000000000012",
        description: "Harbour station",
        amountMinor: -950,
        bookedDate: null,
        effectiveDate: "2026-10-28",
      },
      evidence: { reason: "tie", sameAmount: false, daysApart: 1, descriptorSimilarity: 1 },
    },
  ],
} satisfies ReviewCard;

test("review compares every pending match with the posted transaction", async () => {
  const { queryClient, api, render, doc, close } = actionDialog();
  try {
    queryClient.setQueryData(
      api.duplicates.find.queryKey({ offset: 0 }),
      reviewQueue([pendingMatch]),
    );
    await render(<ReviewQueue />);
    const card = doc.querySelector('[data-review-card="needs_review"]');
    expect(card?.textContent).not.toContain(enGB.ledger.review.checkCurrency);
    expect(card?.textContent).toContain(enGB.ledger.review.tie);
    expect(card?.textContent).toContain("Harbour tram");
    const rows = card?.querySelectorAll('[data-slot="pending-match"]');
    expect(rows).toHaveLength(2);
    expect(rows?.[0]?.textContent).toContain("PENDING Harbour");
    expect(rows?.[0]?.textContent).toContain("27 Oct 2026");
    expect(rows?.[0]?.textContent).toContain("-€10.00");
    expect(rows?.[1]?.textContent).toContain("Harbour station");
    expect(rows?.[1]?.textContent).toContain("28 Oct 2026");
    expect(rows?.[1]?.textContent).toContain("-€9.50");
  } finally {
    await close();
  }
});

test("review dismisses just the chosen pending match and clears a failed attempt", async () => {
  const { queryClient, api, render, doc, mutation, click, checkAlert, close } = actionDialog();
  try {
    queryClient.setQueryData(
      api.duplicates.find.queryKey({ offset: 0 }),
      reviewQueue([pendingMatch]),
    );
    mutation.mockRejectedValueOnce(new Error("offline"));
    await render(<ReviewQueue />);
    await click(enGB.ledger.review.dismiss, '[data-slot="pending-match"]');
    checkAlert(enGB.ledger.review.actionFailed);
    const candidateId = "10000000-0000-4000-8000-000000000011";
    mutation.mockResolvedValueOnce({
      candidateId,
      aId: purchase.id,
      bId: "10000000-0000-4000-8000-000000000012",
      activityId: "10000000-0000-4000-8000-000000000013",
    });
    await click(enGB.ledger.review.dismiss, '[data-slot="pending-match"]', 1);
    expect(mutation.mock.calls.map(([path, input]) => [path, input])).toEqual([
      ["duplicates.dismiss", { candidateId: "10000000-0000-4000-8000-000000000009" }],
      ["duplicates.dismiss", { candidateId }],
    ]);
    expect(doc.querySelector('[role="alert"]')).toBeNull();
  } finally {
    await close();
  }
});

const duplicate = {
  id: "10000000-0000-4000-8000-000000000005",
  kind: "duplicate",
  version: "a".repeat(64),
  createdAt: checkedAt,
  tier: 4,
  score: 1,
  evidence: { sameAmount: true, daysApart: 1, descriptorSimilarity: 1 },
  a: purchase,
  b: { ...purchase, id: "10000000-0000-4000-8000-000000000006", bookedDate: "2026-10-30" },
} satisfies ReviewCard;

test("review checks an individual pair and clears the selection without a decision", async () => {
  const { queryClient, api, render, doc, click, mutation, close } = actionDialog();
  try {
    queryClient.setQueryData(api.duplicates.find.queryKey({ offset: 0 }), reviewQueue([duplicate]));
    await render(<ReviewQueue />);
    await click("checkbox");
    expect(doc.body?.textContent).toContain("1 pair selected");
    await click("Clear");
    expect(doc.body?.textContent).not.toContain("1 pair selected");
    expect(mutation).not.toHaveBeenCalled();
  } finally {
    await close();
  }
});

test.each(["Clear", "checkbox"])(
  "a failed bulk dismissal clears its alert on %s",
  async (control) => {
    const { queryClient, api, render, doc, click, mutation, checkAlert, close } = actionDialog();
    try {
      queryClient.setQueryData(
        api.duplicates.find.queryKey({ offset: 0 }),
        reviewQueue([duplicate]),
      );
      mutation.mockRejectedValueOnce(new Error("offline"));
      await render(<ReviewQueue />);
      await click("checkbox");
      await click(enGB.ledger.review.dismiss, '[data-slot="review-bulk-bar"]');
      checkAlert(enGB.ledger.review.actionFailed);
      await click(control);
      expect(doc.body?.textContent).not.toContain("1 pair selected");
      expect(doc.querySelector('[role="alert"]')?.textContent).toBeUndefined();
      await click("checkbox");
      expect(doc.body?.textContent).toContain("1 pair selected");
      expect(doc.querySelector('[role="alert"]')?.textContent).toBeUndefined();
    } finally {
      await close();
    }
  },
);

const reviewBar = '[data-slot="review-bulk-bar"]';

async function failBulkMerge(dialog: ReturnType<typeof actionDialog>) {
  const { queryClient, api, render, doc, click, checkAlert } = dialog;
  const alertCount = () => doc.querySelectorAll('[role="alert"]').length;
  queryClient.setQueryData(api.duplicates.find.queryKey({ offset: 0 }), reviewQueue([duplicate]));
  await render(<ReviewQueue />);
  expect(alertCount()).toBe(0);
  await click("checkbox");
  expect(alertCount()).toBe(0);
  const preview = spyOn(challenge, "reviewChallenge").mockResolvedValue(null);
  try {
    await click(enGB.ledger.review.merge, reviewBar);
    expect(preview).toHaveBeenCalledTimes(1);
    expect(alertCount()).toBe(1);
    checkAlert(enGB.ledger.review.actionFailed);
  } finally {
    preview.mockRestore();
  }
  return alertCount;
}

test.each(["Clear", "checkbox"])("a failed bulk merge clears its alert on %s", async (control) => {
  const dialog = actionDialog();
  try {
    const alertCount = await failBulkMerge(dialog);
    await dialog.click(control);
    expect(dialog.doc.querySelector(reviewBar)).toBeNull();
    expect(alertCount()).toBe(0);
  } finally {
    await dialog.close();
  }
});

test("a failed bulk merge clears its alert when Dismiss starts and succeeds", async () => {
  const dialog = actionDialog();
  try {
    const alertCount = await failBulkMerge(dialog);
    const response = Promise.withResolvers<unknown>();
    dialog.mutation.mockImplementationOnce(() => response.promise);
    await dialog.click(enGB.ledger.review.dismiss, reviewBar);
    const pending = alertCount();
    response.resolve({
      decisions: [
        {
          candidateId: duplicate.id,
          aId: duplicate.a.id,
          bId: duplicate.b.id,
          activityId: "10000000-0000-4000-8000-000000000007",
        },
      ],
    });
    await dialog.tick();
    expect(dialog.doc.querySelector(reviewBar)).toBeNull();
    expect({ pending, succeeded: alertCount() }).toEqual({ pending: 0, succeeded: 0 });
  } finally {
    await dialog.close();
  }
});

test("a failed bulk merge leaves only the new alert if Dismiss fails after reselection", async () => {
  const dialog = actionDialog();
  try {
    const alertCount = await failBulkMerge(dialog);
    await dialog.click("Clear");
    const cleared = alertCount();
    await dialog.click("checkbox");
    const reselected = alertCount();
    dialog.mutation.mockRejectedValueOnce(new Error("offline"));
    await dialog.click(enGB.ledger.review.dismiss, reviewBar);
    dialog.checkAlert(enGB.ledger.review.actionFailed);
    const failed = alertCount();
    await dialog.click("Clear");
    expect({ cleared, reselected, failed, final: alertCount() }).toEqual({
      cleared: 0,
      reselected: 0,
      failed: 1,
      final: 0,
    });
  } finally {
    await dialog.close();
  }
});

test("partial review never reports an empty queue or a last check", async () => {
  const { queryClient, api, render, doc, close } = actionDialog();
  try {
    queryClient.setQueryData(api.duplicates.find.queryKey({ offset: 0 }), {
      ...reviewQueue([]),
      complete: false,
    });
    await render(<ReviewQueue />);
    expect(doc.body?.textContent).toContain(enGB.ledger.review.partial);
    expect(doc.body?.textContent).not.toContain(enGB.ledger.review.empty);
    expect(doc.body?.textContent).not.toContain("Last checked");
  } finally {
    await close();
  }
});

test("an unavailable review shows the failed read without an empty result", async () => {
  const { query, render, doc, tick, close } = actionDialog();
  try {
    query.mockRejectedValue(new Error("offline"));
    await render(<ReviewQueue />);
    await tick();
    expect(doc.body?.textContent).toContain(enGB.ledger.review.failed);
    expect(doc.body?.textContent).not.toContain(enGB.ledger.review.empty);
    expect(doc.body?.textContent).not.toContain("Last checked");
  } finally {
    await close();
  }
});

const survivor = {
  baseCurrency: "EUR",
  rawDescription: purchase.description,
  bookedDate: purchase.bookedDate,
  notes: null,
  attachments: [],
  tags: [],
  splits: [],
};

type MergePlan = Extract<
  NonNullable<ReturnType<typeof useMerge>["confirmation"]>,
  { kind: "merge" }
>["plan"];

function mergePreview(plan: Pick<MergePlan, "survivingFields" | "conflicts" | "loserValues">) {
  return (
    <MergePreview
      timeZone="America/New_York"
      format={FORMAT}
      action={{
        busy: false,
        failed: false,
        clearError: mock(),
        lastMerge: null,
        remaining: 0,
        finalFocus: () => null,
        previewSelection: mock(),
        preview: mock(),
        previewUndo: mock(),
        confirm: mock(),
        cancel: mock(),
        confirmation: {
          kind: "merge",
          pair: duplicate,
          choice: purchase.id,
          token: "preview",
          plan: {
            candidateId: duplicate.id,
            canonicalId: purchase.id,
            loserId: duplicate.b.id,
            ...plan,
          },
        },
      }}
    />
  );
}

test.each([null, -990])(
  "merge preview shows a neutral status for an unavailable base amount (%s)",
  async (loser) => {
    const { render, doc, close } = actionDialog();
    try {
      await render(
        mergePreview({
          survivingFields: { ...survivor, baseAmountMinor: -1000 },
          loserValues: { baseCurrency: null },
          conflicts: [{ field: "baseAmountMinor", survivor: -1000, loser, winner: "survivor" }],
        }),
      );
      const dialog = doc.querySelector('[role="dialog"]');
      expect(dialog?.textContent).toContain("€10.00");
      const chip = dialog?.querySelector('[data-slot="status-chip"]');
      expect(chip?.textContent).toBe(enGB.status.notAvailable);
      expect(chip?.className ?? "").toContain("text-neutral-ink");
    } finally {
      await close();
    }
  },
);

test("merge preview formats calendar dates in the summary and both rows", async () => {
  const { render, doc, close } = actionDialog();
  try {
    await render(
      mergePreview({
        survivingFields: {
          ...survivor,
          authorizedDate: "2026-10-28",
          fxRateDate: "2026-10-27",
          reconciledAt: checkedAt,
        },
        loserValues: { baseCurrency: "EUR" },
        conflicts: [
          {
            field: "bookedDate",
            survivor: purchase.bookedDate,
            loser: duplicate.b.bookedDate,
            winner: "survivor",
          },
          { field: "authorizedDate", survivor: "2026-10-28", loser: null, winner: "survivor" },
          { field: "fxRateDate", survivor: "2026-10-27", loser: null, winner: "survivor" },
          { field: "reconciledAt", survivor: checkedAt, loser: null, winner: "survivor" },
        ],
      }),
    );
    const dialog = doc.querySelector('[role="dialog"]');
    expect(dialog?.textContent).not.toContain("2026-10-");
    expect(dialog?.querySelectorAll("time").map((node) => node.textContent)).toEqual([
      "29 Oct 2026",
      "29 Oct 2026",
      "30 Oct 2026",
      "29 Oct 2026",
      "28 Oct 2026",
      "28 Oct 2026",
      "27 Oct 2026",
      "27 Oct 2026",
      "30 Oct 2026, 08:00",
      "30 Oct 2026, 08:00",
    ]);
  } finally {
    await close();
  }
});

test("merge preview names Categories on Transactions and Splits and hides unknown IDs", async () => {
  const { queryClient, render, doc, close } = actionDialog();
  const travel = "20000000-0000-4000-8000-000000000001";
  const fares = "20000000-0000-4000-8000-000000000002";
  const missing = "20000000-0000-4000-8000-000000000003";
  const splits = [
    {
      id: "30000000-0000-4000-8000-000000000001",
      categoryId: fares,
      currency: "EUR",
      amountMinor: -1000,
      note: null,
    },
  ];
  try {
    queryClient.setQueryData([["categories", "list"], { type: "query" }], {
      state: "ready",
      data: [
        { id: travel, name: "Travel" },
        { id: fares, name: "Fares" },
      ],
    });
    await render(
      mergePreview({
        survivingFields: { ...survivor, categoryId: travel, splits },
        loserValues: { baseCurrency: "EUR" },
        conflicts: [
          { field: "categoryId", survivor: travel, loser: missing, winner: "survivor" },
          { field: "splits", survivor: splits, loser: [], winner: "survivor" },
        ],
      }),
    );
    const text = doc.querySelector('[role="dialog"]')?.textContent;
    expect(text).not.toContain(travel);
    expect(text?.match(/Travel/g)).toHaveLength(2);
    expect(text?.match(/Fares/g)).toHaveLength(2);
    expect(text).toContain(enGB.ledger.transactions.splits.categoryUnavailable);
    for (const id of [fares, missing]) expect(text).not.toContain(id);
  } finally {
    await close();
  }
});

test("the empty review queue shows the last check in the profile locale and time zone", async () => {
  const { queryClient, api, render, doc, close } = actionDialog();
  try {
    queryClient.setQueryData([["profile", "get"], { type: "query" }], {
      locale: "en-US",
      timezone: "America/New_York",
      space: { id: "owner" },
    });
    queryClient.setQueryData(api.duplicates.find.queryKey({ offset: 0 }), reviewQueue([]));
    await render(<ReviewQueue />);
    expect(doc.body?.textContent).toContain("Last checked at 8:00 AM.");
  } finally {
    await close();
  }
});

test("review shortcuts announce the key and its action once", () => {
  const html = pageOf([], TRANSACTION_PLACES, "?view=review", {
    suggestions: { items: [], unallocated: null },
  });
  const hints = [...html.matchAll(/<kbd ([^>]*)>([^<]+)<\/kbd>([^<]+)/g)];
  expect(
    hints.map(([, attributes, key]) => attributes?.match(/aria-label="([^"]+)"/)?.[1] ?? key),
  ).toEqual(["j", "k", "m", "l", "d", "u"]);
  expect(Object.fromEntries(hints.map(([, , key, action]) => [key, action]))).toEqual(
    enGB.ledger.review.key,
  );
});

test.each([
  { card: duplicate, button: enGB.ledger.review.dismiss },
  { card: receiptMatch, button: enGB.ledger.review.accept },
  { card: receiptMatch, button: enGB.ledger.review.decline },
])("review shows a destructive alert when $button fails", async ({ card, button }) => {
  const { queryClient, api, render, click, mutation, checkAlert, close } = actionDialog();
  try {
    queryClient.setQueryData(api.duplicates.find.queryKey({ offset: 0 }), reviewQueue([card]));
    mutation.mockRejectedValueOnce(new Error("offline"));
    await render(<ReviewQueue />);
    await click(button);
    checkAlert(enGB.ledger.review.actionFailed);
  } finally {
    await close();
  }
});

test("a completed similar Rule refreshes Transactions once after the pending run", async () => {
  const {
    queryClient,
    api,
    query,
    mutation,
    invalidate,
    routerRefresh,
    queue,
    runId,
    match,
    click,
    tick,
    doc,
    openSimilar,
    close,
  } = actionDialog();
  query
    .mockResolvedValueOnce({ draftId: "draft", similarTransactions: [match] })
    .mockResolvedValueOnce({
      previewRevision: "revision",
      affectedCount: 1,
      changes: [match],
      skipped: [],
    })
    .mockResolvedValueOnce({ run: { id: runId, status: "pending" } })
    .mockResolvedValue({ run: { id: runId, status: "completed", affectedCount: 1 } });
  mutation.mockResolvedValue({
    runId,
    ruleId: "rule",
  });
  try {
    await openSimilar();
    await click(enGB.rules.find);
    await click("checkbox");
    await click(enGB.rules.similarReview);
    await click(enGB.rules.similarConfirm);
    await tick();
    expect(mutation.mock.calls[0]?.[0]).toBe("rules.applyRule");
    expect(doc.body?.textContent).toContain(enGB.rules.pending);
    expect(invalidate).not.toHaveBeenCalled();
    expect(routerRefresh).not.toHaveBeenCalled();
    for (let i = 0; i < 2; i++) {
      await act(async () => {
        await queryClient.refetchQueries(api.rules.list.queryFilter({ runId }));
      });
      await tick();
      expect(doc.body?.textContent).toContain(enGB.rules.completed);
      expect(invalidate.mock.calls).toEqual([[api.transactions.pathFilter()]]);
      expect(routerRefresh).toHaveBeenCalledTimes(1);
      queue.committed();
    }
  } finally {
    await close();
  }
});

describe("Transfer and Rule feedback", () => {
  test("a withdrawal alone has no suggestion heading or list", () => {
    const html = pageOf([], TRANSACTION_PLACES, "?view=review", {
      suggestions: { items: [], unallocated: outgoingLeg },
    });
    expect(html).toContain(enGB.ledger.transfer.cash);
    expect(html).not.toContain(enGB.ledger.transfer.title);
    expect(html).not.toContain('<ul class="space-y-3"></ul>');
  });

  test("a new draft follows the highest priority when the sequence has gaps", async () => {
    const { queryClient, query, click, openSimilar, close } = actionDialog();
    try {
      queryClient.setQueryData([["rules", "list"], { input: {}, type: "query" }], {
        rules: [{ priority: 7 }, { priority: 2 }],
        run: null,
      });
      query.mockResolvedValue({ draftId: "draft", similarTransactions: [] });
      await openSimilar();
      await click(enGB.rules.find);
      expect(query.mock.calls[0]?.[1]).toMatchObject({ draft: { priority: 8 } });
    } finally {
      await close();
    }
  });

  test("the Rule dialog flags failures at discovery, preview, submission and completion", async () => {
    const { query, mutation, click, tick, openSimilar, checkAlert, match, close } = actionDialog();
    const failure = new Error("offline");
    query
      .mockRejectedValueOnce(failure)
      .mockResolvedValueOnce({ draftId: "draft", similarTransactions: [match] })
      .mockRejectedValueOnce(failure)
      .mockResolvedValueOnce({
        previewRevision: "revision",
        affectedCount: 1,
        changes: [match],
        skipped: [],
      })
      .mockResolvedValueOnce({ run: { id: "run", status: "failed" } });
    mutation.mockRejectedValueOnce(failure).mockResolvedValueOnce({ runId: "run", ruleId: "rule" });
    try {
      await openSimilar();
      await click(enGB.rules.find);
      checkAlert(enGB.rules.failure);
      await click(enGB.rules.find);
      await click("checkbox");
      await click(enGB.rules.similarReview);
      checkAlert(enGB.rules.selectionFailed);
      await click(enGB.rules.similarReview);
      await click(enGB.rules.similarConfirm);
      checkAlert(enGB.rules.applyFailed);
      await click(enGB.rules.similarConfirm);
      await tick();
      checkAlert(enGB.rules.failure);
    } finally {
      await close();
    }
  });

  test("review flags a failed suggestion acceptance", async () => {
    const { queryClient, api, render, click, mutation, checkAlert, close } = actionDialog();
    try {
      queryClient.setQueryData(
        api.duplicates.find.queryKey({ offset: 0 }),
        transferQueue({
          items: [
            {
              id: "proposal",
              kind: "transfer",
              outgoing: outgoingLeg,
              incoming: incomingLeg,
              score: "0.85",
              evidence: {},
            },
          ],
          unallocated: null,
        }),
      );
      mutation.mockRejectedValueOnce(new Error("offline"));
      await render(<ReviewQueue />);
      await click(enGB.ledger.transfer.accept);
      checkAlert(enGB.ledger.transfer.failure);
    } finally {
      await close();
    }
  });

  test("bulk confirmation flags a failed link", async () => {
    const { render, click, mutation, checkAlert, close } = actionDialog();
    try {
      const rows = [
        transaction("out"),
        transaction("in", { accountId: "reserve", amountMinor: money(1250) }),
      ];
      mutation.mockRejectedValueOnce(new Error("offline"));
      await render(
        <TransferBulk
          rows={rows}
          ids={["out", "in"]}
          disabled={false}
          overCeiling={false}
          onClearSelection={() => {}}
        />,
      );
      await click(enGB.ledger.transfer.mark);
      await click(enGB.ledger.transfer.mark);
      checkAlert(enGB.ledger.transfer.failure);
    } finally {
      await close();
    }
  });
});
