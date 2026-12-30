import { describe, expect, spyOn, test } from "bun:test";

import type { AppRouter } from "@sumdoor/api/trpc";
import { enGB, selectClientMessages } from "@sumdoor/i18n";
import * as amounts from "@sumdoor/ui/components/amount";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createTRPCClient } from "@trpc/client";
import { createTRPCOptionsProxy } from "@trpc/tanstack-react-query";
import { NextIntlClientProvider } from "next-intl";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";

import { sanitizeTableSettings } from "../../lib/table-settings";
import { createMountedRoot, createTestDom, DomEvent } from "../../test/dom";
import * as client from "../../trpc/client";
import { createRefreshQueue } from "../../trpc/refresh-queue";
import { resolveHomeWidgets, WIDGET_REGISTRY } from "../widgets/registry";
import { ACCOUNTS_TABLE_DEFAULTS } from "./accounts-table-config";
import { AccountsView } from "./accounts-view";
import type { Account, NetWorth, NetWorthRead } from "./door-types";
import { MoneyOrNa } from "./money-or-na";
import { NetWorthAxis } from "./net-worth-axis";
import { Change } from "./net-worth-heading";
import { NET_WORTH_INPUT } from "./net-worth-input";
import { datedSeries, hatchedShare } from "./net-worth-series";
import { NetWorthWidgetContent } from "./net-worth-widget-view";
import { ACCOUNT_PLACES, type AccountPlaceFiller, fillersOf } from "./registry";

const FORMAT = { locale: "en-GB", currencyOf: (code: string) => ({ code, exponent: 2 }) };
const DATA: NetWorth = {
  asOf: "2026-10-31",
  from: "2025-10-31",
  total: { amountMinor: 82_550, currency: "GBP" },
  earliestCompleteFrom: "2020-01-01",
};

function htmlOf(node: ReactNode, searchParams = "") {
  const queue = createRefreshQueue(() => {});
  const refresh = spyOn(client, "useRouterRefresh").mockImplementation(() => queue);
  try {
    return renderToStaticMarkup(
      <NuqsTestingAdapter searchParams={searchParams}>
        <NextIntlClientProvider locale="en-GB" timeZone="UTC" messages={selectClientMessages(enGB)}>
          {node}
        </NextIntlClientProvider>
      </NuqsTestingAdapter>,
    );
  } finally {
    refresh.mockRestore();
  }
}
const widget = (read: NetWorthRead) =>
  htmlOf(<NetWorthWidgetContent read={read} format={FORMAT} />);

const AXIS = 'data-slot="net-worth-axis"';
const BANNER = 'data-slot="partial-banner"';
const LEFT_OUT = "Some accounts are not in this figure";
const BALANCES = [
  [82_550, "£825.50", "£825.50"],
  [-25, "-£0.25", "minus £0.25"],
  [0, "£0.00", "£0.00"],
] as const;

test("MoneyOrNa uses the balance sign for every amount", () => {
  const amount = spyOn(amounts, "Amount");
  try {
    for (const [amountMinor, visible, spoken] of BALANCES) {
      const data = { ...DATA.total, amountMinor };
      const html = htmlOf(
        <MoneyOrNa figure={{ state: "ready", data }} reason="" format={FORMAT} />,
      );
      expect(html).toContain(`aria-hidden="true">${visible}</span>`);
      expect(html).toContain(`class="sr-only select-none">${spoken}</span>`);
      expect(html).not.toContain("text-inflow");
    }
    expect(amount.mock.calls.map(([props]) => props.sign)).toEqual([
      "negative",
      "negative",
      "negative",
    ]);
  } finally {
    amount.mockRestore();
  }
});

const ACCOUNT: Account = {
  id: "00000000-0000-4000-8000-0000000000aa",
  name: "Everyday",
  kind: "checking",
  classification: "asset",
  currency: "GBP",
  walletId: null,
  connectionId: null,
  enabled: true,
  manual: true,
  openedAt: null,
  historyCompleteFrom: null,
  current: { state: "ready", data: { amountMinor: 1250, currency: "GBP" } },
  available: { state: "not_available", reason: "provider_unsupported" },
  creditLimit: { state: "not_available", reason: "provider_unsupported" },
};

const PROFILE = {
  id: "00000000-0000-4000-8000-0000000000bb",
  email: null,
  fullName: null,
  locale: "en-GB",
  timezone: null,
  dateFormat: null,
  numberFormat: null,
  onboardedAt: null,
  space: {
    id: "00000000-0000-4000-8000-0000000000cc",
    baseCurrency: "GBP",
    baseCurrencyRun: null,
    homeCountry: "GB",
  },
};
const OPTIONS = { countries: [], currencies: [{ code: "GBP", exponent: 2 }] };

function pageOf(
  accounts: readonly Account[],
  read: NetWorthRead,
  places?: readonly AccountPlaceFiller[],
  searchParams = "",
  locale = PROFILE.locale,
): string {
  const queryClient = new QueryClient();
  const trpcClient = createTRPCClient<AppRouter>({ links: [] });
  const trpc = createTRPCOptionsProxy<AppRouter>({ client: trpcClient, queryClient });
  queryClient.setQueryData(trpc.accounts.list.queryKey(), { state: "ready", data: [...accounts] });
  queryClient.setQueryData(trpc.wallets.list.queryKey(), { state: "empty" });
  queryClient.setQueryData(trpc.accounts.kinds.queryKey(), { state: "ready", data: [] });
  queryClient.setQueryData(trpc.reports.netWorth.queryKey(NET_WORTH_INPUT), read);
  queryClient.setQueryData(trpc.profile.get.queryKey(), { ...PROFILE, locale });
  queryClient.setQueryData(trpc.profile.options.queryKey(), OPTIONS);
  return htmlOf(
    <QueryClientProvider client={queryClient}>
      <client.TRPCProvider trpcClient={trpcClient} queryClient={queryClient}>
        <AccountsView
          initialSettings={sanitizeTableSettings(undefined, ACCOUNTS_TABLE_DEFAULTS)}
          places={places}
        />
      </client.TRPCProvider>
    </QueryClientProvider>,
    searchParams,
  );
}

describe("the net worth of the accounts page", () => {
  const FIGURE = 'data-slot="net-worth"';
  const ready = { state: "ready", data: DATA } as const;

  test("[control:B08-S4-HEADER] a planted header row replaces the figure, and the figure is back without it", () => {
    const planted = {
      place: "header",
      id: "planted",
      block: "B23",
      component: () => <i>hero</i>,
    } as const;
    const shown = [[planted], ACCOUNT_PLACES].map((places) => {
      const html = pageOf([ACCOUNT], ready, places);
      return [html.includes("<i>hero</i>"), html.includes(FIGURE), html.includes("Everyday")];
    });
    expect(shown).toEqual([
      [true, false, true],
      [false, true, true],
    ]);
  });

  test("header takes at most one row", () => {
    expect(fillersOf("header", ACCOUNT_PLACES).length).toBeLessThanOrEqual(1);
  });

  test("a Space with no Account shows no_data and no figure, and one with none in use shows the sentence", () => {
    const none = pageOf([], { state: "empty" });
    expect(none).toContain('data-variant="no_data"');
    expect(none).not.toContain(FIGURE);
    const unused = pageOf([{ ...ACCOUNT, enabled: false }], { state: "empty" });
    expect(unused).toContain("No account is in use.");
    expect(unused).not.toContain("Show accounts");
  });
});

describe("the net_worth Widget", () => {
  test("is one row of B08 in its own slot of Home", () => {
    expect(WIDGET_REGISTRY.filter(({ id }) => id === "net_worth")).toHaveLength(1);
    expect(
      resolveHomeWidgets()
        .filter((widget) => widget.defaultOn)
        .at(-1),
    ).toMatchObject({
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

  test.each(BALANCES)(
    "the table shows and announces %i minor units as a balance",
    (amountMinor, visible, spoken) => {
      const data = { ...DATA, total: { ...DATA.total, amountMinor } };
      const table = widget({ state: "ready", data }).match(/<tbody[^>]*>.*?<\/tbody>/)?.[0];
      expect(table?.match(/aria-hidden="true">([^<]+)/)?.[1]).toBe(visible);
      expect(table).toContain(`class="sr-only select-none">${spoken}</span>`);
      expect(table).not.toContain("text-inflow");
    },
  );

  test("the table keeps horizontal scrolling in its focusable region", () => {
    const html = widget({ state: "ready", data: DATA });
    const container = html.match(/<div data-slot="table-container"[^>]*>/)?.[0];
    expect(container).toMatch(/tabindex="0"/i);
    expect(container).toContain('role="region"');
    expect(container).toContain("overflow-x-auto");
    const axis = html.match(/<figure[^>]*>/)?.[0];
    expect(axis).not.toContain("overflow-visible");
    expect(axis).not.toContain("min-w-max");
  });

  test("the server draws a skeleton in the fixed height of the axis, and no line", () => {
    const html = widget({ state: "ready", data: DATA });
    expect(html).toMatch(/style="height:40px"><div data-slot="skeleton"/);
    expect(html).not.toContain('data-slot="net-worth-hatch"');
    expect(html).not.toContain("<svg");
  });

  test("[control:B08-S4-BANNER] a partial answer names what is missing", () => {
    const partial = { state: "partial", data: DATA, detail: "" } as const;
    const read = { ...partial, reason: "history_shallow", completeFrom: "2026-05-01" } as const;
    const dated = widget(read);
    expect(dated).toContain("History before 1 May 2026 is incomplete.");
    expect(pageOf([ACCOUNT], read)).toContain(
      "History before 1 May 2026 is incomplete — import a CSV to fill it",
    );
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

const coverage = { enabled: 1, covered: 1, history_shallow: 0, no_balance: 0, missing_rate: 0 };
const history: NetWorth = {
  ...DATA,
  from: "2026-10-28",
  earliestCompleteFrom: "2026-10-30",
  basis: "report_date",
  coverage,
  change: { state: "not_available", reason: "history_shallow" },
  series: [
    {
      state: "not_available",
      date: "2026-10-28",
      through: "2026-10-29",
      reason: "history_shallow",
      coverage: { ...coverage, covered: 0, history_shallow: 1 },
    },
    {
      state: "ready",
      date: "2026-10-30",
      coverage,
      assetsMinor: 150,
      liabilitiesMinor: 150,
      netWorthMinor: 0,
      groups: [],
      rates: [],
      sources: ["valuation"],
    },
    {
      state: "ready",
      date: "2026-10-31",
      coverage,
      assetsMinor: 82550,
      liabilitiesMinor: 50,
      netWorthMinor: 82500,
      groups: [],
      rates: [],
      sources: ["derived"],
    },
  ],
};
const partialRead = {
  state: "partial",
  data: history,
  reason: "history_shallow",
  detail: "",
  completeFrom: "2026-10-30",
} as const;

test("keyboard focus shows both dates of a collapsed gap in the daily composition", async () => {
  const gap = history.series?.[0];
  const last = history.series?.at(-1);
  if (gap?.state !== "not_available" || last?.state !== "ready") throw new Error("missing history");
  const data = {
    ...history,
    from: "2025-10-31",
    asOf: "2026-05-01",
    earliestCompleteFrom: "2026-05-01",
    series: [
      { ...gap, date: "2025-10-31", through: "2026-04-30" },
      { ...last, date: "2026-05-01" },
    ],
  };
  const dom = createTestDom();
  const container = dom.doc.createElement("div");
  const root = createMountedRoot(createRoot, container);
  try {
    await act(async () =>
      root.render(
        <NextIntlClientProvider locale="en-GB" timeZone="UTC" messages={selectClientMessages(enGB)}>
          <NetWorthAxis data={data} format={FORMAT} compact={false} />
        </NextIntlClientProvider>,
      ),
    );
    const cursor = container.querySelector("a");
    if (!cursor) throw new Error("missing chart cursor");
    const composition = container.querySelector('[data-slot="daily-composition"]');
    expect(composition?.textContent).toContain("1 May 2026");
    await act(async () => {
      cursor.focus();
      cursor.dispatchEvent(new DomEvent("focusin", { bubbles: true }));
      cursor.dispatchEvent(new DomEvent("keydown", { key: "Home", bubbles: true }));
    });
    expect(composition?.textContent).toContain("31 Oct 2025 to 30 Apr 2026");
  } finally {
    await act(async () => root.unmount());
    dom.restore();
  }
});

test("[control:S3-SERIES] both surfaces keep a dated 0 and a gap separate from the current figure", () => {
  for (const html of [widget(partialRead), pageOf([ACCOUNT], partialRead)]) {
    const table = html.match(/<tbody[^>]*>.*?<\/tbody>/)?.[0];
    expect(table).toContain("£0.00");
    expect(table).toContain("£825.00");
    expect(table).not.toContain("2026-10-29");
    expect(table).toContain("Valuation");
    expect(html).toContain("29 Oct 2026");
    expect(html).toContain("Comparison unavailable");
    expect(html).toContain("£825.50");
  }
  expect(widget(partialRead)).toContain('href="/accounts"');
});

test("Account sparkline dates follow the User locale and masking removes the trend", () => {
  const last = history.series?.at(-1);
  if (last?.state !== "ready") throw new Error("missing close");
  const accounts = [
    {
      accountId: ACCOUNT.id,
      name: ACCOUNT.name,
      wrapperCode: null,
      group: "cash",
      source: "derived" as const,
      amountMinor: last.netWorthMinor,
    },
  ];
  const data = { ...history, series: [{ ...last, accounts }] };
  const read = { ...partialRead, data };
  const shown = pageOf([ACCOUNT], read, ACCOUNT_PLACES, "", "en-US");
  const link = shown.match(/<a [^>]*data-slot="account-sparkline"[^>]*>/)?.[0];
  expect(link?.match(/aria-label="([^"]+)"/)?.[1]).toBe(
    "Everyday in GBP from Oct 28, 2026 to Oct 31, 2026",
  );
  const masked = pageOf([ACCOUNT], read, ACCOUNT_PLACES, "?mask=true", "en-US");
  expect(masked).toContain("Hidden amount");
  expect(masked).not.toMatch(/account-sparkline|Everyday in GBP|£|825\.50|825\.00|12\.50/);
});

test("[control:S3-ACCESS] the confirmed Wrapper groups keep locked, notice, instant and unknown balances separate", () => {
  const groups = (["locked", "notice", "instant", null] as const).map((liquidity, i) => ({
    group: "investment",
    liquidity,
    covered: 1,
    assetsMinor: (i + 1) * 100,
    liabilitiesMinor: 0,
    netWorthMinor: (i + 1) * 100,
  }));
  const data = {
    ...history,
    groups,
    accounts: [
      {
        accountId: ACCOUNT.id,
        name: ACCOUNT.name,
        group: "investment",
        wrapperCode: "gb.isa.stocks",
        source: "current" as const,
        amountMinor: 300,
      },
    ],
  };
  const html = pageOf([ACCOUNT], { state: "ready", data });
  for (const [access, value] of [
    ["Locked", "£1.00"],
    ["Notice required", "£2.00"],
    ["Instant access", "£3.00"],
    ["Access unknown", "£4.00"],
  ] as const) {
    expect(html).toContain(access);
    expect(html).toContain(value);
  }
  expect(html).toContain("Investments");
});

test("[control:S3-TWIN] the plotted positions equal the daily table including liabilities and a known 0", () => {
  const points = datedSeries(history);
  expect(points.map((p) => [p.net, p.assets, p.debt])).toEqual([
    [null, null, null],
    [0, 150, -150],
    [82500, 82550, -50],
  ]);
  const html = pageOf([ACCOUNT], partialRead);
  const table = html.match(/<tbody[^>]*>.*?<\/tbody>/)?.[0] ?? "";
  expect([...table.matchAll(/aria-hidden="true">([^<]+)<\/span>/g)].map((m) => m[1])).toEqual([
    "£0.00",
    "£1.50",
    "£1.50",
    "£825.00",
    "£825.50",
    "£0.50",
  ]);
  expect(table).toContain("Report date");
  expect(table).toContain("GBP");
  expect(datedSeries(history, ACCOUNT.id).every((point) => point.net === null)).toBe(true);
  expect(hatchedShare({ ...history, from: history.asOf, earliestCompleteFrom: history.asOf })).toBe(
    0,
  );
});

const explained: NetWorthRead = {
  state: "ready",
  data: {
    ...history,
    change: {
      state: "ready",
      openingMinor: 0,
      closingMinor: 82550,
      deltaMinor: 82550,
      flowsMinor: 80000,
      fxMinor: -50,
      marketMinor: 0,
      adjustmentsMinor: 2600,
      currency: "GBP",
    },
  },
};

test.each([
  [50_000, "+£500.00"],
  [-50_000, "-£500.00"],
  [0, "£0.00"],
] as const)("only a positive delta uses inflow ink (%i)", (deltaMinor, amount) => {
  const change = {
    state: "ready",
    openingMinor: 0,
    closingMinor: deltaMinor,
    deltaMinor,
    flowsMinor: deltaMinor,
    fxMinor: 0,
    marketMinor: 0,
    adjustmentsMinor: 0,
    currency: "GBP",
  } as const;
  const html = htmlOf(<Change data={{ ...DATA, change }} format={FORMAT} />);
  expect(html).toContain(`aria-hidden="true">${amount}</span>`);
  const ink = html.match(/data-slot="amount" class="([^"]+)"/)?.[1];
  if (deltaMinor > 0) {
    expect(ink).toContain("text-inflow");
    expect(ink).not.toContain("text-foreground");
  } else {
    expect(ink).not.toContain("text-inflow");
  }
});

test("[control:S3-MASK] masked figures stay out of the chart, disclosure, change, strip and Account rows", () => {
  const html = pageOf([ACCOUNT], explained, ACCOUNT_PLACES, "?mask=true");
  const home = htmlOf(
    <NetWorthWidgetContent read={explained} format={{ ...FORMAT, mask: true }} />,
    "?mask=true",
  );
  for (const view of [home, html]) {
    expect(view).toContain("Hidden amount");
    expect(view).toContain('data-slot="data-table-twin"');
    expect(view).not.toMatch(/£|825\.50|800\.00|12\.50|82550|aria-label="[^"]*825/);
  }
  expect(home).toContain('href="/accounts?mask=true"');
  expect(html).not.toContain('data-slot="daily-composition"');
  const shown = pageOf([ACCOUNT], explained);
  for (const value of ["+£825.50", "+£800.00", "-£0.50", "£0.00", "+£26.00"])
    expect(shown).toContain(value);
});

test("[control:S3-BASE] both surfaces retain the previous currency during an update or failure", () => {
  for (const status of ["updating", "failed"] as const) {
    const read = { ...partialRead, data: { ...history, currencySwitch: { status, to: "EUR" } } };
    for (const html of [pageOf([ACCOUNT], read), widget(read)]) {
      expect(html).toContain(status === "updating" ? "Updating" : "Update failed");
      expect(html).toContain("GBP to EUR");
      expect(html).toContain("£825.50");
      expect(html).not.toContain("€");
    }
  }
});

test("a carried rate retains its date and partial daily coverage in both disclosures", () => {
  const last = history.series?.at(-1);
  if (!last || last.state !== "ready") throw new Error("missing dated fixture");
  const read = {
    ...partialRead,
    data: {
      ...history,
      series: [
        {
          ...last,
          state: "partial" as const,
          reason: "missing_rate" as const,
          coverage: { ...coverage, enabled: 2, missing_rate: 1 },
          rates: [{ currency: "EUR", rateDate: "2026-10-30", rate: "0.8500000000" }],
        },
      ],
    },
  };
  for (const view of [widget(read), pageOf([ACCOUNT], read)]) {
    const table = view.match(/<tbody[^>]*>.*?<\/tbody>/)?.[0];
    expect(table).toContain("EUR rate from 2026-10-30");
    expect(table).toContain("1 of 2 accounts included.");
  }
});
