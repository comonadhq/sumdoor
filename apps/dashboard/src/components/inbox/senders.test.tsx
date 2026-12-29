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
import { Senders } from "./senders";

test("a failed sender change describes the invalid input with both hint and alert", async () => {
  const client = createTRPCClient<AppRouter>({ links: [] });
  const change = spyOn(getUntypedClient(client), "mutation").mockRejectedValueOnce(
    new Error("Rejected"),
  );
  const queryClient = new QueryClient();
  const dom = createTestDom();
  const container = dom.doc.createElement("div");
  dom.doc.body?.appendChild(container);
  const root = createMountedRoot(createRoot, container);
  try {
    await act(async () =>
      root.render(
        <NextIntlClientProvider locale="en-GB" timeZone="UTC" messages={selectClientMessages(enGB)}>
          <QueryClientProvider client={queryClient}>
            <TRPCProvider trpcClient={client} queryClient={queryClient}>
              <Senders blocks={[]} />
            </TRPCProvider>
          </QueryClientProvider>
        </NextIntlClientProvider>,
      ),
    );
    const sender = container.getElementById("sender");
    expect(sender?.getAttribute("aria-describedby")).toBe("sender-hint");
    expect(sender?.getAttribute("aria-invalid")).not.toBe("true");
    await act(async () => {
      container
        .querySelector("form")
        ?.dispatchEvent(new DomEvent("submit", { bubbles: true, cancelable: true }));
    });
    expect(change).toHaveBeenCalledTimes(1);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const alert = container.querySelector('[role="alert"]');
    expect(alert?.textContent).toBe(enGB.inbox.senderError);
    expect(sender?.getAttribute("aria-invalid")).toBe("true");
    expect(alert?.getAttribute("id")).toBe("sender-error");
    expect(sender?.getAttribute("aria-describedby")?.split(" ")).toEqual([
      "sender-hint",
      "sender-error",
    ]);
  } finally {
    await act(async () => root.unmount());
    dom.restore();
    change.mockRestore();
  }
});
