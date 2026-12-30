import AxeBuilder from "@axe-core/playwright";
import { expect, type Locator, type Page } from "@playwright/test";
import { SEEDED_TODAY } from "@sumdoor/supabase";
import { z } from "zod";

import { lane } from "./lane";
import { runPsql, signInWithLink, test } from "./sign-in";

const stack = lane();

type Fixture = {
  readonly name: string;
  readonly currency?: string;
  readonly manual?: boolean;
  readonly currentMinor?: number;
  readonly historyFrom?: string;
};

function addAccount(userId: string, fixture: Fixture): string {
  const owner = z.uuid().parse(userId);
  const { name, currency = "GBP", manual = true, currentMinor, historyFrom } = fixture;
  return runPsql(
    stack.dbUrl,
    `INSERT INTO public.accounts (space_id, name, kind, classification, currency, manual, current_minor, history_complete_from)
     SELECT id, '${name}', 'checking', 'asset', '${currency}', ${manual}, ${currentMinor ?? "null"},
       ${historyFrom === undefined ? "null" : `date '${historyFrom}'`}
     FROM public.spaces WHERE owner_id = '${owner}'::uuid RETURNING id;`,
  );
}

const sheetOf = (page: Page) => page.getByRole("dialog");

async function choose(page: Page, field: Locator, option: string | RegExp) {
  await field.click();
  await page.getByRole("option", { name: option }).click();
}

const factOf = (sheet: Locator, term: string) =>
  sheet
    .locator("dl > div")
    .filter({ has: sheet.page().getByRole("term").filter({ hasText: term }) })
    .getByRole("definition");

const rowOf = (page: Page, name: string) =>
  page.locator('[data-slot="data-table-row"]').filter({ hasText: name });

const NONE_IN_USE = "No account is in use. Enable an account to count it in your net worth.";

const netWorthOn = (page: Page) => page.locator('[data-slot="net-worth"]');

const widgetOn = (page: Page) => page.locator('[data-widget-id="net_worth"]');

function hatchOf(page: Page): Promise<number> {
  return widgetOn(page)
    .locator('[data-slot="net-worth-hatch"]')
    .evaluate((hatch) => {
      if (!getComputedStyle(hatch).backgroundImage.startsWith("repeating-linear-gradient")) {
        throw new Error("the region before the start has no hatch");
      }
      const axis = hatch.parentElement;
      if (axis === null) throw new Error("the hatch stands on no axis");
      return hatch.getBoundingClientRect().width / axis.getBoundingClientRect().width;
    });
}

async function submitAccount(
  page: Page,
  { name, kind, currency }: { name: string; kind: string; currency: RegExp },
  setWallet: (sheet: Locator) => Promise<void> = async () => {},
) {
  const sheet = sheetOf(page);
  await sheet.getByLabel("Name", { exact: true }).fill(name);
  await choose(page, sheet.getByRole("combobox", { name: "Kind" }), kind);
  await choose(page, sheet.getByRole("combobox", { name: "Currency" }), currency);
  await setWallet(sheet);
  await sheet.getByRole("button", { name: "Create account" }).click();
}

async function createAccount(...args: Parameters<typeof submitAccount>) {
  await submitAccount(...args);
  await expect(sheetOf(args[0])).toHaveCount(0);
}

async function holdSheetRefresh(page: Page) {
  const held = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const reloads: string[] = [];
  const restores: string[] = [];
  let requests = 0;
  await page.route(
    (url) => url.pathname === "/accounts",
    async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (request.isNavigationRequest()) reloads.push(url.pathname + url.search);
      const headers = request.headers();
      if (headers.rsc !== "1" || headers["next-router-prefetch"]) return route.continue();
      if (!url.searchParams.has("sheet")) {
        restores.push(url.search);
        return route.abort("aborted");
      }
      requests++;
      held.resolve();
      await release.promise;
      await route.continue();
    },
  );
  return {
    held: held.promise,
    release: release.resolve,
    requests: () => requests,
    reloads,
    restores,
  };
}

test.describe("accounts", { tag: "@lane:a" }, () => {
  test.describe.configure({ mode: "parallel" });

  test("a User with no Account adds one by hand from the empty state", async ({
    page,
    mintedUser,
  }) => {
    await signInWithLink(stack, page, mintedUser.email);
    await page.goto("/accounts");
    const empty = page.locator('[data-slot="empty-state"][data-variant="no_data"]');
    await expect(empty).toContainText("There is no account yet. Add your data to see it here.");
    await empty.getByRole("button", { name: "Add your data" }).click();
    await expect(page).toHaveURL(/\?sheet=add-data$/);
    await sheetOf(page).getByRole("button", { name: "Add an account by hand" }).click();
    await expect(page).toHaveURL(/\?sheet=account-create$/);

    const sheet = sheetOf(page);
    const byHand = sheet.getByRole("switch", { name: "Kept by hand" });
    await expect(byHand).not.toBeChecked();
    await expect(sheet.getByLabel("Opened on")).toHaveCount(0);
    await choose(page, sheet.getByRole("combobox", { name: "Kind" }), "Cash");
    await expect(byHand).toBeChecked();
    await expect(byHand).toBeDisabled();
    await sheet.getByLabel("Opened on").fill("2026-02-03");
    await expect(sheet.getByText("History counts as complete from 3 Feb 2026.")).toBeVisible();

    await createAccount(page, { name: "Pocket", kind: "Cash", currency: /\(EUR\)$/ });
    await expect(page).toHaveURL(/\/accounts\?createdAccount=[0-9a-f-]{36}$/);
    await expect(rowOf(page, "Pocket")).toContainText("Not available");
    await expect(rowOf(page, "Pocket")).not.toContainText("0");
    expect(
      runPsql(
        stack.dbUrl,
        `SELECT manual, history_complete_from FROM public.accounts a JOIN public.spaces s ON (s.id = a.space_id)
         WHERE s.owner_id = '${mintedUser.id}'::uuid;`,
      ),
    ).toBe("t|2026-02-03");
  });

  test("the create sheet closes back to the route it was opened over", async ({
    page,
    mintedUser,
  }) => {
    await signInWithLink(stack, page, mintedUser.email);
    await page.goto("/transactions?sheet=account-create");
    await createAccount(page, { name: "Side", kind: "Savings", currency: /\(GBP\)$/ });
    await expect(page).toHaveURL(/\/transactions\?createdAccount=[0-9a-f-]{36}$/);
    expect(
      runPsql(
        stack.dbUrl,
        `SELECT manual FROM public.accounts a JOIN public.spaces s ON (s.id = a.space_id)
         WHERE s.owner_id = '${mintedUser.id}'::uuid;`,
      ),
    ).toBe("f");
  });

  test("Accounts in three currencies stand under one Wallet, each in its own currency", async ({
    page,
    mintedUser,
  }) => {
    addAccount(mintedUser.id, { name: "Alone", currentMinor: 100 });
    await signInWithLink(stack, page, mintedUser.email);
    await page.goto("/accounts?sheet=account-create");
    await createAccount(
      page,
      { name: "Trip pounds", kind: "E-wallet", currency: /\(GBP\)$/ },
      async (sheet) => {
        await choose(page, sheet.getByRole("combobox", { name: "Wallet" }), "New Wallet");
        await sheet.getByLabel("Name of the new Wallet").fill("Trips");
      },
    );
    for (const [name, currency] of [
      ["Trip euros", /\(EUR\)$/],
      ["Trip dollars", /\(USD\)$/],
    ] as const) {
      await page.goto("/accounts?sheet=account-create");
      await createAccount(page, { name, kind: "E-wallet", currency }, (sheet) =>
        choose(page, sheet.getByRole("combobox", { name: "Wallet" }), "Trips"),
      );
    }
    runPsql(
      stack.dbUrl,
      `UPDATE public.accounts SET current_minor = 1234 WHERE wallet_id IS NOT NULL AND space_id =
         (SELECT id FROM public.spaces WHERE owner_id = '${mintedUser.id}'::uuid);`,
    );
    await page.goto("/accounts");
    const cells = page.locator('[data-slot="data-table-row"] [data-column-id="name"]');
    await expect(cells).toHaveText([
      "Current account",
      "Alone",
      "E-wallet",
      "Trips",
      "Trip dollars",
      "Trip euros",
      "Trip pounds",
    ]);
    await expect(rowOf(page, "Trip dollars")).toContainText("US$12.34");
    await expect(rowOf(page, "Trip euros")).toContainText("€12.34");
    await expect(rowOf(page, "Trip pounds")).toContainText("£12.34");
  });

  test("the Account sheet sets a Valuation and takes the Account out of use, and both read back after a reload", async ({
    page,
    mintedUser,
  }) => {
    const id = addAccount(mintedUser.id, { name: "Savings", historyFrom: "2026-05-01" });
    await signInWithLink(stack, page, mintedUser.email);
    await page.goto(`/accounts?sheet=account&id=${id}`);
    const sheet = sheetOf(page);
    await expect(factOf(sheet, "Currency")).toHaveText("GBP");
    await expect(factOf(sheet, "Kept by hand")).toHaveText("Yes");
    await expect(factOf(sheet, "History complete from")).toHaveText("1 May 2026");
    await expect(sheet.getByRole("switch")).toHaveCount(1);
    await expect(sheet.getByRole("switch", { name: "In use" })).toBeChecked();
    await expect(sheet.getByRole("combobox")).toHaveCount(4);
    await expect(sheet.getByRole("combobox", { name: /Currency|Kept by hand/ })).toHaveCount(0);
    await expect(sheet.getByText(/institution/i)).toHaveCount(0);

    const form = sheet.locator('[data-slot="valuation-form"]');
    const date = form.getByLabel("Date");
    await expect(date).toHaveValue(SEEDED_TODAY);
    await expect(date).toHaveAttribute("max", SEEDED_TODAY);
    await expect(form.locator('[data-slot="history-start"]')).toHaveCount(0);
    await date.fill("2026-11-01");
    await expect(form.getByRole("alert")).toHaveText("Choose a date no later than 31 Oct 2026.");
    await date.fill("2026-04-30");
    await expect(form.locator('[data-slot="history-start"]')).toHaveText(
      "History counts as complete from 30 Apr 2026. This start never moves later.",
    );
    await date.fill("2026-05-01");
    await expect(form.locator('[data-slot="history-start"]')).toHaveCount(0);
    await date.fill("2026-04-30");
    await expect(form.locator('[data-slot="history-start"]')).toBeVisible();
    const amount = form.getByLabel("Balance at the end of the day (GBP)");
    await amount.fill("12,3");
    await form.getByRole("button", { name: "Save Valuation" }).click();
    await expect(form.getByRole("alert")).toHaveText(
      "Enter an amount in GBP, for example 1,234.50.",
    );
    await amount.fill("1,250.75");
    await form.getByLabel("Note (optional)").fill("From the statement");
    await form.getByRole("button", { name: "Save Valuation" }).click();
    await expect(form.getByRole("status")).toHaveText("Valuation saved.");
    await sheet.getByRole("switch", { name: "In use" }).click();
    await expect(sheet.getByRole("switch", { name: "In use" })).not.toBeChecked();

    await page.reload();
    const list = sheet.getByRole("list", { name: "Valuations of this account, latest first" });
    await expect(list.getByRole("listitem")).toHaveCount(1);
    await expect(list).toContainText("30 Apr 2026");
    await expect(list).toContainText("£1,250.75");
    await expect(list).toContainText("From the statement");
    await expect(factOf(sheet, "History complete from")).toHaveText("30 Apr 2026");
    await expect(sheet.getByRole("switch", { name: "In use" })).not.toBeChecked();
    await page.goto("/accounts");
    await expect(rowOf(page, "Savings")).toContainText("Not in use");
    await expect(rowOf(page, "Savings")).toContainText("£1,250.75");
  });

  test("the Account sheet changes the name and the Wallet, and an Account not kept by hand gets no history sentence", async ({
    page,
    mintedUser,
  }) => {
    const id = addAccount(mintedUser.id, {
      name: "Imported",
      manual: false,
      historyFrom: "2026-05-01",
    });
    await signInWithLink(stack, page, mintedUser.email);
    await page.goto(`/accounts?sheet=account&id=${id}`);
    const sheet = sheetOf(page);
    await expect(factOf(sheet, "Kept by hand")).toHaveText("No");
    await expect(sheet.getByRole("switch", { name: "Kept by hand" })).toHaveCount(0);
    await sheet.getByLabel("Name", { exact: true }).fill("Renamed");
    await choose(page, sheet.getByRole("combobox", { name: "Wallet" }), "New Wallet");
    await sheet.getByLabel("Name of the new Wallet").fill("Daily");
    await sheet.getByRole("button", { name: "Save changes" }).click();
    await expect(sheet.getByText("Changes saved.")).toBeVisible();

    const form = sheet.locator('[data-slot="valuation-form"]');
    await form.getByLabel("Date").fill("2026-04-30");
    await expect(form.getByRole("alert")).toHaveText("Choose a date no earlier than 1 May 2026.");
    await expect(form.locator('[data-slot="history-start"]')).toHaveCount(0);
    await page.reload();
    await expect(sheet.getByRole("heading", { name: "Renamed" })).toBeVisible();
    await expect(sheet.getByRole("combobox", { name: "Wallet" })).toContainText("Daily");
  });

  test("a date follows the locale of the User and not the copy locale", async ({
    page,
    mintedUser,
  }) => {
    const id = addAccount(mintedUser.id, { name: "Everyday", historyFrom: "2026-05-01" });
    runPsql(
      stack.dbUrl,
      `UPDATE public.users SET locale = 'en-US' WHERE id = '${mintedUser.id}'::uuid;`,
    );
    await signInWithLink(stack, page, mintedUser.email);
    await page.goto(`/accounts?sheet=account&id=${id}`);
    await expect(page.locator("html")).toHaveAttribute("lang", "en-GB");
    await expect(factOf(sheetOf(page), "History complete from")).toHaveText("May 1, 2026");
  });

  test("a second User sees none of the first User's Accounts", async ({
    page,
    mintedUser,
    freshUser,
  }) => {
    const id = addAccount(freshUser.id, { name: "Private savings", currentMinor: 990_000 });
    await signInWithLink(stack, page, mintedUser.email);
    await page.goto(`/accounts?sheet=account&id=${id}`);
    await expect(sheetOf(page)).toContainText("This account is not in your Space.");
    await expect(page.locator('[data-variant="no_data"]')).toHaveCount(1);
    await expect(page.getByText("Private savings")).toHaveCount(0);
  });

  test("a kind shows by its name in the home country, and else by the catalogue word", async ({
    page,
    mintedUser,
  }) => {
    addAccount(mintedUser.id, { name: "Everyday" });
    await signInWithLink(stack, page, mintedUser.email);
    const kindIn = async (country: string) => {
      runPsql(
        stack.dbUrl,
        `UPDATE public.spaces SET home_country = ${country} WHERE owner_id = '${mintedUser.id}'::uuid;`,
      );
      await page.goto("/accounts");
      const cell = rowOf(page, "Everyday").locator('[data-column-id="kind"]');
      await expect(cell).not.toBeEmpty();
      return cell.innerText();
    };
    const american = runPsql(
      stack.dbUrl,
      "SELECT labels ->> 'en-GB' FROM public.account_kind_labels WHERE country_code = 'US' AND kind = 'checking';",
    );
    expect(american).not.toBe("Current account");
    expect([await kindIn("'US'"), await kindIn("'JP'"), await kindIn("NULL")]).toEqual([
      american,
      "Current account",
      "Current account",
    ]);
  });

  test("the browser reads no list after hydration, and a sheet loads its code only when it opens", async ({
    page,
    mintedUser,
  }) => {
    addAccount(mintedUser.id, { name: "Everyday", currentMinor: 100 });
    await signInWithLink(stack, page, mintedUser.email);
    const requested: string[] = [];
    const scripts = new Map<string, Promise<string>>();
    page.on("request", (request) => requested.push(new URL(request.url()).pathname));
    page.on("response", (response) => {
      if (response.request().resourceType() === "script") {
        scripts.set(response.url(), response.text());
      }
    });
    const sheetsLoaded = async () => {
      const sources = await Promise.all(scripts.values());
      return ["add-data-sheet", "account-sheet", "account-create-sheet"].filter((slot) =>
        sources.some((source) => source.includes(`"data-slot":"${slot}"`)),
      );
    };
    await page.goto("/accounts");
    await expect(rowOf(page, "Everyday")).toContainText("£1.00");
    await page.waitForLoadState("networkidle");
    expect(requested).toContain("/accounts");
    expect(requested.filter((path) => path.includes("/trpc/"))).toEqual([]);

    expect(await sheetsLoaded()).toEqual(["add-data-sheet"]);
    await page.getByTestId("account-open").click();
    await expect(page.locator('[data-slot="account-sheet"]')).toBeVisible();
    expect(await sheetsLoaded()).toEqual(["add-data-sheet", "account-sheet"]);
    await page.keyboard.press("Escape");
    await expect(sheetOf(page)).toHaveCount(0);
    await page.getByRole("button", { name: "Add your data" }).click();
    await sheetOf(page).getByRole("button", { name: "Add an account by hand" }).click();
    await expect(page.locator('[data-slot="account-create-sheet"]')).toBeVisible();
    expect(await sheetsLoaded()).toEqual([
      "add-data-sheet",
      "account-sheet",
      "account-create-sheet",
    ]);
  });

  test("Escape closes the Account sheet and gives the focus back to the row that opened it", async ({
    page,
    mintedUser,
  }) => {
    addAccount(mintedUser.id, { name: "Everyday", currentMinor: 100 });
    addAccount(mintedUser.id, { name: "Savings", currentMinor: 200 });
    await signInWithLink(stack, page, mintedUser.email);
    await page.goto("/accounts");
    const opener = rowOf(page, "Savings").getByTestId("account-open");
    await opener.press("Enter");
    const sheet = sheetOf(page);
    await expect(sheet.locator('[data-slot="valuation-form"]')).toBeVisible();
    await expect(opener).not.toBeFocused();
    await page.keyboard.press("Escape");
    await expect(sheet).toHaveCount(0);
    await expect(opener).toBeFocused();

    const closed = Promise.withResolvers<void>();
    await page.route(/\/trpc\/accounts\.list/, async (route) => {
      await closed.promise;
      await route.continue();
    });
    await page.keyboard.press("Enter");
    await sheet.getByRole("switch", { name: "In use" }).click();
    await expect(sheet.getByRole("switch", { name: "In use" })).not.toBeChecked();
    await page.keyboard.press("Escape");
    await expect(sheet).toHaveCount(0);
    await expect(opener).toBeFocused();
    closed.resolve();
    await expect(rowOf(page, "Savings")).toContainText("Not in use");
    await expect(opener).toBeFocused();
  });

  for (const [name, index] of [
    ["Renamed", 0],
    ["Everyday updated", 0],
    ["Zebra", 1],
  ] as const) {
    for (const hold of [true, false]) {
      const timing = hold ? "a held refresh" : "a normal refresh";
      test(`Escape keeps focus on the Account renamed to ${name} after ${timing}`, async ({
        page,
        mintedUser,
      }) => {
        addAccount(mintedUser.id, { name: "Everyday", currentMinor: 100 });
        addAccount(mintedUser.id, { name: "Savings", currentMinor: 200 });
        await signInWithLink(stack, page, mintedUser.email);
        await page.goto("/accounts");

        const buttons = page.getByTestId("account-open");
        await expect(buttons).toHaveText(["Everyday", "Savings"]);
        const opener = rowOf(page, "Everyday").getByTestId("account-open");
        await opener.focus();
        await page.keyboard.press("Enter");
        const sheet = sheetOf(page);
        await sheet.getByLabel("Name", { exact: true }).fill(name);

        const refresh = hold ? await holdSheetRefresh(page) : undefined;
        await sheet.getByRole("button", { name: "Save changes" }).click();
        await expect(sheet.getByText("Changes saved.")).toBeVisible();
        await refresh?.held;
        await page.keyboard.press("Escape");

        if (refresh) {
          const addedDuringRefresh = "Zoo";
          addAccount(mintedUser.id, { name: addedDuringRefresh });
          refresh.release();
          await expect(rowOf(page, addedDuringRefresh)).toBeVisible();
        } else {
          await page.waitForTimeout(1_500);
        }
        await expect(sheet).toHaveCount(0);
        await expect(buttons.nth(index)).toHaveText(name);
        await expect(rowOf(page, name).getByTestId("account-open")).toBeFocused();
      });
    }
  }

  test("the Back button closes the open sheet and stays on the page", async ({
    page,
    mintedUser,
  }) => {
    addAccount(mintedUser.id, { name: "Everyday", currentMinor: 100 });
    await signInWithLink(stack, page, mintedUser.email);
    await page.goto("/accounts");
    await page.getByTestId("account-open").click();
    await expect(page).toHaveURL(/\/accounts\?sheet=account&id=[0-9a-f-]{36}$/);
    await page.goBack();
    await expect(sheetOf(page)).toHaveCount(0);
    await expect(page).toHaveURL(/\/accounts$/);

    await page.getByRole("button", { name: "Add your data" }).click();
    await sheetOf(page).getByRole("button", { name: "Add an account by hand" }).click();
    await expect(page).toHaveURL(/\/accounts\?sheet=account-create$/);
    await page.goBack();
    await expect(page).toHaveURL(/\/accounts\?sheet=add-data$/);
    await page.goBack();
    await expect(sheetOf(page)).toHaveCount(0);
    await expect(page).toHaveURL(/\/accounts$/);
    await expect(rowOf(page, "Everyday")).toBeVisible();
  });

  test("a closed sheet leaves no entry for the Back button", async ({ page, mintedUser }) => {
    addAccount(mintedUser.id, { name: "Everyday", currentMinor: 100 });
    await signInWithLink(stack, page, mintedUser.email);
    await page.goto("/accounts");
    await page.getByTestId("account-open").click();
    await expect(sheetOf(page).locator('[data-slot="valuation-form"]')).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(sheetOf(page)).toHaveCount(0);
    await expect(page).toHaveURL(/\/accounts$/);
    await page.goBack();
    await expect(page).toHaveURL("/");
  });

  for (const [origin, path] of [
    ["the page", "/accounts"],
    ["the address bar", "/accounts?sheet=add-data"],
  ] as const) {
    test(`after a create from the chooser that ${origin} opened, the Back button opens no chooser`, async ({
      page,
      mintedUser,
    }) => {
      await signInWithLink(stack, page, mintedUser.email);
      await page.goto(path);
      if (path === "/accounts") {
        await page.getByRole("button", { name: "Add your data" }).click();
      }
      await sheetOf(page).getByRole("button", { name: "Add an account by hand" }).click();
      const refresh = page.waitForResponse(
        (response) =>
          response.request().headers().rsc === "1" &&
          new URL(response.url()).searchParams.get("sheet") === "account-create",
      );
      // Chromium can abort a pending restore when Back starts the request for Home.
      const back = Promise.withResolvers<void>();
      await page.route("/", async (route) => {
        if (route.request().isNavigationRequest()) back.resolve();
        await route.continue();
      });
      await page.route(/\/accounts\?createdAccount=.*_rsc=/, async (route) => {
        await back.promise;
        await route.abort("aborted");
      });
      await createAccount(page, { name: "Side", kind: "Savings", currency: /\(GBP\)$/ });
      await expect(page).toHaveURL(/\/accounts\?createdAccount=[0-9a-f-]{36}$/);
      await expect(rowOf(page, "Side")).toBeVisible();
      await page.goBack();
      await expect(page).toHaveURL("/");
      await expect(sheetOf(page)).toHaveCount(0);
      expect((await refresh).ok()).toBe(true);
    });
  }

  test("a slow refresh after a new Wallet and Account keeps Back available", async ({
    page,
    mintedUser,
  }) => {
    await signInWithLink(stack, page, mintedUser.email);
    await page.goto("/accounts");
    await page.getByRole("button", { name: "Add your data" }).click();
    await sheetOf(page).getByRole("button", { name: "Add an account by hand" }).click();
    await expect(page).toHaveURL(/\?sheet=account-create$/);
    const refresh = await holdSheetRefresh(page);
    await submitAccount(
      page,
      { name: "Side", kind: "Savings", currency: /\(GBP\)$/ },
      async (sheet) => {
        await choose(page, sheet.getByRole("combobox", { name: "Wallet" }), "New Wallet");
        await sheet.getByLabel("Name of the new Wallet").fill("Trips");
      },
    );
    await refresh.held;
    await expect(rowOf(page, "Side")).toBeVisible();
    await expect(
      sheetOf(page).getByRole("button", { name: "Creating the account" }),
    ).toBeDisabled();
    refresh.release();
    await expect
      .poll(async () => refresh.reloads.length > 0 || !(await sheetOf(page).count()))
      .toBe(true);
    expect(refresh.reloads).toEqual([]);
    await expect(sheetOf(page)).toHaveCount(0);
    await expect(page).toHaveURL(/\/accounts\?createdAccount=[0-9a-f-]{36}$/);
    await expect(rowOf(page, "Side")).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL("/");
    expect(refresh.restores).toEqual([]);
  });

  test("a slow refresh keeps the saved message after a new Wallet", async ({
    page,
    mintedUser,
  }) => {
    addAccount(mintedUser.id, { name: "Everyday" });
    await signInWithLink(stack, page, mintedUser.email);
    await page.goto("/accounts");
    await page.getByTestId("account-open").click();
    await expect(page).toHaveURL(/\?sheet=account&id=/);
    const sheet = sheetOf(page);
    await choose(page, sheet.getByRole("combobox", { name: "Wallet" }), "New Wallet");
    await sheet.getByLabel("Name of the new Wallet").fill("Daily");
    const refresh = await holdSheetRefresh(page);
    await sheet.getByRole("button", { name: "Save changes" }).click();
    await refresh.held;
    await expect(sheet.getByText("Changes saved.")).toBeVisible();
    // Only the held server render can see this row after the browser queries have finished.
    addAccount(mintedUser.id, { name: "Later" });
    refresh.release();
    await expect(rowOf(page, "Later")).toBeVisible();
    expect(refresh.reloads).toEqual([]);
    await expect(sheet.getByText("Changes saved.")).toBeVisible();
    await expect(sheet.getByRole("combobox", { name: "Wallet" })).toContainText("Daily");
  });

  for (const rename of [false, true]) {
    const change = rename ? "an In use change and a rename" : "an In use change";
    test(`Escape during a slow refresh after ${change} keeps Back available`, async ({
      page,
      mintedUser,
    }) => {
      addAccount(mintedUser.id, { name: "Everyday" });
      await signInWithLink(stack, page, mintedUser.email);
      await page.goto("/accounts");
      await page.getByTestId("account-open").click();
      await expect(page).toHaveURL(/\?sheet=account&id=/);
      const sheet = sheetOf(page);
      const refresh = await holdSheetRefresh(page);
      await sheet.getByRole("switch", { name: "In use" }).click();
      await refresh.held;
      if (rename) {
        await sheet.getByLabel("Name", { exact: true }).fill("Renamed");
        await sheet.getByRole("button", { name: "Save changes" }).click();
        await expect(sheet.getByText("Changes saved.")).toBeVisible();
      }
      await page.keyboard.press("Escape");
      expect(refresh.requests()).toBe(1);
      refresh.release();
      await expect(sheet).toHaveCount(0);
      await expect(page).toHaveURL(/\/accounts$/);
      expect(refresh.restores).toEqual([]);
      expect(refresh.reloads).toEqual([]);
      await expect(rowOf(page, rename ? "Renamed" : "Everyday")).toContainText("Not in use");
      await page.goBack();
      await expect(page).toHaveURL("/");
    });
  }

  test("a refused Account leaves the new Wallet selected for the retry", async ({
    page,
    mintedUser,
  }) => {
    await signInWithLink(stack, page, mintedUser.email);
    await page.goto("/accounts?sheet=account-create");
    const sheet = sheetOf(page);
    const wallet = sheet.getByRole("combobox", { name: "Wallet" });
    const refresh = await holdSheetRefresh(page);
    await submitAccount(
      page,
      { name: "\u200b", kind: "Savings", currency: /\(GBP\)$/ },
      async () => {
        await choose(page, wallet, "New Wallet");
        await sheet.getByLabel("Name of the new Wallet").fill("RetryWallet");
      },
    );
    await expect(sheet.getByRole("alert")).toContainText("The account was not created.");
    await refresh.held;
    await expect(wallet).toHaveText("RetryWallet");
    addAccount(mintedUser.id, { name: "Later" });
    refresh.release();
    await expect(rowOf(page, "Later")).toBeVisible();
    await sheet.getByLabel("Name", { exact: true }).fill("Savings");
    await sheet.getByRole("button", { name: "Create account" }).click();
    await expect(page).toHaveURL(/\/accounts\?createdAccount=[0-9a-f-]{36}$/);
    await expect(rowOf(page, "RetryWallet")).toHaveCount(1);
    await expect(rowOf(page, "Savings")).toHaveCount(1);
    expect(refresh.reloads).toEqual([]);
  });

  test("Escape during the create request leaves the sheet closed when the Account arrives", async ({
    page,
    mintedUser,
  }) => {
    await signInWithLink(stack, page, mintedUser.email);
    await page.goto("/accounts");
    await page.getByRole("button", { name: "Add your data" }).click();
    await sheetOf(page).getByRole("button", { name: "Add an account by hand" }).click();
    const held = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    await page.route(/\/trpc\/accounts\.createManual/, async (route) => {
      held.resolve();
      await release.promise;
      await route.continue();
    });
    await submitAccount(page, { name: "Side", kind: "Savings", currency: /\(GBP\)$/ });
    await held.promise;
    await expect(
      sheetOf(page).getByRole("button", { name: "Creating the account" }),
    ).toBeDisabled();
    await page.keyboard.press("Escape");
    await expect(sheetOf(page)).toHaveCount(0);
    await expect(page).toHaveURL(/\/accounts$/);
    const refreshed = page.waitForResponse(
      (response) =>
        response.request().headers().rsc === "1" &&
        !response.request().headers()["next-router-prefetch"] &&
        new URL(response.url()).pathname === "/accounts",
    );
    release.resolve();
    await refreshed;
    await expect(rowOf(page, "Side")).toBeVisible();
    await expect(page).toHaveURL(/\/accounts$/);
    await expect(sheetOf(page)).toHaveCount(0);
    await page.goBack();
    await expect(page).toHaveURL("/");
  });

  test("a create that the User cancels gives no earlier id back to the page", async ({
    page,
    mintedUser,
  }) => {
    const id = addAccount(mintedUser.id, { name: "Everyday", currentMinor: 100 });
    await signInWithLink(stack, page, mintedUser.email);
    await page.goto(`/accounts?createdAccount=${id}`);
    await page.getByRole("button", { name: "Add your data" }).click();
    await sheetOf(page).getByRole("button", { name: "Add an account by hand" }).click();
    await expect(page).toHaveURL(/\/accounts\?sheet=account-create$/);
    await page.keyboard.press("Escape");
    await expect(sheetOf(page)).toHaveCount(0);
    await expect(page).toHaveURL(/\/accounts$/);
  });

  test("only an Account kept by hand says that its history starts at the date", async ({
    page,
    mintedUser,
  }) => {
    const byHand = addAccount(mintedUser.id, { name: "By hand", manual: true });
    const imported = addAccount(mintedUser.id, { name: "Imported", manual: false });
    await signInWithLink(stack, page, mintedUser.email);
    const form = sheetOf(page).locator('[data-slot="valuation-form"]');
    const sentence = form.locator('[data-slot="history-start"]');

    await page.goto(`/accounts?sheet=account&id=${byHand}`);
    await form.getByLabel("Date").fill("2026-04-30");
    await expect(sentence).toHaveText(
      "History counts as complete from 30 Apr 2026. This start never moves later.",
    );

    await page.goto(`/accounts?sheet=account&id=${imported}`);
    await form.getByLabel("Date").fill("2026-04-30");
    await expect(form.getByLabel("Date")).toHaveValue("2026-04-30");
    await expect(form.getByRole("alert")).toHaveCount(0);
    await expect(sentence).toHaveCount(0);
  });

  test("a sheet keeps its content while it closes, and an unknown sheet value opens none", async ({
    page,
    mintedUser,
  }) => {
    addAccount(mintedUser.id, { name: "Everyday", currentMinor: 100 });
    await signInWithLink(stack, page, mintedUser.email);
    await page.goto("/accounts");
    await page.getByTestId("account-open").click();
    const sheet = sheetOf(page);
    await expect(sheet.locator('[data-slot="valuation-form"]')).toBeVisible();
    await page.evaluate(() => {
      const seen = new Set<string>();
      const record = () => {
        const title = document.querySelector('[role="dialog"]')?.querySelector("h1, h2, h3");
        if (title) seen.add(title.textContent);
        document.documentElement.dataset.sheetTitles = [...seen].join("|");
      };
      record();
      new MutationObserver(record).observe(document.body, {
        childList: true,
        characterData: true,
        subtree: true,
      });
    });
    await page.keyboard.press("Escape");
    await expect(sheet).toHaveCount(0);
    await expect(page.locator("html")).toHaveAttribute("data-sheet-titles", "Everyday");

    await page.goto("/accounts?sheet=nothing-here");
    await expect(rowOf(page, "Everyday")).toBeVisible();
    await page.waitForLoadState("networkidle");
    await expect(sheet).toHaveCount(0);
  });

  test("a background read that fails keeps what the User typed in the Account sheet", async ({
    page,
    mintedUser,
  }) => {
    const id = addAccount(mintedUser.id, { name: "Everyday" });
    await signInWithLink(stack, page, mintedUser.email);
    await page.goto(`/accounts?sheet=account&id=${id}`);
    const sheet = sheetOf(page);
    const name = sheet.getByLabel("Name", { exact: true });
    const amount = sheet.getByLabel("Balance at the end of the day (GBP)");
    await name.fill("Typed name");
    await amount.fill("12.50");

    const failed = { "accounts.get": 0, "accounts.valuations": 0 };
    for (const read of ["accounts.get", "accounts.valuations"] as const) {
      await page.route(new RegExp(`/trpc/${read}\\?`), async (route) => {
        failed[read] += 1;
        await route.abort();
      });
    }
    await sheet.getByRole("switch", { name: "In use" }).click();
    await expect
      .poll(() => failed, { timeout: 20_000 })
      .toEqual({ "accounts.get": 3, "accounts.valuations": 4 });
    await expect(sheet.getByRole("switch", { name: "In use" })).toBeEnabled();
    await expect(name).toHaveValue("Typed name");
    await expect(amount).toHaveValue("12.50");
  });

  test("the saved message leaves when the next Valuation is refused", async ({
    page,
    mintedUser,
  }) => {
    const id = addAccount(mintedUser.id, { name: "Everyday" });
    await signInWithLink(stack, page, mintedUser.email);
    await page.goto(`/accounts?sheet=account&id=${id}`);
    const form = sheetOf(page).locator('[data-slot="valuation-form"]');
    const amount = form.getByLabel("Balance at the end of the day (GBP)");
    await amount.fill("10");
    await form.getByRole("button", { name: "Save Valuation" }).click();
    await expect(form.getByRole("status")).toHaveText("Valuation saved.");
    await amount.fill("ten");
    await form.getByRole("button", { name: "Save Valuation" }).click();
    await expect(form.getByRole("alert")).toHaveText(
      "Enter an amount in GBP, for example 1,234.50.",
    );
    await expect(form.getByRole("status")).toHaveCount(0);
  });

  test("a year of five digits gets a message in both forms and never a broken date", async ({
    page,
    mintedUser,
  }) => {
    const id = addAccount(mintedUser.id, { name: "Everyday", historyFrom: "2026-05-01" });
    await signInWithLink(stack, page, mintedUser.email);
    await page.goto("/accounts?sheet=account-create");
    const sheet = sheetOf(page);
    await sheet.getByRole("switch", { name: "Kept by hand" }).click();
    const opened = sheet.getByLabel("Opened on");
    await expect(opened).toHaveAttribute("max", "9999-12-31");
    await opened.fill("12026-02-03");
    await expect(sheet.getByRole("alert")).toHaveText("Choose a date no later than 31 Dec 9999.");
    await expect(sheet.locator('[data-slot="history-start"]')).toHaveCount(0);
    await opened.fill("2026-02-03");
    await expect(sheet.getByRole("alert")).toHaveCount(0);
    await expect(sheet.locator('[data-slot="history-start"]')).toContainText("3 Feb 2026");

    await page.goto(`/accounts?sheet=account&id=${id}`);
    const form = sheet.locator('[data-slot="valuation-form"]');
    await form.getByLabel("Date").fill("12026-02-03");
    await expect(form.getByRole("alert")).toHaveText("Choose a date no later than 31 Oct 2026.");
  });

  test("the create sheet says in its own words why the Door refused", async ({
    page,
    mintedUser,
  }) => {
    const owned = `space_id = (SELECT id FROM public.spaces WHERE owner_id = '${mintedUser.id}'::uuid)`;
    runPsql(
      stack.dbUrl,
      `INSERT INTO public.wallets (space_id, name) SELECT id, 'Trips' FROM public.spaces WHERE owner_id = '${mintedUser.id}'::uuid;`,
    );
    await signInWithLink(stack, page, mintedUser.email);
    await page.goto("/accounts?sheet=account-create");
    const sheet = sheetOf(page);
    const name = sheet.getByLabel("Name", { exact: true });
    const wallet = sheet.getByRole("combobox", { name: "Wallet" });
    const submit = sheet.getByRole("button", { name: "Create account" });
    const refusal = sheet.getByRole("alert");
    await name.fill("\u200b");
    await choose(page, sheet.getByRole("combobox", { name: "Kind" }), "Savings");
    await choose(page, sheet.getByRole("combobox", { name: "Currency" }), /\(GBP\)$/);
    await submit.click();
    await expect(refusal).toHaveText(
      "The account was not created. Enter an account name with at least one visible character.",
    );

    await name.fill("Everyday");
    await choose(page, wallet, "New Wallet");
    await sheet.getByLabel("Name of the new Wallet").fill("\u200b");
    await submit.click();
    await expect(refusal).toHaveText(
      "The account was not created. Enter a Wallet name with at least one visible character.",
    );

    await choose(page, wallet, "Trips");
    runPsql(stack.dbUrl, `DELETE FROM public.wallets WHERE ${owned};`);
    await submit.click();
    await expect(refusal).toHaveText(
      "The account was not created. That Wallet is no longer in your Space. Choose another one.",
    );
    expect(
      runPsql(
        stack.dbUrl,
        `SELECT (SELECT count(*) FROM public.accounts WHERE ${owned}), (SELECT count(*) FROM public.wallets WHERE ${owned});`,
      ),
    ).toBe("0|0");

    for (const [reason, sentence] of [
      ["currency: unknown currency", "The account was not created. Choose another currency."],
      [
        "a reason that no key names",
        "The account was not created. Check the fields and try again.",
      ],
    ] as const) {
      await page.route(/\/trpc\/accounts\.createManual/, (route) =>
        route.fulfill({
          status: 400,
          headers: { "access-control-allow-origin": stack.dashboard.origin },
          json: {
            error: {
              json: {
                message: "Bad request",
                code: -32600,
                data: { code: "BAD_REQUEST", reason, httpStatus: 400 },
              },
            },
          },
        }),
      );
      await submit.click();
      await expect(refusal).toHaveText(sentence);
    }
  });

  test("a read that fails names its request id", async ({ page, mintedUser }) => {
    const id = addAccount(mintedUser.id, { name: "Everyday" });
    await signInWithLink(stack, page, mintedUser.email);
    await page.route(/\/trpc\/accounts\.valuations\?/, (route) =>
      route.fulfill({
        status: 503,
        headers: { "access-control-allow-origin": stack.dashboard.origin },
        json: {
          error: {
            json: {
              message: "Service unavailable",
              code: -32603,
              data: {
                code: "SERVICE_UNAVAILABLE",
                requestId: "request-of-the-test",
                httpStatus: 503,
              },
            },
          },
        },
      }),
    );
    await page.goto(`/accounts?sheet=account&id=${id}`);
    const failure = sheetOf(page).getByRole("alert");
    await expect(failure).toContainText("The Valuations did not load.", { timeout: 20_000 });
    await failure.getByRole("button", { name: "Error" }).click();
    await expect(page.getByText("request-of-the-test")).toBeVisible();
  });

  test("an Account with a Transaction says why its type cannot change", async ({
    page,
    mintedUser,
  }) => {
    const id = addAccount(mintedUser.id, { name: "Everyday" });
    runPsql(
      stack.dbUrl,
      `INSERT INTO public.transactions (space_id, account_id, booked_date, amount_minor, currency, status)
       SELECT space_id, id, date '2026-05-01', -100, 'GBP', 'posted' FROM public.accounts WHERE id = '${id}';`,
    );
    await signInWithLink(stack, page, mintedUser.email);
    await page.goto(`/accounts?sheet=account&id=${id}`);
    const sheet = sheetOf(page);
    const type = sheet.getByRole("combobox", { name: "Type" });
    await expect(type).toHaveAccessibleDescription(
      "The type can change only while the account has no transactions or balances.",
    );
    await choose(page, type, "Liability");
    await sheet.getByRole("button", { name: "Save changes" }).click();
    await expect(sheet.getByRole("alert")).toHaveText(
      "The type is fixed once the account has transactions or balances.",
    );
  });

  test("a Type that was not saved leaves once a Valuation fixes it, and the next save goes through", async ({
    page,
    mintedUser,
  }) => {
    const id = addAccount(mintedUser.id, { name: "Everyday" });
    await signInWithLink(stack, page, mintedUser.email);
    await page.goto(`/accounts?sheet=account&id=${id}`);
    const sheet = sheetOf(page);
    const type = sheet.getByRole("combobox", { name: "Type" });
    await choose(page, type, "Liability");
    await expect(type).toHaveText("Liability");

    const form = sheet.locator('[data-slot="valuation-form"]');
    await form.getByLabel("Balance at the end of the day (GBP)").fill("10");
    await form.getByRole("button", { name: "Save Valuation" }).click();
    await expect(form.getByRole("status")).toHaveText("Valuation saved.");
    await expect(type).toBeDisabled();
    await expect(type).toHaveText("Asset");

    await sheet.getByLabel("Name", { exact: true }).fill("Renamed");
    await sheet.getByRole("button", { name: "Save changes" }).click();
    await expect(sheet.getByText("Changes saved.")).toBeVisible();
    expect(
      runPsql(
        stack.dbUrl,
        `SELECT name, classification FROM public.accounts WHERE id = '${id}'::uuid;`,
      ),
    ).toBe("Renamed|asset");
  });

  test("a new Account kept by hand counts in the net worth once it has a balance, and both surfaces hatch the axis before its start", async ({
    page,
    mintedUser,
  }) => {
    await signInWithLink(stack, page, mintedUser.email);
    await page.goto("/accounts?sheet=account-create");
    const sheet = sheetOf(page);
    await sheet.getByRole("switch", { name: "Kept by hand" }).click();
    await sheet.getByLabel("Opened on").fill("2026-05-01");
    await createAccount(page, { name: "Everyday", kind: "Savings", currency: /\(GBP\)$/ });
    await expect(netWorthOn(page)).toContainText("Not available");
    await expect(netWorthOn(page)).not.toContainText("£");

    await rowOf(page, "Everyday").getByTestId("account-open").click();
    const form = sheet.locator('[data-slot="valuation-form"]');
    await expect(form.getByLabel("Date")).toHaveValue(SEEDED_TODAY);
    await form.getByLabel("Balance at the end of the day (GBP)").fill("1,250.75");
    await form.getByRole("button", { name: "Save Valuation" }).click();
    await expect(form.getByRole("status")).toHaveText("Valuation saved.");
    await page.keyboard.press("Escape");
    await expect(sheet).toHaveCount(0);
    await expect(netWorthOn(page)).toContainText("£1,250.75");
    await expect(netWorthOn(page)).toContainText(
      "History before 1 May 2026 is incomplete — import a CSV to fill it",
    );

    await page.goto("/");
    await expect(widgetOn(page)).toContainText("£1,250.75");
    await expect(widgetOn(page)).toContainText("31 Oct 2025");
    await expect(widgetOn(page)).toContainText("31 Oct 2026");
    expect(await hatchOf(page)).toBeCloseTo(182 / 365, 2);
    await expect(widgetOn(page).locator('[data-slot="net-worth-axis"]')).toBeVisible();
    expect((await widgetOn(page).boundingBox())?.height).toBe(280);
    await widgetOn(page).locator("summary").click();
    await expect(widgetOn(page).getByRole("cell", { name: "2026-10-31" })).toBeVisible();

    await widgetOn(page).getByRole("button", { name: "Import a CSV" }).click();
    await expect(page).toHaveURL(/\/\?sheet=add-data$/);
  });

  test("on mobile the keyboard scrolls the net worth table within the Widget", async ({
    page,
    mintedUser,
  }) => {
    addAccount(mintedUser.id, { name: "Everyday", currentMinor: 100 });
    await page.setViewportSize({ width: 390, height: 844 });
    await signInWithLink(stack, page, mintedUser.email);
    const widget = widgetOn(page);
    await widget.getByText("Data table (1)").click();
    await page.keyboard.press("Tab");
    const region = widget.getByRole("region", { name: /^Data table:/ });
    await expect(region).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await expect.poll(() => region.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0);
    const content = widget.locator('[data-slot="net-worth-widget"]');
    expect(await content.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
  });

  test("a pounds Account and a euro Account made by hand, with a Valuation on the pounds one, give a partial net worth in the Base currency", async ({
    page,
    mintedUser,
  }) => {
    await signInWithLink(stack, page, mintedUser.email);
    const sheet = sheetOf(page);
    for (const [name, currency] of [
      ["Everyday", /\(GBP\)$/],
      ["Holiday euros", /\(EUR\)$/],
    ] as const) {
      await page.goto("/accounts?sheet=account-create");
      await sheet.getByRole("switch", { name: "Kept by hand" }).click();
      await sheet.getByLabel("Opened on").fill("2025-10-01");
      await createAccount(page, { name, kind: "Current account", currency });
    }
    await expect(netWorthOn(page)).toContainText("Not available");

    await rowOf(page, "Everyday").getByTestId("account-open").click();
    const form = sheet.locator('[data-slot="valuation-form"]');
    await form.getByLabel("Balance at the end of the day (GBP)").fill("2,410.55");
    await form.getByRole("button", { name: "Save Valuation" }).click();
    await expect(form.getByRole("status")).toHaveText("Valuation saved.");
    await page.keyboard.press("Escape");
    await expect(sheet).toHaveCount(0);

    await page.goto("/accounts");
    const figure = netWorthOn(page);
    await expect(
      figure.locator('[data-slot="net-worth-headline"] [data-slot="amount"]'),
    ).toHaveCount(1);
    await expect(figure).toContainText("£2,410.55");
    await expect(figure).toContainText("Partial");
    await expect(figure.locator('[data-slot="partial-banner"]')).toHaveText(
      "Some accounts are not in this figure, because their balance or its exchange rate is not known.",
    );
    await expect(rowOf(page, "Everyday")).toContainText("£2,410.55");
    await expect(rowOf(page, "Holiday euros")).toContainText("Not available");
    await expect(rowOf(page, "Holiday euros")).not.toContainText("0");
  });

  test("an Account with no start of its history gives the undated banner, and the hatch stops at the earliest start that is set", async ({
    page,
    mintedUser,
  }) => {
    addAccount(mintedUser.id, { name: "Dated", currentMinor: 100, historyFrom: "2026-03-01" });
    addAccount(mintedUser.id, { name: "Undated", currentMinor: 250 });
    await signInWithLink(stack, page, mintedUser.email);
    const undated = "History is incomplete for some accounts — import a CSV to fill it";
    await expect(widgetOn(page)).toContainText("£3.50");
    await expect(widgetOn(page)).toContainText(undated);
    expect(await hatchOf(page)).toBeCloseTo(121 / 365, 2);
    await page.goto("/accounts");
    await expect(netWorthOn(page)).toContainText(undated);

    runPsql(
      stack.dbUrl,
      `UPDATE public.accounts SET enabled = false WHERE name = 'Dated' AND space_id =
         (SELECT id FROM public.spaces WHERE owner_id = '${mintedUser.id}'::uuid);`,
    );
    await page.goto("/");
    await expect(widgetOn(page)).toContainText("£2.50");
    expect(await hatchOf(page)).toBe(1);
  });

  test("an Account with no balance or no rate stays out of the net worth, which says so and shows no 0", async ({
    page,
    mintedUser,
  }) => {
    const historyFrom = "2020-01-01";
    addAccount(mintedUser.id, { name: "Known", currentMinor: 4_321, historyFrom });
    addAccount(mintedUser.id, { name: "Unknown", historyFrom });
    addAccount(mintedUser.id, {
      name: "No rate",
      currency: "KWD",
      currentMinor: 9_000,
      historyFrom,
    });
    await signInWithLink(stack, page, mintedUser.email);
    await page.goto("/accounts");
    await expect(netWorthOn(page)).toContainText("£43.21");
    await expect(netWorthOn(page)).toContainText("Partial");
    await expect(netWorthOn(page)).toContainText(
      "Some accounts are not in this figure, because their balance or its exchange rate is not known.",
    );
    await expect(netWorthOn(page)).not.toContainText("History");
    await expect(
      netWorthOn(page).locator('[data-slot="net-worth-headline"] [data-slot="amount"]'),
    ).toHaveCount(1);
    await expect(rowOf(page, "Unknown")).toContainText("Not available");
    await expect(rowOf(page, "Unknown")).not.toContainText("0");
  });

  test("Accounts that are all out of use give the sentence on both surfaces, with its action on Home only", async ({
    page,
    mintedUser,
  }) => {
    addAccount(mintedUser.id, { name: "Closed", currentMinor: 100 });
    runPsql(
      stack.dbUrl,
      `UPDATE public.accounts SET enabled = false WHERE space_id =
         (SELECT id FROM public.spaces WHERE owner_id = '${mintedUser.id}'::uuid);`,
    );
    await signInWithLink(stack, page, mintedUser.email);
    await page.goto("/accounts");
    await expect(netWorthOn(page)).toHaveText(`Net worth${NONE_IN_USE}`);
    await expect(netWorthOn(page).getByRole("link")).toHaveCount(0);
    await expect(netWorthOn(page).getByRole("button")).toHaveCount(0);
    await expect(rowOf(page, "Closed")).toContainText("Not in use");

    await page.goto("/");
    await expect(widgetOn(page)).toContainText(NONE_IN_USE);
    await expect(widgetOn(page).locator('[data-slot="net-worth-axis"]')).toHaveCount(0);
    await widgetOn(page).getByRole("link", { name: "Show accounts" }).click();
    await expect(page).toHaveURL(/\/accounts$/);
  });

  test("a Space with no Account keeps no_data on the page and gets the sentence on Home", async ({
    page,
    mintedUser,
  }) => {
    await signInWithLink(stack, page, mintedUser.email);
    await expect(widgetOn(page)).toContainText(NONE_IN_USE);
    await page.goto("/accounts");
    await expect(page.locator('[data-slot="empty-state"][data-variant="no_data"]')).toBeVisible();
    await expect(netWorthOn(page)).toHaveCount(0);
  });

  test("the browser asks for no net worth after hydration on the page or on Home", async ({
    page,
    mintedUser,
  }) => {
    addAccount(mintedUser.id, { name: "Everyday", currentMinor: 100 });
    await signInWithLink(stack, page, mintedUser.email);
    const doors: string[] = [];
    page.on("request", (request) => {
      const { pathname } = new URL(request.url());
      if (pathname.includes("/trpc/")) doors.push(pathname);
    });
    for (const [path, shown] of [
      ["/accounts", netWorthOn(page)],
      ["/", widgetOn(page)],
    ] as const) {
      await page.goto(path);
      await expect(shown).toContainText("£1.00");
      await page.waitForLoadState("networkidle");
    }
    expect(doors).toEqual([]);
    await page.goto("/accounts");
    await page.getByTestId("account-open").click();
    await sheetOf(page).getByRole("switch", { name: "In use" }).click();
    await expect.poll(() => doors.join()).toContain("reports.netWorth");
  });

  for (const theme of ["light", "dark"] as const) {
    test(`axe finds nothing on the page and on each sheet in ${theme}`, async ({
      page,
      mintedUser,
    }) => {
      const id = addAccount(mintedUser.id, { name: "Everyday" });
      addAccount(mintedUser.id, { name: "Dated", currentMinor: 100, historyFrom: "2026-05-01" });
      await page.addInitScript((value) => localStorage.setItem("theme", value), theme);
      await signInWithLink(stack, page, mintedUser.email);
      for (const [path, ready] of [
        ["/", '[data-slot="net-worth-hatch"]'],
        ["/", '[data-slot="data-table-twin"][open]'],
        ["/accounts", '[data-slot="partial-banner"]'],
        [`/accounts?sheet=account&id=${id}`, '[data-slot="valuation-form"]'],
        ["/accounts?sheet=account-create", '[data-slot="account-create-sheet"] form'],
        ["/accounts?sheet=add-data", '[data-slot="add-data-sheet"]'],
      ] as const) {
        await page.goto(path);
        if (ready.endsWith("[open]")) await widgetOn(page).getByText("Data table (1)").click();
        await expect(page.locator(ready).first()).toBeVisible();
        await expect(page.locator("html")).toHaveClass(
          theme === "dark" ? /\bdark\b/ : /^(?!.*\bdark\b)/,
        );
        await page.waitForFunction(() =>
          document.getAnimations().every(({ playState }) => playState !== "running"),
        );
        const { violations } = await new AxeBuilder({ page }).analyze();
        expect([path, violations]).toEqual([path, []]);
      }
    });
  }
});
