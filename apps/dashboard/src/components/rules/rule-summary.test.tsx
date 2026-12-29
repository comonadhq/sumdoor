import { expect, test } from "bun:test";

import { enGB, selectClientMessages } from "@sumdoor/i18n";
import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";

import { PreviewSummary, RunSummary } from "./rule-summary";

const id = "b1800000-0000-4000-8000-000000000001";
const choices = {
  categoryId: [],
  merchantId: [{ value: id, label: "Blue Tit" }],
  accountId: [],
  currency: [],
  tagId: [],
  kind: [],
  flowType: [],
};
const render = (node: React.ReactNode) =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale="en-GB" timeZone="UTC" messages={selectClientMessages(enGB)}>
      {node}
    </NextIntlClientProvider>,
  );

test("preview groups actions by name and only the count uses tabular figures", () => {
  const preview = {
    previewRevision: "abc",
    ruleId: id,
    affectedCount: 212,
    skipped: [],
    changes: Array.from({ length: 212 }, () => ({
      id: crypto.randomUUID(),
      actions: { merchantId: id },
    })),
  };
  const html = render(<PreviewSummary preview={preview} choices={choices} />);
  expect(html).toContain('class="font-mono tabular-nums">212</span> Transactions would change');
  expect(html.split("Set Merchant to Blue Tit")).toHaveLength(2);
  expect(html).not.toContain(id);
  expect(html).not.toContain("<code");
  const missing = render(
    <PreviewSummary preview={preview} choices={{ ...choices, merchantId: [] }} />,
  );
  expect(missing).toContain("Set Merchant to Unavailable");
  expect(missing).not.toContain(id);
});

test("a run groups skipped reasons and hides all IDs until requested", () => {
  const html = render(
    <RunSummary
      ids={[id]}
      skipped={[
        { id: crypto.randomUUID(), reason: "held" },
        { id: crypto.randomUUID(), reason: "held" },
      ]}
    />,
  );
  expect(html.split("Held for review")).toHaveLength(2);
  expect(html).toContain("Show Transaction IDs");
  expect(html).not.toContain(id);
  expect(html).not.toContain("<code");
});
