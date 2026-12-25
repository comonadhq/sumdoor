import { describe, expect, test } from "bun:test";

import { enGB, selectClientMessages } from "@sumdoor/i18n";
import { NextIntlClientProvider } from "next-intl";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { resolveHomeWidgets, WIDGET_REGISTRY } from "../widgets/registry";
import type { NetWorth, NetWorthRead } from "./door-types";
import { HeaderPlace } from "./header-place";
import { hatchedShare } from "./net-worth-axis";
import { NetWorthWidgetContent } from "./net-worth-widget-view";
import { ACCOUNT_PLACES, fillersOf } from "./registry";

const FORMAT = { locale: "en-GB", currencyOf: (code: string) => ({ code, exponent: 2 }) };
const DATA: NetWorth = {
  asOf: "2026-10-31",
  from: "2025-10-31",
  total: { amountMinor: 82_550, currency: "GBP" },
  earliestCompleteFrom: "2020-01-01",
};

const htmlOf = (node: ReactNode) =>
  renderToStaticMarkup(
    <NuqsTestingAdapter>
      <NextIntlClientProvider locale="en-GB" timeZone="UTC" messages={selectClientMessages(enGB)}>
        {node}
      </NextIntlClientProvider>
    </NuqsTestingAdapter>,
  );
const widget = (read: NetWorthRead) =>
  htmlOf(<NetWorthWidgetContent read={read} format={FORMAT} />);

const AXIS = 'data-slot="net-worth-axis"';
const BANNER = 'data-slot="partial-banner"';
const LEFT_OUT = "Some accounts are not in this figure";

describe("the header place of the accounts page", () => {
  test("[control:B08-S4-HEADER] a planted row replaces the figure, and the figure is back without it", () => {
    const planted = {
      place: "header",
      id: "planted",
      block: "B23",
      component: () => <i>hero</i>,
    } as const;
    const shown = [[planted], ACCOUNT_PLACES].map((places) =>
      htmlOf(<HeaderPlace places={places}>figure</HeaderPlace>),
    );
    expect(shown).toEqual(["<i>hero</i>", "figure"]);
  });

  test("header takes at most one row", () => {
    expect(fillersOf("header", ACCOUNT_PLACES).length).toBeLessThanOrEqual(1);
  });
});

describe("the net_worth Widget", () => {
  test("is one row of B08 in its own slot of Home", () => {
    expect(WIDGET_REGISTRY.filter(({ id }) => id === "net_worth")).toHaveLength(1);
    expect(resolveHomeWidgets().at(-1)).toMatchObject({
      id: "net_worth",
      block: "B08",
      door: "reports.netWorth",
      input: { range: "1Y" },
    });
  });

  test("an empty answer shows its sentence and its action, and no axis", () => {
    const html = widget({ state: "empty" });
    expect(html).toContain(
      "No account is in use. Enable an account to count it in your net worth.",
    );
    expect(html).toContain('href="/accounts"');
    expect(html).toContain("Show accounts");
    expect(html).not.toContain(AXIS);
  });

  test("a figure that is not known shows its word, no axis and no amount", () => {
    for (const reason of ["missing_rate", "no_balance", "onboarding_incomplete"] as const) {
      const html = widget({ state: "not_available", reason });
      expect(html).toContain("Not available");
      expect(html).not.toContain(AXIS);
      expect(html).not.toContain("£");
    }
  });

  test("a ready answer shows the figure, the axis and its table, and no banner", () => {
    const html = widget({ state: "ready", data: DATA });
    expect(html).toContain("£825.50");
    expect(html).toContain(AXIS);
    expect(html).toContain('data-slot="data-table-twin"');
    expect(html).not.toContain(BANNER);
  });

  test("the server draws a skeleton in the fixed height of the axis, and no line", () => {
    const html = widget({ state: "ready", data: DATA });
    expect(html).toMatch(/style="height:40px"><div data-slot="skeleton"/);
    expect(html).not.toContain('data-slot="net-worth-hatch"');
    expect(html).not.toContain("<svg");
  });

  test("[control:B08-S4-BANNER] a partial answer names what is missing", () => {
    const partial = { state: "partial", data: DATA, detail: "" } as const;
    const dated = widget({ ...partial, reason: "history_shallow", completeFrom: "2026-05-01" });
    expect(dated).toContain("History before 1 May 2026 is incomplete — import a CSV to fill it");
    expect(dated).toContain("Import a CSV</button>");
    expect(dated).not.toContain(LEFT_OUT);

    const undated = widget({ ...partial, reason: "no_balance" });
    expect(undated).toContain("History is incomplete for some accounts — import a CSV to fill it");
    expect(undated).toContain(LEFT_OUT);

    const leftOutOnly = widget({ ...partial, reason: "missing_rate", completeFrom: DATA.from });
    expect(leftOutOnly).toContain(LEFT_OUT);
    expect(leftOutOnly).not.toContain("History");
    expect(leftOutOnly).not.toContain("Import a CSV");
  });
});

test("[control:B08-S4-HATCH] the hatch covers the axis up to the earliest start, and the whole axis without one", () => {
  const startingOn = (earliestCompleteFrom?: string) =>
    hatchedShare({ ...DATA, earliestCompleteFrom });
  expect(startingOn("2026-05-01")).toBeCloseTo(182 / 365, 10);
  expect(startingOn("2025-11-01")).toBeCloseTo(1 / 365, 10);
  expect([DATA.from, "2020-01-01", DATA.asOf, "2027-01-01", undefined].map(startingOn)).toEqual([
    0, 0, 1, 1, 1,
  ]);
});
