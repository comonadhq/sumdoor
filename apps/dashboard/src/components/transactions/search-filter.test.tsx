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
import { PeriodPopover, SearchFilter } from "./search-filter";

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
});
