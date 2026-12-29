import { expect, spyOn, test } from "bun:test";

import type { AppRouter } from "@sumdoor/api/trpc";
import { enGB, selectClientMessages } from "@sumdoor/i18n";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createTRPCClient, getUntypedClient } from "@trpc/client";
import { NextIntlClientProvider } from "next-intl";
import { act } from "react";
import { createRoot } from "react-dom/client";

import { createMountedRoot, createTestDom, DomEvent } from "../../test/dom";
import { TRPCProvider } from "../../trpc/client";
import { PAYMENTS } from "./directory";
import { MerchantDirectory } from "./merchant-directory";

function page(name: string, nextCursor: string | null) {
  const payment = {
    id: crypto.randomUUID(),
    merchantId: null,
    rawDescription: name,
    effectiveDate: "2026-10-29",
    baseAmountMinor: { state: "ready", data: { amountMinor: -350, currency: "EUR" } },
  };
  return { state: "ready", data: { items: [payment], nextCursor } };
}

test("a failed next page keeps the first payment visible and retries only the older payments", async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  client.setQueryData([["profile", "get"], { type: "query" }], { locale: "en-GB" });
  client.setQueryData([["profile", "options"], { type: "query" }], {
    currencies: [{ code: "EUR", exponent: 2 }],
  });
  client.setQueryData(
    [["transactions", "list"], { input: PAYMENTS, type: "query" }],
    page("Willow", "older"),
  );
  const trpc = createTRPCClient<AppRouter>({ links: [] });
  const query = spyOn(getUntypedClient(trpc), "query")
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce(page("Elm", null));
  const dom = createTestDom();
  const container = dom.doc.createElement("div");
  const root = createMountedRoot(createRoot, container);
  const click = async (text: string) => {
    const button = container.querySelectorAll("button").find((node) => node.textContent === text);
    if (!button) throw new Error("Missing button: " + text);
    await act(async () => {
      button.dispatchEvent(new DomEvent("click", { bubbles: true }));
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  };
  try {
    await act(async () =>
      root.render(
        <NextIntlClientProvider locale="en-GB" timeZone="UTC" messages={selectClientMessages(enGB)}>
          <QueryClientProvider client={client}>
            <TRPCProvider trpcClient={trpc} queryClient={client}>
              <MerchantDirectory selected={null} />
            </TRPCProvider>
          </QueryClientProvider>
        </NextIntlClientProvider>,
      ),
    );
    expect(container.textContent).toContain("Willow");
    await click(enGB.ui.merchants.directory.more);
    expect(container.textContent).toContain("Willow");
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      enGB.ui.merchants.directory.moreError,
    );
    await click(enGB.ledger.accounts.retry);
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(container.textContent).toContain("Willow");
    expect(container.textContent).toContain("Elm");
    expect(query.mock.calls.map(([path, input]) => [path, input])).toEqual([
      ["transactions.list", { ...PAYMENTS, cursor: "older" }],
      ["transactions.list", { ...PAYMENTS, cursor: "older" }],
    ]);
  } finally {
    await act(async () => root.unmount());
    dom.restore();
    query.mockRestore();
    client.clear();
  }
});
