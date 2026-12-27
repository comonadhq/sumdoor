import { expect, test } from "bun:test";

import type { AppRouter } from "@sumdoor/api/trpc";
import { enGB, selectClientMessages } from "@sumdoor/i18n";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createTRPCClient } from "@trpc/client";
import { createTRPCOptionsProxy } from "@trpc/tanstack-react-query";
import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";

import { TRPCProvider } from "../../trpc/client";
import { EmptyView } from "./empty-view";

function renderEmpty(firstData: "todo" | "done") {
  const queryClient = new QueryClient();
  const client = createTRPCClient<AppRouter>({ links: [] });
  const trpc = createTRPCOptionsProxy<AppRouter>({ client, queryClient });
  queryClient.setQueryData(trpc.onboarding.get.queryKey(), {
    state: "ready",
    data: {
      requiredComplete: true,
      checklistDismissedAt: null,
      bankConnect: { state: "not_enabled", reason: "provider_unsupported" },
      steps: [{ id: "first_data", required: false, state: firstData }],
    },
  });
  const action = (text: string) => <span>{text}</span>;
  return renderToStaticMarkup(
    <NextIntlClientProvider locale="en-GB" timeZone="UTC" messages={selectClientMessages(enGB)}>
      <QueryClientProvider client={queryClient}>
        <TRPCProvider trpcClient={client} queryClient={queryClient}>
          <EmptyView
            loadErrorKey="onboarding.error.loadFailed"
            noData={{
              sentenceKey: "onboarding.firstData.title",
              actionKey: "onboarding.skip",
              action,
            }}
            noneYet={{
              sentenceKey: "onboarding.aiClient.title",
              actionKey: "onboarding.finish",
              action,
            }}
          />
        </TRPCProvider>
      </QueryClientProvider>
    </NextIntlClientProvider>,
  );
}

test("[control:ONBOARDING-EMPTY-KEYS] EmptyView renders only the supplied keys for the active state", () => {
  const empty = renderEmpty("todo");
  const started = renderEmpty("done");
  expect(empty).toContain('data-variant="no_data"');
  expect(started).toContain('data-variant="none_yet"');
  for (const text of [enGB.onboarding.firstData.title, enGB.onboarding.skip]) {
    expect(empty).toContain(text);
    expect(started).not.toContain(text);
  }
  for (const text of [enGB.onboarding.aiClient.title, enGB.onboarding.finish]) {
    expect(started).toContain(text);
    expect(empty).not.toContain(text);
  }
});
