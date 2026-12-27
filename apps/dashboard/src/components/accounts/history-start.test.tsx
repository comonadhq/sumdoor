import { expect, test } from "bun:test";

import { enGB, selectClientMessages } from "@sumdoor/i18n";
import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";

import { HistoryStart, isAfter, LAST_DATE } from "./history-start";

test.each([
  ["2026-10-31", "2026-10-31", false],
  ["2026-11-01", "2026-10-31", true],
  ["2026-10-30", "2026-10-31", false],
  ["12026-02-03", "2026-10-31", true],
  ["10000-01-01", LAST_DATE, true],
  [LAST_DATE, LAST_DATE, false],
  ["", LAST_DATE, false],
])("isAfter(%p, %p) is %p", (date, limit, expected) => {
  expect(isAfter(date, limit)).toBe(expected);
});

test.each([
  ["en-GB", "3 Feb 2026"],
  ["en-US", "Feb 3, 2026"],
  ["de-DE", "03.02.2026"],
])("the history sentence writes the date for the User's locale %s", (locale, date) => {
  const html = renderToStaticMarkup(
    <NextIntlClientProvider locale="en-GB" timeZone="UTC" messages={selectClientMessages(enGB)}>
      <HistoryStart id="hint" date="2026-02-03" locale={locale} />
    </NextIntlClientProvider>,
  );
  expect(html).toContain(`History counts as complete from ${date}.`);
});
