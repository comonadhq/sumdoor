import { expect, test } from "bun:test";

import { renderToStaticMarkup } from "react-dom/server";

import { focusRingInset } from "../lib/utils";
import { Table } from "./table";

const container = (markup: string) =>
  /<div data-slot="table-container"[^>]*>/.exec(markup)?.[0] ?? "";

test("a table with a container name scrolls inside a focusable region with that name", () => {
  const tag = container(renderToStaticMarkup(<Table containerLabel="Accounts by currency" />));
  expect(tag).toContain('tabindex="0"');
  expect(tag).toContain('role="region"');
  expect(tag).toMatch(/ aria-label="Accounts by currency"/);
  expect(tag).toContain(focusRingInset);
});

test("a table with no usable container name takes focus and exposes no unnamed region", () => {
  for (const containerLabel of [undefined, "", "   "]) {
    const tag = container(renderToStaticMarkup(<Table containerLabel={containerLabel} />));
    expect(tag).toContain('tabindex="0"');
    expect(tag).not.toContain("role=");
    expect(tag).not.toMatch(/aria-label/);
  }
});
