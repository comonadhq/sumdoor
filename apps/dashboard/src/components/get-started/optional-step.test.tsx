import { expect, spyOn, test } from "bun:test";

import type { AppRouter } from "@sumdoor/api/trpc";
import { enGB, selectClientMessages } from "@sumdoor/i18n";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createTRPCClient } from "@trpc/client";
import { createTRPCOptionsProxy } from "@trpc/tanstack-react-query";
import { NextIntlClientProvider } from "next-intl";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import { renderToReadableStream } from "react-dom/server";

import * as client from "../../trpc/client";
import { createRefreshQueue } from "../../trpc/refresh-queue";
import { OptionalStep } from "./optional-step";

test("first data renders the bank detail from onboarding without a profile read", async () => {
  const queryClient = new QueryClient();
  const trpcClient = createTRPCClient<AppRouter>({ links: [] });
  const trpc = createTRPCOptionsProxy<AppRouter>({ client: trpcClient, queryClient });
  const detail = "Bank availability supplied by onboarding.get";
  queryClient.setQueryData(trpc.onboarding.get.queryKey(), {
    state: "ready",
    data: {
      requiredComplete: true,
      checklistDismissedAt: null,
      bankConnect: { state: "not_enabled", reason: "provider_unsupported", detail },
      steps: [{ id: "first_data", required: false, state: "todo" }],
    },
  });
  const refresh = spyOn(client, "useRouterRefresh").mockReturnValue(createRefreshQueue(() => {}));
  try {
    const stream = await renderToReadableStream(
      <NuqsTestingAdapter>
        <NextIntlClientProvider locale="en-GB" timeZone="UTC" messages={selectClientMessages(enGB)}>
          <QueryClientProvider client={queryClient}>
            <client.TRPCProvider trpcClient={trpcClient} queryClient={queryClient}>
              <OptionalStep id="first_data" />
            </client.TRPCProvider>
          </QueryClientProvider>
        </NextIntlClientProvider>
      </NuqsTestingAdapter>,
    );
    await stream.allReady;
    const html = await new Response(stream).text();
    expect(queryClient.getQueryState(trpc.profile.get.queryKey())).toBeUndefined();
    expect(html).toContain(detail);
  } finally {
    refresh.mockRestore();
  }
});
