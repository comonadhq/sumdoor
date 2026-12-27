import { mkdirSync } from "node:fs";
import { join } from "node:path";

import AxeBuilder from "@axe-core/playwright";
import { expect, type Page } from "@playwright/test";
import { enGB, TRANSACTION_STATUSES } from "@sumdoor/i18n";
import { z } from "zod";

import { lane } from "./lane";
import { runPsql, signInWithLink, test } from "./sign-in";

const stack = lane();
const OWNER = "owner@sumdoor.localhost";
const OTHER = "other@sumdoor.localhost";
const EMPTY = "empty@sumdoor.localhost";
const MONTH = "from=2026-10-01&to=2026-10-31";
const THREE_MONTHS = "from=2026-08-01&to=2026-10-31";
const LIST_DOOR = /\/trpc\/transactions\.list\?/;
const SCREENS = join(import.meta.dirname, "screens");
const leftOutStatus = TRANSACTION_STATUSES[2];
if (leftOutStatus === undefined) throw new Error("TRANSACTION_STATUSES has no third value");
const LEFT_OUT = leftOutStatus;
const LEFT_OUT_WORD = enGB.status[LEFT_OUT];

const Ids = z.string().transform((text) => text.split("\n").filter((line) => line !== ""));

const storedIds = (email: string, from: string, to: string) =>
  Ids.parse(
    runPsql(
      stack.dbUrl,
      `SELECT t.id FROM public.transactions t JOIN public.spaces s ON (s.id = t.space_id)
         JOIN auth.users u ON (u.id = s.owner_id)
       WHERE u.email = '${email}' AND t.effective_date BETWEEN '${from}' AND '${to}'
       ORDER BY t.effective_date DESC, t.id DESC;`,
    ),
  );

type Row = {
  readonly raw: string;
  readonly display?: string;
  readonly amount: number | null;
  readonly status?: string;
  readonly synthetic?: boolean;
  readonly date?: string;
};

function addRows(userId: string, rows: readonly Row[], historyFrom = "2026-01-01"): void {
  const owner = z.uuid().parse(userId);
  const values = rows.map(
    ({ raw, display, amount, status = "posted", synthetic = false, date = "2026-10-05" }) =>
      `('${raw}', ${display === undefined ? "null" : `'${display}'`}, ${amount ?? "null"}::bigint, '${status}', ${synthetic}, date '${date}')`,
  );
  runPsql(
    stack.dbUrl,
    `WITH account AS (
       INSERT INTO public.accounts (space_id, name, kind, classification, currency, manual, history_complete_from)
       SELECT id, 'Everyday', 'checking', 'asset', 'GBP', true, date '${historyFrom}'
       FROM public.spaces WHERE owner_id = '${owner}'::uuid RETURNING id, space_id
     )
     INSERT INTO public.transactions (space_id, account_id, currency, raw_description, display_name, amount_minor, status, synthetic, booked_date, category_id)
     SELECT a.space_id, a.id, 'GBP', r.*, (SELECT id FROM public.categories WHERE space_id IS NULL AND slug = 'groceries')
     FROM account a, (VALUES ${values.join(", ")}) r (raw, display, amount, status, synthetic, day);`,
  );
}

const tableOn = (page: Page) => page.locator('[data-table-id="transactions"]');
const rowsOn = (page: Page) => tableOn(page).locator('[data-slot="data-table-row"]');
const rowOf = (page: Page, text: string) => rowsOn(page).filter({ hasText: text });
const cellOf = (page: Page, text: string, column: string) =>
  rowOf(page, text).locator(`[data-column-id="${column}"]`);
const emptyOn = (page: Page, variant: string) =>
  page.locator(`[data-slot="empty-state"][data-variant="${variant}"]`);

const shownIds = (page: Page) =>
  rowsOn(page).evaluateAll((rows) => rows.map((row) => row.getAttribute("data-row-id") ?? ""));

const headersOn = (page: Page) =>
  tableOn(page)
    .locator("th")
    .evaluateAll((cells) => cells.map((cell) => cell.getAttribute("data-column-id")));

async function captureState(page: Page, state: "loading" | "error"): Promise<void> {
  mkdirSync(SCREENS, { recursive: true });
  const before = page.viewportSize() ?? { width: 1440, height: 900 };
  for (const theme of ["light", "dark"] as const) {
    await page.evaluate((value) => {
      localStorage.setItem("theme", value);
      document.documentElement.classList.remove("light", "dark");
      document.documentElement.classList.add(value);
      document.documentElement.style.colorScheme = value;
    }, theme);
    for (const width of [1440, 390] as const) {
      await page.setViewportSize({ width, height: 900 });
      await page.screenshot({
        path: join(SCREENS, `transactions--state-${state}__${theme}__${width}.png`),
        animations: "disabled",
      });
    }
  }
  await page.evaluate(() => {
    localStorage.setItem("theme", "light");
    document.documentElement.classList.remove("dark");
    document.documentElement.classList.add("light");
    document.documentElement.style.colorScheme = "light";
  });
  await page.setViewportSize(before);
}

const inkOf = (page: Page, text: string, column: string) =>
  cellOf(page, text, column)
    .locator('[data-slot="amount"]')
    .evaluate((amount) => getComputedStyle(amount).color);

const tokenInk = (page: Page, token: string) =>
  page.evaluate((name) => {
    const probe = document.createElement("i");
    probe.style.color = `var(${name})`;
    document.body.append(probe);
    const { color } = getComputedStyle(probe);
    probe.remove();
    return color;
  }, token);

function doorsCalled(page: Page): string[] {
  const called: string[] = [];
  page.on("request", (request) => {
    const [, door] = new URL(request.url()).pathname.split("/trpc/");
    if (door !== undefined && request.method() !== "OPTIONS") called.push(door);
  });
  return called;
}

async function scrollThrough(page: Page, scroller: string, row: string): Promise<string[]> {
  const seen: string[] = [];
  const box = page.locator(scroller);
  await expect
    .poll(
      async () => {
        const ids = await page
          .locator(row)
          .evaluateAll((rows) => rows.map((each) => each.getAttribute("data-row-id") ?? ""));
        for (const id of ids) if (!seen.includes(id)) seen.push(id);
        return box.evaluate((element) => {
          const before = element.scrollTop;
          element.scrollTop += 300;
          return element.scrollTop === before;
        });
      },
      { intervals: [60], timeout: 25_000 },
    )
    .toBe(true);
  return seen;
}

test.describe("transactions", { tag: "@lane:a" }, () => {
  test.describe.configure({ mode: "parallel" });

  test.describe("seeded owner", () => {
    test.describe.configure({ mode: "serial" });

    test("a month in the URL lists its Transactions in the stored order, with the seeded Category on each row", async ({
      page,
    }) => {
      await signInWithLink(stack, page, OWNER);
      await page.goto(`/transactions?${MONTH}`);
      await expect(rowsOn(page).first()).toBeVisible();
      const listed = await scrollThrough(
        page,
        '[data-table-id="transactions"] [data-slot="data-table-scroll"]',
        '[data-table-id="transactions"] [data-slot="data-table-row"]',
      );
      expect(listed).toEqual(storedIds(OWNER, "2026-10-01", "2026-10-31"));
      await expect(cellOf(page, "RIVERSIDE LETTINGS RENT", "category")).toContainText("Rent");
      await expect(cellOf(page, "RIVERSIDE LETTINGS RENT", "account")).toHaveText(
        "Everyday account",
      );
      await expect(page.locator('[data-slot="partial-banner"]')).toHaveCount(0);
    });

    test("three months scroll on over the cursor with no row twice and none left out, and the browser reads nothing before the first scroll", async ({
      page,
    }) => {
      const stored = storedIds(OWNER, "2026-08-01", "2026-10-31");
      expect(stored).toHaveLength(72);
      await signInWithLink(stack, page, OWNER);
      const called = doorsCalled(page);
      await page.goto(`/transactions?${THREE_MONTHS}`);
      await expect(rowsOn(page).first()).toBeVisible();
      await page.waitForLoadState("networkidle");
      expect(called).toEqual([]);
      expect(await shownIds(page)).toEqual(stored.slice(0, (await shownIds(page)).length));

      const listed = await scrollThrough(
        page,
        '[data-table-id="transactions"] [data-slot="data-table-scroll"]',
        '[data-table-id="transactions"] [data-slot="data-table-row"]',
      );
      expect(listed).toEqual(stored);
      expect(called).toEqual(["transactions.list"]);
      expect(await rowsOn(page).count()).toBeLessThan(40);
    });

    test("a next page that fails keeps the rows and loads on retry", async ({ page }) => {
      await signInWithLink(stack, page, OWNER);
      await page.goto(`/transactions?${THREE_MONTHS}`);
      await expect(rowsOn(page).first()).toBeVisible();
      await page.waitForLoadState("networkidle");
      await page.route(LIST_DOOR, (route) => route.abort());
      const box = tableOn(page).locator('[data-slot="data-table-scroll"]');
      const toEnd = () =>
        box.evaluate((element) => {
          element.scrollTop = element.scrollHeight;
        });
      await toEnd();
      const failed = page
        .getByRole("alert")
        .filter({ hasText: "The next transactions did not load." });
      await expect(failed).toBeVisible({ timeout: 20_000 });
      await expect(rowsOn(page).last()).toBeVisible();
      await page.unroute(LIST_DOOR);
      await failed.getByRole("button", { name: "Try again" }).click();
      await expect(failed).toHaveCount(0);
      await expect(tableOn(page).locator("table")).toHaveAttribute("aria-rowcount", "73");
    });

    test("at 390px the rows are cards that scroll on over the cursor", async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      await signInWithLink(stack, page, OWNER);
      await page.goto(`/transactions?${THREE_MONTHS}`);
      const cards = page.locator('[data-slot="transaction-card"]');
      await expect(cards.first()).toBeVisible();
      await expect(tableOn(page)).toBeHidden();
      await expect(cards.first()).toContainText("Posted");
      expect(await cards.count()).toBeLessThan(25);
      const listed = await scrollThrough(
        page,
        '[data-slot="transaction-cards"]',
        '[data-slot="transaction-card"]',
      );
      expect(listed).toEqual(storedIds(OWNER, "2026-08-01", "2026-10-31"));
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      ).toBe(true);
    });
  });

  test("a hidden, a resized and a moved column survive a reload under the id of this table", async ({
    page,
    mintedUser,
  }) => {
    addRows(mintedUser.id, [{ raw: "ONLY ROW", amount: -100 }]);
    await signInWithLink(stack, page, mintedUser.email);
    await page.goto("/transactions");
    await expect(rowsOn(page)).toHaveCount(1);
    const table = tableOn(page);
    await table.getByTestId("table-columns-trigger").click();
    await page.getByRole("checkbox", { name: "In Base currency" }).click();
    await page.keyboard.press("Escape");
    const account = table.locator('th[data-column-id="account"]');
    const width = async () => Math.round((await account.boundingBox())?.width ?? 0);
    const before = await width();
    await account.getByTestId("column-resize-handle").press("ArrowRight");
    await expect.poll(width).toBe(before + 16);
    await account.getByTestId("column-drag-handle").press("Alt+ArrowRight");
    const changed = ["date", "name", "amount", "category", "account", "status"];
    await expect.poll(() => headersOn(page)).toEqual(changed);

    await page.reload();
    await expect(rowsOn(page)).toHaveCount(1);
    expect(await headersOn(page)).toEqual(changed);
    expect(await width()).toBe(before + 16);
    const cookies = await page.context().cookies();
    const saved = cookies.find(({ name }) => name === "sumdoor_table_settings")?.value ?? "";
    expect(
      Object.keys(z.record(z.string(), z.unknown()).parse(JSON.parse(decodeURIComponent(saved)))),
    ).toEqual(["transactions"]);
  });

  test("a row shows its Nice name or its raw descriptor, its status word and its amounts, and no amount is red or 0", async ({
    page,
    mintedUser,
  }) => {
    addRows(mintedUser.id, [
      { raw: "RAW SHOP 0412", display: "Corner shop", amount: -1250 },
      { raw: "RAW SALARY", amount: 325000 },
      { raw: "RAW WAITING", amount: -700, status: "pending" },
      { raw: "RAW LEFT OUT", amount: -800, status: LEFT_OUT },
      { raw: "RAW HELD", amount: null, status: "needs_review" },
      { raw: "RAW ADJUSTMENT", amount: -5, synthetic: true },
    ]);
    await signInWithLink(stack, page, mintedUser.email);
    await page.goto(`/transactions?${MONTH}`);
    await expect(rowsOn(page)).toHaveCount(6);

    await expect(page.getByText("RAW SHOP 0412").filter({ visible: true })).toHaveCount(0);
    await cellOf(page, "Corner shop", "name").getByText("Corner shop").hover();
    const tooltip = page.getByRole("tooltip");
    await expect(tooltip).toBeVisible();
    await expect(tooltip).toHaveText("RAW SHOP 0412");
    for (const [name, word] of [
      ["Corner shop", "Posted"],
      ["RAW WAITING", "Pending"],
      ["RAW LEFT OUT", LEFT_OUT_WORD],
      ["RAW HELD", "Needs review"],
    ] as const) {
      await expect(cellOf(page, name, "status")).toHaveText(word);
    }
    await expect(
      rowOf(page, "RAW ADJUSTMENT").getByRole("img", { name: "Added by Sumdoor" }),
    ).toBeVisible();
    await expect(page.locator('[data-slot="synthetic-glyph"]:visible')).toHaveCount(1);

    const [inflow, foreground, muted] = [
      await tokenInk(page, "--inflow"),
      await tokenInk(page, "--foreground"),
      await tokenInk(page, "--muted-foreground"),
    ];
    expect([
      await inkOf(page, "RAW SALARY", "amount"),
      await inkOf(page, "Corner shop", "amount"),
      await inkOf(page, "RAW WAITING", "amount"),
    ]).toEqual([inflow, foreground, muted]);
    await expect(cellOf(page, "RAW SALARY", "amount")).toContainText("+£3,250.00");
    await expect(cellOf(page, "Corner shop", "amount")).toContainText("-£12.50");

    for (const [name, column, sentence] of [
      ["Corner shop", "base_amount", "No exchange rate is known for this date yet"],
      ["RAW HELD", "amount", "The amount of this transaction is not known yet."],
      ["RAW HELD", "base_amount", "The amount of this transaction is not known yet."],
    ] as const) {
      const cell = cellOf(page, name, column);
      await expect(cell).toHaveText("Not available");
      await cell.getByRole("button").click();
      await expect(page.getByRole("dialog", { name: "Not available" })).toContainText(sentence);
      await page.keyboard.press("Escape");
      await expect(page.getByRole("dialog")).toHaveCount(0);
    }
  });

  test("a choice in the Category cell writes nothing, reads no list from the browser and leaves the stored Category", async ({
    page,
    mintedUser,
  }) => {
    addRows(mintedUser.id, [{ raw: "ONLY ROW", amount: -100 }]);
    await signInWithLink(stack, page, mintedUser.email);
    const called = doorsCalled(page);
    await page.goto("/transactions");
    const cell = cellOf(page, "ONLY ROW", "category");
    await expect(cell).toContainText("Groceries");
    await cell.getByRole("button").click();
    await page.getByRole("option", { name: "Rent", exact: false }).first().click();
    await expect(page.getByRole("option")).toHaveCount(0);
    await page.waitForLoadState("networkidle");
    await expect(cell).toContainText("Groceries");
    expect(called).toEqual([]);
  });

  test("a list with no Transaction asks for data, and filters that match nothing can be cleared", async ({
    page,
    mintedUser,
  }) => {
    await signInWithLink(stack, page, EMPTY);
    await page.goto("/transactions");
    await expect(emptyOn(page, "no_data")).toContainText("There is no account yet.");
    await emptyOn(page, "no_data").getByRole("button", { name: "Add your data" }).click();
    await expect(page).toHaveURL(/\/transactions\?sheet=add-data$/);

    await page.context().clearCookies();
    addRows(mintedUser.id, [{ raw: "ONLY ROW", amount: -100 }]);
    await signInWithLink(stack, page, mintedUser.email);
    await page.goto("/transactions?from=2026-11-01&status=pending");
    await expect(emptyOn(page, "no_match")).toContainText("Nothing matches these filters");
    await emptyOn(page, "no_match").getByRole("button", { name: "Clear filters" }).click();
    await expect(page).toHaveURL(/\/transactions$/);
    await expect(rowOf(page, "ONLY ROW")).toBeVisible();
  });

  test("with no period in the URL the list applies no date filter", async ({
    page,
    mintedUser,
  }) => {
    addRows(mintedUser.id, [
      { raw: "LONG AGO", amount: -100, date: "2019-02-03" },
      { raw: "LATER", amount: -100, date: "2027-03-04" },
    ]);
    await signInWithLink(stack, page, mintedUser.email);
    await page.goto("/transactions");
    await expect(rowsOn(page)).toHaveCount(2);
    await expect(page.locator('[data-slot="partial-banner"]')).toHaveCount(0);
  });

  test("a period before the complete history says so above the rows, and above no_match when it holds no row", async ({
    page,
    mintedUser,
  }) => {
    addRows(mintedUser.id, [{ raw: "ONLY ROW", amount: -100 }], "2026-10-02");
    await signInWithLink(stack, page, mintedUser.email);
    const banner = page.locator('[data-slot="partial-banner"]');
    await page.goto(`/transactions?${MONTH}`);
    await expect(banner).toContainText("History before 2 Oct 2026 is incomplete");
    await expect(rowOf(page, "ONLY ROW")).toBeVisible();
    await page.goto("/transactions?from=2026-09-01&to=2026-09-30");
    await expect(banner).toBeVisible();
    await expect(emptyOn(page, "no_match")).toBeVisible();
    await expect(emptyOn(page, "no_data")).toHaveCount(0);
  });

  test("a list that loads shows a skeleton, and one that fails offers a retry that reads it", async ({
    page,
    mintedUser,
  }) => {
    addRows(mintedUser.id, [{ raw: "ONLY ROW", amount: -100 }]);
    await signInWithLink(stack, page, mintedUser.email);
    await page.goto(`/transactions?status=${LEFT_OUT}`);
    const held = Promise.withResolvers<void>();
    await page.route(LIST_DOOR, async (route) => {
      await held.promise;
      await route.abort();
    });
    await page.getByRole("button", { name: "Clear filters" }).click();
    await expect(tableOn(page).locator('[data-slot="data-table-skeleton-row"]')).toHaveCount(8);
    await captureState(page, "loading");
    held.resolve();
    const failed = page.getByRole("alert").filter({ hasText: "The transactions did not load." });
    await expect(failed).toBeVisible({ timeout: 20_000 });
    await captureState(page, "error");
    await page.unroute(LIST_DOOR);
    await failed.getByRole("button", { name: "Try again" }).click();
    await expect(rowOf(page, "ONLY ROW")).toBeVisible();
  });

  test("a second User sees none of the owner's rows", async ({ page }) => {
    const owned = new Set(storedIds(OWNER, "1900-01-01", "2100-01-01"));
    await signInWithLink(stack, page, OTHER);
    await page.goto("/transactions");
    await expect(rowsOn(page)).toHaveCount(3);
    expect(await shownIds(page)).toEqual(storedIds(OTHER, "1900-01-01", "2100-01-01"));
    expect((await shownIds(page)).filter((id) => owned.has(id))).toEqual([]);
  });

  for (const theme of ["light", "dark"] as const) {
    test(`axe finds nothing in the rows, the cards and the empty states in ${theme}`, async ({
      page,
      mintedUser,
    }) => {
      addRows(
        mintedUser.id,
        [
          { raw: "RAW SHOP", display: "Corner shop", amount: -1250 },
          { raw: "RAW SALARY", amount: 325000, synthetic: true },
          { raw: "RAW WAITING", amount: -700, status: "pending" },
          { raw: "RAW HELD", amount: null, status: "needs_review" },
        ],
        "2026-10-02",
      );
      await page.addInitScript((value) => localStorage.setItem("theme", value), theme);
      await signInWithLink(stack, page, mintedUser.email);
      for (const [width, path, ready] of [
        [1440, `/transactions?${MONTH}`, '[data-slot="data-table-row"]'],
        [390, `/transactions?${MONTH}`, '[data-slot="transaction-card"]'],
        [1440, `/transactions?status=${LEFT_OUT}`, '[data-variant="no_match"]'],
      ] as const) {
        await page.setViewportSize({ width, height: 900 });
        await page.goto(path);
        await expect(page.locator(ready).first()).toBeVisible();
        await expect(page.locator("html")).toHaveClass(new RegExp(theme));
        const { violations } = await new AxeBuilder({ page }).analyze();
        expect([width, path, violations]).toEqual([width, path, []]);
      }
    });
  }
});
