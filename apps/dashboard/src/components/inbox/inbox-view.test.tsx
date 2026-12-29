import { expect, test } from "bun:test";

import type { AppRouter } from "@sumdoor/api/trpc";
import { enGB, selectClientMessages } from "@sumdoor/i18n";
import { StatusChip } from "@sumdoor/ui/components/status-chip";
import { focusRingInset } from "@sumdoor/ui/lib/utils";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createTRPCClient } from "@trpc/client";
import { createTRPCOptionsProxy } from "@trpc/tanstack-react-query";
import { NextIntlClientProvider } from "next-intl";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import { renderToStaticMarkup } from "react-dom/server";

import { TRPCProvider } from "../../trpc/client";
import { InboxView } from "./inbox-view";

function renderRow(status: "pending" | "suggested") {
  const queryClient = new QueryClient();
  const client = createTRPCClient<AppRouter>({ links: [] });
  const trpc = createTRPCOptionsProxy<AppRouter>({ client, queryClient });
  queryClient.setQueryData(trpc.profile.get.queryKey(), {
    id: "user",
    locale: "en-GB",
    email: null,
    fullName: null,
    timezone: null,
    dateFormat: null,
    numberFormat: null,
    onboardedAt: null,
    space: { id: "owner", homeCountry: "IE", baseCurrency: "EUR", baseCurrencyRun: null },
  });
  queryClient.setQueryData(trpc.profile.options.queryKey(), { countries: [], currencies: [] });
  queryClient.setQueryData(trpc.inbox.address.queryKey(), { address: "receipt@example.test" });
  queryClient.setQueryData(trpc.inbox.list.queryKey({}), {
    items: [
      {
        id: "receipt",
        type: "receipt",
        status,
        amountMinor: null,
        currency: null,
        source: "upload",
        receivedAt: "2026-10-31T00:00:00Z",
        filePaths: ["receipt.pdf"],
        messageId: null,
        sender: null,
        subject: null,
        authVerdict: null,
        date: null,
        dueDate: null,
        merchantGuess: null,
        extracted: null,
        lineItems: null,
      },
    ],
    blocklist: [],
    next: null,
  });
  return renderToStaticMarkup(
    <NuqsTestingAdapter>
      <NextIntlClientProvider locale="en-GB" timeZone="UTC" messages={selectClientMessages(enGB)}>
        <QueryClientProvider client={queryClient}>
          <TRPCProvider trpcClient={client} queryClient={queryClient}>
            <InboxView spaceId="owner" />
          </TRPCProvider>
        </QueryClientProvider>
      </NextIntlClientProvider>
    </NuqsTestingAdapter>,
  );
}

test.each(["pending", "suggested"] as const)("%s has a warning chip", (status) => {
  const chip = renderToStaticMarkup(
    <StatusChip word={enGB.inbox.status[status]} variant="warning" tone="quiet" />,
  );
  expect(renderRow(status)).toContain(chip);
});

test("the Inbox row draws the shared focus outline inside the button", () => {
  const button = renderRow("pending").match(/<li><button[^>]*>/)?.[0];
  expect(button).toContain(focusRingInset);
});

test("a missing amount has a quiet neutral chip inside the Inbox row", () => {
  const row = renderRow("pending").match(/<li><button[^>]*>.*?<\/button>/)?.[0];
  const unavailable = renderToStaticMarkup(
    <StatusChip word={enGB.inbox.unavailable} variant="neutral" tone="quiet" />,
  );
  expect(row).toContain(unavailable);
  expect(row?.match(/<button/g)).toHaveLength(1);
});
