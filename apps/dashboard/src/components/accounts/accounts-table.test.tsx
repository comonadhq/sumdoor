import { describe, expect, test } from "bun:test";

import { enGB, selectClientMessages } from "@sumdoor/i18n";
import { NextIntlClientProvider } from "next-intl";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";

import { sanitizeTableSettings } from "../../lib/table-settings";
import { createMountedRoot, createTestDom } from "../../test/dom";
import { AccountsTable } from "./accounts-table";
import { accountsTableDefaults } from "./accounts-table-config";
import type { Account, Wallet } from "./door-types";
import { groupAccounts } from "./group-accounts";
import { PlaceSlot } from "./place-slot";
import {
  ACCOUNT_PLACES,
  type AccountPlaceFiller,
  fillersOf,
  type PlaceOfOneAccount,
} from "./registry";

const PLACES = ["sparkline", "last_synced", "row_signal", "sheet_section"] as const;

const account = (id: string, change: Partial<Account> = {}): Account => ({
  id,
  name: `Account ${id}`,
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
  ...change,
});

const wallet = (id: string): Wallet => ({ id, name: `Wallet ${id}`, institutionId: null });

const planted = (place: PlaceOfOneAccount): AccountPlaceFiller => ({
  place,
  id: `planted_${place}`,
  block: "B08",
  component: ({ account: { id } }) => <i data-planted={place}>{id}</i>,
});

function tableElement(accounts: readonly Account[], places: readonly AccountPlaceFiller[]) {
  return (
    <NextIntlClientProvider locale="en-GB" timeZone="UTC" messages={selectClientMessages(enGB)}>
      <AccountsTable
        accounts={accounts}
        wallets={[]}
        kinds={[{ kind: "checking", name: "Current account" }]}
        format={{ locale: "en-GB", currencyOf: (code) => ({ code, exponent: 2 }) }}
        places={places}
        initialSettings={sanitizeTableSettings(undefined, accountsTableDefaults(places))}
        empty={{ title: "empty", action: <span /> }}
        onOpenAccount={() => {}}
      />
    </NextIntlClientProvider>
  );
}

function tableOf(accounts: readonly Account[], places: readonly AccountPlaceFiller[]): string {
  return renderToStaticMarkup(tableElement(accounts, places));
}

test("the Account button gets its test ID only after mount", async () => {
  const accounts = [account("a")];
  expect(tableOf(accounts, ACCOUNT_PLACES)).not.toContain('data-testid="account-open"');

  const dom = createTestDom();
  const container = dom.doc.createElement("div");
  const root = createMountedRoot(createRoot, container);
  try {
    await act(async () => root.render(tableElement(accounts, ACCOUNT_PLACES)));
    const opener = container.querySelector('[data-testid="account-open"]');
    expect(opener?.localName).toBe("button");
    expect(opener?.textContent).toBe("Account a");
  } finally {
    await act(async () => root.unmount());
    dom.restore();
  }
});

describe("the places of the accounts page", () => {
  const sheetOf = (places: readonly AccountPlaceFiller[]) =>
    renderToStaticMarkup(
      <PlaceSlot place="sheet_section" places={places} account={account("a")} />,
    );

  test("[control:B08-S2-PLACES] a planted row renders in its own place only, and is gone when it is removed", () => {
    const rendered = PLACES.map((place) => {
      const places = [planted(place)];
      return tableOf([account("a")], places) + sheetOf(places);
    }).map((html) => PLACES.filter((place) => html.includes(`data-planted="${place}"`)));
    expect(rendered).toEqual(PLACES.map((place) => [place]));

    const unfilled = tableOf([account("a")], []);
    expect(tableOf([account("a")], ACCOUNT_PLACES)).toContain('data-column-id="sparkline"');
    expect(unfilled).toContain("Account a");
    for (const place of ["sparkline", "last_synced", "row_signal"]) {
      expect(unfilled).not.toContain(`data-column-id="${place}"`);
    }
  });

  test("sparkline and last_synced each take at most one row", () => {
    expect(fillersOf("sparkline", ACCOUNT_PLACES).length).toBeLessThanOrEqual(1);
    expect(fillersOf("last_synced", ACCOUNT_PLACES).length).toBeLessThanOrEqual(1);
  });
});

test("a balance that is not known renders the chip, and a real 0 renders as money", () => {
  const unknown = tableOf(
    [account("a", { current: { state: "not_available", reason: "no_balance" } })],
    ACCOUNT_PLACES,
  );
  expect(unknown).toContain("Not available");
  expect(unknown).not.toContain("£");
  const none = { state: "ready", data: { amountMinor: 0, currency: "GBP" } } as const;
  expect(tableOf([account("a", { current: none })], ACCOUNT_PLACES)).toContain("£0.00");
});

describe("groupAccounts", () => {
  const shape = (accounts: readonly Account[], wallets: readonly Wallet[]) =>
    groupAccounts(accounts, wallets).map(({ type, id }) => `${type}:${id}`);

  test("puts each Wallet over its Accounts, then the Accounts with none, and draws no empty Wallet", () => {
    const accounts = [
      account("a"),
      account("b", { walletId: "w2" }),
      account("c", { walletId: "w1" }),
      account("d", { walletId: "w2" }),
    ];
    expect(shape(accounts, [wallet("w1"), wallet("w2"), wallet("w3")])).toEqual([
      "wallet:w1",
      "account:c",
      "wallet:w2",
      "account:b",
      "account:d",
      "rest:without-wallet",
      "account:a",
    ]);
  });

  test("draws no heading where no Wallet groups an Account, and keeps an Account of an unlisted Wallet", () => {
    expect(shape([account("a"), account("b", { walletId: "gone" })], [wallet("w1")])).toEqual([
      "account:a",
      "account:b",
    ]);
  });
});

test("one Wallet can span a confirmed Wrapper group and the Account kind fallback", () => {
  const accounts = [
    account("manual", { walletId: "w", kind: "savings" }),
    account("csv", { walletId: "w", manual: false, kind: "savings" }),
    account("cash", { kind: "cash" }),
  ];
  const rows = groupAccounts(accounts, [wallet("w")], {
    asOf: "2026-10-31",
    from: "2026-09-30",
    total: { currency: "GBP", amountMinor: 3750 },
    accounts: [
      {
        accountId: "manual",
        name: "Account manual",
        group: "cash",
        wrapperCode: "gb.isa.cash",
        source: "current",
        amountMinor: 1250,
      },
    ],
  });
  expect(
    rows.map((row) =>
      row.type === "group" ? row.group : row.type === "wallet" ? row.name : row.id,
    ),
  ).toEqual([
    "cash",
    "Wallet w",
    "manual",
    "cash-without-wallet",
    "cash",
    "savings",
    "Wallet w",
    "csv",
  ]);
  expect(new Set(rows.map((row) => row.id)).size).toBe(rows.length);
});
