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
import { AI_CLIENT_LINKS } from "../onboarding/registry";
import { OptionalStep } from "./optional-step";
import type { StepProps } from "./optional-step";

test.each([
  ["first_data", "todo", "Skip for now", "/onboarding?step=ai_client"],
  ["first_data", "done", "Continue", "/onboarding?step=ai_client"],
  ["ai_client", "todo", "Skip for now", "/onboarding?step=inbox_address"],
  ["ai_client", "done", "Continue", "/onboarding?step=inbox_address"],
  ["inbox_address", "todo", "Skip for now", "/"],
  ["inbox_address", "done", "Go to Home", "/"],
] satisfies [StepProps["id"], "done" | "todo", string, string][])(
  "%s when %s offers %s",
  async (id, state, action, href) => {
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
        steps: [{ id, required: false, state }],
      },
    });
    const refresh = spyOn(client, "useRouterRefresh").mockReturnValue(createRefreshQueue(() => {}));
    try {
      const stream = await renderToReadableStream(
        <NuqsTestingAdapter>
          <NextIntlClientProvider
            locale="en-GB"
            timeZone="UTC"
            messages={selectClientMessages(enGB)}
          >
            <QueryClientProvider client={queryClient}>
              <client.TRPCProvider trpcClient={trpcClient} queryClient={queryClient}>
                {id === "ai_client" ? (
                  <OptionalStep id={id} links={AI_CLIENT_LINKS} />
                ) : (
                  <OptionalStep id={id} />
                )}
              </client.TRPCProvider>
            </QueryClientProvider>
          </NextIntlClientProvider>
        </NuqsTestingAdapter>,
      );
      await stream.allReady;
      const html = await new Response(stream).text();
      expect(html).toContain('href="' + href + '"');
      expect(html).toContain(action);
      if (id !== "inbox_address")
        expect(queryClient.getQueryState(trpc.profile.get.queryKey())).toBeUndefined();
      if (id === "first_data") expect(html).toContain(detail);
      if (id === "ai_client") {
        expect(html).toContain('href="https://chatgpt.com/plugins"');
        expect(html).toContain('href="https://support.claude.com/');
        expect(html).toContain(enGB.onboarding.aiClient.loginCommand);
      }
    } finally {
      refresh.mockRestore();
    }
  },
);
