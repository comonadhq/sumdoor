import { expect, spyOn, test } from "bun:test";

import type { AppRouter } from "@sumdoor/api/trpc";
import { enGB, selectClientMessages } from "@sumdoor/i18n";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createTRPCClient, getUntypedClient } from "@trpc/client";
import { createTRPCOptionsProxy } from "@trpc/tanstack-react-query";
import { NextIntlClientProvider } from "next-intl";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";

import { createMountedRoot, createTestDom, DomEvent } from "../../test/dom";
import { TRPCProvider } from "../../trpc/client";
import { BatchList } from "./batch-list";
import * as contract from "./contract";
import type { Draft, Preview, Proposal } from "./contract";
import { ImportFlow } from "./import-flow";
import { canCheckMapping } from "./mapping";
import { createPreviewInterval } from "./preview";
import { ImportError } from "./refusal";
import * as realtime from "./use-realtime";

const batch = "10000000-0000-4000-8000-000000000001";
const draftId = "20000000-0000-4000-8000-000000000002";
const otherDraftId = "30000000-0000-4000-8000-000000000003";

const mapping = {
  date: "Date",
  description: "Description",
  amount: "Amount",
  currency: "Currency",
  header_line: 1,
  delimiter: "comma",
  encoding: "utf-8",
} satisfies Preview["mapping"];

function flowElement(
  search: string,
  queryClient: QueryClient,
  trpcClient = createTRPCClient<AppRouter>({ links: [] }),
  children = <ImportFlow spaceId="space" />,
) {
  return (
    <NuqsTestingAdapter searchParams={search} hasMemory>
      <NextIntlClientProvider locale="en-GB" timeZone="UTC" messages={selectClientMessages(enGB)}>
        <QueryClientProvider client={queryClient}>
          <TRPCProvider trpcClient={trpcClient} queryClient={queryClient}>
            {children}
          </TRPCProvider>
        </QueryClientProvider>
      </NextIntlClientProvider>
    </NuqsTestingAdapter>
  );
}

const profile = {
  id: "user",
  email: null,
  fullName: null,
  locale: "en-GB",
  timezone: null,
  numberFormat: null,
  dateFormat: null,
  onboardedAt: null,
  space: { id: "space", homeCountry: "IE", baseCurrency: "EUR", baseCurrencyRun: null },
};

function renderPreview(...previews: Partial<Preview>[]) {
  const queryClient = new QueryClient();
  const trpcClient = createTRPCClient<AppRouter>({ links: [] });
  const trpc = createTRPCOptionsProxy<AppRouter>({ client: trpcClient, queryClient });
  queryClient.setQueryData(trpc.profile.get.queryKey(), profile);
  queryClient.setQueryData(trpc.profile.options.queryKey(), {
    countries: [],
    currencies: [{ code: "EUR", exponent: 2 }],
  });
  const ids = previews.map((data, index) => {
    const id = index === 0 ? batch : crypto.randomUUID();
    queryClient.setQueryData(trpc.imports.preview.queryKey({ id }), {
      state: "ready",
      data: {
        status: "pending",
        row_count: 0,
        invalid_row_count: 0,
        source: "caller",
        mapping,
        signage: "outflow_negative",
        signageNeedsChoice: false,
        choices: [],
        rows: [],
        invalid: [],
        omitted: [],
        duplicateCount: 0,
        ...data,
      },
    });
    return id;
  });
  return renderToStaticMarkup(flowElement("?batch=" + ids.join(","), queryClient, trpcClient));
}

function clientWithDraft(proposal: Proposal) {
  const queryClient = new QueryClient();
  queryClient.setQueryData<Draft>(["import", "space", draftId], {
    file: new File([], "statement.csv"),
    proposal,
  });
  return queryClient;
}

function renderDraft(proposal: Proposal, step = "targets") {
  const search = "?step=" + step + "&mapping=" + draftId;
  return renderToStaticMarkup(flowElement(search, clientWithDraft(proposal)));
}

test("a pending import shows a warning chip", () => {
  const html = renderPreview({ status: "pending" });
  expect(html).toContain("Pending");
  expect(html).toContain("text-warning-ink");
});

test("an incomplete draft stays on Columns when the URL requests Accounts", () => {
  for (const proposal of [
    { mapping: null, currencies: null },
    { mapping, currencies: [] },
  ]) {
    const html = renderDraft({
      header: ["Date", "Description", "Amount", "Currency"],
      source: null,
      ...proposal,
    });
    expect(html).toMatch(/aria-current="step"[^>]*><span[^>]*>2<\/span>Columns/);
    expect(html).toContain("Check the columns");
    expect(html).toContain("statement.csv");
    expect(html).not.toContain("Choose the file again");
  }
});

test.each([
  ["", "Drop your statement here"],
  ["?mapping=" + draftId, "Drop your statement here"],
  ["?step=mapping&mapping=" + otherDraftId, "other.csv"],
])("a mapping error disappears after navigation to /import%s", async (search, destination) => {
  const original = "?step=mapping&mapping=" + draftId;
  const proposal = {
    mapping,
    header: ["Date", "Description", "Amount", "Currency"],
    source: "caller",
    currencies: ["EUR"],
  } satisfies Proposal;
  const queryClient = clientWithDraft(proposal);
  queryClient.setQueryData<Draft>(["import", "space", otherDraftId], {
    file: new File([], "other.csv"),
    proposal,
  });
  const trpcClient = createTRPCClient<AppRouter>({ links: [] });
  const dom = createTestDom();
  const container = dom.doc.createElement("div");
  const root = createMountedRoot(createRoot, container);
  const encode = spyOn(contract, "encodeFile").mockResolvedValueOnce("Y3N2");
  const query = spyOn(getUntypedClient(trpcClient), "query").mockRejectedValueOnce({
    data: { code: "BAD_REQUEST", reason: "invalid_mapping" },
  });
  const previousLocation = Object.getOwnPropertyDescriptor(globalThis, "location");
  const visit = (params: string) =>
    act(async () => {
      Reflect.set(
        globalThis,
        "location",
        new URL("/import" + params, "https://app.sumdoor.invalid"),
      );
      root.render(flowElement(params, queryClient, trpcClient));
    });
  const click = (name: string) =>
    act(async () => {
      const button = container.querySelectorAll("button").find((node) => node.textContent === name);
      if (!button) throw new Error("Missing button: " + name);
      button.dispatchEvent(new DomEvent("click", { bubbles: true }));
    });
  try {
    await visit(original);
    await click("Edit columns");
    await click("Check mapping");
    await visit(original + "&next=/accounts");
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("Check your columns");
    await visit(search);
    expect(container.textContent).toContain(destination);
    expect(container.textContent).not.toContain("Check your columns");
    await visit(original);
    expect(container.textContent).toContain("Edit columns");
    expect(container.textContent).not.toContain("Check your columns");
  } finally {
    await act(async () => root.unmount());
    if (previousLocation) Object.defineProperty(globalThis, "location", previousLocation);
    else Reflect.deleteProperty(globalThis, "location");
    dom.restore();
    query.mockRestore();
    encode.mockRestore();
  }
});

test("two ambiguous batches have one primary action in the active tab", () => {
  const html = renderPreview({ choices: ["date_format"] }, { choices: ["signage"] });
  expect(html.match(/Show preview/g)).toHaveLength(1);
  expect(html).toContain("Date order");
  expect(html).not.toContain("Confirm import");
});

test("an answered batch shows its rows while another still needs a choice", () => {
  const answered = {
    rows: [
      {
        line: 2,
        bookedDate: "2026-10-05",
        amountMinor: -1200,
        currency: "EUR",
        description: "Island ferry",
        counterparty: null,
      },
    ],
  };
  const html = renderPreview(answered, { choices: ["signage"] });
  expect(html).toContain("Island ferry");
  expect(html).not.toContain("Confirm import");
  expect(renderPreview(answered, {})).toContain("Confirm import");
});

test("only an import refusal with a request ID offers error details", () => {
  function renderError(error: unknown) {
    return renderToStaticMarkup(
      <NextIntlClientProvider locale="en-GB" timeZone="UTC" messages={selectClientMessages(enGB)}>
        <ImportError error={error} />
      </NextIntlClientProvider>,
    );
  }
  const html = renderError({
    data: { code: "BAD_REQUEST", reason: "invalid_mapping", requestId: "synthetic-id" },
  });
  expect(html).toContain("Check your columns");
  expect(html).toContain('aria-haspopup="dialog"');
  expect(html).toContain('aria-expanded="false"');
  expect(renderError("file")).not.toContain("aria-haspopup");
});

test.each(["/transactions?importBatch=" + batch, "/transactions?view=review"])(
  "the completed batch uses the standard underline for %s",
  (href) => {
    const html = renderPreview({ status: "completed" });
    const link = html.match(/<a [^>]+>/g)?.find((tag) => tag.includes(`href="${href}"`));
    const tokens = link?.match(/class="([^"]+)"/)?.[1]?.split(" ");
    expect(tokens).toEqual(
      expect.arrayContaining([
        "underline",
        "decoration-1",
        "decoration-input",
        "underline-offset-3",
        "hover:decoration-foreground",
      ]),
    );
  },
);

test("a fixed currency needs three capital letters before checking columns", () => {
  const fixed = { ...mapping, currency: undefined };
  expect(canCheckMapping({ ...fixed, currency_code: "123" })).toBe(false);
  expect(canCheckMapping({ ...fixed, currency_code: "EU " })).toBe(false);
  expect(canCheckMapping({ ...fixed, currency_code: "EUR" })).toBe(true);
  expect(canCheckMapping(mapping)).toBe(true);
});

test("idle broadcasts do not spend a batch's 26 fallback reads", () => {
  const interval = createPreviewInterval();
  expect(interval(batch, "pending", false, 40)).toBe(false);
  expect(interval(batch, "pending", true, 40)).toBe(1000);
  expect(interval(batch, "running", true, 41)).toBe(2000);
  expect(interval("reopened", "running", false, 72)).toBe(1000);
  expect(interval(batch, "running", true, 65)).toBe(15000);
  expect(interval(batch, "running", true, 66)).toBe(false);
  expect(interval("reopened", "completed", true, 73)).toBe(false);
});

test.each([
  ["n26", "N26"],
  ["monzo", "Monzo"],
  ["starling", "Starling"],
  ["barclays", "Barclays"],
  ["amex-uk", "Amex UK"],
  ["revolut", "Revolut"],
  ["wise", "Wise"],
  ["chase", "Chase"],
])("the matched preset %s has a catalogue name", (source, name) => {
  const html = renderDraft({ mapping, source, header: [], currencies: ["EUR"] }, "mapping");
  expect(html).toContain("Matched the " + name + " preset.");
});

test("an unknown preset keeps the match and hides its slug", () => {
  const html = renderDraft(
    { mapping, source: "future-bank", header: [], currencies: ["EUR"] },
    "mapping",
  );
  expect(html).toContain("Matched a preset.");
  expect(html).not.toContain("future-bank");
});

const undoneAt = "2026-10-31T16:30:21.456Z";
const keptId = "40000000-0000-4000-8000-000000000004";

async function updateHistory(action: () => void) {
  await act(async () => {
    action();
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function batchHistory(timezone: string | null = null) {
  const dom = createTestDom();
  const container = dom.doc.createElement("div");
  dom.doc.body?.appendChild(container);
  const root = createMountedRoot(createRoot, container);
  const queryClient = new QueryClient({
    defaultOptions: { queries: { staleTime: Infinity, retry: false } },
  });
  const trpcClient = createTRPCClient<AppRouter>({ links: [] });
  const trpc = createTRPCOptionsProxy<AppRouter>({ client: trpcClient, queryClient });
  queryClient.setQueryData(trpc.profile.get.queryKey(), { ...profile, timezone });
  const subscription = spyOn(realtime, "useImportRealtime").mockImplementation(() => {});
  const refresh = (undone_at: string | null) =>
    queryClient.setQueryData(trpc.imports.list.queryKey({}), () => ({
      state: "ready" as const,
      data: [
        {
          id: batch,
          account: { id: draftId, name: "Rail fares", currency: "EUR" },
          status: "completed" as const,
          row_count: 2,
          invalid_row_count: 0,
          created_at: "2026-10-30T23:30:00.000Z",
          undone_at,
        },
      ],
    }));

  const initial = refresh(null);
  const query = spyOn(getUntypedClient(trpcClient), "query").mockResolvedValue(initial);
  const response = Promise.withResolvers<unknown>();
  const mutation = spyOn(getUntypedClient(trpcClient), "mutation")
    .mockRejectedValueOnce({
      data: { code: "CONFIRM_REQUIRED", reason: "Remove untouched rows", confirmToken: "token" },
    })
    .mockImplementation(() => response.promise);
  function button(name: string) {
    const target = container.querySelectorAll("button").find((node) => node.textContent === name);
    if (!target) throw new Error("Missing button: " + name);
    return target;
  }
  const click = (name: string) =>
    button(name).dispatchEvent(new DomEvent("click", { bubbles: true }));
  const render = () =>
    act(async () =>
      root.render(flowElement("", queryClient, trpcClient, <BatchList spaceId="space" />)),
    );
  const dialog = () => container.querySelector('[role="dialog"]');
  return {
    container,
    render,
    dialog,
    button,
    click,
    mutation,
    response,
    refresh,
    async open() {
      await render();
      await updateHistory(() => click("Undo"));
      expect(dialog()?.textContent).toContain("Remove untouched rows");
    },
    async close() {
      await act(async () => root.unmount());
      mutation.mockRestore();
      query.mockRestore();
      subscription.mockRestore();
      queryClient.clear();
      dom.restore();
    },
  };
}

test("batch history keeps the dialog open and disables both actions during undo", async () => {
  const view = batchHistory();
  try {
    await view.open();
    await updateHistory(() => view.click("Undo import"));
    expect(view.dialog()).not.toBeNull();
    for (const name of ["Undo import", "Cancel"])
      expect(view.button(name).hasAttribute("disabled")).toBe(true);
  } finally {
    await view.close();
  }
});

test.each([false, true])(
  "batch history handles close requests when pending is %j",
  async (pending) => {
    const view = batchHistory();
    try {
      await view.open();
      const close = view.dialog()?.querySelector("svg")?.closest("button");
      if (!close) throw new Error("Missing dialog close button");
      await updateHistory(() => {
        if (pending) view.click("Undo import");
        close.dispatchEvent(new DomEvent("click", { bubbles: true }));
      });
      expect(view.dialog() !== null).toBe(pending);
    } finally {
      await view.close();
    }
  },
);

test("batch history confirms a double click once and links to the kept transaction", async () => {
  const view = batchHistory();
  try {
    await view.open();
    await updateHistory(() => {
      view.click("Undo import");
      view.click("Undo import");
    });
    expect(view.mutation.mock.calls.map(([path, input]) => [path, input])).toEqual([
      ["imports.undo", { id: batch, confirmToken: undefined }],
      ["imports.undo", { id: batch, confirmToken: "token" }],
    ]);
    await updateHistory(() => {
      view.response.resolve({
        id: batch,
        undone_at: undoneAt,
        softDeletedIds: [],
        keptForReview: [{ id: keptId, reason: "notes" }],
      });
      view.refresh(undoneAt);
    });
    expect(view.dialog()).toBeNull();
    expect(view.container.textContent).toContain("1 transaction kept for review");
    expect(
      view.container.querySelector('[href="/transactions?sheet=transaction&id=' + keptId + '"]'),
    ).not.toBeNull();
  } finally {
    await view.close();
  }
});

test("batch history uses the profile time zone for the creation date", async () => {
  const view = batchHistory("Asia/Tokyo");
  try {
    await view.render();
    const time = view.container.querySelector("time");
    expect(time?.textContent).toBe("31 Oct 2026");
    expect(time?.getAttribute("datetime")).toBe("2026-10-30T23:30:00.000Z");
  } finally {
    await view.close();
  }
});

test("batch history clears an undo error after another session undoes the batch", async () => {
  const view = batchHistory();
  try {
    await view.open();
    await updateHistory(() => {
      view.click("Undo import");
      view.response.reject(new Error("Network unavailable"));
    });
    expect(view.dialog()).toBeNull();
    const alert = () => view.container.querySelector('[role="alert"]');
    expect(alert()?.textContent).toContain("Try again");
    await updateHistory(() => view.refresh(undoneAt));
    expect(view.container.textContent).toContain("Undone");
    expect(alert()?.textContent).toBeUndefined();
    await updateHistory(() => view.refresh(null));
    expect(alert()?.textContent).toBeUndefined();
  } finally {
    await view.close();
  }
});

test("batch history leaves room for the close button and wraps long account names", async () => {
  const view = batchHistory();
  try {
    await view.open();
    const title = view.dialog()?.querySelector('[data-slot="dialog-title"]');
    expect(title?.getAttribute("class")).toContain("pr-6 wrap-anywhere");
  } finally {
    await view.close();
  }
});

test("batch history discards an old confirmation after external undo and restore", async () => {
  const view = batchHistory();
  try {
    await view.open();
    await updateHistory(() => view.refresh(undoneAt));
    expect(view.dialog()).toBeNull();
    await updateHistory(() => view.refresh(null));
    expect(view.dialog() === null).toBe(true);
  } finally {
    await view.close();
  }
});
