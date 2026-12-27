import { mkdirSync } from "node:fs";
import { join } from "node:path";

import AxeBuilder from "@axe-core/playwright";
import { expect, type Locator, type Page } from "@playwright/test";
import { enGB, TRANSACTION_STATUSES } from "@sumdoor/i18n";
import { z } from "zod";

import { lane } from "./lane";
import { runPsql, signInWithLink, test } from "./sign-in";

const stack = lane();
const OWNER = "owner@sumdoor.localhost";
const OTHER = "other@sumdoor.localhost";
const EMPTY = "empty@sumdoor.localhost";
const OCTOBER_START_ONLY = /\/transactions\?from=2026-10-01$/;
const MONTH = "from=2026-10-01&to=2026-10-31";
const THREE_MONTHS = "from=2026-08-01&to=2026-10-31";
const CHIPS_URL =
  "from=2026-10-01&to=2026-10-31&account=00000000-0000-4000-8002-000000000001&currency=GBP&flowType=essential_regular";
const SEARCH_URL = "from=2026-10-01&to=2026-10-31&q=GREENFIELD";
const PARTIAL_URL = "from=2025-10-15&to=2025-11-15";
const LIST_DOOR = /\/trpc\/transactions\.list\?/;
const SEARCH_DOOR = /\/trpc\/transactions\.search\?/;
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

function addRows(
  userId: string,
  rows: readonly Row[],
  historyFrom: string | null = "2026-01-01",
): void {
  const owner = z.uuid().parse(userId);
  const values = rows.map(
    ({ raw, display, amount, status = "posted", synthetic = false, date = "2026-10-05" }) =>
      `('${raw}', ${display === undefined ? "null" : `'${display}'`}, ${amount ?? "null"}::bigint, '${status}', ${synthetic}, date '${date}')`,
  );
  const historyExpr = historyFrom === null ? "null" : `date '${historyFrom}'`;
  runPsql(
    stack.dbUrl,
    `WITH account AS (
       INSERT INTO public.accounts (space_id, name, kind, classification, currency, manual, history_complete_from)
       SELECT id, 'Everyday', 'checking', 'asset', 'GBP', true, ${historyExpr}
       FROM public.spaces WHERE owner_id = '${owner}'::uuid RETURNING id, space_id
     )
     INSERT INTO public.transactions (space_id, account_id, currency, raw_description, display_name, amount_minor, status, synthetic, booked_date, category_id)
     SELECT a.space_id, a.id, 'GBP', r.*, (SELECT id FROM public.categories WHERE space_id IS NULL AND slug = 'groceries')
     FROM account a, (VALUES ${values.join(", ")}) r (raw, display, amount, status, synthetic, day);`,
  );
}

function addFilterFixtures(userId: string): {
  readonly gbpAccountId: string;
  readonly eurAccountId: string;
  readonly tagId: string;
  readonly importBatchId: string;
} {
  const owner = z.uuid().parse(userId);
  const gbpAccountId = crypto.randomUUID();
  const eurAccountId = crypto.randomUUID();
  const tagId = crypto.randomUUID();
  const importBatchId = crypto.randomUUID();
  const rowGbpId = crypto.randomUUID();
  const rowEurId = crypto.randomUUID();
  const rowSynthId = crypto.randomUUID();

  runPsql(
    stack.dbUrl,
    `WITH sp AS (SELECT id FROM public.spaces WHERE owner_id = '${owner}'::uuid),
     acc AS (
       INSERT INTO public.accounts (id, space_id, name, kind, classification, currency, manual, history_complete_from)
       SELECT v.id::uuid, sp.id, v.name, 'checking', 'asset', v.currency, true, date '2026-01-01'
       FROM sp, (VALUES
         ('${gbpAccountId}', 'Main GBP', 'GBP'),
         ('${eurAccountId}', 'Travel EUR', 'EUR')
       ) v (id, name, currency)
       RETURNING id, space_id
     ),
     tg AS (
       INSERT INTO public.tags (id, space_id, name)
       SELECT '${tagId}'::uuid, sp.id, 'Autumn trip' FROM sp
       RETURNING id
     ),
     batch AS (
       INSERT INTO public.import_batches (id, space_id, account_id, source, file_sha256, mapping, signage, row_count, status)
       SELECT '${importBatchId}'::uuid, sp.id, '${gbpAccountId}'::uuid, 'csv', repeat('b', 64), '{}'::jsonb, 'outflow_negative', 1, 'completed'
       FROM sp
       RETURNING id
     ),
     txns AS (
       INSERT INTO public.transactions (id, space_id, account_id, currency, raw_description, amount_minor, status, kind, flow_type, synthetic, import_batch_id, booked_date, category_id)
       SELECT v.id::uuid, sp.id, v.account_id::uuid, v.currency, v.raw_desc, v.amount::bigint, v.status, v.kind, v.flow_type, v.synthetic, v.batch_id::uuid, v.booked_date::date,
              (SELECT id FROM public.categories WHERE space_id IS NULL AND slug = 'groceries')
       FROM sp, batch, (VALUES
         ('${rowGbpId}', '${gbpAccountId}', 'GBP', 'BATCHED GROCERY', -1500, 'posted', 'standard', 'essential_regular', false, '${importBatchId}', '2026-10-12'),
         ('${rowEurId}', '${eurAccountId}', 'EUR', 'TAGGED REFUND', 4200, 'pending', 'refund', 'refund', false, null, '2026-10-10'),
         ('${rowSynthId}', '${gbpAccountId}', 'GBP', 'SYNTHETIC FEE', -250, 'posted', 'adjustment', 'fees_interest', true, null, '2026-09-18')
       ) v (id, account_id, currency, raw_desc, amount, status, kind, flow_type, synthetic, batch_id, booked_date)
       RETURNING id
     )
     INSERT INTO public.transaction_tags (space_id, transaction_id, tag_id)
     SELECT sp.id, '${rowEurId}'::uuid, tg.id FROM sp, tg WHERE EXISTS (SELECT 1 FROM txns);`,
  );

  return { gbpAccountId, eurAccountId, tagId, importBatchId };
}

const tableOn = (page: Page) => page.locator('[data-table-id="transactions"]');
const rowsOn = (page: Page) => tableOn(page).locator('[data-slot="data-table-row"]');
const rowOf = (page: Page, text: string) => rowsOn(page).filter({ hasText: text });
const cellOf = (page: Page, text: string, column: string) =>
  rowOf(page, text).locator(`[data-column-id="${column}"]`);
const emptyOn = (page: Page, variant: string) =>
  page.locator(`[data-slot="empty-state"][data-variant="${variant}"]`);

async function openFilterList(page: Page, user: { readonly id: string; readonly email: string }) {
  const fixtures = addFilterFixtures(user.id);
  await signInWithLink(stack, page, user.email);
  await page.goto("/transactions");
  await expect(rowsOn(page)).toHaveCount(3);
  return fixtures;
}

type ChipCase = {
  readonly key: string;
  readonly url: RegExp;
  readonly rows: number;
  readonly apply: () => Promise<void>;
  readonly verify: () => Promise<void>;
};

async function checkFilterChips(
  page: Page,
  chipCases: readonly [ChipCase, ChipCase, ChipCase],
): Promise<void> {
  for (const chipCase of chipCases) {
    const chip = page.locator(`[data-filter-chip="${chipCase.key}"]`);
    const expectFiltered = async () => {
      await expect(page).toHaveURL(chipCase.url);
      await expect(chip).toBeVisible();
      await chipCase.verify();
      await expect(rowsOn(page)).toHaveCount(chipCase.rows);
    };
    const expectUnfiltered = async () => {
      await expect(page).toHaveURL(/\/transactions$/);
      await expect(chip).toHaveCount(0);
      await expect(rowsOn(page)).toHaveCount(3);
    };

    await chipCase.apply();
    await expectFiltered();

    await page.reload();
    await expectFiltered();

    await chip.getByRole("button").click();
    await expectUnfiltered();

    await page.goBack();
    await expectFiltered();

    if (chipCase.key === "period") {
      await page.goBack();
      await expect(page).toHaveURL(OCTOBER_START_ONLY);
      await expect(chip.filter({ hasText: "From 1 Oct 2026" })).toBeVisible();
      await expect(chip.filter({ hasText: "1 Oct 2026 to 31 Oct 2026" })).toHaveCount(0);
      // The chip can change before the router finishes restoring the start date.
      await page.waitForLoadState("networkidle");
    }
    await page.goBack();
    await expectUnfiltered();
  }
}

const shownIds = (page: Page) =>
  rowsOn(page).evaluateAll((rows) => rows.map((row) => row.getAttribute("data-row-id") ?? ""));

const headersOn = (page: Page) =>
  tableOn(page)
    .locator("th")
    .evaluateAll((cells) => cells.map((cell) => cell.getAttribute("data-column-id")));

async function captureNamed(page: Page, prefix: string): Promise<void> {
  mkdirSync(SCREENS, { recursive: true });
  const before = page.viewportSize() ?? { width: 1440, height: 900 };
  const [firstId] = await shownIds(page);
  for (const theme of ["light", "dark"] as const) {
    await page.evaluate((value) => {
      localStorage.setItem("theme", value);
      document.documentElement.classList.remove("light", "dark");
      document.documentElement.classList.add(value);
      document.documentElement.style.colorScheme = value;
    }, theme);
    for (const width of [1440, 390] as const) {
      await page.setViewportSize({ width, height: 900 });
      if (firstId !== undefined) {
        const rows = width === 390 ? page.locator('[data-slot="transaction-card"]') : rowsOn(page);
        await expect(rows.first()).toBeVisible();
        await expect(rows.first()).toHaveAttribute("data-row-id", firstId);
      }
      await page.screenshot({
        path: join(SCREENS, `${prefix}__${theme}__${width}.png`),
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

async function captureState(page: Page, state: "loading" | "error" | "updating"): Promise<void> {
  await captureNamed(page, `transactions--state-${state}`);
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

async function dateSegmentOrder(page: Page): Promise<{
  readonly monthIndex: number;
  readonly dayIndex: number;
}> {
  await page.evaluate(() => {
    const probe = document.createElement("input");
    probe.id = "sumdoor-date-segment-probe";
    probe.type = "date";
    probe.value = "2026-10-15";
    probe.style.position = "fixed";
    probe.style.top = "0";
    probe.style.left = "0";
    document.body.append(probe);
    probe.focus();
  });
  await page.keyboard.press("ArrowUp");
  const nextValue = await page.evaluate(() => {
    const probe = document.getElementById("sumdoor-date-segment-probe");
    const value = probe instanceof HTMLInputElement ? probe.value : "";
    probe?.remove();
    return value;
  });
  if (nextValue === "2026-11-15") return { monthIndex: 0, dayIndex: 1 };
  if (nextValue === "2026-10-16") return { monthIndex: 1, dayIndex: 0 };
  if (nextValue === "2027-10-15") return { monthIndex: 1, dayIndex: 2 };
  throw new Error(`Unexpected date input segment probe result: ${nextValue}`);
}

async function typeDateSegment(
  page: Page,
  input: Locator,
  segmentIndex: number,
  text: string,
): Promise<void> {
  await input.focus();
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ArrowLeft");
  for (let step = 0; step < segmentIndex; step += 1) {
    await page.keyboard.press("Tab");
  }
  await page.keyboard.type(text);
}

const dateInputState = (input: Locator) =>
  input.evaluate((element) => {
    if (!(element instanceof HTMLInputElement)) {
      throw new Error("Expected HTMLInputElement");
    }
    return { value: element.value, badInput: element.validity.badInput };
  });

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

    test("search uses transactions_search for FTS and trigram fallback, and [ and ] step the period with kbd footer", async ({
      page,
    }) => {
      await signInWithLink(stack, page, OWNER);
      await page.goto("/transactions");
      await expect(rowsOn(page).first()).toBeVisible();

      const footer = page.locator('[data-slot="transactions-shortcuts"]');
      await expect(footer).toContainText("[");
      await expect(footer).toContainText("]");

      // [ and ] start from the month of the newest loaded row (Oct 2026 -> Sep 2026 -> Oct 2026)
      await page.keyboard.press("[");
      await expect(page).toHaveURL(/from=2026-09-01&to=2026-09-30/);
      await expect(page.locator('[data-filter-chip="period"]')).toBeVisible();
      await page.keyboard.press("]");
      await expect(page).toHaveURL(/from=2026-10-01&to=2026-10-31/);

      // Open filter popover (role="dialog") blocks [ and ] without changing the period or URL
      const accountTrigger = page.locator('[data-filter-trigger="account"]');
      await accountTrigger.click();
      await expect(page.getByRole("dialog")).toBeVisible();
      await page.keyboard.press("[");
      await expect(page).toHaveURL(/from=2026-10-01&to=2026-10-31/);
      await page.keyboard.press("]");
      await expect(page).toHaveURL(/from=2026-10-01&to=2026-10-31/);
      await accountTrigger.focus();
      await expect(page.getByRole("dialog")).toBeVisible();
      await page.keyboard.press("[");
      await expect(page).toHaveURL(/from=2026-10-01&to=2026-10-31/);
      await page.keyboard.press("]");
      await expect(page).toHaveURL(/from=2026-10-01&to=2026-10-31/);
      await page.keyboard.press("Escape");
      await expect(page.getByRole("dialog")).toHaveCount(0);

      // Focus inside search input blocks [ from stepping period and searches via transactions_search
      const searchCalls: string[] = [];
      page.on("request", (request) => {
        if (SEARCH_DOOR.test(request.url())) searchCalls.push(request.url());
      });
      const searchInput = page.getByRole("searchbox", {
        name: "Search transactions",
      });
      await searchInput.click();
      await page.keyboard.type("[");
      await expect(page).toHaveURL(/from=2026-10-01&to=2026-10-31/);

      // FTS match
      await searchInput.fill("GREENFIELD");
      await searchInput.press("Enter");
      await expect(page).toHaveURL(/q=GREENFIELD/);
      await expect(page.locator('[data-filter-chip="search"]')).toContainText("GREENFIELD");
      await expect(rowOf(page, "GREENFIELD GROCERS").first()).toBeVisible();
      expect(searchCalls.length).toBeGreaterThan(0);
      await page.reload();
      await expect(page.locator('[data-filter-chip="search"]')).toContainText("GREENFIELD");
      await expect(rowOf(page, "GREENFIELD GROCERS").first()).toBeVisible();

      // Trigram fallback match
      await searchInput.fill("BRIGHTWATE");
      await searchInput.press("Enter");
      await expect(page).toHaveURL(/q=BRIGHTWATE/);
      await expect(rowOf(page, "BRIGHTWATER ENERGY").first()).toBeVisible();
      await page.locator('[data-filter-chip="search"]').getByRole("button").click();
      await expect(page).not.toHaveURL(/q=/);
    });

    test("partial history banners show dated and no_match variants, updating keeps rows at full contrast, and captures S2 states", async ({
      page,
    }) => {
      // Seeded owner: dated partial banner over rows, and over no_match when wholly before 2025-11-01
      await signInWithLink(stack, page, OWNER);
      const banner = page.locator('[data-slot="partial-banner"]');
      await page.goto(`/transactions?${PARTIAL_URL}`);
      await expect(banner).toContainText("History before 1 Nov 2025 is incomplete");
      await expect(rowsOn(page).first()).toBeVisible();
      await captureNamed(page, "transactions--state-partial");

      await page.goto("/transactions?from=2025-09-01&to=2025-09-30");
      await expect(banner).toContainText("History before 1 Nov 2025 is incomplete");
      await expect(emptyOn(page, "no_match")).toBeVisible();
      await expect(emptyOn(page, "no_data")).toHaveCount(0);

      // Captures for base, chips, search, no_match and updating state
      await page.goto(`/transactions?${MONTH}`);
      await expect(rowsOn(page).first()).toBeVisible();
      await captureNamed(page, "transactions");

      await page.goto(`/transactions?${CHIPS_URL}`);
      await expect(page.locator('[data-slot="flow-type-chip"]')).toBeVisible();
      await expect(rowsOn(page).first()).toBeVisible();
      await captureNamed(page, "transactions--chips");

      await page.goto(`/transactions?${SEARCH_URL}`);
      await expect(page.locator('[data-filter-chip="search"]')).toContainText("GREENFIELD");
      await expect(rowsOn(page).first()).toBeVisible();
      await captureNamed(page, "transactions--search");

      await page.goto(`/transactions?${MONTH}&status=${LEFT_OUT}`);
      await expect(emptyOn(page, "no_match")).toBeVisible();
      await captureNamed(page, "transactions--state-no-match");

      // Updating state: hold next filter fetch after rows are loaded
      await page.goto(`/transactions?${MONTH}`);
      await expect(rowOf(page, "NORTHGATE STUDIO SALARY")).toBeVisible();
      const held = Promise.withResolvers<void>();
      await page.route(LIST_DOOR, async (route) => {
        if (route.request().method() === "OPTIONS") {
          await route.continue();
          return;
        }
        await held.promise;
        await route.continue();
      });
      await page.keyboard.press("[");
      await expect(page.locator('[data-slot="updating-indicator"]')).toContainText("Updating");
      await expect(rowOf(page, "NORTHGATE STUDIO SALARY")).toBeVisible();
      await captureState(page, "updating");
      held.resolve();
      await expect(page.locator('[data-slot="updating-indicator"]')).toHaveCount(0);
      await page.unroute(LIST_DOOR);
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
      rowOf(page, "RAW ADJUSTMENT").getByRole("img", {
        name: "Added by Sumdoor",
      }),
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
    await captureNamed(page, "transactions--as-other");
  });

  test("filter chips for account, currency and import batch narrow the list and survive reload and Back", async ({
    page,
    mintedUser,
  }) => {
    const { gbpAccountId, eurAccountId, importBatchId } = await openFilterList(page, mintedUser);
    await checkFilterChips(page, [
      {
        key: "account",
        url: new RegExp(`account=${gbpAccountId}`),
        rows: 2,
        apply: async () => {
          await page.locator('[data-filter-trigger="account"]').click();
          await page.getByRole("checkbox", { name: "Main GBP" }).click();
          await page.keyboard.press("Escape");
        },
        verify: async () => {
          await expect(page.locator('[data-filter-chip="account"]')).toContainText("Main GBP");
        },
      },
      {
        key: "currency",
        url: /currency=EUR/,
        rows: 1,
        apply: async () => {
          await page.locator('[data-filter-trigger="currency"]').click();
          await page.getByRole("checkbox", { name: "EUR" }).click();
          await page.keyboard.press("Escape");
        },
        verify: async () => {
          await expect(rowOf(page, "TAGGED REFUND")).toBeVisible();
        },
      },
      {
        key: "import_batch",
        url: new RegExp(`importBatch=${importBatchId}`),
        rows: 1,
        apply: async () => {
          await page.goto(`/transactions?importBatch=${importBatchId}`);
        },
        verify: async () => {
          await expect(page.locator('[data-filter-chip="import_batch"]')).toContainText(
            "From one import",
          );
          await expect(rowOf(page, "BATCHED GROCERY")).toBeVisible();
        },
      },
    ]);

    // Import batch chip combined with another filter carries importBatchId in transactions.list
    let listRequestUrl = "";
    page.on("request", (request) => {
      if (LIST_DOOR.test(request.url())) listRequestUrl = request.url();
    });
    await page.goto(`/transactions?importBatch=${importBatchId}&account=${eurAccountId}`);
    await expect(page.locator('[data-filter-chip="import_batch"]')).toContainText(
      "From one import",
    );
    await expect(emptyOn(page, "no_match")).toBeVisible();
    await page.locator('[data-filter-chip="account"]').getByRole("button").click();
    await expect(rowsOn(page)).toHaveCount(1);
    await expect(rowOf(page, "BATCHED GROCERY")).toBeVisible();
    expect(decodeURIComponent(listRequestUrl)).toContain(importBatchId);
    await page.locator('[data-filter-chip="import_batch"]').getByRole("button").click();
    await expect(page).toHaveURL(/\/transactions$/);
    await expect(rowsOn(page)).toHaveCount(3);
  });

  test("filter chips for kind, Flow type and Tag narrow the list and survive reload and Back", async ({
    page,
    mintedUser,
  }) => {
    const { tagId } = await openFilterList(page, mintedUser);
    await checkFilterChips(page, [
      {
        key: "kind",
        url: /kind=adjustment/,
        rows: 1,
        apply: async () => {
          await page.locator('[data-filter-trigger="kind"]').click();
          await page.getByRole("checkbox", { name: "Adjustment" }).click();
          await page.keyboard.press("Escape");
        },
        verify: async () => {
          await expect(rowOf(page, "SYNTHETIC FEE")).toBeVisible();
        },
      },
      {
        key: "flow_type",
        url: /flowType=refund/,
        rows: 1,
        apply: async () => {
          await page.locator('[data-filter-trigger="flow_type"]').click();
          await page.getByRole("checkbox", { name: "Refund" }).click();
          await page.keyboard.press("Escape");
        },
        verify: async () => {
          await expect(
            page.locator('[data-filter-chip="flow_type"] [data-slot="flow-type-chip"]'),
          ).toBeVisible();
        },
      },
      {
        key: "tag",
        url: new RegExp(`tag=${tagId}`),
        rows: 1,
        apply: async () => {
          await page.locator('[data-filter-trigger="tag"]').click();
          await page.getByRole("checkbox", { name: "Autumn trip" }).click();
          await page.keyboard.press("Escape");
        },
        verify: async () => {
          await expect(page.locator('[data-filter-chip="tag"]')).toContainText("Autumn trip");
        },
      },
    ]);
  });

  test("filter chips for status, synthetic and period narrow the list and survive reload and Back", async ({
    page,
    mintedUser,
  }) => {
    await openFilterList(page, mintedUser);
    await checkFilterChips(page, [
      {
        key: "status",
        url: /status=pending/,
        rows: 1,
        apply: async () => {
          await page.locator('[data-filter-trigger="status"]').click();
          await page.getByRole("checkbox", { name: "Pending" }).click();
          await page.keyboard.press("Escape");
        },
        verify: async () => {
          await expect(page.locator('[data-filter-chip="status"]')).toContainText("Pending");
        },
      },
      {
        key: "synthetic",
        url: /synthetic=true/,
        rows: 1,
        apply: async () => {
          await page.locator('[data-filter-trigger="synthetic"]').click();
          await page.getByRole("radio", { name: "Added by Sumdoor", exact: true }).click();
          await page.keyboard.press("Escape");
        },
        verify: async () => {
          await expect(page.locator('[data-filter-chip="synthetic"]')).toContainText(
            "Added by Sumdoor",
          );
          await expect(rowOf(page, "SYNTHETIC FEE")).toBeVisible();
        },
      },
      {
        key: "period",
        url: /from=2026-10-01&to=2026-10-31/,
        rows: 2,
        apply: async () => {
          await page.locator('[data-filter-trigger="period"]').click();
          await page.getByLabel("From date").fill("2026-10-01");
          await expect(page).toHaveURL(OCTOBER_START_ONLY);
          await page.getByLabel("To date").fill("2026-10-31");
          await page.keyboard.press("Escape");
        },
        verify: async () => {
          await expect(page.locator('[data-filter-chip="period"]')).toHaveText(
            "1 Oct 2026 to 31 Oct 2026",
          );
        },
      },
    ]);
  });

  test("an Account without history_complete_from shows the undated partial banner", async ({
    page,
    mintedUser,
  }) => {
    addRows(mintedUser.id, [{ raw: "UNDATED ROW", amount: -100 }], null);
    await signInWithLink(stack, page, mintedUser.email);
    await page.goto(`/transactions?${MONTH}`);
    await expect(page.locator('[data-slot="partial-banner"]')).toContainText(
      enGB.common.state.partial.historyUndated,
    );
    await expect(rowOf(page, "UNDATED ROW")).toBeVisible();
  });

  test("pressing Back clears the Period end date input so picking the same date again applies the filter", async ({
    page,
    mintedUser,
  }) => {
    addRows(mintedUser.id, [
      { raw: "AUGUST GROCER", amount: -1200, date: "2026-08-15" },
      { raw: "OCTOBER RENT", amount: -95000, date: "2026-10-05" },
    ]);
    await signInWithLink(stack, page, mintedUser.email);
    await page.goto("/transactions?from=2026-08-01");
    await expect(rowsOn(page)).toHaveCount(2);
    await expect(rowOf(page, "OCTOBER RENT")).toBeVisible();

    await page.locator('[data-filter-trigger="period"]').click();
    await page.getByLabel("To date").fill("2026-08-31");
    await expect(page).toHaveURL(/from=2026-08-01&to=2026-08-31/);
    await expect(rowsOn(page)).toHaveCount(1);
    await expect(rowOf(page, "AUGUST GROCER")).toBeVisible();
    await page.keyboard.press("Escape");

    await page.goBack();
    await expect(page).toHaveURL(/from=2026-08-01$/);
    await expect(rowsOn(page)).toHaveCount(2);
    await expect(rowOf(page, "OCTOBER RENT")).toBeVisible();

    await page.locator('[data-filter-trigger="period"]').click();
    await expect(page.getByLabel("From date")).toHaveValue("2026-08-01");
    await expect(page.getByLabel("To date")).toHaveValue("");

    await page.getByLabel("To date").fill("2026-08-31");
    await expect(page).toHaveURL(/from=2026-08-01&to=2026-08-31/);
    await expect(rowsOn(page)).toHaveCount(1);
    await expect(rowOf(page, "AUGUST GROCER")).toBeVisible();
  });

  test("editing a Period date past the opposite bound preserves the draft across blur until the other bound catches up or the menu closes", async ({
    page,
    mintedUser,
  }) => {
    addRows(mintedUser.id, [
      { raw: "SEPTEMBER GROCER", amount: -1400, date: "2026-09-10" },
      { raw: "OCTOBER RENT", amount: -95000, date: "2026-10-12" },
      { raw: "NOVEMBER RENT", amount: -96000, date: "2026-11-15" },
    ]);

    const consoleIssues: string[] = [];
    page.on("console", (message) => {
      if (message.type() === "error" || message.type() === "warning") {
        consoleIssues.push(`${message.type()}: ${message.text()}`);
      }
    });
    page.on("pageerror", (error) => {
      consoleIssues.push(`pageerror: ${error.message}`);
    });

    await signInWithLink(stack, page, mintedUser.email);
    await page.goto("/transactions?from=2026-10-01&to=2026-10-31");
    await expect(rowsOn(page)).toHaveCount(1);
    await expect(rowOf(page, "OCTOBER RENT")).toBeVisible();

    await page.evaluate(() => {
      const seen: string[] = [];
      const record = () => {
        seen.push(window.location.search);
        document.documentElement.dataset.seenPeriodSearches = JSON.stringify(seen);
      };
      const origPush = history.pushState.bind(history);
      const origReplace = history.replaceState.bind(history);
      history.pushState = (...args: Parameters<History["pushState"]>) => {
        origPush(...args);
        record();
      };
      history.replaceState = (...args: Parameters<History["replaceState"]>) => {
        origReplace(...args);
        record();
      };
    });

    await page.locator('[data-filter-trigger="period"]').click();
    const fromInput = page.getByLabel("From date");
    const toInput = page.getByLabel("To date");
    await expect(fromInput).toHaveValue("2026-10-01");
    await expect(toInput).toHaveValue("2026-10-31");

    await fromInput.fill("2026-11-01");
    await expect(fromInput).toHaveValue("2026-11-01");
    await expect(toInput).toHaveValue("2026-10-31");
    await expect(page).toHaveURL(/from=2026-10-01&to=2026-10-31/);
    await expect(page.locator('[data-filter-chip="period"]')).toBeVisible();
    await expect(rowsOn(page)).toHaveCount(1);
    await expect(rowOf(page, "OCTOBER RENT")).toBeVisible();

    await toInput.click();
    await expect(toInput).toBeFocused();
    await expect(fromInput).toHaveValue("2026-11-01");
    await expect(toInput).toHaveValue("2026-10-31");
    await expect(page).toHaveURL(/from=2026-10-01&to=2026-10-31/);

    await toInput.fill("2026-11-30");
    await expect(page).toHaveURL(/from=2026-11-01&to=2026-11-30/);
    await expect(fromInput).toHaveValue("2026-11-01");
    await expect(toInput).toHaveValue("2026-11-30");
    await expect(rowsOn(page)).toHaveCount(1);
    await expect(rowOf(page, "NOVEMBER RENT")).toBeVisible();

    await toInput.fill("2026-10-15");
    await fromInput.click();
    await expect(fromInput).toBeFocused();
    await expect(toInput).toHaveValue("2026-10-15");
    await expect(page).toHaveURL(/from=2026-11-01&to=2026-11-30/);
    await expect(rowOf(page, "NOVEMBER RENT")).toBeVisible();

    await fromInput.fill("2026-10-01");
    await expect(page).toHaveURL(/from=2026-10-01&to=2026-10-15/);
    await expect(fromInput).toHaveValue("2026-10-01");
    await expect(toInput).toHaveValue("2026-10-15");
    await expect(rowsOn(page)).toHaveCount(1);
    await expect(rowOf(page, "OCTOBER RENT")).toBeVisible();

    await fromInput.fill("2026-11-01");
    await expect(fromInput).toHaveValue("2026-11-01");
    await expect(page).toHaveURL(/from=2026-10-01&to=2026-10-15/);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page).toHaveURL(/from=2026-10-01&to=2026-10-15/);
    await expect(rowsOn(page)).toHaveCount(1);
    await expect(rowOf(page, "OCTOBER RENT")).toBeVisible();

    await page.locator('[data-filter-trigger="period"]').click();
    await expect(fromInput).toHaveValue("2026-10-01");
    await expect(toInput).toHaveValue("2026-10-15");

    const seenRaw = await page.evaluate(
      () => document.documentElement.dataset.seenPeriodSearches ?? "[]",
    );
    const seen = z.array(z.string()).parse(JSON.parse(seenRaw));
    expect(seen.length).toBeGreaterThan(0);
    for (const search of seen) {
      const urlParams = new URLSearchParams(search);
      expect(urlParams.get("from")).not.toBeNull();
      expect(urlParams.get("to")).not.toBeNull();
    }

    expect(consoleIssues).toEqual([]);
  });

  test("typing an impossible calendar date in Period From or To never clears the bound or commits an opposite draft", async ({
    page,
    mintedUser,
  }) => {
    addRows(mintedUser.id, [
      { raw: "FEBRUARY CAFE", amount: -850, date: "2026-02-14" },
      { raw: "OCTOBER RENT", amount: -95000, date: "2026-10-12" },
      { raw: "NOVEMBER RENT", amount: -96000, date: "2026-11-15" },
    ]);

    const consoleIssues: string[] = [];
    page.on("console", (message) => {
      if (message.type() === "error" || message.type() === "warning") {
        consoleIssues.push(`${message.type()}: ${message.text()}`);
      }
    });
    page.on("pageerror", (error) => {
      consoleIssues.push(`pageerror: ${error.message}`);
    });

    await signInWithLink(stack, page, mintedUser.email);
    await page.goto("/transactions?from=2026-10-01&to=2026-10-31");
    await expect(rowsOn(page)).toHaveCount(1);
    await expect(rowOf(page, "OCTOBER RENT")).toBeVisible();

    const { monthIndex, dayIndex } = await dateSegmentOrder(page);

    await page.locator('[data-filter-trigger="period"]').click();
    const fromInput = page.getByLabel("From date");
    const toInput = page.getByLabel("To date");
    await expect(fromInput).toHaveValue("2026-10-01");
    await expect(toInput).toHaveValue("2026-10-31");

    await fromInput.fill("2026-11-01");
    await expect(fromInput).toHaveValue("2026-11-01");
    await expect(page).toHaveURL(/from=2026-10-01&to=2026-10-31/);

    await typeDateSegment(page, toInput, monthIndex, "2");
    expect(await dateInputState(toInput)).toEqual({ value: "", badInput: true });
    await expect(page).toHaveURL(/from=2026-10-01&to=2026-10-31/);
    await expect(rowsOn(page)).toHaveCount(1);
    await expect(rowOf(page, "OCTOBER RENT")).toBeVisible();

    await page.getByRole("button", { name: enGB.ledger.transactions.filter.clearPeriod }).focus();
    expect(await dateInputState(toInput)).toEqual({ value: "2026-10-31", badInput: false });
    await expect(fromInput).toHaveValue("2026-11-01");
    await expect(page).toHaveURL(/from=2026-10-01&to=2026-10-31/);
    await expect(rowsOn(page)).toHaveCount(1);
    await expect(rowOf(page, "OCTOBER RENT")).toBeVisible();

    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page).toHaveURL(/from=2026-10-01&to=2026-10-31/);
    await page.locator('[data-filter-trigger="period"]').click();
    expect(await dateInputState(fromInput)).toEqual({ value: "2026-10-01", badInput: false });
    expect(await dateInputState(toInput)).toEqual({ value: "2026-10-31", badInput: false });

    await typeDateSegment(page, toInput, monthIndex, "2");
    expect(await dateInputState(toInput)).toEqual({ value: "", badInput: true });
    await expect(page).toHaveURL(/from=2026-10-01&to=2026-10-31/);
    await fromInput.click();
    expect(await dateInputState(toInput)).toEqual({ value: "2026-10-31", badInput: false });
    await expect(page).toHaveURL(/from=2026-10-01&to=2026-10-31/);
    await page.keyboard.press("Escape");

    await page.goto("/transactions?from=2026-10-31&to=2026-11-30");
    await expect(rowsOn(page)).toHaveCount(1);
    await expect(rowOf(page, "NOVEMBER RENT")).toBeVisible();

    await page.locator('[data-filter-trigger="period"]').click();
    await expect(fromInput).toHaveValue("2026-10-31");
    await expect(toInput).toHaveValue("2026-11-30");

    await toInput.fill("2026-10-15");
    await expect(toInput).toHaveValue("2026-10-15");
    await expect(page).toHaveURL(/from=2026-10-31&to=2026-11-30/);

    await typeDateSegment(page, fromInput, monthIndex, "2");
    expect(await dateInputState(fromInput)).toEqual({ value: "", badInput: true });
    await expect(page).toHaveURL(/from=2026-10-31&to=2026-11-30/);
    await expect(rowsOn(page)).toHaveCount(1);
    await expect(rowOf(page, "NOVEMBER RENT")).toBeVisible();

    await toInput.click();
    expect(await dateInputState(fromInput)).toEqual({ value: "2026-10-31", badInput: false });
    await expect(toInput).toHaveValue("2026-10-15");
    await expect(page).toHaveURL(/from=2026-10-31&to=2026-11-30/);

    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page).toHaveURL(/from=2026-10-31&to=2026-11-30/);
    await page.locator('[data-filter-trigger="period"]').click();
    expect(await dateInputState(fromInput)).toEqual({ value: "2026-10-31", badInput: false });
    expect(await dateInputState(toInput)).toEqual({ value: "2026-11-30", badInput: false });
    await page.keyboard.press("Escape");

    await page.goto("/transactions?from=2026-01-01&to=2026-10-31");
    await expect(rowsOn(page)).toHaveCount(2);
    await page.locator('[data-filter-trigger="period"]').click();
    await typeDateSegment(page, toInput, monthIndex, "2");
    expect(await dateInputState(toInput)).toEqual({ value: "", badInput: true });
    await expect(page).toHaveURL(/from=2026-01-01&to=2026-10-31/);

    await typeDateSegment(page, toInput, dayIndex, "28");
    expect(await dateInputState(toInput)).toEqual({ value: "2026-02-28", badInput: false });
    await expect(page).toHaveURL(/from=2026-01-01&to=2026-02-28/);
    await expect(rowsOn(page)).toHaveCount(1);
    await expect(rowOf(page, "FEBRUARY CAFE")).toBeVisible();
    await page.keyboard.press("Escape");

    await page.goto("/transactions?from=2026-10-01&to=2026-10-31");
    await expect(rowsOn(page)).toHaveCount(1);
    await expect(rowOf(page, "OCTOBER RENT")).toBeVisible();
    await page.locator('[data-filter-trigger="period"]').click();
    await fromInput.fill("2026-11-01");
    await expect(page).toHaveURL(/from=2026-10-01&to=2026-10-31/);
    await toInput.focus();
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("Backspace");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("Backspace");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("Backspace");
    await expect(page).toHaveURL(/from=2026-11-01$/);
    await expect(rowsOn(page)).toHaveCount(1);
    await expect(rowOf(page, "NOVEMBER RENT")).toBeVisible();

    expect(consoleIssues).toEqual([]);
  });

  test("clearing a Period date after badInput commits on blur before keyup and on fill empty while immediate badInput blur discards", async ({
    page,
    mintedUser,
  }) => {
    addRows(mintedUser.id, [
      { raw: "FEBRUARY CAFE", amount: -850, date: "2026-02-14" },
      { raw: "OCTOBER RENT", amount: -95000, date: "2026-10-12" },
      { raw: "NOVEMBER RENT", amount: -96000, date: "2026-11-15" },
    ]);

    const consoleIssues: string[] = [];
    page.on("console", (message) => {
      if (message.type() === "error" || message.type() === "warning") {
        consoleIssues.push(`${message.type()}: ${message.text()}`);
      }
    });
    page.on("pageerror", (error) => {
      consoleIssues.push(`pageerror: ${error.message}`);
    });

    await signInWithLink(stack, page, mintedUser.email);
    await page.goto("/transactions?from=2026-10-01&to=2026-10-31");
    await expect(rowsOn(page)).toHaveCount(1);
    await expect(rowOf(page, "OCTOBER RENT")).toBeVisible();

    const { monthIndex } = await dateSegmentOrder(page);
    const fromInput = page.getByLabel("From date");
    const toInput = page.getByLabel("To date");

    // 1. To with held opposite From draft: clear 2 segments, hold Shift+Backspace down on last segment and Tab before keyup
    await page.locator('[data-filter-trigger="period"]').click();
    await fromInput.fill("2026-11-01");
    await expect(page).toHaveURL(/from=2026-10-01&to=2026-10-31/);
    await toInput.focus();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("Backspace");
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("Backspace");
    expect(await dateInputState(toInput)).toEqual({ value: "", badInput: true });
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.down("Shift");
    await page.keyboard.down("Backspace");
    await page.keyboard.press("Tab");
    await page.keyboard.up("Backspace");
    await page.keyboard.up("Shift");
    await expect(fromInput).toBeFocused();
    await expect(page).toHaveURL(/from=2026-11-01$/);
    expect(await dateInputState(toInput)).toEqual({ value: "", badInput: false });
    await expect(rowsOn(page)).toHaveCount(1);
    await expect(rowOf(page, "NOVEMBER RENT")).toBeVisible();
    await page.keyboard.press("Escape");

    // 2. Single-field To clear without opposite draft: blur before keyup commits ?from=2026-10-01
    await page.goto("/transactions?from=2026-10-01&to=2026-10-31");
    await expect(rowsOn(page)).toHaveCount(1);
    await page.locator('[data-filter-trigger="period"]').click();
    await toInput.focus();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("Backspace");
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("Backspace");
    expect(await dateInputState(toInput)).toEqual({ value: "", badInput: true });
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.down("Shift");
    await page.keyboard.down("Backspace");
    await page.keyboard.press("Tab");
    await page.keyboard.up("Backspace");
    await page.keyboard.up("Shift");
    await expect(fromInput).toBeFocused();
    await expect(page).toHaveURL(/from=2026-10-01$/);
    expect(await dateInputState(toInput)).toEqual({ value: "", badInput: false });
    await expect(rowsOn(page)).toHaveCount(2);
    await expect(rowOf(page, "OCTOBER RENT")).toBeVisible();
    await expect(rowOf(page, "NOVEMBER RENT")).toBeVisible();
    await page.keyboard.press("Escape");

    // 3. Reversed fields: From with held opposite To draft clears on blur before keyup
    await page.goto("/transactions?from=2026-10-31&to=2026-11-30");
    await expect(rowsOn(page)).toHaveCount(1);
    await expect(rowOf(page, "NOVEMBER RENT")).toBeVisible();
    await page.locator('[data-filter-trigger="period"]').click();
    await toInput.fill("2026-10-15");
    await expect(page).toHaveURL(/from=2026-10-31&to=2026-11-30/);
    await fromInput.focus();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("Backspace");
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("Backspace");
    expect(await dateInputState(fromInput)).toEqual({ value: "", badInput: true });
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.down("Shift");
    await page.keyboard.down("Backspace");
    await page.keyboard.press("Tab");
    await page.keyboard.up("Backspace");
    await page.keyboard.up("Shift");
    await expect(fromInput).not.toBeFocused();
    await expect(page).toHaveURL(/to=2026-10-15$/);
    await expect(rowsOn(page)).toHaveCount(2);
    await expect(rowOf(page, "FEBRUARY CAFE")).toBeVisible();
    await expect(rowOf(page, "OCTOBER RENT")).toBeVisible();
    await page.keyboard.press("Escape");

    // 4. Reversed single-field From clear without opposite draft: blur before keyup commits ?to=2026-11-30
    await page.goto("/transactions?from=2026-10-31&to=2026-11-30");
    await expect(rowsOn(page)).toHaveCount(1);
    await page.locator('[data-filter-trigger="period"]').click();
    await fromInput.focus();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("Backspace");
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("Backspace");
    expect(await dateInputState(fromInput)).toEqual({ value: "", badInput: true });
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.down("Shift");
    await page.keyboard.down("Backspace");
    await page.keyboard.press("Tab");
    await page.keyboard.up("Backspace");
    await page.keyboard.up("Shift");
    await expect(fromInput).not.toBeFocused();
    await expect(page).toHaveURL(/to=2026-11-30$/);
    await expect(rowsOn(page)).toHaveCount(3);
    await page.keyboard.press("Escape");

    // 5. Feb 31 -> fill("") -> blur commits once with held opposite draft and without opposite draft
    await page.goto("/transactions?from=2026-10-01&to=2026-10-31");
    await expect(rowsOn(page)).toHaveCount(1);
    await page.evaluate(() => {
      const pushes: string[] = [];
      document.documentElement.dataset.periodPushes = JSON.stringify(pushes);
      const origPush = history.pushState.bind(history);
      history.pushState = (...args: Parameters<History["pushState"]>) => {
        origPush(...args);
        pushes.push(window.location.search);
        document.documentElement.dataset.periodPushes = JSON.stringify(pushes);
      };
    });
    await page.locator('[data-filter-trigger="period"]').click();
    await fromInput.fill("2026-11-01");
    await typeDateSegment(page, toInput, monthIndex, "2");
    expect(await dateInputState(toInput)).toEqual({ value: "", badInput: true });
    await expect(page).toHaveURL(/from=2026-10-01&to=2026-10-31/);
    await toInput.fill("");
    await expect(page).toHaveURL(/from=2026-11-01$/);
    await fromInput.click();
    await expect(page).toHaveURL(/from=2026-11-01$/);
    await expect(rowsOn(page)).toHaveCount(1);
    await expect(rowOf(page, "NOVEMBER RENT")).toBeVisible();
    const pushesWithDraft = z
      .array(z.string())
      .parse(
        JSON.parse(
          await page.evaluate(() => document.documentElement.dataset.periodPushes ?? "[]"),
        ),
      );
    expect(pushesWithDraft).toEqual(["?from=2026-11-01"]);
    await page.keyboard.press("Escape");

    await page.goto("/transactions?from=2026-10-01&to=2026-10-31");
    await expect(rowsOn(page)).toHaveCount(1);
    await page.evaluate(() => {
      const pushes: string[] = [];
      document.documentElement.dataset.periodPushes = JSON.stringify(pushes);
      const origPush = history.pushState.bind(history);
      history.pushState = (...args: Parameters<History["pushState"]>) => {
        origPush(...args);
        pushes.push(window.location.search);
        document.documentElement.dataset.periodPushes = JSON.stringify(pushes);
      };
    });
    await page.locator('[data-filter-trigger="period"]').click();
    await typeDateSegment(page, toInput, monthIndex, "2");
    expect(await dateInputState(toInput)).toEqual({ value: "", badInput: true });
    await toInput.fill("");
    await expect(page).toHaveURL(/from=2026-10-01$/);
    await fromInput.click();
    await expect(page).toHaveURL(/from=2026-10-01$/);
    await expect(rowsOn(page)).toHaveCount(2);
    const pushesSingle = z
      .array(z.string())
      .parse(
        JSON.parse(
          await page.evaluate(() => document.documentElement.dataset.periodPushes ?? "[]"),
        ),
      );
    expect(pushesSingle).toEqual(["?from=2026-10-01"]);
    await page.keyboard.press("Escape");

    // 6. Feb 31 + immediate blur (while badInput === true) still discards without committing
    await page.goto("/transactions?from=2026-10-01&to=2026-10-31");
    await expect(rowsOn(page)).toHaveCount(1);
    await page.locator('[data-filter-trigger="period"]').click();
    await fromInput.fill("2026-11-01");
    await typeDateSegment(page, toInput, monthIndex, "2");
    expect(await dateInputState(toInput)).toEqual({ value: "", badInput: true });
    await fromInput.click();
    expect(await dateInputState(toInput)).toEqual({ value: "2026-10-31", badInput: false });
    await expect(fromInput).toHaveValue("2026-11-01");
    await expect(page).toHaveURL(/from=2026-10-01&to=2026-10-31/);
    await expect(rowsOn(page)).toHaveCount(1);
    await expect(rowOf(page, "OCTOBER RENT")).toBeVisible();

    expect(consoleIssues).toEqual([]);
  });

  test("clicking empty-state Clear filters while typing a search draft clears filters without submitting the draft", async ({
    page,
    mintedUser,
  }) => {
    addRows(mintedUser.id, [{ raw: "RIVERSIDE LETTINGS RENT", amount: -145000 }]);
    await signInWithLink(stack, page, mintedUser.email);

    const searchRequests: string[] = [];
    page.on("request", (request) => {
      if (SEARCH_DOOR.test(request.url())) searchRequests.push(decodeURIComponent(request.url()));
    });

    await page.goto("/transactions?q=NOMATCHXYZ");
    await expect(emptyOn(page, "no_match")).toBeVisible();

    await page.evaluate(() => {
      const seen: string[] = [];
      const record = () => {
        seen.push(window.location.search);
        document.documentElement.dataset.seenSearches = JSON.stringify(seen);
      };
      const origPush = history.pushState.bind(history);
      const origReplace = history.replaceState.bind(history);
      history.pushState = (...args: Parameters<History["pushState"]>) => {
        origPush(...args);
        record();
      };
      history.replaceState = (...args: Parameters<History["replaceState"]>) => {
        origReplace(...args);
        record();
      };
    });

    const searchInput = page.getByRole("searchbox", { name: "Search transactions" });
    await searchInput.fill("RIVERSIDE");
    await emptyOn(page, "no_match").getByRole("button", { name: "Clear filters" }).click();

    await expect(page).toHaveURL(/\/transactions$/);
    await expect(rowOf(page, "RIVERSIDE LETTINGS RENT")).toBeVisible();

    await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 350)));
    expect(new URL(page.url()).searchParams.has("q")).toBe(false);
    expect(searchRequests.some((url) => url.includes("RIVERSIDE"))).toBe(false);
    const seenRaw = await page.evaluate(
      () => document.documentElement.dataset.seenSearches ?? "[]",
    );
    const seen = z.array(z.string()).parse(JSON.parse(seenRaw));
    expect(seen.some((search) => search.includes("RIVERSIDE"))).toBe(false);

    // Also verify empty-state Clear filters cancels pending search debounce when URL had no q parameter
    await page.goto("/transactions?from=2026-11-01&status=pending");
    await expect(emptyOn(page, "no_match")).toBeVisible();
    await searchInput.fill("RIVERSIDE");
    await emptyOn(page, "no_match").getByRole("button", { name: "Clear filters" }).click();

    await expect(page).toHaveURL(/\/transactions$/);
    await expect(rowOf(page, "RIVERSIDE LETTINGS RENT")).toBeVisible();
    await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 350)));
    expect(new URL(page.url()).searchParams.has("q")).toBe(false);
    expect(searchRequests.some((url) => url.includes("RIVERSIDE"))).toBe(false);
  });

  test("tabbing past Clear search within 200 ms commits the typed search, and activating Clear search with keyboard cancels it", async ({
    page,
    mintedUser,
  }) => {
    addRows(mintedUser.id, [
      { raw: "GREENFIELD GROCERS", amount: -4200 },
      { raw: "RIVERSIDE LETTINGS RENT", amount: -145000 },
    ]);
    await signInWithLink(stack, page, mintedUser.email);

    // R4.1: typing RIVERSIDE over GREENFIELD and pressing Tab twice within 200 ms still commits RIVERSIDE
    await page.goto("/transactions?q=GREENFIELD");
    await expect(rowOf(page, "GREENFIELD GROCERS")).toBeVisible();
    await expect(rowOf(page, "RIVERSIDE LETTINGS RENT")).toHaveCount(0);

    const searchInput = page.getByRole("searchbox", { name: "Search transactions" });
    await searchInput.focus();
    await searchInput.fill("RIVERSIDE");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    await expect(page.locator('[data-filter-trigger="period"]')).toBeFocused();

    await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 800)));
    await expect(page).toHaveURL(/q=RIVERSIDE/, { timeout: 2000 });
    await expect(searchInput).toHaveValue("RIVERSIDE");
    await expect(page.locator('[data-filter-chip="search"]')).toContainText("RIVERSIDE");
    await expect(rowOf(page, "RIVERSIDE LETTINGS RENT")).toBeVisible();
    await expect(rowOf(page, "GREENFIELD GROCERS")).toHaveCount(0);

    // Keyboard Tab onto Clear search followed by Enter or Space within 200 ms cancels pending debounce and clears search
    const searchRequests: string[] = [];
    page.on("request", (request) => {
      if (SEARCH_DOOR.test(request.url())) searchRequests.push(decodeURIComponent(request.url()));
    });

    for (const key of ["Enter", "Space"] as const) {
      await page.goto("/transactions?q=GREENFIELD");
      await expect(rowOf(page, "GREENFIELD GROCERS")).toBeVisible();
      await searchInput.focus();
      await searchInput.fill("RIVERSIDE");
      await page.keyboard.press("Tab");
      await page.keyboard.press(key);

      await expect(page).toHaveURL(/\/transactions$/);
      await expect(searchInput).toHaveValue("");
      await expect(rowOf(page, "GREENFIELD GROCERS")).toBeVisible();
      await expect(rowOf(page, "RIVERSIDE LETTINGS RENT")).toBeVisible();
      await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 350)));
      expect(new URL(page.url()).searchParams.has("q")).toBe(false);
      expect(searchRequests.some((url) => url.includes("RIVERSIDE"))).toBe(false);
    }
  });

  test("search preserves a trailing space across debounce from empty or existing query and restores URL on Back", async ({
    page,
    mintedUser,
  }) => {
    addRows(mintedUser.id, [
      { raw: "GREENFIELD GROCERS", amount: -4200 },
      { raw: "GREENFIELD BAKERY", amount: -1800 },
      { raw: "RIVERSIDE LETTINGS RENT", amount: -145000 },
    ]);

    const consoleIssues: string[] = [];
    page.on("console", (message) => {
      if (message.type() === "error" || message.type() === "warning") {
        consoleIssues.push(`${message.type()}: ${message.text()}`);
      }
    });
    page.on("pageerror", (error) => {
      consoleIssues.push(`pageerror: ${error.message}`);
    });

    await signInWithLink(stack, page, mintedUser.email);
    const searchInput = page.getByRole("searchbox", { name: "Search transactions" });

    // Starting from an empty query: trailing space survives the 450 ms debounce pause
    await page.goto("/transactions");
    await expect(rowsOn(page)).toHaveCount(3);
    await searchInput.click();
    await page.keyboard.type("GREENFIELD ");
    await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 450)));
    await expect(page).toHaveURL(/q=GREENFIELD$/);
    await expect(searchInput).toHaveValue("GREENFIELD ");
    await expect(rowOf(page, "GREENFIELD GROCERS")).toBeVisible();
    await expect(rowOf(page, "GREENFIELD BAKERY")).toBeVisible();

    await page.keyboard.type("GROCERS");
    await expect(searchInput).toHaveValue("GREENFIELD GROCERS");
    await expect(page).toHaveURL(/q=GREENFIELD(?:\+|%20)GROCERS/);
    await expect(rowOf(page, "GREENFIELD GROCERS")).toBeVisible();
    await expect(rowOf(page, "GREENFIELD BAKERY")).toHaveCount(0);

    // Starting from q=RIVERSIDE: trailing space survives the 450 ms debounce pause
    await page.goto("/transactions?q=RIVERSIDE");
    await expect(rowOf(page, "RIVERSIDE LETTINGS RENT")).toBeVisible();
    await expect(rowOf(page, "GREENFIELD GROCERS")).toHaveCount(0);
    await searchInput.click();
    await searchInput.selectText();
    await page.keyboard.type("GREENFIELD ");
    await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 450)));
    await expect(page).toHaveURL(/q=GREENFIELD$/);
    await expect(searchInput).toHaveValue("GREENFIELD ");

    await page.keyboard.type("GROCERS");
    await expect(searchInput).toHaveValue("GREENFIELD GROCERS");
    await expect(page).toHaveURL(/q=GREENFIELD(?:\+|%20)GROCERS/);
    await expect(rowOf(page, "GREENFIELD GROCERS")).toBeVisible();
    await expect(rowOf(page, "GREENFIELD BAKERY")).toHaveCount(0);

    // Back after debounced trailing-space commit restores empty query instead of stale draft
    await page.clock.install();
    await page.goto("/transactions");
    await expect(rowsOn(page)).toHaveCount(3);
    await page.clock.pauseAt(Date.now() + 1_000);
    await searchInput.fill("RIVERSIDE");
    await searchInput.press("Enter");
    await page.clock.resume();
    await expect(page).toHaveURL(/q=RIVERSIDE$/);
    await searchInput.selectText();
    await page.keyboard.type("GREENFIELD ");
    await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 450)));
    await expect(page).toHaveURL(/q=GREENFIELD$/);
    await expect(searchInput).toHaveValue("GREENFIELD ");

    await page.goBack();
    await expect(page).toHaveURL(/\/transactions$/);
    await expect(searchInput).toHaveValue("");
    await expect(rowsOn(page)).toHaveCount(3);

    // Back after debounced trailing-space commit restores q=RIVERSIDE even when RIVERSIDE was the prior base
    await page.goto("/transactions?q=RIVERSIDE");
    await expect(rowOf(page, "RIVERSIDE LETTINGS RENT")).toBeVisible();
    await page.locator('[data-filter-trigger="status"]').click();
    await page.getByRole("checkbox", { name: "Posted" }).click();
    await page.keyboard.press("Escape");
    await expect(page).toHaveURL(/(?:q=RIVERSIDE&status=posted|status=posted&q=RIVERSIDE)/);

    await searchInput.click();
    await searchInput.selectText();
    await page.keyboard.type("GREENFIELD ");
    await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 450)));
    await expect(page).toHaveURL(/q=GREENFIELD/);
    await expect(searchInput).toHaveValue("GREENFIELD ");

    await page.goBack();
    await expect(page).toHaveURL(/q=RIVERSIDE$/);
    await expect(searchInput).toHaveValue("RIVERSIDE");
    await expect(rowOf(page, "RIVERSIDE LETTINGS RENT")).toBeVisible();
    await expect(rowOf(page, "GREENFIELD GROCERS")).toHaveCount(0);

    expect(consoleIssues).toEqual([]);
  });

  for (const theme of ["light", "dark"] as const) {
    test(`axe finds nothing in the rows, the cards, chips, search, partial and empty states in ${theme}`, async ({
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
        [
          1440,
          `/transactions?${MONTH}&currency=GBP&flowType=uncategorised`,
          '[data-slot="flow-type-chip"]',
        ],
        [1440, `/transactions?${MONTH}&q=SHOP`, '[data-filter-chip="search"]'],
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
