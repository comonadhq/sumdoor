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
  applyPeriodClearedBadInput,
  applyPeriodInputBlur,
  applyPeriodInputChange,
  createSearchCommitter,
  EMPTY_PERIOD_DRAFT,
  isBadPeriodInput,
  isSearchClearTarget,
  PERIOD_BAD_INPUT,
  type PeriodCommitted,
  type PeriodDraftState,
  periodKeyOf,
  PeriodPopover,
  reconcilePeriodDraftState,
  reconcileSearchDraft,
  resolvePeriodDraft,
  resolveSearchDraft,
  type SearchDraft,
  SearchFilter,
  toPeriodDraftState,
} from "./search-filter";
import { NoMatchTransactions } from "./transactions-view";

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

test("the registered chips render without a URL adapter and appear only for filters", () => {
  expect(renderSearchFilter("")).not.toContain("active-filter-chips");
  const html = renderSearchFilter("?category=00000000-0000-4000-8000-000000000001");
  expect(html).toContain('data-filter-chip="category"');
  expect(html).toContain(enGB.ledger.transactions.filter.clearAll);
});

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
    let draftState: PeriodDraftState = null;
    let committed: PeriodCommitted = { from: null, to: null };

    const typeInto = (field: "from" | "to", value: string) => {
      const synced = reconcilePeriodDraftState(draftState, committed);
      const active = synced?.draft ?? EMPTY_PERIOD_DRAFT;
      const next = applyPeriodInputChange(active, committed, field, value);
      draftState = toPeriodDraftState(periodKeyOf(committed), next.draft);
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
      expect(resolvePeriodDraft(draftState, committed).from).toBe(partial);
      expect(patches).toEqual([]);
    }

    typeInto("from", "2026-10-01");
    expect(draftState).toBeNull();
    expect(resolvePeriodDraft(draftState, committed).from).toBe("2026-10-01");
    expect(patches).toEqual([{ from: "2026-10-01", to: null }]);

    for (const partial of ["0002-10-31", "0020-10-31", "0202-10-31", "2026-02-30"]) {
      typeInto("to", partial);
      expect(resolvePeriodDraft(draftState, committed).to).toBe(partial);
      expect(patches).toHaveLength(1);
    }

    typeInto("to", "2026-10-31");
    expect(draftState).toBeNull();
    expect(patches).toEqual([
      { from: "2026-10-01", to: null },
      { from: "2026-10-01", to: "2026-10-31" },
    ]);

    typeInto("from", "");
    expect(draftState).toBeNull();
    expect(patches).toEqual([
      { from: "2026-10-01", to: null },
      { from: "2026-10-01", to: "2026-10-31" },
      { from: null, to: "2026-10-31" },
    ]);

    typeInto("from", "1900-01-01");
    typeInto("to", "9999-12-31");
    expect(committed).toEqual({ from: "1900-01-01", to: "9999-12-31" });
  });

  test("clears local draft on valid date commit and external period changes so Back does not restore a stale end date", () => {
    const initial: PeriodCommitted = { from: "2026-08-01", to: null };
    const committedChange = applyPeriodInputChange(EMPTY_PERIOD_DRAFT, initial, "to", "2026-08-31");
    expect(committedChange.patch).toEqual({ from: "2026-08-01", to: "2026-08-31" });
    expect(committedChange.draft).toEqual(EMPTY_PERIOD_DRAFT);

    const draftState = toPeriodDraftState(periodKeyOf(initial), committedChange.draft);
    expect(draftState).toBeNull();

    // Navigating Back restores ?from=2026-08-01 with an empty end date input
    expect(resolvePeriodDraft(draftState, initial)).toEqual({ from: "2026-08-01", to: "" });

    // Picking 2026-08-31 again produces a clean patch
    const reselected = applyPeriodInputChange(EMPTY_PERIOD_DRAFT, initial, "to", "2026-08-31");
    expect(reselected.patch).toEqual({ from: "2026-08-01", to: "2026-08-31" });

    // An uncommitted draft is dropped when the URL period changes externally and stays cleared on Forward
    const partialChange = applyPeriodInputChange(EMPTY_PERIOD_DRAFT, initial, "to", "0020-08-31");
    expect(partialChange.patch).toBeNull();
    const partialState = toPeriodDraftState(periodKeyOf(initial), partialChange.draft);
    expect(resolvePeriodDraft(partialState, initial)).toEqual({
      from: "2026-08-01",
      to: "0020-08-31",
    });
    const afterExternalChange = reconcilePeriodDraftState(partialState, { from: null, to: null });
    expect(afterExternalChange).toBeNull();
    expect(resolvePeriodDraft(afterExternalChange, initial)).toEqual({
      from: "2026-08-01",
      to: "",
    });

    // Clearing an uncommitted partial back to empty clears the local draft with no URL patch
    const clearedPartial = applyPeriodInputChange(partialChange.draft, initial, "to", "");
    expect(clearedPartial.patch).toBeNull();
    expect(clearedPartial.draft).toEqual(EMPTY_PERIOD_DRAFT);
  });

  test("holds an inverted From edit in draft across blur until To moves past it and commits both bounds together", () => {
    const committed: PeriodCommitted = { from: "2026-10-01", to: "2026-10-31" };
    const key = periodKeyOf(committed);

    const afterFrom = applyPeriodInputChange(EMPTY_PERIOD_DRAFT, committed, "from", "2026-11-01");
    expect(afterFrom.patch).toBeNull();
    expect(afterFrom.draft).toEqual({ from: "2026-11-01", to: null });

    const afterBlur = applyPeriodInputBlur(afterFrom.draft, committed, "from", "2026-11-01", false);
    expect(afterBlur).toEqual({ draft: { from: "2026-11-01", to: null }, patch: null });

    const heldState = toPeriodDraftState(key, afterBlur.draft);
    expect(resolvePeriodDraft(heldState, committed)).toEqual({
      from: "2026-11-01",
      to: "2026-10-31",
    });

    const afterTo = applyPeriodInputChange(afterBlur.draft, committed, "to", "2026-11-30");
    expect(afterTo.patch).toEqual({ from: "2026-11-01", to: "2026-11-30" });
    expect(afterTo.draft).toEqual(EMPTY_PERIOD_DRAFT);
    expect(toPeriodDraftState(key, afterTo.draft)).toBeNull();
  });

  test("holds an inverted To edit in draft across blur until From moves before it and commits both bounds together", () => {
    const committed: PeriodCommitted = { from: "2026-11-01", to: "2026-11-30" };
    const key = periodKeyOf(committed);

    const afterTo = applyPeriodInputChange(EMPTY_PERIOD_DRAFT, committed, "to", "2026-10-15");
    expect(afterTo.patch).toBeNull();
    expect(afterTo.draft).toEqual({ from: null, to: "2026-10-15" });

    const afterBlur = applyPeriodInputBlur(afterTo.draft, committed, "to", "2026-10-15", false);
    expect(afterBlur).toEqual({ draft: { from: null, to: "2026-10-15" }, patch: null });

    const heldState = toPeriodDraftState(key, afterBlur.draft);
    expect(resolvePeriodDraft(heldState, committed)).toEqual({
      from: "2026-11-01",
      to: "2026-10-15",
    });

    const afterFrom = applyPeriodInputChange(afterBlur.draft, committed, "from", "2026-10-01");
    expect(afterFrom.patch).toEqual({ from: "2026-10-01", to: "2026-10-15" });
    expect(afterFrom.draft).toEqual(EMPTY_PERIOD_DRAFT);
    expect(toPeriodDraftState(key, afterFrom.draft)).toBeNull();
  });

  test("commits the held From bound when To is cleared", () => {
    const committed: PeriodCommitted = { from: "2026-10-01", to: "2026-10-31" };

    const afterFrom = applyPeriodInputChange(EMPTY_PERIOD_DRAFT, committed, "from", "2026-11-01");
    expect(afterFrom.patch).toBeNull();
    expect(afterFrom.draft).toEqual({ from: "2026-11-01", to: null });

    const afterBlur = applyPeriodInputBlur(afterFrom.draft, committed, "from", "2026-11-01", false);
    expect(afterBlur).toEqual({ draft: { from: "2026-11-01", to: null }, patch: null });

    const afterClearTo = applyPeriodInputChange(afterBlur.draft, committed, "to", "");
    expect(afterClearTo.patch).toEqual({ from: "2026-11-01", to: null });
    expect(afterClearTo.draft).toEqual(EMPTY_PERIOD_DRAFT);
  });

  test("clears an inverted From draft with no patch when From returns to the committed date", () => {
    const committed: PeriodCommitted = { from: "2026-10-01", to: "2026-10-31" };

    const afterFrom = applyPeriodInputChange(EMPTY_PERIOD_DRAFT, committed, "from", "2026-11-01");
    expect(afterFrom.patch).toBeNull();
    expect(afterFrom.draft).toEqual({ from: "2026-11-01", to: null });

    const restored = applyPeriodInputChange(afterFrom.draft, committed, "from", "2026-10-01");
    expect(restored.patch).toBeNull();
    expect(restored.draft).toEqual(EMPTY_PERIOD_DRAFT);
  });

  test("clears invalid partial drafts on blur while keeping a valid held opposite bound", () => {
    const committed: PeriodCommitted = { from: "2026-10-01", to: "2026-10-31" };

    const afterPartialFrom = applyPeriodInputChange(
      EMPTY_PERIOD_DRAFT,
      committed,
      "from",
      "0020-11-01",
    );
    expect(afterPartialFrom.patch).toBeNull();
    expect(
      applyPeriodInputBlur(afterPartialFrom.draft, committed, "from", "0020-11-01", false),
    ).toEqual({ draft: EMPTY_PERIOD_DRAFT, patch: null });

    const afterOutOfRange = applyPeriodInputChange(
      EMPTY_PERIOD_DRAFT,
      committed,
      "from",
      "1899-12-31",
    );
    expect(afterOutOfRange.patch).toBeNull();
    expect(
      applyPeriodInputBlur(afterOutOfRange.draft, committed, "from", "1899-12-31", false),
    ).toEqual({ draft: EMPTY_PERIOD_DRAFT, patch: null });

    const afterValidFrom = applyPeriodInputChange(
      EMPTY_PERIOD_DRAFT,
      committed,
      "from",
      "2026-11-01",
    );
    const afterPartialTo = applyPeriodInputChange(
      afterValidFrom.draft,
      committed,
      "to",
      "0020-11-30",
    );
    expect(afterPartialTo.patch).toBeNull();
    expect(afterPartialTo.draft).toEqual({ from: "2026-11-01", to: "0020-11-30" });

    const afterToBlur = applyPeriodInputBlur(
      afterPartialTo.draft,
      committed,
      "to",
      "0020-11-30",
      false,
    );
    expect(afterToBlur).toEqual({ draft: { from: "2026-11-01", to: null }, patch: null });

    const afterValidTo = applyPeriodInputChange(afterToBlur.draft, committed, "to", "2026-11-01");
    expect(afterValidTo.patch).toEqual({ from: "2026-11-01", to: "2026-11-01" });
    expect(afterValidTo.draft).toEqual(EMPTY_PERIOD_DRAFT);
  });

  test("holds a valid edit while the opposite draft is invalid and discards uncommitted inverted drafts on close", () => {
    const committed: PeriodCommitted = { from: "2026-10-01", to: "2026-10-31" };
    const key = periodKeyOf(committed);

    const withInvalidOther = applyPeriodInputChange(
      { from: null, to: "0020-10-31" },
      committed,
      "from",
      "2026-10-05",
    );
    expect(withInvalidOther.patch).toBeNull();
    expect(withInvalidOther.draft).toEqual({ from: "2026-10-05", to: "0020-10-31" });

    const afterFrom = applyPeriodInputChange(EMPTY_PERIOD_DRAFT, committed, "from", "2026-11-01");
    expect(afterFrom.patch).toBeNull();
    const heldState = toPeriodDraftState(key, afterFrom.draft);
    expect(resolvePeriodDraft(heldState, committed)).toEqual({
      from: "2026-11-01",
      to: "2026-10-31",
    });

    const closedState: PeriodDraftState = null;
    expect(resolvePeriodDraft(closedState, committed)).toEqual({
      from: "2026-10-01",
      to: "2026-10-31",
    });
  });

  test("holds badInput empty values without clearing or committing opposite drafts, recovers on valid date or blur", () => {
    const committed: PeriodCommitted = { from: "2026-10-01", to: "2026-10-31" };
    const key = periodKeyOf(committed);

    const afterFrom = applyPeriodInputChange(EMPTY_PERIOD_DRAFT, committed, "from", "2026-11-01");
    expect(afterFrom.patch).toBeNull();
    const afterBadTo = applyPeriodInputChange(afterFrom.draft, committed, "to", "", true);
    expect(afterBadTo.patch).toBeNull();
    expect(afterBadTo.draft).toEqual({ from: "2026-11-01", to: PERIOD_BAD_INPUT });
    expect(isBadPeriodInput(afterBadTo.draft.to)).toBe(true);
    expect(resolvePeriodDraft(toPeriodDraftState(key, afterBadTo.draft), committed)).toEqual({
      from: "2026-11-01",
      to: "",
    });

    const editFromWhileToBad = applyPeriodInputChange(
      afterBadTo.draft,
      committed,
      "from",
      "2026-10-05",
    );
    expect(editFromWhileToBad.patch).toBeNull();
    expect(editFromWhileToBad.draft).toEqual({ from: "2026-10-05", to: PERIOD_BAD_INPUT });

    const afterBadToBlur = applyPeriodInputBlur(afterBadTo.draft, committed, "to", "", true);
    expect(afterBadToBlur).toEqual({ draft: { from: "2026-11-01", to: null }, patch: null });
    expect(resolvePeriodDraft(toPeriodDraftState(key, afterBadToBlur.draft), committed)).toEqual({
      from: "2026-11-01",
      to: "2026-10-31",
    });

    const afterRealClearTo = applyPeriodInputChange(
      afterBadToBlur.draft,
      committed,
      "to",
      "",
      false,
    );
    expect(afterRealClearTo.patch).toEqual({ from: "2026-11-01", to: null });
    expect(afterRealClearTo.draft).toEqual(EMPTY_PERIOD_DRAFT);

    const fixedToInverted = applyPeriodInputChange(
      afterBadTo.draft,
      committed,
      "to",
      "2026-02-28",
      false,
    );
    expect(fixedToInverted.patch).toBeNull();
    expect(fixedToInverted.draft).toEqual({ from: "2026-11-01", to: "2026-02-28" });

    const fixedToValid = applyPeriodInputChange(
      afterBadTo.draft,
      committed,
      "to",
      "2026-11-30",
      false,
    );
    expect(fixedToValid.patch).toEqual({ from: "2026-11-01", to: "2026-11-30" });
    expect(fixedToValid.draft).toEqual(EMPTY_PERIOD_DRAFT);

    const singleBadTo = applyPeriodInputChange(EMPTY_PERIOD_DRAFT, committed, "to", "", true);
    expect(singleBadTo.patch).toBeNull();
    expect(singleBadTo.draft).toEqual({ from: null, to: PERIOD_BAD_INPUT });
    expect(resolvePeriodDraft(toPeriodDraftState(key, singleBadTo.draft), committed)).toEqual({
      from: "2026-10-01",
      to: "",
    });
    const singleBadToBlur = applyPeriodInputBlur(singleBadTo.draft, committed, "to", "", true);
    expect(singleBadToBlur).toEqual({ draft: EMPTY_PERIOD_DRAFT, patch: null });
    expect(resolvePeriodDraft(toPeriodDraftState(key, singleBadToBlur.draft), committed)).toEqual({
      from: "2026-10-01",
      to: "2026-10-31",
    });

    const wideCommitted: PeriodCommitted = { from: "2026-01-01", to: "2026-10-31" };
    const wideBadTo = applyPeriodInputChange(EMPTY_PERIOD_DRAFT, wideCommitted, "to", "", true);
    expect(wideBadTo.patch).toBeNull();
    const wideFixedTo = applyPeriodInputChange(
      wideBadTo.draft,
      wideCommitted,
      "to",
      "2026-02-28",
      false,
    );
    expect(wideFixedTo.patch).toEqual({ from: "2026-01-01", to: "2026-02-28" });
    expect(wideFixedTo.draft).toEqual(EMPTY_PERIOD_DRAFT);

    const novCommitted: PeriodCommitted = { from: "2026-10-31", to: "2026-11-30" };
    const novKey = periodKeyOf(novCommitted);
    const afterTo = applyPeriodInputChange(EMPTY_PERIOD_DRAFT, novCommitted, "to", "2026-10-15");
    expect(afterTo.patch).toBeNull();
    const afterBadFrom = applyPeriodInputChange(afterTo.draft, novCommitted, "from", "", true);
    expect(afterBadFrom.patch).toBeNull();
    expect(afterBadFrom.draft).toEqual({ from: PERIOD_BAD_INPUT, to: "2026-10-15" });
    expect(isBadPeriodInput(afterBadFrom.draft.from)).toBe(true);
    expect(
      resolvePeriodDraft(toPeriodDraftState(novKey, afterBadFrom.draft), novCommitted),
    ).toEqual({
      from: "",
      to: "2026-10-15",
    });

    const editToWhileFromBad = applyPeriodInputChange(
      afterBadFrom.draft,
      novCommitted,
      "to",
      "2026-11-15",
    );
    expect(editToWhileFromBad.patch).toBeNull();
    expect(editToWhileFromBad.draft).toEqual({ from: PERIOD_BAD_INPUT, to: "2026-11-15" });

    const afterBadFromBlur = applyPeriodInputBlur(
      afterBadFrom.draft,
      novCommitted,
      "from",
      "",
      true,
    );
    expect(afterBadFromBlur).toEqual({ draft: { from: null, to: "2026-10-15" }, patch: null });
    expect(
      resolvePeriodDraft(toPeriodDraftState(novKey, afterBadFromBlur.draft), novCommitted),
    ).toEqual({
      from: "2026-10-31",
      to: "2026-10-15",
    });

    const fixedFromValid = applyPeriodInputChange(
      afterBadFrom.draft,
      novCommitted,
      "from",
      "2026-10-01",
      false,
    );
    expect(fixedFromValid.patch).toEqual({ from: "2026-10-01", to: "2026-10-15" });
    expect(fixedFromValid.draft).toEqual(EMPTY_PERIOD_DRAFT);

    const singleBadFrom = applyPeriodInputChange(
      EMPTY_PERIOD_DRAFT,
      novCommitted,
      "from",
      "",
      true,
    );
    expect(singleBadFrom.patch).toBeNull();
    expect(singleBadFrom.draft).toEqual({ from: PERIOD_BAD_INPUT, to: null });
    expect(applyPeriodInputBlur(singleBadFrom.draft, novCommitted, "from", "", true)).toEqual({
      draft: EMPTY_PERIOD_DRAFT,
      patch: null,
    });
  });

  test("commits cleared PERIOD_BAD_INPUT on blur or input when badInput is false and discards when badInput is true", () => {
    const octCommitted: PeriodCommitted = { from: "2026-10-01", to: "2026-10-31" };
    const afterFrom = applyPeriodInputChange(
      EMPTY_PERIOD_DRAFT,
      octCommitted,
      "from",
      "2026-11-01",
    );
    const badToWithOpposite = applyPeriodInputChange(afterFrom.draft, octCommitted, "to", "", true);

    expect(applyPeriodInputBlur(badToWithOpposite.draft, octCommitted, "to", "", false)).toEqual({
      draft: EMPTY_PERIOD_DRAFT,
      patch: { from: "2026-11-01", to: null },
    });
    expect(applyPeriodInputBlur(badToWithOpposite.draft, octCommitted, "to", "", true)).toEqual({
      draft: { from: "2026-11-01", to: null },
      patch: null,
    });

    const clearedByInput = applyPeriodClearedBadInput(
      badToWithOpposite.draft,
      octCommitted,
      "to",
      "",
      false,
    );
    expect(clearedByInput).toEqual({
      draft: EMPTY_PERIOD_DRAFT,
      patch: { from: "2026-11-01", to: null },
    });
    expect(
      applyPeriodInputBlur(
        clearedByInput?.draft ?? EMPTY_PERIOD_DRAFT,
        octCommitted,
        "to",
        "",
        false,
      ),
    ).toEqual({
      draft: EMPTY_PERIOD_DRAFT,
      patch: null,
    });
    expect(
      applyPeriodClearedBadInput(badToWithOpposite.draft, octCommitted, "to", "", true),
    ).toBeNull();
    expect(
      applyPeriodClearedBadInput(badToWithOpposite.draft, octCommitted, "to", "2026-02-28", false),
    ).toBeNull();
    expect(
      applyPeriodClearedBadInput(EMPTY_PERIOD_DRAFT, octCommitted, "to", "", false),
    ).toBeNull();

    const badToSingle = applyPeriodInputChange(EMPTY_PERIOD_DRAFT, octCommitted, "to", "", true);
    expect(applyPeriodInputBlur(badToSingle.draft, octCommitted, "to", "", false)).toEqual({
      draft: EMPTY_PERIOD_DRAFT,
      patch: { from: "2026-10-01", to: null },
    });
    expect(applyPeriodInputBlur(badToSingle.draft, octCommitted, "to", "", true)).toEqual({
      draft: EMPTY_PERIOD_DRAFT,
      patch: null,
    });
    expect(applyPeriodClearedBadInput(badToSingle.draft, octCommitted, "to", "", false)).toEqual({
      draft: EMPTY_PERIOD_DRAFT,
      patch: { from: "2026-10-01", to: null },
    });

    const novCommitted: PeriodCommitted = { from: "2026-10-31", to: "2026-11-30" };
    const afterTo = applyPeriodInputChange(EMPTY_PERIOD_DRAFT, novCommitted, "to", "2026-10-15");
    const badFromWithOpposite = applyPeriodInputChange(
      afterTo.draft,
      novCommitted,
      "from",
      "",
      true,
    );

    expect(
      applyPeriodInputBlur(badFromWithOpposite.draft, novCommitted, "from", "", false),
    ).toEqual({
      draft: EMPTY_PERIOD_DRAFT,
      patch: { from: null, to: "2026-10-15" },
    });
    expect(applyPeriodInputBlur(badFromWithOpposite.draft, novCommitted, "from", "", true)).toEqual(
      {
        draft: { from: null, to: "2026-10-15" },
        patch: null,
      },
    );
    expect(
      applyPeriodClearedBadInput(badFromWithOpposite.draft, novCommitted, "from", "", false),
    ).toEqual({
      draft: EMPTY_PERIOD_DRAFT,
      patch: { from: null, to: "2026-10-15" },
    });

    const badFromSingle = applyPeriodInputChange(
      EMPTY_PERIOD_DRAFT,
      novCommitted,
      "from",
      "",
      true,
    );
    expect(applyPeriodInputBlur(badFromSingle.draft, novCommitted, "from", "", false)).toEqual({
      draft: EMPTY_PERIOD_DRAFT,
      patch: { from: null, to: "2026-11-30" },
    });
    expect(applyPeriodInputBlur(badFromSingle.draft, novCommitted, "from", "", true)).toEqual({
      draft: EMPTY_PERIOD_DRAFT,
      patch: null,
    });

    const openToCommitted: PeriodCommitted = { from: "2026-10-01", to: null };
    const badOpenTo = applyPeriodInputChange(EMPTY_PERIOD_DRAFT, openToCommitted, "to", "", true);
    expect(applyPeriodInputBlur(badOpenTo.draft, openToCommitted, "to", "", false)).toEqual({
      draft: EMPTY_PERIOD_DRAFT,
      patch: null,
    });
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

  test("cancels a pending debounce timer without invoking onDraft in sync and reconciles draft during render", () => {
    const commits: { readonly next: string | null; readonly history: "push" | "replace" }[] = [];
    const drafts: (SearchDraft | null)[] = [];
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
      onDraft: (next) => drafts.push(next),
    });

    const onCommit = (next: string | null, history: "push" | "replace") => {
      commits.push({ next, history });
    };

    const flushTimers = () => {
      for (const [id, fn] of scheduled.entries()) {
        scheduled.delete(id);
        fn();
      }
    };

    committer.sync(null, onCommit);
    expect(drafts).toEqual([]);
    committer.commit("GREENFIELD");
    expect(commits).toEqual([{ next: "GREENFIELD", history: "push" }]);

    const draftCallsBeforeGreenfieldSync = drafts.length;
    committer.sync("GREENFIELD", onCommit);
    expect(drafts).toHaveLength(draftCallsBeforeGreenfieldSync);

    committer.change("RIVERSIDE");
    expect(scheduled.size).toBe(1);
    const activeDraft = drafts.at(-1) ?? null;
    expect(activeDraft).toEqual({ base: "GREENFIELD", value: "RIVERSIDE" });
    expect(resolveSearchDraft(activeDraft, "GREENFIELD")).toBe("RIVERSIDE");

    // External URL changes reconcile during render without calling onDraft inside sync
    expect(reconcileSearchDraft(activeDraft, null)).toBeNull();
    expect(resolveSearchDraft(activeDraft, null)).toBe("");
    expect(reconcileSearchDraft(activeDraft, "OTHER")).toBeNull();
    expect(resolveSearchDraft(activeDraft, "OTHER")).toBe("OTHER");
    const reconciledAfterOther = reconcileSearchDraft(activeDraft, "OTHER");
    expect(resolveSearchDraft(reconciledAfterOther, "GREENFIELD")).toBe("GREENFIELD");

    // Browser Back restores the empty query within 200 ms without effect-driven draft sync
    const draftCallsBeforeSync = drafts.length;
    committer.sync(null, onCommit);
    expect(scheduled.size).toBe(0);
    expect(drafts).toHaveLength(draftCallsBeforeSync);

    // No stale timer or stale blur draft remains to overwrite the restored URL
    flushTimers();
    committer.blur();
    expect(commits).toEqual([{ next: "GREENFIELD", history: "push" }]);
  });

  test("preserves trailing spaces across debounce and clears them on Enter or blur without pushing", () => {
    const commits: { readonly next: string | null; readonly history: "push" | "replace" }[] = [];
    const drafts: (SearchDraft | null)[] = [];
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
      onDraft: (next) => drafts.push(next),
    });

    const onCommit = (next: string | null, history: "push" | "replace") => {
      commits.push({ next, history });
    };

    const flushTimers = () => {
      for (const [id, fn] of scheduled.entries()) {
        scheduled.delete(id);
        fn();
      }
    };

    committer.sync("GREENFIELD", onCommit);
    committer.change("GREENFIELD ");
    expect(drafts.at(-1)).toEqual({ base: "GREENFIELD", value: "GREENFIELD " });
    expect(resolveSearchDraft(drafts.at(-1) ?? null, "GREENFIELD")).toBe("GREENFIELD ");

    // Debounce does not clobber a trailing space when trimmed text matches committed query
    flushTimers();
    expect(commits).toEqual([]);
    expect(drafts.at(-1)).toEqual({ base: "GREENFIELD", value: "GREENFIELD " });

    // Blur clears the draft without pushing a duplicate history entry
    committer.blur();
    expect(drafts.at(-1)).toBeNull();
    expect(commits).toEqual([]);

    // Enter also clears a trailing-space draft cleanly without pushing
    committer.change("GREENFIELD ");
    committer.commit("GREENFIELD ");
    expect(drafts.at(-1)).toBeNull();
    expect(commits).toEqual([]);
  });

  test("cancels pending debounce before Clear and avoids duplicate history pushes", () => {
    const commits: { readonly next: string | null; readonly history: "push" | "replace" }[] = [];
    const drafts: (SearchDraft | null)[] = [];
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
      onDraft: (next) => drafts.push(next),
    });

    const onCommit = (next: string | null, history: "push" | "replace") => {
      commits.push({ next, history });
    };

    const flushTimers = () => {
      for (const [id, fn] of scheduled.entries()) {
        scheduled.delete(id);
        fn();
      }
    };

    // Rapid submit then clear before sync re-runs must still clear
    committer.sync(null, onCommit);
    committer.commit("GREENFIELD");
    committer.commit("");
    expect(commits).toEqual([
      { next: "GREENFIELD", history: "push" },
      { next: null, history: "push" },
    ]);

    // Typing a draft from empty URL and clicking Clear before debounce pushes nothing
    commits.length = 0;
    committer.sync(null, onCommit);
    committer.change("RIVERSIDE");
    expect(scheduled.size).toBe(1);
    committer.clear();
    committer.commit("");
    expect(scheduled.size).toBe(0);
    expect(drafts.at(-1)).toBeNull();
    flushTimers();
    expect(commits).toEqual([]);

    // Typing a draft over a committed query and clicking Clear pushes once and cancels timer
    committer.sync("GREENFIELD", onCommit);
    committer.change("RIVERSIDE");
    expect(scheduled.size).toBe(1);
    committer.clear();
    committer.commit("");
    expect(scheduled.size).toBe(0);
    expect(drafts.at(-1)).toBeNull();
    flushTimers();
    expect(commits).toEqual([{ next: null, history: "push" }]);

    // Clear controls carry data-clear-filters="true" so clicking them does not blur-push a draft
    const html = renderSearchFilter("?q=GREENFIELD");
    expect(html).toContain(enGB.ledger.transactions.filter.clearSearch);
    const clearButtons = [...html.matchAll(/<button[^>]*data-clear-filters="true"[^>]*>/g)];
    expect(clearButtons.length).toBeGreaterThanOrEqual(3);
    expect(
      isSearchClearTarget({
        closest: (selector) => (selector === "[data-clear-filters]" ? {} : null),
      }),
    ).toBe(true);
    expect(isSearchClearTarget({ closest: () => null })).toBe(false);
    expect(isSearchClearTarget(null)).toBe(false);
  });

  test("marks empty-state Clear filters with data-clear-filters and keeps debounce active on clear-target blur until Clear runs", () => {
    const emptyHtml = renderToStaticMarkup(
      <NextIntlClientProvider locale="en-GB" timeZone="UTC" messages={selectClientMessages(enGB)}>
        <NoMatchTransactions onClearFilters={() => {}} />
      </NextIntlClientProvider>,
    );
    expect(emptyHtml).toContain(enGB.common.empty.noMatch.action);
    expect(emptyHtml).toMatch(/<button[^>]*data-clear-filters="true"[^>]*>/);

    const commits: { readonly next: string | null; readonly history: "push" | "replace" }[] = [];
    const drafts: (SearchDraft | null)[] = [];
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
      onDraft: (next) => drafts.push(next),
    });
    const onCommit = (next: string | null, history: "push" | "replace") => {
      commits.push({ next, history });
    };
    const flushTimers = () => {
      for (const [id, fn] of scheduled.entries()) {
        scheduled.delete(id);
        fn();
      }
    };
    const clearTarget = {
      closest: (selector: string) => (selector === "[data-clear-filters]" ? {} : null),
    };
    const otherTarget = { closest: () => null };

    // R4.1: tabbing from search input onto a [data-clear-filters] target and past it without activating
    // skips the immediate blur push but keeps the pending debounce timer active
    committer.sync("GREENFIELD", onCommit);
    committer.change("RIVERSIDE");
    expect(scheduled.size).toBe(1);
    committer.blur(clearTarget);
    expect(commits).toEqual([]);
    expect(scheduled.size).toBe(1);
    flushTimers();
    expect(commits).toEqual([{ next: "RIVERSIDE", history: "replace" }]);
    expect(drafts.at(-1)).toEqual({
      base: "GREENFIELD",
      pendingBase: "RIVERSIDE",
      value: "RIVERSIDE",
    });
    expect(reconcileSearchDraft(drafts.at(-1) ?? null, "RIVERSIDE")).toBeNull();

    // Keyboard Tab onto Clear search followed by Enter/Space within 200 ms cancels debounce and clears search
    commits.length = 0;
    committer.sync("GREENFIELD", onCommit);
    committer.change("RIVERSIDE");
    expect(scheduled.size).toBe(1);
    committer.blur(clearTarget);
    expect(commits).toEqual([]);
    expect(scheduled.size).toBe(1);
    committer.clear();
    committer.commit("");
    expect(scheduled.size).toBe(0);
    expect(drafts.at(-1)).toBeNull();
    flushTimers();
    expect(commits).toEqual([{ next: null, history: "push" }]);

    // Empty-state Clear filters click within 200 ms cancels pending timer with and without URL q
    commits.length = 0;
    committer.sync("NOMATCHXYZ", onCommit);
    committer.change("RIVERSIDE");
    expect(scheduled.size).toBe(1);
    committer.blur(clearTarget);
    expect(commits).toEqual([]);
    expect(scheduled.size).toBe(1);
    committer.clear();
    expect(scheduled.size).toBe(0);
    flushTimers();
    expect(commits).toEqual([]);

    committer.sync(null, onCommit);
    committer.change("RIVERSIDE");
    expect(scheduled.size).toBe(1);
    committer.clear();
    expect(scheduled.size).toBe(0);
    flushTimers();
    expect(commits).toEqual([]);

    // Blurring to a non-clear target still cancels debounce and pushes immediately
    committer.sync("GREENFIELD", onCommit);
    committer.change("RIVERSIDE");
    expect(scheduled.size).toBe(1);
    committer.blur(otherTarget);
    expect(scheduled.size).toBe(0);
    expect(commits).toEqual([{ next: "RIVERSIDE", history: "push" }]);
  });

  test("preserves newer typing draft when an earlier debounced commit arrives in sync", () => {
    const commits: { readonly next: string | null; readonly history: "push" | "replace" }[] = [];
    const drafts: (SearchDraft | null)[] = [];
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
      onDraft: (next) => drafts.push(next),
    });

    const onCommit = (next: string | null, history: "push" | "replace") => {
      commits.push({ next, history });
    };

    const flushTimers = () => {
      for (const [id, fn] of scheduled.entries()) {
        scheduled.delete(id);
        fn();
      }
    };

    committer.sync(null, onCommit);
    committer.change("gre");
    flushTimers();
    expect(commits).toEqual([{ next: "gre", history: "replace" }]);

    // User types more before React re-renders with q=gre
    committer.change("green");
    expect(scheduled.size).toBe(1);
    const inFlightDraft = drafts.at(-1) ?? null;
    expect(inFlightDraft).toEqual({ base: null, pendingBase: "gre", value: "green" });
    expect(resolveSearchDraft(inFlightDraft, null)).toBe("green");
    const rebasedDraft = reconcileSearchDraft(inFlightDraft, "gre");
    expect(rebasedDraft).toEqual({ base: "gre", value: "green" });
    expect(resolveSearchDraft(rebasedDraft, "gre")).toBe("green");
    expect(reconcileSearchDraft(inFlightDraft, "OTHER")).toBeNull();
    expect(reconcileSearchDraft(rebasedDraft, null)).toBeNull();

    const draftCallsBeforeSync = drafts.length;
    committer.sync("gre", onCommit);
    expect(scheduled.size).toBe(1);
    expect(drafts).toHaveLength(draftCallsBeforeSync);

    flushTimers();
    expect(commits).toEqual([
      { next: "gre", history: "replace" },
      { next: "green", history: "replace" },
    ]);
    expect(drafts.at(-1)).toEqual({
      base: "gre",
      pendingBase: "green",
      value: "green",
    });
    expect(reconcileSearchDraft(drafts.at(-1) ?? null, "green")).toBeNull();
  });

  test("preserves trailing spaces when debounce commits a changed query from empty or existing q and clears draft on Back", () => {
    const runScenario = (initialCommitted: string | null) => {
      const commits: { readonly next: string | null; readonly history: "push" | "replace" }[] = [];
      const drafts: (SearchDraft | null)[] = [];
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
        onDraft: (next) => drafts.push(next),
      });

      const onCommit = (next: string | null, history: "push" | "replace") => {
        commits.push({ next, history });
      };

      const flushTimers = () => {
        for (const [id, fn] of scheduled.entries()) {
          scheduled.delete(id);
          fn();
        }
      };

      committer.sync(initialCommitted, onCommit);
      committer.change("GREENFIELD ");
      expect(drafts.at(-1)).toEqual({ base: initialCommitted, value: "GREENFIELD " });

      // Debounce commits the trimmed query via replace while keeping the trailing space in draft
      flushTimers();
      expect(commits).toEqual([{ next: "GREENFIELD", history: "replace" }]);
      const inFlight = drafts.at(-1) ?? null;
      expect(inFlight).toEqual({
        base: initialCommitted,
        pendingBase: "GREENFIELD",
        value: "GREENFIELD ",
      });
      expect(resolveSearchDraft(inFlight, initialCommitted)).toBe("GREENFIELD ");

      // When the debounced URL arrives, reconcile promotes base to GREENFIELD and drops pendingBase
      const promoted = reconcileSearchDraft(inFlight, "GREENFIELD");
      expect(promoted).toEqual({ base: "GREENFIELD", value: "GREENFIELD " });
      expect(resolveSearchDraft(promoted, "GREENFIELD")).toBe("GREENFIELD ");

      // Sync records the committed URL without invoking onDraft inside useEffect
      const draftCallsBeforeSync = drafts.length;
      committer.sync("GREENFIELD", onCommit);
      expect(drafts).toHaveLength(draftCallsBeforeSync);

      // Pressing Back after the debounced commit lands clears the promoted draft instead of restoring it
      expect(reconcileSearchDraft(promoted, initialCommitted)).toBeNull();
      expect(resolveSearchDraft(promoted, initialCommitted)).toBe(initialCommitted ?? "");
      expect(reconcileSearchDraft(promoted, null)).toBeNull();
      expect(resolveSearchDraft(promoted, null)).toBe("");

      // Continuing to type after the debounce produces GREENFIELD GROCERS
      committer.change("GREENFIELD GROCERS");
      expect(drafts.at(-1)).toEqual({ base: "GREENFIELD", value: "GREENFIELD GROCERS" });
      flushTimers();
      expect(commits).toEqual([
        { next: "GREENFIELD", history: "replace" },
        { next: "GREENFIELD GROCERS", history: "replace" },
      ]);
      expect(reconcileSearchDraft(drafts.at(-1) ?? null, "GREENFIELD GROCERS")).toBeNull();

      // Blur after a debounced trailing-space commit clears the draft without pushing a duplicate entry
      committer.sync(initialCommitted, onCommit);
      const commitsBeforeTrailingBlur = commits.length;
      committer.change("GREENFIELD ");
      flushTimers();
      expect(commits).toHaveLength(commitsBeforeTrailingBlur + 1);
      committer.sync("GREENFIELD", onCommit);
      committer.blur();
      expect(drafts.at(-1)).toBeNull();
      expect(commits).toHaveLength(commitsBeforeTrailingBlur + 1);

      // Enter after a debounced trailing-space commit clears the draft without pushing a duplicate entry
      committer.sync(initialCommitted, onCommit);
      const commitsBeforeTrailingEnter = commits.length;
      committer.change("GREENFIELD ");
      flushTimers();
      expect(commits).toHaveLength(commitsBeforeTrailingEnter + 1);
      committer.sync("GREENFIELD", onCommit);
      committer.commit("GREENFIELD ");
      expect(drafts.at(-1)).toBeNull();
      expect(commits).toHaveLength(commitsBeforeTrailingEnter + 1);

      // Typing more characters while the debounced trailing-space commit is still in flight preserves them
      committer.sync(initialCommitted, onCommit);
      committer.change("GREENFIELD ");
      flushTimers();
      committer.change("GREENFIELD G");
      const inFlightTyped = drafts.at(-1) ?? null;
      expect(inFlightTyped).toEqual({
        base: initialCommitted,
        pendingBase: "GREENFIELD",
        value: "GREENFIELD G",
      });
      const promotedTyped = reconcileSearchDraft(inFlightTyped, "GREENFIELD");
      expect(promotedTyped).toEqual({ base: "GREENFIELD", value: "GREENFIELD G" });
      expect(resolveSearchDraft(promotedTyped, "GREENFIELD")).toBe("GREENFIELD G");
      expect(reconcileSearchDraft(promotedTyped, initialCommitted)).toBeNull();
    };

    runScenario(null);
    runScenario("RIVERSIDE");
  });

  test("preserves spaces-only draft when debounce clears an existing query and clears on Back", () => {
    const commits: { readonly next: string | null; readonly history: "push" | "replace" }[] = [];
    const drafts: (SearchDraft | null)[] = [];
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
      onDraft: (next) => drafts.push(next),
    });

    const onCommit = (next: string | null, history: "push" | "replace") => {
      commits.push({ next, history });
    };

    const flushTimers = () => {
      for (const [id, fn] of scheduled.entries()) {
        scheduled.delete(id);
        fn();
      }
    };

    committer.sync("RIVERSIDE", onCommit);
    committer.change(" ");
    flushTimers();
    expect(commits).toEqual([{ next: null, history: "replace" }]);
    const inFlight = drafts.at(-1) ?? null;
    expect(inFlight).toEqual({ base: "RIVERSIDE", pendingBase: null, value: " " });

    const promoted = reconcileSearchDraft(inFlight, null);
    expect(promoted).toEqual({ base: null, value: " " });
    expect(resolveSearchDraft(promoted, null)).toBe(" ");
    expect(reconcileSearchDraft(promoted, "RIVERSIDE")).toBeNull();
    expect(resolveSearchDraft(promoted, "RIVERSIDE")).toBe("RIVERSIDE");

    committer.sync(null, onCommit);
    committer.blur();
    expect(drafts.at(-1)).toBeNull();
    expect(commits).toHaveLength(1);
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
