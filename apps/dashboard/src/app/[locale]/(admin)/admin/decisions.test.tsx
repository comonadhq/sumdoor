import { afterEach, expect, spyOn, test } from "bun:test";

import type { AppRouter } from "@sumdoor/api/trpc";
import { enGB, selectClientMessages } from "@sumdoor/i18n";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createTRPCClient, getUntypedClient } from "@trpc/client";
import { createTRPCOptionsProxy } from "@trpc/tanstack-react-query";
import { NextIntlClientProvider } from "next-intl";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import { act } from "react";

import * as contract from "../../../../components/import/contract";
import { createMountedRoot, createTestDom, DomEvent, DomNode } from "../../../../test/dom";
import { TRPCProvider } from "../../../../trpc/client";
import type { Queue } from "./decisions";
import { Review } from "./review";

const dom = createTestDom();
const { createRoot } = await import("react-dom/client");
dom.restore();

const merchant = {
  id: "one",
  canonicalName: "Forest",
  domain: "forest.ie",
  status: "approved",
  takedown: false,
} as const;
const proposal = {
  submissionId: "two",
  merchantId: null,
  kind: "new",
  submitted: { proposedName: "Vale", domain: "spoof.ie", descriptor: "VALE" },
  dedupHits: [],
} as const;
const challenge = {
  data: { code: "CONFIRM_REQUIRED", reason: "Review the change", confirmToken: "token" },
};
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  await cleanups.pop()?.();
});

function required(node: DomNode | null | undefined, label: string) {
  if (!node) throw new Error("Missing " + label);
  return node;
}
function dispatch(node: DomNode, name: string, count = 1) {
  return act(async () => {
    for (let i = 0; i < count; i++)
      node.dispatchEvent(new DomEvent(name, { bubbles: true, cancelable: true }));
  });
}
function type(input: DomNode, value: string) {
  const set = Object.getOwnPropertyDescriptor(DomNode.prototype, "value")?.set;
  if (!set) throw new Error("Missing value setter");
  return act(async () => {
    Object.assign(input, {
      selectionStart: 0,
      selectionEnd: 0,
      attachEvent: input.addEventListener.bind(input),
      detachEvent: input.removeEventListener.bind(input),
    });
    input.focus();
    input.dispatchEvent(new DomEvent("focusin", { bubbles: true }));
    Reflect.apply(set, input, [value]);
    input.dispatchEvent(new DomEvent("input", { bubbles: true }));
    input.dispatchEvent(new DomEvent("keyup", { bubbles: true }));
    input.blur();
    input.dispatchEvent(new DomEvent("focusout", { bubbles: true }));
  });
}

async function mount(view: "directory" | "submissions" | "audit" = "directory") {
  dom.install();
  const previousLocation = Object.getOwnPropertyDescriptor(globalThis, "location");
  Reflect.set(globalThis, "location", new URL("https://app.sumdoor.invalid/admin/" + view));
  const container = dom.doc.createElement("div");
  dom.doc.body?.appendChild(container);
  const root = createMountedRoot(createRoot, container);
  const client = createTRPCClient<AppRouter>({ links: [] });
  const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
  const trpc = createTRPCOptionsProxy<AppRouter>({ client, queryClient });
  const mutation = spyOn(getUntypedClient(client), "mutation").mockResolvedValue({});
  const encode = spyOn(contract, "encodeFile").mockResolvedValue("cG5n");
  cleanups.push(async () => {
    await act(async () => root.unmount());
    mutation.mockRestore();
    encode.mockRestore();
    queryClient.clear();
    dom.reset();
    dom.restore();
    if (previousLocation) Object.defineProperty(globalThis, "location", previousLocation);
    else Reflect.deleteProperty(globalThis, "location");
  });
  const render = async (row: Queue["directory"][number]) => {
    const data: Queue = {
      directory: [row],
      groups: [{ spaceCount: "3", proposals: [{ ...proposal, dedupHits: [] }] }],
      audit: [
        {
          id: "audit",
          door: "merchants.update",
          targetId: merchant.id,
          at: "2026-07-03T12:34:00Z",
          lifted: false,
        },
      ],
    };
    await act(async () => {
      queryClient.setQueryData(trpc.merchants.reviewQueue.queryKey({ view }), data);
      root.render(
        <NuqsTestingAdapter>
          <NextIntlClientProvider
            locale="en-GB"
            timeZone="UTC"
            messages={selectClientMessages(enGB)}
          >
            <QueryClientProvider client={queryClient}>
              <TRPCProvider trpcClient={client} queryClient={queryClient}>
                <Review view={view} />
              </TRPCProvider>
            </QueryClientProvider>
          </NextIntlClientProvider>
        </NuqsTestingAdapter>,
      );
    });
  };
  const button = (name: string) =>
    required(
      dom.doc.querySelectorAll("button").find((b) => b.textContent === name),
      name,
    );
  const click = (name: string, count = 1) => dispatch(button(name), "click", count);
  const form = () => required(container.querySelector("form"), "form");
  const input = (index: number) =>
    required(
      form()
        .querySelectorAll("input")
        .filter((i) => i.type !== "hidden")[index],
      "input",
    );
  const choose = async (suffix: string, text: string) => {
    const trigger = required(
      container.querySelectorAll("button").find((b) => b.id.endsWith(suffix)),
      suffix,
    );
    await act(async () => {
      trigger.dispatchEvent(
        new DomEvent("keydown", {
          key: text.slice(0, 1).toLowerCase(),
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    expect(trigger.textContent).toContain(text);
  };
  await render(merchant);
  if (view === "directory") await click("Review details");
  return {
    container,
    mutation,
    render,
    click,
    button,
    input,
    choose,
    submit: (count = 1) => dispatch(form(), "submit", count),
  };
}

for (const name of ["Reject", "Remove logo", "Retire", "Confirm decision"]) {
  test("rapid clicks send one " + name + " request", async () => {
    const { mutation, click, choose, input } = await mount(
      name === "Reject" ? "submissions" : "directory",
    );
    if (name === "Reject") expect(input(1).value).toBe("");
    if (name === "Retire") await choose("-reason", "Invalid Merchant");
    if (name === "Confirm decision") {
      mutation.mockRejectedValueOnce(challenge);
      await click("Remove logo");
      mutation.mockClear();
    }
    await click(name, 2);
    expect(mutation.mock.calls.length).toBe(1);
  });
}

test("a blank public name cannot be saved", async () => {
  const { input, button } = await mount();
  expect(input(1).value).toBe(merchant.domain);
  await type(input(0), "   ");
  expect(button("Update").hasAttribute("disabled")).toBe(true);
});

test("an edit clears an earlier failure", async () => {
  const { input, mutation, click, container } = await mount();
  mutation.mockRejectedValueOnce(new Error("failure"));
  await click("Remove logo");
  expect(container.querySelector('[role="alert"]')).not.toBeNull();
  await type(input(0), "New name");
  expect(container.querySelector('[role="alert"]')?.textContent).toBeUndefined();
});

for (const action of ["rename", "takedown"]) {
  test("the saved decision survives a directory refresh after " + action, async () => {
    const { input, click, submit, render, container } = await mount();
    if (action === "rename") {
      await type(input(0), "Oak");
      await submit();
      await render({ ...merchant, canonicalName: "Oak" });
    } else {
      await click("Remove logo");
      await render({ ...merchant, takedown: true });
    }
    expect(container.querySelector('[role="status"]')?.textContent).toBe("Decision saved.");
    await type(input(1), "oak.ie");
    expect(container.querySelector('[role="status"]')?.textContent).toBeUndefined();
  });
}

test("a successful logo update clears the file and all permission fields", async () => {
  const { input, choose, submit, container, button, mutation } = await mount();
  const upload = async () => {
    const file = input(2);
    await act(async () => {
      Reflect.set(file, "files", [new File(["png"], "logo.png")]);
      file.value = "logo.png";
      file.dispatchEvent(new DomEvent("change", { bubbles: true }));
    });
  };
  await upload();
  await choose("-rights", "Permitted brand kit");
  await type(input(3), "https://forest.ie/source");
  await type(input(4), "https://forest.ie/terms");
  await submit();
  expect(mutation.mock.calls[0]?.[1]).toMatchObject({
    permission: "brand_kit",
    file: "cG5n",
    sourceUrl: "https://forest.ie/source",
    termsUrl: "https://forest.ie/terms",
  });
  expect(container.querySelector('[role="status"]')?.textContent).toBe("Decision saved.");
  expect(input(2).value).toBe("");
  expect(container.textContent).not.toContain("Source URL");
  await upload();
  expect(button("Update").hasAttribute("disabled")).toBe(true);
  expect(input(3).value).toBe("");
  expect(input(4).value).toBe("");
});

for (const view of ["directory", "submissions"] as const) {
  test("same-turn submits send one request on " + view, async () => {
    const { input, mutation, submit } = await mount(view);
    await type(input(0), "New Name");
    await submit(2);
    expect(mutation.mock.calls.length).toBe(1);
  });
}

test("audit times identify UTC even during summer time", async () => {
  const { container } = await mount("audit");
  expect(container.querySelector("time")?.textContent).toContain("12:34 UTC");
});

test("confirmation headings and long effects can wrap within the dialog", async () => {
  const { mutation, click } = await mount();
  mutation.mockRejectedValueOnce({ data: { ...challenge.data, reason: "x".repeat(300) } });
  await click("Remove logo");
  for (const slot of ["dialog-title", "dialog-description"]) {
    expect(dom.doc.querySelector(`[data-slot="${slot}"]`)?.className.split(" ")).toContain(
      "wrap-anywhere",
    );
  }
});
