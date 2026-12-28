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
import * as contract from "./contract";
import type { Draft, Preview, Proposal } from "./contract";
import { ImportFlow } from "./import-flow";
import { canCheckMapping } from "./mapping";
import { createPreviewInterval } from "./preview";
import { ImportError } from "./refusal";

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
) {
  return (
    <NuqsTestingAdapter searchParams={search} hasMemory>
      <NextIntlClientProvider locale="en-GB" timeZone="UTC" messages={selectClientMessages(enGB)}>
        <QueryClientProvider client={queryClient}>
          <TRPCProvider trpcClient={trpcClient} queryClient={queryClient}>
            <ImportFlow spaceId="space" />
          </TRPCProvider>
        </QueryClientProvider>
      </NextIntlClientProvider>
    </NuqsTestingAdapter>
  );
}

function renderPreview(...previews: Partial<Preview>[]) {
  const queryClient = new QueryClient();
  const trpcClient = createTRPCClient<AppRouter>({ links: [] });
  const trpc = createTRPCOptionsProxy<AppRouter>({ client: trpcClient, queryClient });
  queryClient.setQueryData(trpc.profile.get.queryKey(), {
    id: "user",
    email: null,
    fullName: null,
    locale: "en-GB",
    timezone: null,
    numberFormat: null,
    dateFormat: null,
    onboardedAt: null,
    space: { id: "space", homeCountry: "IE", baseCurrency: "EUR", baseCurrencyRun: null },
  });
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

test("the completed batch uses the standard underline for its transactions link", () => {
  const html = renderPreview({ status: "completed" });
  expect(html).toContain("/transactions?importBatch=" + batch);
  expect(html).toContain(
    "decoration-1 decoration-input underline-offset-3 hover:decoration-foreground",
  );
});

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
