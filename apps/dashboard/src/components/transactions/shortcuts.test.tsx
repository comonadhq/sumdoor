import { describe, expect, test } from "bun:test";

import { enGB, selectClientMessages } from "@sumdoor/i18n";
import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";

import { stepPeriod, TableShortcutsFooter, TRANSACTIONS_SHORTCUTS } from "./shortcuts";

describe("stepPeriod", () => {
  test("steps a single whole calendar month backward and forward across year and leap boundaries", () => {
    expect(stepPeriod({ from: "2026-10-01", to: "2026-10-31" }, -1, null)).toEqual({
      from: "2026-09-01",
      to: "2026-09-30",
    });
    expect(stepPeriod({ from: "2026-10-01", to: "2026-10-31" }, 1, null)).toEqual({
      from: "2026-11-01",
      to: "2026-11-30",
    });
    expect(stepPeriod({ from: "2026-01-01", to: "2026-01-31" }, -1, null)).toEqual({
      from: "2025-12-01",
      to: "2025-12-31",
    });
    expect(stepPeriod({ from: "2024-03-01", to: "2024-03-31" }, -1, null)).toEqual({
      from: "2024-02-01",
      to: "2024-02-29",
    });
    expect(stepPeriod({ from: "2026-03-01", to: "2026-03-31" }, -1, null)).toEqual({
      from: "2026-02-01",
      to: "2026-02-28",
    });
  });

  test("steps a multi-month period by its span in months and a custom range by its span in days", () => {
    expect(stepPeriod({ from: "2026-08-01", to: "2026-10-31" }, -1, null)).toEqual({
      from: "2026-05-01",
      to: "2026-07-31",
    });
    expect(stepPeriod({ from: "2026-10-05", to: "2026-10-14" }, 1, null)).toEqual({
      from: "2026-10-15",
      to: "2026-10-24",
    });
  });

  test("starts from the month of the newest loaded row when the URL holds no period or an inverted one", () => {
    expect(stepPeriod({ from: null, to: null }, -1, "2026-10-28")).toEqual({
      from: "2026-09-01",
      to: "2026-09-30",
    });
    expect(stepPeriod({ from: null, to: null }, 1, "2026-10-28")).toEqual({
      from: "2026-11-01",
      to: "2026-11-30",
    });
    expect(stepPeriod({ from: "2026-10-31", to: "2026-10-01" }, -1, "2026-10-28")).toEqual({
      from: "2026-09-01",
      to: "2026-09-30",
    });
    expect(stepPeriod({ from: null, to: null }, -1, null)).toBeNull();
  });

  test("steps a half-open period from its single bound", () => {
    expect(stepPeriod({ from: "2026-06-15", to: null }, -1, null)).toEqual({
      from: "2026-05-01",
      to: "2026-05-31",
    });
    expect(stepPeriod({ from: null, to: "2026-06-15" }, 1, null)).toEqual({
      from: "2026-07-01",
      to: "2026-07-31",
    });
  });
});

describe("TableShortcutsFooter", () => {
  test("lists [ and ] from TRANSACTIONS_SHORTCUTS inside kbd elements", () => {
    const html = renderToStaticMarkup(
      <NextIntlClientProvider locale="en-GB" timeZone="UTC" messages={selectClientMessages(enGB)}>
        <TableShortcutsFooter />
      </NextIntlClientProvider>,
    );
    expect(TRANSACTIONS_SHORTCUTS.map(({ key }) => key)).toEqual(["[", "]"]);
    expect(html).toContain('data-slot="transactions-shortcuts"');
    expect(html).toContain(">[</kbd>");
    expect(html).toContain(">]</kbd>");
    expect(html).toContain(enGB.ledger.transactions.shortcuts.previousPeriod);
    expect(html).toContain(enGB.ledger.transactions.shortcuts.nextPeriod);
  });
});
