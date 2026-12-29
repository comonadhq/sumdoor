import { expect, spyOn, test } from "bun:test";

import { enGB, selectClientMessages } from "@sumdoor/i18n";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import { act } from "react";
import { createRoot } from "react-dom/client";

import { createMountedRoot, createTestDom } from "../../test/dom";
import { Original } from "./preview";

const url = "https://storage.example.test/receipt?token=first";
const body = "Coffee & tea\n<img src='https://example.test/pixel'>";

function preview(path = "receipt.txt") {
  const dom = createTestDom();
  const container = dom.doc.createElement("div");
  const root = createMountedRoot(createRoot, container);
  const client = new QueryClient();
  const key = ["inbox-original", path];
  client.setQueryData(key, url);
  const request = spyOn(globalThis, "fetch").mockRejectedValue(new Error("Offline"));
  return {
    container,
    request,
    async show() {
      await act(async () =>
        root.render(
          <NextIntlClientProvider
            locale="en-GB"
            timeZone="UTC"
            messages={selectClientMessages(enGB)}
          >
            <QueryClientProvider client={client}>
              <Original path={path} />
            </QueryClientProvider>
          </NextIntlClientProvider>,
        ),
      );
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    },
    async renew() {
      await act(async () => {
        client.setQueryData(key, url + "-renewed");
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    },
    async close() {
      await act(async () => root.unmount());
      request.mockRestore();
      client.clear();
      dom.restore();
    },
  };
}

test.each(["text/plain", "text/plain; charset=utf-8", "Text/Plain ; charset=UTF-8"])(
  "a %s original displays the email body as literal text",
  async (type) => {
    const view = preview();
    try {
      view.request.mockResolvedValueOnce(new Response(body, { headers: { "content-type": type } }));
      await view.show();
      expect(view.container.querySelector("img")?.getAttribute("src")).toBeUndefined();
      expect(view.request.mock.calls[0]?.[0]).toBe(url);
      expect(view.container.querySelector("pre")?.textContent).toBe(body);
    } finally {
      await view.close();
    }
  },
);

test.each(["offline", "expired", "wrong type"])(
  "a text preview reports an error when %s",
  async (failure) => {
    const view = preview();
    try {
      if (failure === "expired")
        view.request.mockResolvedValueOnce(new Response(body, { status: 403 }));
      if (failure === "wrong type")
        view.request.mockResolvedValueOnce(
          new Response(body, { headers: { "content-type": "text/html" } }),
        );
      await view.show();
      expect(view.container.querySelector('[role="alert"]')?.textContent).toBe(
        enGB.inbox.previewError,
      );
      expect(view.container.querySelector("pre")).toBeNull();
    } finally {
      await view.close();
    }
  },
);

test("renewing the signed URL and closing the preview cancel pending text requests", async () => {
  const view = preview();
  let second: AbortSignal | null | undefined;
  try {
    view.request.mockReturnValue(new Promise<Response>(() => {}));
    await view.show();
    const first = view.request.mock.calls[0]?.[1]?.signal;
    expect(first?.aborted).toBe(false);
    expect(view.container.querySelector('[data-slot="skeleton"]')).not.toBeNull();
    expect(view.container.querySelector('[role="alert"]')).toBeNull();
    await view.renew();
    expect(first?.aborted).toBe(true);
    second = view.request.mock.calls[1]?.[1]?.signal;
    expect(second?.aborted).toBe(false);
  } finally {
    await view.close();
  }
  expect(second?.aborted).toBe(true);
});

test.each([
  ["receipt.pdf", "iframe"],
  ["receipt.png", "img"],
] as const)("%s still uses a signed %s without a text request", async (path, tag) => {
  const view = preview(path);
  try {
    await view.show();
    expect(view.container.querySelector(tag)?.getAttribute("src")).toBe(url);
    expect(view.request).not.toHaveBeenCalled();
  } finally {
    await view.close();
  }
});
