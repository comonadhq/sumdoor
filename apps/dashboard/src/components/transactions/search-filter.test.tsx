import { describe, expect, test } from "bun:test";

import { enGB, selectClientMessages } from "@sumdoor/i18n";
import { QueryClientProvider } from "@tanstack/react-query";
import { createTRPCClient } from "@trpc/client";
import { NextIntlClientProvider } from "next-intl";
import { createLoader } from "nuqs/server";
import { renderToStaticMarkup } from "react-dom/server";

import { TRANSACTIONS_PARAMS, transactionsQuery } from "../../lib/search-params/transactions";
import { TRPCProvider } from "../../trpc/client";
import { apiLinks } from "../../trpc/links";
import { makeQueryClient } from "../../trpc/query-client";
import { TRANSACTION_PLACES } from "./registry";
import {
  applyPeriodInputChange,
  createSearchCommitter,
  PeriodPopover,
  SearchFilter,
} from "./search-filter";

const load = createLoader(TRANSACTIONS_PARAMS);

function renderSearchFilter(search: string) {
  const client = makeQueryClient();
  const trpcClient = createTRPCClient({
    links: apiLinks({ headers: () => Promise.resolve({}), postQueries: new Set() }),
  });
  const key = (path: string) => [path.split("."), { type: "query" }];
  client.setQueryData(key("accounts.list"), { state: "ready", data: [] });
  client.setQueryData(key("tags.list"), { state: "empty" });
  client.setQueryData(key("profile.options"), { currencies: [{ code: "GBP", exponent: 2 }] });

  const params = load(new URLSearchParams(search.replace(/^\?/, "")));
  const query = transactionsQuery(params);

  return renderToStaticMarkup(
    <NextIntlClientProvider locale="en-GB" timeZone="UTC" messages={selectClientMessages(enGB)}>
      <QueryClientProvider client={client}>
        <TRPCProvider trpcClient={trpcClient} queryClient={client}>
          <SearchFilter
            params={params}
            query={query}
            locale="en-GB"
            places={TRANSACTION_PLACES}
            onUpdate={() => {}}
          />
        </TRPCProvider>
      </QueryClientProvider>
    </NextIntlClientProvider>,
  );
}

function renderOpenPeriodPopover(from: string | null, to: string | null) {
  return renderToStaticMarkup(
    <NextIntlClientProvider locale="en-GB" timeZone="UTC" messages={selectClientMessages(enGB)}>
      <PeriodPopover open from={from} to={to} onChange={() => {}} />
    </NextIntlClientProvider>,
  );
}

describe("PeriodPopover inverted period", () => {
  test("drops an inverted URL period from the Period trigger badge and chip bar", () => {
    const invertedHtml = renderSearchFilter("?from=2026-10-31&to=2026-10-01");
    const periodButton =
      invertedHtml.match(/<button[^>]*data-filter-trigger="period"[^>]*>[\s\S]*?<\/button>/)?.[0] ??
      "";
    expect(periodButton).toContain("Period");
    expect(periodButton).not.toContain(">1<");
    expect(invertedHtml).not.toContain('data-filter-chip="period"');

    const validHtml = renderSearchFilter("?from=2026-10-01&to=2026-10-31");
    const validPeriodButton =
      validHtml.match(/<button[^>]*data-filter-trigger="period"[^>]*>[\s\S]*?<\/button>/)?.[0] ??
      "";
    expect(validPeriodButton).toContain(">1<");
    expect(validHtml).toContain('data-filter-chip="period"');
  });

  test("renders unset date inputs and no badge or clear button when the period is inverted", () => {
    const invertedHtml = renderOpenPeriodPopover("2026-10-31", "2026-10-01");
    expect(invertedHtml).not.toContain(">1<");
    expect(invertedHtml).not.toContain("2026-10-31");
    expect(invertedHtml).not.toContain("2026-10-01");
    expect(invertedHtml).not.toContain(enGB.ledger.transactions.filter.clearPeriod);
    expect(
      [...invertedHtml.matchAll(/<input[^>]*type="date"[^>]*value="([^"]*)"/g)].map((m) => m[1]),
    ).toEqual(["", ""]);

    const validHtml = renderOpenPeriodPopover("2026-10-01", "2026-10-31");
    expect(validHtml).toContain(">1<");
    expect(validHtml).toContain(enGB.ledger.transactions.filter.clearPeriod);
    expect(
      [...validHtml.matchAll(/<input[^>]*type="date"[^>]*value="([^"]*)"/g)].map((m) => m[1]),
    ).toEqual(["2026-10-01", "2026-10-31"]);
  });

  test("drops partial and out-of-range dates from PeriodPopover and SearchFilter", () => {
    for (const partial of ["0002-10-01", "0020-10-01", "0202-10-01", "1899-12-31"]) {
      const filterHtml = renderSearchFilter(`?from=${partial}`);
      expect(filterHtml).not.toContain('data-filter-chip="period"');
      const popoverHtml = renderOpenPeriodPopover(partial, null);
      expect(popoverHtml).not.toContain(">1<");
      expect(popoverHtml).not.toContain(partial);
      expect(
        [...popoverHtml.matchAll(/<input[^>]*type="date"[^>]*value="([^"]*)"/g)].map((m) => m[1]),
      ).toEqual(["", ""]);
    }
  });

  test("holds partial year keystrokes in local draft and commits only valid ledger dates or empty clear", () => {
    const patches: { from?: string | null; to?: string | null }[] = [];
    let draft = { from: "", to: "" };
    let committed: { from: string | null; to: string | null } = { from: null, to: null };

    const typeInto = (field: "from" | "to", value: string) => {
      const next = applyPeriodInputChange(draft, committed, field, value);
      draft = next.draft;
      if (next.patch !== null) {
        patches.push(next.patch);
        committed = {
          from: next.patch.from === undefined ? committed.from : next.patch.from,
          to: next.patch.to === undefined ? committed.to : next.patch.to,
        };
      }
    };

    for (const partial of ["0002-10-01", "0020-10-01", "0202-10-01", "1899-12-31", "10000-01-01"]) {
      typeInto("from", partial);
      expect(draft.from).toBe(partial);
      expect(patches).toEqual([]);
    }

    typeInto("from", "2026-10-01");
    expect(draft.from).toBe("2026-10-01");
    expect(patches).toEqual([{ from: "2026-10-01", to: null }]);

    for (const partial of ["0002-10-31", "0020-10-31", "0202-10-31", "2026-02-30"]) {
      typeInto("to", partial);
      expect(draft.to).toBe(partial);
      expect(patches).toHaveLength(1);
    }

    typeInto("to", "2026-10-31");
    expect(patches).toEqual([
      { from: "2026-10-01", to: null },
      { from: "2026-10-01", to: "2026-10-31" },
    ]);

    typeInto("from", "");
    expect(patches).toEqual([
      { from: "2026-10-01", to: null },
      { from: "2026-10-01", to: "2026-10-31" },
      { from: null, to: "2026-10-31" },
    ]);

    typeInto("from", "1900-01-01");
    typeInto("to", "9999-12-31");
    expect(committed).toEqual({ from: "1900-01-01", to: "9999-12-31" });
  });
});

describe("createSearchCommitter", () => {
  test("uses history replace on debounced typing and history push on Enter or blur when changed", () => {
    let committed: string | null = null;
    const commits: { readonly next: string | null; readonly history: "push" | "replace" }[] = [];
    const scheduled = new Map<number, () => void>();
    let nextId = 1;

    const committer = createSearchCommitter({
      delayMs: 200,
      schedule: (callback) => {
        const id = nextId;
        nextId += 1;
        scheduled.set(id, callback);
        return () => {
          scheduled.delete(id);
        };
      },
      getCommitted: () => committed,
      onCommit: (next, history) => {
        committed = next;
        commits.push({ next, history });
      },
    });

    const flushTimers = () => {
      for (const [id, fn] of scheduled.entries()) {
        scheduled.delete(id);
        fn();
      }
    };

    // Debounced typing with pauses replaces history instead of pushing multiple entries
    committer.change("gre");
    expect(commits).toEqual([]);
    flushTimers();
    expect(commits).toEqual([{ next: "gre", history: "replace" }]);

    committer.change("green");
    flushTimers();
    expect(commits).toEqual([
      { next: "gre", history: "replace" },
      { next: "green", history: "replace" },
    ]);

    // Enter cancels pending debounce and pushes one history entry when changed
    committer.change("greenfield");
    expect(scheduled.size).toBe(1);
    committer.commit("greenfield");
    expect(scheduled.size).toBe(0);
    expect(commits).toEqual([
      { next: "gre", history: "replace" },
      { next: "green", history: "replace" },
      { next: "greenfield", history: "push" },
    ]);

    // Pressing Enter again with unchanged text commits nothing
    committer.commit("greenfield");
    expect(commits).toHaveLength(3);

    // Blur cancels pending debounce and pushes one history entry when changed
    committer.change("brightwater");
    expect(scheduled.size).toBe(1);
    committer.blur();
    expect(scheduled.size).toBe(0);
    expect(commits).toEqual([
      { next: "gre", history: "replace" },
      { next: "green", history: "replace" },
      { next: "greenfield", history: "push" },
      { next: "brightwater", history: "push" },
    ]);

    // Blur with no pending draft commits nothing
    committer.blur();
    expect(commits).toHaveLength(4);
  });
});

describe("SearchFilter deduplicated array chips", () => {
  test("renders one chip and count 1 when the URL repeats a currency value", () => {
    const html = renderSearchFilter("?currency=GBP,GBP");
    const currencyButton =
      html.match(/<button[^>]*data-filter-trigger="currency"[^>]*>[\s\S]*?<\/button>/)?.[0] ?? "";
    expect(currencyButton).toContain(">1<");
    expect(html.split('data-filter-chip="currency"').length - 1).toBe(1);
  });
});
