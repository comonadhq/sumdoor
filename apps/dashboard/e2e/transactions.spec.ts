import { mkdirSync } from "node:fs";
import { join } from "node:path";

import AxeBuilder from "@axe-core/playwright";
import { type APIResponse, expect, type Locator, type Page, type Route } from "@playwright/test";
import { enGB, TRANSACTION_STATUSES } from "@sumdoor/i18n";
import { z } from "zod";

import { receiptPdf } from "../../api/src/services/ledger/__tests__/pdf-fixture";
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
  readonly manual?: boolean;
  readonly date?: string;
};

function addRows(
  userId: string,
  rows: readonly Row[],
  historyFrom: string | null = "2026-01-01",
): void {
  const owner = z.uuid().parse(userId);
  const values = rows.map(
    ({
      raw,
      display,
      amount,
      status = "posted",
      synthetic = false,
      manual = false,
      date = "2026-10-05",
    }) =>
      `('${raw}', ${display === undefined ? "null" : `'${display}'`}, ${amount ?? "null"}::bigint, '${status}', ${synthetic}, ${manual}, date '${date}')`,
  );
  const historyExpr = historyFrom === null ? "null" : `date '${historyFrom}'`;
  runPsql(
    stack.dbUrl,
    `WITH account AS (
       INSERT INTO public.accounts (space_id, name, kind, classification, currency, manual, history_complete_from)
       SELECT id, 'Everyday', 'checking', 'asset', 'GBP', true, ${historyExpr}
       FROM public.spaces WHERE owner_id = '${owner}'::uuid RETURNING id, space_id
     )
     INSERT INTO public.transactions (space_id, account_id, currency, raw_description, display_name, amount_minor, status, synthetic, manual, booked_date, category_id)
     SELECT a.space_id, a.id, 'GBP', r.*, (SELECT id FROM public.categories WHERE space_id IS NULL AND slug = 'groceries')
     FROM account a, (VALUES ${values.join(", ")}) r (raw, display, amount, status, synthetic, manual, day);`,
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

function addBulkFixtures(userId: string): void {
  const owner = z.uuid().parse(userId);
  const accountId = crypto.randomUUID();
  const batchId = crypto.randomUUID();
  runPsql(
    stack.dbUrl,
    `WITH sp AS (SELECT id FROM public.spaces WHERE owner_id = '${owner}'::uuid),
     acc AS (
       INSERT INTO public.accounts (id, space_id, name, kind, classification, currency, manual, history_complete_from)
       SELECT '${accountId}'::uuid, sp.id, 'Everyday', 'checking', 'asset', 'GBP', true, date '2026-01-01' FROM sp
       RETURNING id
     ),
     tg AS (
       INSERT INTO public.tags (space_id, name)
       SELECT sp.id, 'Existing e2e tag' FROM sp
       RETURNING id
     ),
     batch AS (
       INSERT INTO public.import_batches (id, space_id, account_id, source, file_sha256, mapping, signage, row_count, status)
       SELECT '${batchId}'::uuid, sp.id, '${accountId}'::uuid, 'csv', repeat('c', 64), '{}'::jsonb, 'outflow_negative', 1, 'completed'
       FROM sp, acc
       RETURNING id
     )
     INSERT INTO public.transactions (
       space_id, account_id, currency, raw_description, amount_minor, status, manual, import_batch_id, provider_txn_id, booked_date, category_id
     )
     SELECT sp.id, '${accountId}'::uuid, 'GBP', v.raw_desc, v.amount::bigint, v.status, v.manual, v.batch_id::uuid, v.provider_id, v.day::date,
            (SELECT id FROM public.categories WHERE space_id IS NULL AND slug = 'groceries')
     FROM sp, batch, tg, (VALUES
       ('MANUAL GROCERY', -1500, 'posted', true, null, null, '2026-10-15'),
       ('IMPORTED COFFEE', -450, 'posted', false, '${batchId}', null, '2026-10-14'),
       ('PROVIDER BILL', -2200, 'posted', false, null, 'prov-e2e-1', '2026-10-13'),
       ('PENDING TAXI', -900, 'pending', true, null, null, '2026-10-12')
     ) v (raw_desc, amount, status, manual, batch_id, provider_id, day);`,
  );
}

function addBulkCeilingRows(userId: string): void {
  const owner = z.uuid().parse(userId);
  runPsql(
    stack.dbUrl,
    `WITH acc AS (
       INSERT INTO public.accounts (space_id, name, kind, classification, currency, manual, history_complete_from)
       SELECT id, 'Ceiling Acc', 'checking', 'asset', 'GBP', true, date '2026-01-01'
       FROM public.spaces WHERE owner_id = '${owner}'::uuid
       RETURNING id, space_id
     )
     INSERT INTO public.transactions (space_id, account_id, currency, raw_description, amount_minor, status, manual, booked_date)
     SELECT acc.space_id, acc.id, 'GBP', 'CEILING ROW ' || lpad(n::text, 3, '0'), -100, 'posted', true, date '2026-10-01' + ((n % 28))
     FROM acc, generate_series(1, 201) AS n;`,
  );
}

function addTaggedRows(userId: string): {
  readonly url: string;
  readonly tagAUrl: string;
  readonly attachTagA: () => void;
} {
  const owner = z.uuid().parse(userId);
  const [accountId, tagA, tagB, onlyA, both, onlyB] = Array.from({ length: 6 }, () =>
    crypto.randomUUID(),
  );
  runPsql(
    stack.dbUrl,
    `WITH sp AS (SELECT id FROM public.spaces WHERE owner_id = '${owner}'::uuid),
     acc AS (
       INSERT INTO public.accounts (id, space_id, name, kind, classification, currency, manual, history_complete_from)
       SELECT '${accountId}'::uuid, sp.id, 'Everyday', 'checking', 'asset', 'GBP', true, date '2026-01-01' FROM sp
     ),
     tg AS (
       INSERT INTO public.tags (id, space_id, name)
       SELECT v.id::uuid, sp.id, v.name FROM sp, (VALUES ('${tagA}', 'Tag A'), ('${tagB}', 'Tag B')) v (id, name)
     )
     INSERT INTO public.transactions (id, space_id, account_id, currency, raw_description, amount_minor, status, manual, booked_date)
     SELECT v.id::uuid, sp.id, '${accountId}'::uuid, 'GBP', v.raw_desc, -1500, 'posted', true, v.day::date
     FROM sp, (VALUES
       ('${onlyA}', 'ONLY TAG A', '2026-10-15'),
       ('${both}', 'BOTH TAGS', '2026-10-14'),
       ('${onlyB}', 'ONLY TAG B', '2026-10-13')
     ) v (id, raw_desc, day);`,
  );
  const attach = (pairs: readonly (readonly [string | undefined, string | undefined])[]) =>
    runPsql(
      stack.dbUrl,
      `INSERT INTO public.transaction_tags (space_id, transaction_id, tag_id)
       SELECT s.id, v.transaction_id::uuid, v.tag_id::uuid
       FROM public.spaces s, (VALUES ${pairs.map(([row, tag]) => `('${row}', '${tag}')`).join(", ")}) v (transaction_id, tag_id)
       WHERE s.owner_id = '${owner}'::uuid
       ON CONFLICT DO NOTHING;`,
    );
  attach([
    [both, tagB],
    [onlyB, tagB],
  ]);
  return {
    url: `/transactions?tag=${tagA},${tagB}`,
    tagAUrl: `/transactions?tag=${tagA}`,
    attachTagA: () =>
      void attach([
        [onlyA, tagA],
        [both, tagA],
      ]),
  };
}

const doorError = (status: number, code: string, reason?: string) => ({
  status,
  contentType: "application/json",
  body: JSON.stringify({
    error: { json: { message: code, code: -32603, data: { code, reason, httpStatus: status } } },
  }),
});

const NO_RESULT = "The server did not report the bulk change result.";
const LOST_ANSWERS: readonly {
  readonly name: string;
  readonly copy: string;
  readonly answer: (route: Route) => Promise<void>;
}[] = [
  {
    name: "a post-commit HTTP 500",
    copy: NO_RESULT,
    answer: (route) => route.fulfill(doorError(500, "INTERNAL_SERVER_ERROR")),
  },
  { name: "a dropped response", copy: NO_RESULT, answer: (route) => route.abort("failed") },
  {
    name: "a 503 jobs_unavailable",
    copy: "balance refresh is delayed",
    answer: (route) => route.fulfill(doorError(503, "SERVICE_UNAVAILABLE", "jobs_unavailable")),
  },
];

type AnswerAfterCommit = (route: Route, upstream: APIResponse) => Promise<void>;

async function loseAnswerAfterCommit(
  page: Page,
  door: RegExp,
  answer: AnswerAfterCommit,
): Promise<void> {
  await page.route(door, async (route) => {
    if (route.request().method() === "OPTIONS") {
      await route.continue();
      return;
    }
    const upstream = await route.fetch();
    expect(upstream.status()).toBe(200);
    await answer(route, upstream);
  });
}

async function holdAnswerAfterCommit(
  page: Page,
  door: RegExp,
  answer: AnswerAfterCommit = (route) => route.abort("failed"),
): Promise<{ readonly committed: Promise<void>; readonly release: () => void }> {
  const committed = Promise.withResolvers<void>();
  const released = Promise.withResolvers<void>();
  await loseAnswerAfterCommit(page, door, async (route, upstream) => {
    committed.resolve();
    await released.promise;
    await answer(route, upstream);
  });
  return { committed: committed.promise, release: () => released.resolve() };
}

async function returnToTheTab(page: Page): Promise<void> {
  await page.clock.fastForward(31_000);
  await page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
}

async function releaseAndRefresh(page: Page, release: () => void): Promise<void> {
  const refreshed = page.waitForResponse(
    (response) => LIST_DOOR.test(response.url()) && response.request().method() !== "OPTIONS",
  );
  release();
  await refreshed;
}

async function releaseSuccess(page: Page, release: () => void): Promise<void> {
  const routerRefreshed = page.waitForResponse((response) => {
    const { pathname, searchParams } = new URL(response.url());
    return pathname === "/transactions" && searchParams.has("_rsc");
  });
  release();
  await routerRefreshed;
}

const UPDATE_BULK_DOOR = /\/trpc\/transactions\.updateBulk/;
const EXCLUDE_DOOR = /\/trpc\/transactions\.exclude/;
const DELETE_DOOR = /\/trpc\/transactions\.delete/;

async function removeTagA(page: Page, bar: string): Promise<void> {
  await page.locator(bar).getByTestId("bulk-tags-trigger").click();
  await page.getByTestId("bulk-tags-tab-remove").click();
  await page.getByRole("checkbox", { name: "Tag A" }).click();
  await page.getByTestId("bulk-tags-apply").click();
}

const tableOn = (page: Page) => page.locator('[data-table-id="transactions"]');
const rowsOn = (page: Page) => tableOn(page).locator('[data-slot="data-table-row"]');
const rowOf = (page: Page, text: string) => rowsOn(page).filter({ hasText: text });
const cellOf = (page: Page, text: string, column: string) =>
  rowOf(page, text).locator(`[data-column-id="${column}"]`);
const emptyOn = (page: Page, variant: string) =>
  page.locator(`[data-slot="empty-state"][data-variant="${variant}"]`);

async function selectRows(
  page: Page,
  checkboxes: readonly Locator[],
  expectedCount = checkboxes.length,
): Promise<void> {
  const count = page.locator(
    '[data-slot="table-bulk-count"]:visible, [data-slot="mobile-table-bulk-count"]:visible',
  );
  const text = expectedCount === 1 ? "1 row selected" : `${expectedCount} rows selected`;
  await expect(async () => {
    for (const checkbox of checkboxes) {
      if (!(await checkbox.isChecked())) await checkbox.click();
      await expect(checkbox).toBeChecked({ timeout: 500 });
    }
    await expect(count).toHaveText(text, { timeout: 500 });
  }).toPass({ timeout: 10_000 });
}

function selectNamedRows(page: Page, ...names: string[]): Promise<void> {
  return selectRows(
    page,
    names.map((name) => rowOf(page, name).getByRole("checkbox")),
  );
}

function selectAllRows(page: Page, expectedCount: number): Promise<void> {
  const checkbox = tableOn(page).getByRole("checkbox", { name: "Select all visible rows" });
  return selectRows(page, [checkbox], expectedCount);
}

async function openPopover(trigger: Locator) {
  await expect(async () => {
    if ((await trigger.getAttribute("aria-expanded")) !== "true") {
      await trigger.click({ timeout: 1000 });
    }
    await expect(trigger).toHaveAttribute("aria-expanded", "true", { timeout: 500 });
  }).toPass({ timeout: 10_000 });
}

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

    await expect(async () => {
      if (await chip.isVisible()) await chip.getByRole("button").click({ timeout: 1000 });
      await expect(chip).toHaveCount(0, { timeout: 500 });
    }).toPass({ timeout: 10_000 });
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
      if (prefix.startsWith("transactions--sheet")) {
        const drawer = page.locator('[data-slot="drawer-content"]');
        await expect
          .poll(() => drawer.evaluate((node) => node.getBoundingClientRect().right))
          .toBe(width);
      }
      await page.screenshot({
        ...(process.env.SUMDOOR_CAPTURE_SCREENS === "0"
          ? {}
          : { path: join(SCREENS, `${prefix}__${theme}__${width}.png`) }),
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

    test("the dated history banner appears above both rows and an empty result", async ({
      page,
    }) => {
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

      await page.goto(`/transactions?${MONTH}&status=${LEFT_OUT}`);
      await expect(emptyOn(page, "no_match")).toBeVisible();
      await captureNamed(page, "transactions--state-no-match");
    });

    test("filter chips and search results show the active filters above the rows", async ({
      page,
    }) => {
      await signInWithLink(stack, page, OWNER);
      await page.goto(`/transactions?${CHIPS_URL}`);
      await expect(page.locator('[data-slot="flow-type-chip"]')).toBeVisible();
      await expect(rowsOn(page).first()).toBeVisible();
      await captureNamed(page, "transactions--chips");

      await page.goto(`/transactions?${SEARCH_URL}`);
      await expect(page.locator('[data-filter-chip="search"]')).toContainText("GREENFIELD");
      await expect(rowsOn(page).first()).toBeVisible();
      await captureNamed(page, "transactions--search");
    });

    test("the current rows stay visible while the previous month loads", async ({ page }) => {
      await signInWithLink(stack, page, OWNER);
      await page.goto(`/transactions?${MONTH}`);
      await expect(rowsOn(page).first()).toBeVisible();
      await captureNamed(page, "transactions");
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
      await expect(page).toHaveURL(/from=2026-09-01&to=2026-09-30/);
      await expect(page.locator('[data-slot="updating-indicator"]')).toContainText("Updating");
      await expect(rowOf(page, "NORTHGATE STUDIO SALARY")).toBeVisible();
      await captureState(page, "updating");
      held.resolve();
      await expect(page.locator('[data-slot="updating-indicator"]')).toHaveCount(0);
      await page.unroute(LIST_DOOR);
    });

    test("bulk bar on seeded owner shows on selection, hides on clear, and captures bulk bar and delete confirm dialog", async ({
      page,
    }) => {
      const pageErrors: string[] = [];
      const consoleErrors: string[] = [];
      page.on("pageerror", (error) => pageErrors.push(error.message));
      page.on("console", (msg) => {
        if (msg.type() === "error" && !msg.text().includes("412 (Precondition Failed)")) {
          consoleErrors.push(msg.text());
        }
      });
      await signInWithLink(stack, page, OWNER);
      await page.goto(`/transactions?${MONTH}`);
      await expect(rowsOn(page).first()).toBeVisible();
      const bulkBar = page.locator('[data-slot="table-bulk-bar"]');
      await expect(bulkBar).toHaveCount(0);

      await selectRows(page, [
        rowsOn(page).nth(0).getByRole("checkbox"),
        rowsOn(page).nth(1).getByRole("checkbox"),
      ]);
      await expect(bulkBar).toBeVisible();
      await expect(bulkBar.locator('[data-slot="table-bulk-count"]')).toHaveText("2 rows selected");
      await expect(bulkBar.locator('[data-placement="bulk"]')).toBeVisible();
      await expect(bulkBar.getByTestId("bulk-tags-trigger")).toBeVisible();
      await expect(bulkBar.getByTestId("bulk-action-exclude")).toHaveText("Exclude");
      await expect(bulkBar.getByTestId("bulk-action-delete")).toBeVisible();

      await captureNamed(page, "transactions--bulk");

      await bulkBar.getByTestId("bulk-action-delete").click();
      const confirmDialog = page.getByTestId("bulk-delete-confirm-dialog");
      await expect(confirmDialog).toBeVisible();
      await expect(confirmDialog).toHaveCSS("opacity", "1");
      await expect(page.getByTestId("bulk-delete-effect")).toContainText("Removes 2 transactions");
      await expect(page.getByTestId("bulk-delete-effect")).toContainText(
        "they leave every list, search and report.",
      );

      await captureNamed(page, "transactions--state-confirm");

      await page.getByTestId("bulk-delete-cancel").click();
      await expect(confirmDialog).toHaveCount(0);
      await bulkBar.getByTestId("table-bulk-clear").click();
      await expect(bulkBar).toHaveCount(0);
      expect(pageErrors).toEqual([]);
      expect(consoleErrors).toEqual([]);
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
    await openPopover(table.getByTestId("table-columns-trigger"));
    await page.getByRole("checkbox", { name: "In Base currency" }).click();
    await page.keyboard.press("Escape");
    const account = table.locator('th[data-column-id="account"]');
    const width = async () => Math.round((await account.boundingBox())?.width ?? 0);
    const before = await width();
    await account.getByTestId("column-resize-handle").press("ArrowRight");
    await expect.poll(width).toBe(before + 16);
    await account.getByTestId("column-drag-handle").press("Alt+ArrowRight");
    const changed = ["select", "date", "name", "amount", "category", "account", "status"];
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

  test.describe("B09/S4 detail", () => {
    test.describe.configure({ timeout: 90_000 });
    const sheet = (page: Page) => page.locator('[data-slot="transaction-sheet"]');
    const focusedDrawer = (page: Page) => page.locator('[data-slot="drawer-content"]:focus-within');
    const openDetail = async (page: Page, cell: Locator) => {
      await page.waitForLoadState("networkidle");
      await expect(async () => {
        if (!new URL(page.url()).searchParams.has("sheet")) await cell.click({ timeout: 1000 });
        await expect(page).toHaveURL(/sheet=transaction/, { timeout: 700 });
      }).toPass({ timeout: 10000 });
      await expect(sheet(page)).toBeVisible();
    };
    const errors = new WeakMap<Page, string[]>();
    test.beforeEach(({ page }) => {
      const failures: string[] = [];
      errors.set(page, failures);
      page.on("pageerror", (error) => failures.push(error.message));
      page.on("console", (message) => {
        if (message.type() === "error") failures.push(message.text());
      });
    });
    test.afterEach(({ page }) => {
      expect(errors.get(page)).toEqual([]);
    });

    test("Category cell writes without opening a sheet, detail loads on an amount click and edits fields", async ({
      page,
      mintedUser,
    }) => {
      addRows(mintedUser.id, [
        { raw: "ONLY ROW", amount: -100 },
        { raw: "NEXT ROW", amount: -420 },
      ]);
      await signInWithLink(stack, page, mintedUser.email);
      const called = doorsCalled(page);
      const scripts: Promise<string>[] = [];
      page.on("response", (response) => {
        if (response.request().resourceType() === "script") scripts.push(response.text());
      });
      const loaded = async () =>
        (await Promise.all(scripts)).some((source) =>
          source.includes('"data-slot":"transaction-sheet"'),
        );
      await page.goto(`/transactions?${MONTH}`);
      const cell = cellOf(page, "ONLY ROW", "category");
      await expect(cell).toContainText("Groceries");
      await page.waitForLoadState("networkidle");
      expect(await loaded()).toBe(false);
      expect(called).toEqual([]);
      await openPopover(cell.locator('[data-placement="cell"]'));
      const rent = page.getByRole("option", { name: /^Rent\b/ }).first();
      await expect(rent).toBeVisible();
      await page.keyboard.press("ArrowDown");
      await expect(page).not.toHaveURL(/sheet=/);
      await expect(rowsOn(page).first().getByTestId("table-row-open")).not.toBeFocused();
      await rent.click();
      await expect(cell).toContainText("Rent");
      await expect(page).not.toHaveURL(/sheet=/);
      await expect(rowOf(page, "ONLY ROW").locator('[data-slot="transaction-lock"]')).toHaveText(
        "Locked: Category",
      );
      await openDetail(page, cellOf(page, "ONLY ROW", "amount"));
      const detail = sheet(page);
      expect(await loaded()).toBe(true);
      await expect(detail).toContainText("ONLY ROW");
      const picker = detail.locator('[data-placement="sheet"]');
      await expect(picker).toContainText("Rent");
      await picker.click();
      await page.keyboard.press("ArrowDown");
      await expect(detail).toContainText("ONLY ROW");
      await page.getByRole("option", { name: "Groceries" }).first().click();
      await expect(picker).toContainText("Groceries");
      const override = detail.getByRole("combobox", { name: "Flow type override" });
      await override.click();
      await expect(page.getByRole("option")).toHaveCount(10);
      await page.getByRole("option", { name: "Refund", exact: true }).click();
      await expect(override).toContainText("Refund");
      await override.click();
      await page.getByRole("option", { name: "Automatic" }).click();
      await expect(override).toContainText("Automatic");
      await detail.getByLabel("Tags", { exact: true }).fill("Work");
      await detail.getByRole("button", { name: "Add", exact: true }).click();
      await expect(detail.getByRole("button", { name: "Remove Work" })).toBeVisible();
      const notes = detail.getByLabel("Notes", { exact: true });
      await notes.fill("Save the receipt");
      await notes.press("ArrowUp");
      await expect(detail).toContainText("ONLY ROW");
      await detail.getByRole("button", { name: "Save notes" }).click();
      await expect(detail.locator('[data-slot="transaction-lock"]')).toHaveText(
        "Locked: Category, Flow type override, Notes",
      );
      await expect(focusedDrawer(page)).toBeVisible();
      expect(called.filter((door) => door.includes("categories.list"))).toEqual([]);
      await page.reload();
      await expect(notes).toHaveValue("Save the receipt");
      await expect(detail.getByRole("button", { name: "Remove Work" })).toBeVisible();
      await expect(picker).toContainText("Groceries");
      const remove = detail.getByRole("button", { name: "Remove Work" });
      await remove.click();
      await expect(remove).toHaveCount(0);
      await expect(focusedDrawer(page)).toBeVisible();
      const clear = detail.getByRole("button", { name: "Clear category" });
      await clear.click();
      await expect(clear).toHaveCount(0);
      await expect(focusedDrawer(page)).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(detail).toHaveCount(0);
      await expect(rowOf(page, "ONLY ROW").locator('[data-slot="transaction-lock"]')).toHaveText(
        "Locked: Category, Flow type override, Notes",
      );
    });

    test("two arrows from a focused detail control step twice and Escape returns to the third row", async ({
      page,
      mintedUser,
    }) => {
      addRows(mintedUser.id, [
        { raw: "ROW 0", amount: -100, date: "2026-10-03" },
        { raw: "ROW 1", amount: -200, date: "2026-10-02" },
        { raw: "ROW 2", amount: -300, date: "2026-10-01" },
      ]);
      await signInWithLink(stack, page, mintedUser.email);
      await page.goto(`/transactions?${MONTH}`);
      await openDetail(page, cellOf(page, "ROW 0", "amount"));
      const detail = sheet(page);
      await expect(detail).toContainText("ROW 0");
      const clear = detail.getByRole("button", { name: "Clear category" });
      await clear.focus();
      await expect(clear).toBeFocused();
      const next = Promise.withResolvers<void>();
      await page.route(/\/trpc\/transactions\.get\?/, async (route) => {
        await next.promise;
        await route.continue();
      });
      await page.keyboard.press("ArrowDown");
      try {
        await expect(page.locator('[data-slot="sheet-loading"]')).toBeVisible();
        await expect.soft(focusedDrawer(page)).toBeVisible();
      } finally {
        next.resolve();
      }
      await expect(detail).toContainText("ROW 1");
      await expect(focusedDrawer(page)).toBeVisible();
      await page.keyboard.press("ArrowDown");
      await expect(detail).toContainText("ROW 2");
      await expect(focusedDrawer(page)).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(detail).toHaveCount(0);
      await expect(rowOf(page, "ROW 2").getByTestId("table-row-open")).toBeFocused();
    });

    test("arrows scroll virtual rows across a page, Enter opens, arrows step, Escape and Back restore the list", async ({
      page,
      mintedUser,
    }) => {
      addRows(
        mintedUser.id,
        Array.from({ length: 55 }, (_, index) => ({ raw: `ROW ${index}`, amount: -100 - index })),
      );
      const ids = storedIds(mintedUser.email, "2026-10-01", "2026-10-31");
      await signInWithLink(stack, page, mintedUser.email);
      const called = doorsCalled(page);
      const nextPage = Promise.withResolvers<void>();
      await page.route(LIST_DOOR, async (route) => {
        await nextPage.promise;
        await route.continue();
      });
      await page.goto(`/transactions?${MONTH}`);
      const trigger = (index: number) =>
        rowsOn(page)
          .and(page.locator(`[data-row-id="${ids[index]}"]`))
          .getByTestId("table-row-open");
      const footer = page.locator('[data-slot="transactions-shortcuts"]');
      await expect(footer.locator("kbd")).toHaveText(["↑", "↓", "Enter", "[", "]"]);
      await expect(async () => {
        await trigger(0).focus();
        await page.keyboard.press("ArrowDown");
        await expect(trigger(1)).toBeFocused({ timeout: 500 });
      }).toPass({ timeout: 10000 });
      await page.keyboard.press("ArrowUp");
      await expect(trigger(0)).toBeFocused();
      for (let i = 1; i < 50; i++) await page.keyboard.press("ArrowDown");
      await expect(trigger(49)).toBeFocused();
      await page.keyboard.press("ArrowDown");
      nextPage.resolve();
      await expect(trigger(50)).toBeFocused();
      await expect(trigger(50)).toBeInViewport();
      await expect(trigger(0)).toHaveCount(0);
      expect(called).toContain("transactions.list");
      await page.keyboard.press("Enter");
      const detail = sheet(page);
      await expect(detail).toHaveAttribute("data-transaction-id", String(ids[50]));
      await expect(detail.locator("kbd")).toHaveText(["↑", "↓", "Esc"]);
      await page.keyboard.press("ArrowUp");
      await expect(detail).toHaveAttribute("data-transaction-id", String(ids[49]));
      await page.keyboard.press("ArrowDown");
      await expect(detail).toHaveAttribute("data-transaction-id", String(ids[50]));
      await expect(page.getByRole("dialog")).toHaveCount(1);
      await page.keyboard.press("Escape");
      await expect(detail).toHaveCount(0);
      await expect(trigger(50)).toBeFocused();
      await trigger(50).press("Enter");
      await expect(detail).toBeVisible();
      await page.keyboard.press("ArrowDown");
      await expect(detail).toHaveAttribute("data-transaction-id", String(ids[51]));
      await expect(page).toHaveURL(new RegExp(String(ids[51])));
      await page.goBack();
      await expect(page).toHaveURL(`/transactions?${MONTH}`);
      await expect(detail).toHaveCount(0);
    });

    test("off the list, a direct URL loads in the sheet and arrows stay inactive", async ({
      page,
      mintedUser,
    }) => {
      addRows(mintedUser.id, [{ raw: "OFF ROUTE", amount: -400 }]);
      const [id] = storedIds(mintedUser.email, "2026-10-01", "2026-10-31");
      await signInWithLink(stack, page, mintedUser.email);
      const { promise, resolve } = Promise.withResolvers<void>();
      await page.route(/\/trpc\/transactions\.get\?/, async (route) => {
        await promise;
        await route.continue();
      });
      const path = `/?sheet=transaction&id=${id}`;
      const response = await page.goto(path);
      expect(response?.status()).toBe(200);
      expect(await response?.text()).not.toContain("Switched to client rendering");
      await expect(page.locator('[data-slot="sheet-loading"]')).toBeVisible();
      resolve();
      await expect(sheet(page)).toContainText("OFF ROUTE");
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("ArrowUp");
      await expect(page).toHaveURL(path);
      await expect(sheet(page).locator("kbd")).toHaveText(["Esc"]);
    });

    test("captures original, locked and missing amounts with accessible controls", async ({
      page,
      mintedUser,
    }) => {
      addRows(mintedUser.id, [
        {
          raw: "HARBOUR COFFEE ROOMS",
          display: "Harbour Coffee Rooms",
          amount: -1295,
          date: "2026-10-28",
        },
        { raw: "ATELIER LUMEN", display: "Atelier Lumen", amount: -4280, date: "2026-10-25" },
        { raw: "CITYLOOP CABS", display: "Cityloop Cabs", amount: -2535, date: "2026-10-21" },
        { raw: "MERCADO DEL SOL", display: "Mercado del Sol", amount: -5810, date: "2026-10-20" },
      ]);
      const ids = storedIds(mintedUser.email, "2026-10-01", "2026-10-31").map((id) =>
        z.guid().parse(id),
      );
      runPsql(
        stack.dbUrl,
        `UPDATE public.transactions SET base_amount_minor=amount_minor,base_currency=currency,fx_rate=1,fx_rate_date=effective_date,flow_type='discretionary_irregular' WHERE id IN ('${ids[0]}','${ids[1]}','${ids[2]}');
        UPDATE public.transactions SET original_amount_minor=-5000,original_currency='EUR' WHERE id='${ids[1]}';
        UPDATE public.transactions SET notes='Taxi to the station', locked_fields=ARRAY['notes','flow_type'] WHERE id='${ids[2]}';`,
      );
      await signInWithLink(stack, page, mintedUser.email);
      const called = doorsCalled(page);
      for (const [index, prefix] of [
        "transactions--sheet",
        "transactions--sheet-original",
        "transactions--sheet-locked",
        "transactions--sheet-not-available",
      ].entries()) {
        await page.goto(`/transactions?${MONTH}&sheet=transaction&id=${ids[index]}`);
        const detail = sheet(page);
        await expect(detail).toHaveAttribute("data-transaction-id", String(ids[index]));
        await expect(detail.locator('[data-slot="original-amount"]')).toHaveCount(
          index === 1 ? 1 : 0,
        );
        if (index === 1)
          await expect(detail.locator('[data-slot="original-amount"]')).toContainText("EUR");
        if (index === 2)
          await expect(detail.locator('[data-slot="transaction-lock"]')).toHaveText(
            "Locked: Notes",
          );
        if (index === 3) {
          await expect(detail.locator('[data-slot="base-amount"]')).toContainText("Not available");
          await expect(detail).toContainText(enGB.ledger.transactions.absent.missingRate);
        }
        await captureNamed(page, prefix);
      }
      expect(
        called.filter(
          (door) => door.includes("categories.list") || door.includes("transactions.get"),
        ),
      ).toEqual([]);
      for (const [theme, width] of [
        ["light", 1440],
        ["dark", 390],
      ] as const) {
        await page.setViewportSize({ width, height: 900 });
        await page.evaluate(
          (value) => document.documentElement.classList.toggle("dark", value === "dark"),
          theme,
        );
        const { violations } = await new AxeBuilder({ page }).analyze();
        expect(violations).toEqual([]);
      }
    });

    test("other@ opens only the other Space's sheet at 390px", async ({ page }) => {
      await signInWithLink(stack, page, OTHER);
      await page.setViewportSize({ width: 390, height: 900 });
      await page.goto(`/transactions?${MONTH}`);
      const card = page.locator('[data-slot="transaction-card"]').first();
      await openDetail(page, card.getByTestId("table-row-open"));
      await expect(sheet(page)).toContainText("BUCHHANDLUNG AM MARKT");
      await captureNamed(page, "transactions--sheet--as-other");
    });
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
    const expected = storedIds(OTHER, "1900-01-01", "2100-01-01");
    expect(expected.length).toBeGreaterThan(0);
    await expect(rowsOn(page)).toHaveCount(expected.length);
    const shown = await shownIds(page);
    expect(shown).toEqual(expected);
    expect(shown.filter((id) => owned.has(id))).toEqual([]);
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
          await openPopover(page.locator('[data-filter-trigger="account"]'));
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
          await openPopover(page.locator('[data-filter-trigger="currency"]'));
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
          await openPopover(page.locator('[data-filter-trigger="kind"]'));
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
          await openPopover(page.locator('[data-filter-trigger="flow_type"]'));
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
          await openPopover(page.locator('[data-filter-trigger="tag"]'));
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
          await openPopover(page.locator('[data-filter-trigger="status"]'));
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
          await openPopover(page.locator('[data-filter-trigger="synthetic"]'));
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
          await openPopover(page.locator('[data-filter-trigger="period"]'));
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

  async function openOctoberPeriod(
    page: Page,
    user: { readonly id: string; readonly email: string },
  ) {
    addRows(user.id, [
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

    await signInWithLink(stack, page, user.email);
    await page.goto("/transactions?from=2026-10-01&to=2026-10-31");
    await expect(rowsOn(page)).toHaveCount(1);
    await expect(rowOf(page, "OCTOBER RENT")).toBeVisible();

    const fromInput = page.getByLabel("From date");
    const toInput = page.getByLabel("To date");
    return { consoleIssues, fromInput, toInput };
  }

  test("clearing the last Period date segment commits on blur before keyup with or without an opposite draft", async ({
    page,
    mintedUser,
  }) => {
    const { consoleIssues, fromInput, toInput } = await openOctoberPeriod(page, mintedUser);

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

    expect(consoleIssues).toEqual([]);
  });

  test("a bad Period date commits once on fill empty and discards on immediate blur", async ({
    page,
    mintedUser,
  }) => {
    const { consoleIssues, fromInput, toInput } = await openOctoberPeriod(page, mintedUser);
    const { monthIndex } = await dateSegmentOrder(page);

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

    // Feb 31 + immediate blur (while badInput === true) still discards without committing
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

    await page.clock.install();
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
    const clearDraft = async () => {
      await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1_000);
      await searchInput.fill("RIVERSIDE");
      await emptyOn(page, "no_match").getByRole("button", { name: "Clear filters" }).click();
      await page.clock.resume();
    };
    await clearDraft();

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
    await clearDraft();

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

    await page.clock.install();
    const searchInput = page.getByRole("searchbox", { name: "Search transactions" });
    const tabToClearSearch = async () => {
      await searchInput.focus();
      await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1_000);
      await searchInput.fill("RIVERSIDE");
      await page.keyboard.press("Tab");
      await expect(page.getByRole("button", { name: "Clear search", exact: true })).toBeFocused();
    };

    await page.goto("/transactions?q=GREENFIELD");
    await expect(rowOf(page, "GREENFIELD GROCERS")).toBeVisible();
    await expect(rowOf(page, "RIVERSIDE LETTINGS RENT")).toHaveCount(0);

    await tabToClearSearch();
    await page.keyboard.press("Tab");
    await expect(page.locator('[data-filter-trigger="period"]')).toBeFocused();

    await page.clock.fastForward(800);
    await page.clock.resume();
    await expect(page).toHaveURL(/q=RIVERSIDE/, { timeout: 2000 });
    await expect(searchInput).toHaveValue("RIVERSIDE");
    await expect(page.locator('[data-filter-chip="search"]')).toContainText("RIVERSIDE");
    await expect(rowOf(page, "RIVERSIDE LETTINGS RENT")).toBeVisible();
    await expect(rowOf(page, "GREENFIELD GROCERS")).toHaveCount(0);

    const searchRequests: string[] = [];
    page.on("request", (request) => {
      if (SEARCH_DOOR.test(request.url())) searchRequests.push(decodeURIComponent(request.url()));
    });

    for (const key of ["Enter", "Space"] as const) {
      await page.goto("/transactions?q=GREENFIELD");
      await expect(rowOf(page, "GREENFIELD GROCERS")).toBeVisible();
      await tabToClearSearch();
      await page.keyboard.press(key);
      await page.clock.fastForward(350);
      await page.clock.resume();

      await expect(page).toHaveURL(/\/transactions$/);
      await expect(searchInput).toHaveValue("");
      await expect(rowOf(page, "GREENFIELD GROCERS")).toBeVisible();
      await expect(rowOf(page, "RIVERSIDE LETTINGS RENT")).toBeVisible();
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

  async function openBulkList(page: Page, user: { readonly id: string; readonly email: string }) {
    addBulkFixtures(user.id);
    await signInWithLink(stack, page, user.email);
    await page.goto("/transactions");
    await expect(rowsOn(page)).toHaveCount(4);
    return page.locator('[data-slot="table-bulk-bar"]');
  }

  test("bulk Category and Tags apply to manual and imported rows", async ({ page, mintedUser }) => {
    const bulkBar = await openBulkList(page, mintedUser);

    await selectNamedRows(page, "MANUAL GROCERY", "IMPORTED COFFEE");
    await expect(bulkBar).toBeVisible();
    await bulkBar.locator('[data-placement="bulk"]').click();
    await page.getByRole("option", { name: "Rent", exact: false }).first().click();
    await expect(bulkBar).toHaveCount(0);
    await expect(cellOf(page, "MANUAL GROCERY", "category")).toContainText("Rent");
    await expect(cellOf(page, "IMPORTED COFFEE", "category")).toContainText("Rent");
    await page.reload();
    await expect(cellOf(page, "MANUAL GROCERY", "category")).toContainText("Rent");
    await expect(cellOf(page, "IMPORTED COFFEE", "category")).toContainText("Rent");

    await selectNamedRows(page, "MANUAL GROCERY", "IMPORTED COFFEE");
    await bulkBar.getByTestId("bulk-tags-trigger").click();
    await page.getByTestId("bulk-tags-input").fill("Bulk New Tag");
    await page.getByRole("checkbox", { name: "Existing e2e tag" }).click();
    await page.getByTestId("bulk-tags-apply").click();
    await expect(bulkBar).toHaveCount(0);

    await page.locator('[data-filter-trigger="tag"]').click();
    await page.getByRole("checkbox", { name: "Bulk New Tag" }).click();
    await page.keyboard.press("Escape");
    await expect(rowsOn(page)).toHaveCount(2);
    await expect(rowOf(page, "MANUAL GROCERY")).toBeVisible();
    await expect(rowOf(page, "IMPORTED COFFEE")).toBeVisible();
    await page.locator('[data-filter-chip="tag"]').getByRole("button").click();
    await expect(rowsOn(page)).toHaveCount(4);
  });

  test("bulk Exclude and Restore work, and Delete refuses Provider rows and removes confirmed rows", async ({
    page,
    mintedUser,
  }) => {
    const bulkBar = await openBulkList(page, mintedUser);

    await selectNamedRows(page, "MANUAL GROCERY", "IMPORTED COFFEE");
    await expect(bulkBar.getByTestId("bulk-action-exclude")).toHaveText("Exclude");
    await bulkBar.getByTestId("bulk-action-exclude").click();
    await expect(bulkBar).toHaveCount(0);
    await expect(cellOf(page, "MANUAL GROCERY", "status")).toHaveText(LEFT_OUT_WORD);
    await expect(cellOf(page, "IMPORTED COFFEE", "status")).toHaveText(LEFT_OUT_WORD);

    await selectNamedRows(page, "MANUAL GROCERY", "IMPORTED COFFEE");
    await expect(bulkBar.getByTestId("bulk-action-exclude")).toHaveText("Restore");
    await bulkBar.getByTestId("bulk-action-exclude").click();
    await expect(bulkBar).toHaveCount(0);
    await expect(cellOf(page, "MANUAL GROCERY", "status")).toHaveText("Posted");
    await expect(cellOf(page, "IMPORTED COFFEE", "status")).toHaveText("Posted");

    await selectNamedRows(page, "PROVIDER BILL", "MANUAL GROCERY");
    await bulkBar.getByTestId("bulk-action-delete").click();
    await expect(page.getByTestId("bulk-delete-confirm-dialog")).toHaveCount(0);
    await expect(bulkBar.locator('[data-slot="bulk-error"]')).toContainText(
      "Only transactions added by hand or from an import can be removed. Use Exclude instead.",
    );
    await expect(page.locator('[data-slot="bulk-error"]:visible')).toHaveCount(1);
    await bulkBar.getByTestId("table-bulk-clear").click();
    await expect(rowsOn(page)).toHaveCount(4);

    // Re-selecting the same rows after clear does not resurrect the old error alert
    await selectNamedRows(page, "PROVIDER BILL", "MANUAL GROCERY");
    await expect(bulkBar.locator('[data-slot="bulk-error"]')).toHaveCount(0);
    await bulkBar.getByTestId("table-bulk-clear").click();

    await selectNamedRows(page, "MANUAL GROCERY", "IMPORTED COFFEE");
    await bulkBar.getByTestId("bulk-action-delete").click();
    const confirmDialog = page.getByTestId("bulk-delete-confirm-dialog");
    await expect(confirmDialog).toBeVisible();
    await expect(page.getByTestId("bulk-delete-effect")).toHaveText(
      "Removes 2 transactions from Everyday; they leave every list, search and report.",
    );
    await page.getByTestId("bulk-delete-confirm").click();
    await expect(confirmDialog).toHaveCount(0);
    await expect(bulkBar).toHaveCount(0);
    await expect(rowsOn(page)).toHaveCount(2);
    await expect(rowOf(page, "PROVIDER BILL")).toBeVisible();
    await expect(rowOf(page, "PENDING TAXI")).toBeVisible();
    await page.reload();
    await expect(rowsOn(page)).toHaveCount(2);
  });

  test("delayed delete confirmation response is discarded after clearing selection and selecting another Transaction", async ({
    page,
    mintedUser,
  }) => {
    addBulkFixtures(mintedUser.id);
    await signInWithLink(stack, page, mintedUser.email);
    await page.goto("/transactions");
    await expect(rowsOn(page)).toHaveCount(4);

    const bulkBar = page.locator('[data-slot="table-bulk-bar"]');
    const firstDeleteStarted = Promise.withResolvers<void>();
    const firstDeleteRelease = Promise.withResolvers<void>();
    let interceptedFirst = false;

    await page.route(/\/trpc\/transactions\.delete/, async (route) => {
      if (route.request().method() === "OPTIONS") {
        await route.continue();
        return;
      }
      if (!interceptedFirst) {
        interceptedFirst = true;
        firstDeleteStarted.resolve();
        await firstDeleteRelease.promise;
      }
      await route.continue();
    });

    await selectNamedRows(page, "MANUAL GROCERY");
    await expect(bulkBar).toBeVisible();
    const firstResponseDone = page.waitForResponse(
      (res) =>
        /\/trpc\/transactions\.delete/.test(res.url()) && res.request().method() !== "OPTIONS",
    );
    await bulkBar.getByTestId("bulk-action-delete").click();
    await firstDeleteStarted.promise;

    await bulkBar.getByTestId("table-bulk-clear").click();
    await expect(bulkBar).toHaveCount(0);
    await selectNamedRows(page, "IMPORTED COFFEE");
    await expect(bulkBar).toBeVisible();
    await expect(bulkBar.locator('[data-slot="table-bulk-count"]')).toHaveText("1 row selected");

    firstDeleteRelease.resolve();
    const firstRes = await firstResponseDone;
    expect(firstRes.status()).toBe(412);

    await expect(bulkBar.getByTestId("bulk-action-delete")).toBeEnabled();
    await expect(page.getByTestId("bulk-delete-confirm-dialog")).toHaveCount(0);
    await expect(rowOf(page, "MANUAL GROCERY")).toBeVisible();
    await expect(rowOf(page, "IMPORTED COFFEE")).toBeVisible();

    await page.unroute(/\/trpc\/transactions\.delete/);
    await bulkBar.getByTestId("bulk-action-delete").click();
    const confirmDialog = page.getByTestId("bulk-delete-confirm-dialog");
    await expect(confirmDialog).toBeVisible();
    await page.getByTestId("bulk-delete-confirm").click();
    await expect(confirmDialog).toHaveCount(0);
    await expect(bulkBar).toHaveCount(0);
    await expect(rowsOn(page)).toHaveCount(3);
    await expect(rowOf(page, "MANUAL GROCERY")).toBeVisible();
    await expect(rowOf(page, "IMPORTED COFFEE")).toHaveCount(0);
    await page.reload();
    await expect(rowOf(page, "MANUAL GROCERY")).toBeVisible();
    await expect(rowOf(page, "IMPORTED COFFEE")).toHaveCount(0);
  });

  test("period switch disables selection while updating and filter round trip never restores old selection or error on table and cards", async ({
    page,
    mintedUser,
  }) => {
    addBulkFixtures(mintedUser.id);
    addRows(mintedUser.id, [{ raw: "SEPTEMBER RENT", amount: -85000, date: "2026-09-10" }]);
    await signInWithLink(stack, page, mintedUser.email);

    // 1. Desktop: delayed period switch disables table checkboxes so previous-period rows cannot be selected
    await page.goto(`/transactions?${MONTH}`);
    await expect(rowOf(page, "MANUAL GROCERY")).toBeVisible();
    const bulkBar = page.locator('[data-slot="table-bulk-bar"]');

    const desktopHeld = Promise.withResolvers<void>();
    await page.route(LIST_DOOR, async (route) => {
      if (route.request().method() === "OPTIONS") {
        await route.continue();
        return;
      }
      await desktopHeld.promise;
      await route.continue();
    });

    await page.keyboard.press("[");
    await expect(page).toHaveURL(/from=2026-09-01&to=2026-09-30/);
    await expect(page.locator('[data-slot="updating-indicator"]')).toBeVisible();
    await expect(rowOf(page, "MANUAL GROCERY")).toBeVisible();
    await expect(
      tableOn(page).getByRole("checkbox", { name: "Select all visible rows" }),
    ).toBeDisabled();
    await expect(rowOf(page, "MANUAL GROCERY").getByRole("checkbox")).toBeDisabled();
    await expect(bulkBar).toHaveCount(0);

    desktopHeld.resolve();
    await expect(page.locator('[data-slot="updating-indicator"]')).toHaveCount(0);
    await expect(rowOf(page, "SEPTEMBER RENT")).toBeVisible();
    await expect(rowOf(page, "SEPTEMBER RENT").getByRole("checkbox")).toBeEnabled();
    await page.unroute(LIST_DOOR);

    // 2. Desktop: filter round trip clears selection and error and never restores them
    await page.goto(`/transactions?${MONTH}`);
    await expect(rowOf(page, "PROVIDER BILL")).toBeVisible();
    await selectNamedRows(page, "PROVIDER BILL");
    await expect(bulkBar).toBeVisible();
    await bulkBar.getByTestId("bulk-action-delete").click();
    await expect(bulkBar.locator('[data-slot="bulk-error"]')).toBeVisible();

    await page.locator('[data-filter-trigger="status"]').click();
    await page.getByRole("checkbox", { name: "Pending" }).click();
    await page.keyboard.press("Escape");
    await expect(page).toHaveURL(/status=pending/);
    await expect(bulkBar).toHaveCount(0);

    await page.locator('[data-filter-chip="status"]').getByRole("button").click();
    await expect(page).not.toHaveURL(/status=pending/);
    await expect(rowOf(page, "PROVIDER BILL")).toBeVisible();
    await expect(bulkBar).toHaveCount(0);
    await expect(rowOf(page, "PROVIDER BILL").getByRole("checkbox")).not.toBeChecked();
    await rowOf(page, "PROVIDER BILL").getByRole("checkbox").click();
    await expect(bulkBar.locator('[data-slot="bulk-error"]')).toHaveCount(0);
    await bulkBar.getByTestId("table-bulk-clear").click();

    // 3. Mobile 390px: delayed period switch disables card checkboxes and filter round trip clears selection/error
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/transactions?${MONTH}`);
    const cards = page.locator('[data-slot="transaction-card"]');
    const providerCard = cards.filter({ hasText: "PROVIDER BILL" });
    const mobileBar = page.locator('[data-slot="mobile-table-bulk-bar"]');
    await expect(providerCard).toBeVisible();

    await selectRows(page, [providerCard.getByRole("checkbox")]);
    await expect(mobileBar).toBeVisible();
    await mobileBar.getByTestId("bulk-action-delete").click();
    await expect(mobileBar.locator('[data-slot="bulk-error"]')).toBeVisible();

    const mobileHeld = Promise.withResolvers<void>();
    await page.route(LIST_DOOR, async (route) => {
      if (route.request().method() === "OPTIONS") {
        await route.continue();
        return;
      }
      await mobileHeld.promise;
      await route.continue();
    });

    await page.keyboard.press("[");
    await expect(page).toHaveURL(/from=2026-09-01&to=2026-09-30/);
    await expect(page.locator('[data-slot="updating-indicator"]')).toBeVisible();
    await expect(mobileBar).toHaveCount(0);
    await expect(providerCard.getByRole("checkbox")).toBeDisabled();

    mobileHeld.resolve();
    await expect(page.locator('[data-slot="updating-indicator"]')).toHaveCount(0);
    await expect(cards.filter({ hasText: "SEPTEMBER RENT" })).toBeVisible();
    await expect(cards.filter({ hasText: "SEPTEMBER RENT" }).getByRole("checkbox")).toBeEnabled();
    await page.unroute(LIST_DOOR);

    await page.keyboard.press("]");
    await expect(page).toHaveURL(/from=2026-10-01&to=2026-10-31/);
    await expect(providerCard).toBeVisible();
    await expect(mobileBar).toHaveCount(0);
    await expect(providerCard.getByRole("checkbox")).not.toBeChecked();
    await providerCard.getByRole("checkbox").click();
    await expect(mobileBar.locator('[data-slot="bulk-error"]')).toHaveCount(0);
  });

  test("post-commit 503 jobs_unavailable after Exclude and Delete refreshes rows and shows delayed balance message", async ({
    page,
    mintedUser,
  }) => {
    addBulkFixtures(mintedUser.id);
    await signInWithLink(stack, page, mintedUser.email);
    await page.goto("/transactions");
    await expect(rowsOn(page)).toHaveCount(4);

    const jobsUnavailableBody = JSON.stringify({
      error: {
        json: {
          message: "Service unavailable",
          code: -32003,
          data: {
            error: "Service unavailable",
            code: "SERVICE_UNAVAILABLE",
            reason: "jobs_unavailable",
            requestId: "e2e-jobs-unavailable",
            httpStatus: 503,
          },
        },
      },
    });

    const bulkBar = page.locator('[data-slot="table-bulk-bar"]');

    // 1. Exclude commits in DB, then returns 503 jobs_unavailable -> row updates to Excluded and shows jobs message
    const refreshedAfterExclude: string[] = [];
    page.on("request", (request) => {
      const [, door] = new URL(request.url()).pathname.split("/trpc/");
      if (door !== undefined && request.method() !== "OPTIONS") refreshedAfterExclude.push(door);
    });

    await page.route(/\/trpc\/transactions\.exclude/, async (route) => {
      if (route.request().method() === "OPTIONS") {
        await route.continue();
        return;
      }
      const upstream = await route.fetch();
      expect(upstream.status()).toBe(200);
      await route.fulfill({
        status: 503,
        contentType: "application/json",
        body: jobsUnavailableBody,
      });
    });

    await selectNamedRows(page, "MANUAL GROCERY");
    refreshedAfterExclude.length = 0;
    await bulkBar.getByTestId("bulk-action-exclude").click();

    await expect(cellOf(page, "MANUAL GROCERY", "status")).toHaveText(LEFT_OUT_WORD);
    const excludeAlert = page.locator('[data-slot="bulk-error"]');
    await expect(excludeAlert).toBeVisible();
    await expect(bulkBar.locator('[data-slot="bulk-error"]')).toHaveCount(0);
    await expect(excludeAlert).not.toContainText("Confirmation is not available right now");
    await expect(excludeAlert).toContainText("balance refresh is delayed");
    expect(refreshedAfterExclude).toContain("transactions.list");
    expect(refreshedAfterExclude).toContain("accounts.list");
    expect(refreshedAfterExclude).toContain("tags.list");
    await page.unroute(/\/trpc\/transactions\.exclude/);
    await bulkBar.getByTestId("table-bulk-clear").click();

    // 2. Delete confirms and commits in DB, then returns 503 jobs_unavailable -> row leaves list and alert stays visible
    let deleteCallNumber = 0;
    await page.route(/\/trpc\/transactions\.delete/, async (route) => {
      if (route.request().method() === "OPTIONS") {
        await route.continue();
        return;
      }
      deleteCallNumber += 1;
      if (deleteCallNumber === 1) {
        await route.continue();
        return;
      }
      const upstream = await route.fetch();
      expect(upstream.status()).toBe(200);
      await route.fulfill({
        status: 503,
        contentType: "application/json",
        body: jobsUnavailableBody,
      });
    });

    await selectNamedRows(page, "IMPORTED COFFEE");
    await bulkBar.getByTestId("bulk-action-delete").click();
    const confirmDialog = page.getByTestId("bulk-delete-confirm-dialog");
    await expect(confirmDialog).toBeVisible();
    await page.getByTestId("bulk-delete-confirm").click();
    await expect(confirmDialog).toHaveCount(0);
    await expect(rowOf(page, "IMPORTED COFFEE")).toHaveCount(0);
    await expect(rowsOn(page)).toHaveCount(3);
    const deleteAlert = page.locator('[data-slot="bulk-error"]');
    await expect(deleteAlert).toBeVisible();
    await expect(deleteAlert).not.toContainText("Confirmation is not available right now");
    await expect(deleteAlert).toContainText("balance refresh is delayed");
    await deleteAlert.getByRole("button", { name: "Dismiss message" }).click();
    await expect(deleteAlert).toHaveCount(0);
    await page.unroute(/\/trpc\/transactions\.delete/);
  });

  test("last visible row leaving after 503 jobs_unavailable keeps the balance warning above no_match and none_yet empty states", async ({
    page,
    mintedUser,
  }) => {
    addRows(mintedUser.id, [
      { raw: "ONLY POSTED ROW", amount: -1500, status: "posted", manual: true },
    ]);
    await signInWithLink(stack, page, mintedUser.email);

    const jobsUnavailableBody = JSON.stringify({
      error: {
        json: {
          message: "Service unavailable",
          code: -32003,
          data: {
            error: "Service unavailable",
            code: "SERVICE_UNAVAILABLE",
            reason: "jobs_unavailable",
            requestId: "e2e-last-row-jobs-unavailable",
            httpStatus: 503,
          },
        },
      },
    });

    const bulkBar = page.locator('[data-slot="table-bulk-bar"]');

    await page.goto("/transactions?status=posted");
    await expect(rowsOn(page)).toHaveCount(1);
    await expect(rowOf(page, "ONLY POSTED ROW")).toBeVisible();

    await page.route(/\/trpc\/transactions\.exclude/, async (route) => {
      if (route.request().method() === "OPTIONS") {
        await route.continue();
        return;
      }
      const upstream = await route.fetch();
      expect(upstream.status()).toBe(200);
      await route.fulfill({
        status: 503,
        contentType: "application/json",
        body: jobsUnavailableBody,
      });
    });

    await selectNamedRows(page, "ONLY POSTED ROW");
    await bulkBar.getByTestId("bulk-action-exclude").click();

    const noMatch = emptyOn(page, "no_match");
    await expect(noMatch).toBeVisible();
    const filteredAlert = page.locator('[data-slot="bulk-error"]');
    await expect(filteredAlert).toBeVisible();
    await expect(filteredAlert).toContainText("balance refresh is delayed");
    const filteredAlertBox = await filteredAlert.boundingBox();
    const noMatchBox = await noMatch.boundingBox();
    expect(filteredAlertBox).not.toBeNull();
    expect(noMatchBox).not.toBeNull();
    expect((filteredAlertBox?.y ?? 0) < (noMatchBox?.y ?? 0)).toBe(true);
    await page.unroute(/\/trpc\/transactions\.exclude/);

    // Clearing filters removes the alert cleanly and shows the now-excluded row
    await noMatch.getByRole("button", { name: "Clear filters" }).click();
    await expect(page).toHaveURL(/\/transactions$/);
    await expect(filteredAlert).toHaveCount(0);
    await expect(rowOf(page, "ONLY POSTED ROW")).toBeVisible();
    await expect(cellOf(page, "ONLY POSTED ROW", "status")).toHaveText(LEFT_OUT_WORD);

    let deleteCallNumber = 0;
    await page.route(/\/trpc\/transactions\.delete/, async (route) => {
      if (route.request().method() === "OPTIONS") {
        await route.continue();
        return;
      }
      deleteCallNumber += 1;
      if (deleteCallNumber === 1) {
        await route.continue();
        return;
      }
      const upstream = await route.fetch();
      expect(upstream.status()).toBe(200);
      await route.fulfill({
        status: 503,
        contentType: "application/json",
        body: jobsUnavailableBody,
      });
    });

    await selectNamedRows(page, "ONLY POSTED ROW");
    await bulkBar.getByTestId("bulk-action-delete").click();
    const confirmDialog = page.getByTestId("bulk-delete-confirm-dialog");
    await expect(confirmDialog).toBeVisible();
    await page.getByTestId("bulk-delete-confirm").click();
    await expect(confirmDialog).toHaveCount(0);

    const noneYet = emptyOn(page, "none_yet");
    await expect(noneYet).toBeVisible();
    await expect(emptyOn(page, "no_data")).toHaveCount(0);
    const unfilteredAlert = page.locator('[data-slot="bulk-error"]');
    await expect(unfilteredAlert).toBeVisible();
    await expect(unfilteredAlert).toContainText("balance refresh is delayed");
    const unfilteredAlertBox = await unfilteredAlert.boundingBox();
    const noneYetBox = await noneYet.boundingBox();
    expect(unfilteredAlertBox).not.toBeNull();
    expect(noneYetBox).not.toBeNull();
    expect((unfilteredAlertBox?.y ?? 0) < (noneYetBox?.y ?? 0)).toBe(true);

    await unfilteredAlert.getByRole("button", { name: "Dismiss message" }).click();
    await expect(unfilteredAlert).toHaveCount(0);
    await page.unroute(/\/trpc\/transactions\.delete/);
  });

  test("post-commit HTTP 500 and aborted Exclude refresh the list and show uncertain outcome message above rows and empty state", async ({
    page,
    mintedUser,
  }) => {
    addBulkFixtures(mintedUser.id);
    await signInWithLink(stack, page, mintedUser.email);
    await page.goto("/transactions");
    await expect(rowsOn(page)).toHaveCount(4);

    const bulkBar = page.locator('[data-slot="table-bulk-bar"]');
    const uncertainBody = JSON.stringify({
      error: {
        json: {
          message: "Server error",
          code: -32603,
          data: {
            httpStatus: 500,
          },
        },
      },
    });

    // 1. Post-commit HTTP 500 on Exclude -> row updates to Excluded and alert never claims it was not saved
    await page.route(/\/trpc\/transactions\.exclude/, async (route) => {
      if (route.request().method() === "OPTIONS") {
        await route.continue();
        return;
      }
      const upstream = await route.fetch();
      expect(upstream.status()).toBe(200);
      await route.fulfill({
        status: 500,
        contentType: "application/json",
        body: uncertainBody,
      });
    });

    await selectNamedRows(page, "MANUAL GROCERY");
    await bulkBar.getByTestId("bulk-action-exclude").click();

    await expect(cellOf(page, "MANUAL GROCERY", "status")).toHaveText(LEFT_OUT_WORD);
    const http500Alert = page.locator('[data-slot="bulk-error"]');
    await expect(http500Alert).toBeVisible();
    await expect(bulkBar.locator('[data-slot="bulk-error"]')).toHaveCount(0);
    await expect(http500Alert).toContainText("The server did not report the bulk change result.");
    await expect(http500Alert).not.toContainText("was not saved");
    await page.unroute(/\/trpc\/transactions\.exclude/);
    await bulkBar.getByTestId("table-bulk-clear").click();

    // 2. Post-commit aborted response on filtered last-row Exclude -> alert stays visible above no_match
    await page.goto("/transactions?status=posted&q=IMPORTED");
    await expect(rowsOn(page)).toHaveCount(1);
    await expect(rowOf(page, "IMPORTED COFFEE")).toBeVisible();

    await page.route(/\/trpc\/transactions\.exclude/, async (route) => {
      if (route.request().method() === "OPTIONS") {
        await route.continue();
        return;
      }
      const upstream = await route.fetch();
      expect(upstream.status()).toBe(200);
      await route.abort("failed");
    });

    await selectNamedRows(page, "IMPORTED COFFEE");
    await bulkBar.getByTestId("bulk-action-exclude").click();

    const noMatch = emptyOn(page, "no_match");
    await expect(noMatch).toBeVisible();
    const abortedAlert = page.locator('[data-slot="bulk-error"]');
    await expect(abortedAlert).toBeVisible();
    await expect(abortedAlert).toContainText("The server did not report the bulk change result.");
    await expect(abortedAlert).not.toContainText("was not saved");
    await page.unroute(/\/trpc\/transactions\.exclude/);

    await noMatch.getByRole("button", { name: "Clear filters" }).click();
    await expect(abortedAlert).toHaveCount(0);
    await expect(cellOf(page, "IMPORTED COFFEE", "status")).toHaveText(LEFT_OUT_WORD);
  });

  for (const { name, copy, answer } of LOST_ANSWERS) {
    async function expectWarningAfterTagRemoval(
      page: Page,
      user: { readonly id: string; readonly email: string },
    ) {
      const { url, attachTagA } = addTaggedRows(user.id);
      await signInWithLink(stack, page, user.email);

      const bulkBar = page.locator('[data-slot="table-bulk-bar"]');
      const warning = page.locator('[data-slot="bulk-error"]');
      attachTagA();
      await page.goto(url);
      await expect(rowsOn(page)).toHaveCount(3);
      await selectNamedRows(page, "ONLY TAG A", "BOTH TAGS");
      await loseAnswerAfterCommit(page, UPDATE_BULK_DOOR, answer);
      await removeTagA(page, '[data-slot="table-bulk-bar"]');

      await expect(rowOf(page, "ONLY TAG A")).toHaveCount(0);
      await expect(rowOf(page, "BOTH TAGS").getByRole("checkbox")).toBeChecked();
      await expect(bulkBar.locator('[data-slot="table-bulk-count"]')).toHaveText("1 row selected");
      await page.waitForLoadState("networkidle");
      await expect(warning).toHaveCount(1);
      await expect(warning).toBeInViewport();
      await expect(warning).toContainText(copy);
      await page.keyboard.press("Escape");
      await expect(page.getByTestId("bulk-tags-apply")).toHaveCount(0);
      await expect(warning).toHaveCount(1);
      const warningBox = await warning.boundingBox();
      const tableBox = await tableOn(page).boundingBox();
      expect(warningBox?.y).toBeLessThan(tableBox?.y ?? 0);
      return { warning, bulkBar };
    }

    const actions: readonly (readonly [string, (page: Page) => Promise<void>])[] = [
      ["selects one more row", (page) => rowOf(page, "ONLY TAG B").getByRole("checkbox").click()],
      ["clears a checkbox", (page) => rowOf(page, "BOTH TAGS").getByRole("checkbox").click()],
      [
        "clears the selection",
        (page) =>
          page.locator('[data-slot="table-bulk-bar"]').getByTestId("table-bulk-clear").click(),
      ],
      [
        "changes a filter",
        async (page) => {
          await page.locator('[data-filter-trigger="status"]').click();
          await page.getByRole("checkbox", { name: "Posted" }).click();
          await expect(page).toHaveURL(/status=posted/);
        },
      ],
      ["changes the period", (page) => page.keyboard.press("[")],
      [
        "dismisses the message",
        (page) =>
          page
            .locator('[data-slot="bulk-error"]')
            .getByRole("button", { name: "Dismiss message" })
            .click(),
      ],
    ];

    for (const [act, run] of actions) {
      test(`the warning after ${name} stays when one selected row leaves the list until the User ${act}`, async ({
        page,
        mintedUser,
      }) => {
        const { warning } = await expectWarningAfterTagRemoval(page, mintedUser);
        await run(page);
        await expect(warning).toHaveCount(0);
      });
    }

    test(`a new bulk action clears the warning after ${name}`, async ({ page, mintedUser }) => {
      const { warning, bulkBar } = await expectWarningAfterTagRemoval(page, mintedUser);
      const held = Promise.withResolvers<void>();
      await page.route(/\/trpc\/transactions\.exclude/, async (route) => {
        await held.promise;
        await route.continue();
      });
      await bulkBar.getByTestId("bulk-action-exclude").click();
      await expect(bulkBar.getByTestId("bulk-action-exclude")).toBeDisabled();
      await expect(warning).toHaveCount(0);
      held.resolve();
      await expect(bulkBar).toHaveCount(0);
      await expect(cellOf(page, "BOTH TAGS", "status")).toHaveText(LEFT_OUT_WORD);
      await expect(warning).toHaveCount(0);
    });
  }

  test("at 390px the warning stays above the cards when one of two selected cards leaves the list, and axe finds nothing", async ({
    page,
    mintedUser,
  }) => {
    const { url, attachTagA } = addTaggedRows(mintedUser.id);
    attachTagA();
    await page.setViewportSize({ width: 390, height: 844 });
    await signInWithLink(stack, page, mintedUser.email);
    await page.goto(url);
    const cards = page.locator('[data-slot="transaction-card"]');
    const mobileBar = page.locator('[data-slot="mobile-table-bulk-bar"]');
    const warning = page.locator('[data-slot="bulk-error"]');
    await expect(cards).toHaveCount(3);
    const selectedCount = mobileBar.locator('[data-slot="mobile-table-bulk-count"]');
    await selectRows(page, [
      cards.filter({ hasText: "ONLY TAG A" }).getByRole("checkbox"),
      cards.filter({ hasText: "BOTH TAGS" }).getByRole("checkbox"),
    ]);
    await expect(selectedCount).toHaveText("2 rows selected");
    await loseAnswerAfterCommit(page, UPDATE_BULK_DOOR, (route) => route.abort("failed"));
    await removeTagA(page, '[data-slot="mobile-table-bulk-bar"]');

    await expect(cards).toHaveCount(2);
    await expect(selectedCount).toHaveText("1 row selected");
    await page.waitForLoadState("networkidle");
    await expect(warning).toHaveCount(1);
    await expect(warning).toContainText(NO_RESULT);
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("bulk-tags-apply")).toHaveCount(0);
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await expect(warning).toBeInViewport();
    const warningBox = await warning.boundingBox();
    const cardsBox = await page.locator('[data-slot="transaction-cards"]').boundingBox();
    expect(warningBox?.y).toBeLessThan(cardsBox?.y ?? 0);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
    const { violations } = await new AxeBuilder({ page }).analyze();
    expect(violations).toEqual([]);

    await mobileBar.getByTestId("mobile-table-bulk-clear").click();
    await expect(mobileBar).toHaveCount(0);
    await expect(warning).toHaveCount(0);
  });

  test("a refresh that lands before the lost answer keeps the warning for a Tag change and for a confirmed Delete", async ({
    page,
    mintedUser,
  }) => {
    const { url, attachTagA } = addTaggedRows(mintedUser.id);
    attachTagA();
    await signInWithLink(stack, page, mintedUser.email);
    await page.clock.install();
    await page.goto(url);
    await expect(rowsOn(page)).toHaveCount(3);

    const bulkBar = page.locator('[data-slot="table-bulk-bar"]');
    const warning = page.locator('[data-slot="bulk-error"]');
    const tagChange = await holdAnswerAfterCommit(page, UPDATE_BULK_DOOR);
    await selectNamedRows(page, "ONLY TAG A", "BOTH TAGS");
    await removeTagA(page, '[data-slot="table-bulk-bar"]');
    await tagChange.committed;
    await returnToTheTab(page);
    await expect(rowOf(page, "ONLY TAG A")).toHaveCount(0);
    await expect(warning).toHaveCount(0);
    tagChange.release();
    await expect(warning).toHaveCount(1);
    await expect(warning).toContainText(NO_RESULT);
    await page.keyboard.press("Escape");
    await bulkBar.getByTestId("table-bulk-clear").click();
    await expect(warning).toHaveCount(0);

    await selectNamedRows(page, "BOTH TAGS");
    await bulkBar.getByTestId("bulk-action-delete").click();
    await expect(page.getByTestId("bulk-delete-confirm-dialog")).toBeVisible();
    const removal = await holdAnswerAfterCommit(page, DELETE_DOOR);
    await page.getByTestId("bulk-delete-confirm").click();
    await removal.committed;
    await returnToTheTab(page);
    await expect(rowOf(page, "BOTH TAGS")).toHaveCount(0);
    removal.release();
    await expect(warning).toHaveCount(1);
    await expect(warning).toContainText(NO_RESULT);
    await expect(page.getByTestId("bulk-delete-confirm-dialog")).toHaveCount(0);
  });

  test("Category, Tags and Delete each clear an earlier warning when they start", async ({
    page,
    mintedUser,
  }) => {
    const { attachTagA } = addTaggedRows(mintedUser.id);
    attachTagA();
    await signInWithLink(stack, page, mintedUser.email);
    await page.goto("/transactions");
    const bulkBar = page.locator('[data-slot="table-bulk-bar"]');
    const warning = page.locator('[data-slot="bulk-error"]');
    await selectNamedRows(page, "BOTH TAGS");

    const starts: readonly (readonly [string, RegExp, () => Promise<void>])[] = [
      [
        "Category",
        UPDATE_BULK_DOOR,
        async () => {
          await bulkBar.locator('[data-placement="bulk"]').click();
          await page.getByRole("option", { name: "Rent", exact: false }).first().click();
        },
      ],
      ["Tags", UPDATE_BULK_DOOR, () => removeTagA(page, '[data-slot="table-bulk-bar"]')],
      ["Delete", DELETE_DOOR, () => bulkBar.getByTestId("bulk-action-delete").click()],
    ];
    for (const [action, door, start] of starts) {
      await test.step(action, async () => {
        await loseAnswerAfterCommit(page, UPDATE_BULK_DOOR, (route) => route.abort("failed"));
        await removeTagA(page, '[data-slot="table-bulk-bar"]');
        await expect(warning).toHaveCount(1);
        await page.keyboard.press("Escape");
        await expect(page.getByTestId("bulk-tags-apply")).toHaveCount(0);
        await page.unroute(UPDATE_BULK_DOOR);

        const started = Promise.withResolvers<void>();
        const held = Promise.withResolvers<void>();
        await page.route(door, async (route) => {
          started.resolve();
          await held.promise;
          await route.fulfill(doorError(403, "FORBIDDEN"));
        });
        await start();
        await started.promise;
        await expect(warning).toHaveCount(0);
        held.resolve();
        await expect(page.locator('[data-slot="bulk-error"]:visible')).toHaveCount(1);
        await expect(bulkBar.locator('[data-slot="bulk-error"]')).toHaveCount(1);
        await page.keyboard.press("Escape");
        await page.unroute(door);
      });
    }
  });

  test("a lost answer shows no warning after the User moved on, and never removes a newer warning", async ({
    page,
    mintedUser,
  }) => {
    const { url, tagAUrl, attachTagA } = addTaggedRows(mintedUser.id);
    await signInWithLink(stack, page, mintedUser.email);
    await page.clock.install();
    const warning = page.locator('[data-slot="bulk-error"]');
    const bulkBar = page.locator('[data-slot="table-bulk-bar"]');

    await test.step("the User selects one more row before the answer", async () => {
      attachTagA();
      await page.goto(url);
      await selectNamedRows(page, "ONLY TAG A", "BOTH TAGS");
      const earlier = await holdAnswerAfterCommit(page, UPDATE_BULK_DOOR);
      await removeTagA(page, '[data-slot="table-bulk-bar"]');
      await earlier.committed;
      await page.keyboard.press("Escape");
      await rowOf(page, "ONLY TAG B").getByRole("checkbox").click();
      await releaseAndRefresh(page, earlier.release);
      await expect(rowOf(page, "ONLY TAG A")).toHaveCount(0);
      await expect(warning).toHaveCount(0);
      await page.unroute(UPDATE_BULK_DOOR);
    });

    await test.step("a newer action failed while the earlier answer was open", async () => {
      attachTagA();
      await page.goto(tagAUrl);
      await expect(rowsOn(page)).toHaveCount(2);
      await selectAllRows(page, 2);
      const earlier = await holdAnswerAfterCommit(page, UPDATE_BULK_DOOR);
      await removeTagA(page, '[data-slot="table-bulk-bar"]');
      await earlier.committed;
      await returnToTheTab(page);
      await emptyOn(page, "no_match").getByRole("button", { name: "Clear filters" }).click();
      await expect(rowsOn(page)).toHaveCount(3);

      await loseAnswerAfterCommit(page, EXCLUDE_DOOR, (route) =>
        route.fulfill(doorError(503, "SERVICE_UNAVAILABLE", "jobs_unavailable")),
      );
      await rowOf(page, "ONLY TAG B").getByRole("checkbox").click();
      await bulkBar.getByTestId("bulk-action-exclude").click();
      await expect(warning).toContainText("balance refresh is delayed");
      await expect(cellOf(page, "ONLY TAG B", "status")).toHaveText(LEFT_OUT_WORD);
      await releaseAndRefresh(page, earlier.release);
      await expect(warning).toHaveCount(1);
      await expect(warning).toContainText("balance refresh is delayed");
    });
  });

  test.describe("an older bulk answer that lands after the list was empty", () => {
    const BALANCE_DELAYED = "balance refresh is delayed";
    const warningOn = (page: Page) => page.locator('[data-slot="bulk-error"]');
    const selectedOn = (page: Page) => page.locator('[data-slot="table-bulk-count"]');

    async function holdTagRemovalUntilTheListIsEmpty(
      page: Page,
      user: { readonly id: string; readonly email: string },
      answer?: AnswerAfterCommit,
    ): Promise<{ readonly release: () => void; readonly returnBothRows: () => Promise<void> }> {
      const { tagAUrl, attachTagA } = addTaggedRows(user.id);
      attachTagA();
      await signInWithLink(stack, page, user.email);
      await page.clock.install();
      await page.goto(tagAUrl);
      await expect(rowsOn(page)).toHaveCount(2);
      await selectAllRows(page, 2);
      const { committed, release } = await holdAnswerAfterCommit(page, UPDATE_BULK_DOOR, answer);
      await removeTagA(page, '[data-slot="table-bulk-bar"]');
      await committed;
      await returnToTheTab(page);
      await expect(emptyOn(page, "no_match")).toBeVisible();
      return {
        release,
        returnBothRows: async () => {
          attachTagA();
          await returnToTheTab(page);
          await expect(rowsOn(page)).toHaveCount(2);
          await expect(selectedOn(page)).toHaveText("2 rows selected");
        },
      };
    }

    async function excludeWithBalanceWarning(page: Page, row: string): Promise<void> {
      await loseAnswerAfterCommit(page, EXCLUDE_DOOR, (route) =>
        route.fulfill(doorError(503, "SERVICE_UNAVAILABLE", "jobs_unavailable")),
      );
      await page.locator('[data-slot="table-bulk-bar"]').getByTestId("bulk-action-exclude").click();
      await expect(warningOn(page)).toContainText(BALANCE_DELAYED);
      await expect(cellOf(page, row, "status")).toHaveText(LEFT_OUT_WORD);
    }

    test("a dropped older answer does not replace the warning of a newer action on the same rows", async ({
      page,
      mintedUser,
    }) => {
      const older = await holdTagRemovalUntilTheListIsEmpty(page, mintedUser);
      await older.returnBothRows();
      await excludeWithBalanceWarning(page, "ONLY TAG A");

      await releaseAndRefresh(page, older.release);
      await expect(warningOn(page)).toHaveCount(1);
      await expect(warningOn(page)).toContainText(BALANCE_DELAYED);
      await expect(selectedOn(page)).toHaveText("2 rows selected");
    });

    test("a dropped older answer shows no warning after the User dismisses the newer one", async ({
      page,
      mintedUser,
    }) => {
      const older = await holdTagRemovalUntilTheListIsEmpty(page, mintedUser);
      await older.returnBothRows();
      await excludeWithBalanceWarning(page, "ONLY TAG A");
      await warningOn(page).getByRole("button", { name: "Dismiss message" }).click();
      await expect(warningOn(page)).toHaveCount(0);

      await releaseAndRefresh(page, older.release);
      await expect(selectedOn(page)).toHaveText("2 rows selected");
      await expect(warningOn(page)).toHaveCount(0);
    });

    test("a late HTTP 200 keeps the newer selection and its warning after Clear filters", async ({
      page,
      mintedUser,
    }) => {
      const older = await holdTagRemovalUntilTheListIsEmpty(page, mintedUser, (route, upstream) =>
        route.fulfill({ response: upstream }),
      );
      await emptyOn(page, "no_match").getByRole("button", { name: "Clear filters" }).click();
      await expect(rowsOn(page)).toHaveCount(3);
      await rowOf(page, "ONLY TAG B").getByRole("checkbox").click();
      await excludeWithBalanceWarning(page, "ONLY TAG B");

      await releaseSuccess(page, older.release);
      await expect(selectedOn(page)).toHaveText("1 row selected");
      await expect(rowOf(page, "ONLY TAG B").getByRole("checkbox")).toBeChecked();
      await expect(warningOn(page)).toHaveCount(1);
      await expect(warningOn(page)).toContainText(BALANCE_DELAYED);
    });

    test("a dropped answer of the latest action still shows its warning above the empty list", async ({
      page,
      mintedUser,
    }) => {
      const latest = await holdTagRemovalUntilTheListIsEmpty(page, mintedUser);
      await expect(warningOn(page)).toHaveCount(0);

      await releaseAndRefresh(page, latest.release);
      await expect(warningOn(page)).toHaveCount(1);
      await expect(warningOn(page)).toContainText(NO_RESULT);
      const warningBox = await warningOn(page).boundingBox();
      const emptyBox = await emptyOn(page, "no_match").boundingBox();
      expect(warningBox?.y).toBeLessThan(emptyBox?.y ?? 0);
    });

    test("a late HTTP 200 of the latest action clears the selection when the same rows return", async ({
      page,
      mintedUser,
    }) => {
      const latest = await holdTagRemovalUntilTheListIsEmpty(page, mintedUser, (route, upstream) =>
        route.fulfill({ response: upstream }),
      );
      await latest.returnBothRows();

      await releaseSuccess(page, latest.release);
      await expect(rowsOn(page)).toHaveCount(2);
      await expect(selectedOn(page)).toHaveCount(0);
      await expect(warningOn(page)).toHaveCount(0);
    });
  });

  test("bulk Tags validates invalid Tag names client-side without calling the API and accepts a 101-character Tag", async ({
    page,
    mintedUser,
  }) => {
    addBulkFixtures(mintedUser.id);
    await signInWithLink(stack, page, mintedUser.email);
    await page.goto("/transactions");
    await expect(rowsOn(page)).toHaveCount(4);

    const bulkUpdateCalls: string[] = [];
    page.on("request", (request) => {
      if (
        /\/trpc\/transactions\.updateBulk/.test(request.url()) &&
        request.method() !== "OPTIONS"
      ) {
        bulkUpdateCalls.push(request.url());
      }
    });

    const bulkBar = page.locator('[data-slot="table-bulk-bar"]');
    await selectNamedRows(page, "MANUAL GROCERY");
    await bulkBar.getByTestId("bulk-tags-trigger").click();

    await page.getByTestId("bulk-tags-input").fill("\u200B");
    await page.getByTestId("bulk-tags-apply").click();
    await expect(page.locator('[data-slot="bulk-tags-validation-error"]')).toHaveText(
      "Enter a tag name with at least one visible character.",
    );
    expect(bulkUpdateCalls).toEqual([]);

    const longTagName = `LongUiTag-${"a".repeat(91)}`;
    expect(longTagName.length).toBe(101);
    await page.getByTestId("bulk-tags-input").fill(longTagName);
    await expect(page.locator('[data-slot="bulk-tags-validation-error"]')).toHaveCount(0);
    await page.getByTestId("bulk-tags-apply").click();
    await expect(bulkBar).toHaveCount(0);
    expect(bulkUpdateCalls).toHaveLength(1);
  });

  test("dismissing the Delete dialog with Cancel or Escape returns focus to the visible Delete button on desktop and mobile", async ({
    page,
    mintedUser,
  }) => {
    addBulkFixtures(mintedUser.id);
    await signInWithLink(stack, page, mintedUser.email);

    // Desktop (1440px)
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/transactions");
    await expect(rowOf(page, "MANUAL GROCERY")).toBeVisible();
    await selectNamedRows(page, "MANUAL GROCERY");

    const desktopBar = page.locator('[data-slot="table-bulk-bar"]');
    const desktopDelete = desktopBar.getByTestId("bulk-action-delete");
    const confirmDialog = page.getByTestId("bulk-delete-confirm-dialog");

    await desktopDelete.click();
    await expect(confirmDialog).toBeVisible();
    await page.getByTestId("bulk-delete-cancel").click();
    await expect(confirmDialog).toHaveCount(0);
    await expect(desktopDelete).toBeFocused();

    await desktopDelete.click();
    await expect(confirmDialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(confirmDialog).toHaveCount(0);
    await expect(desktopDelete).toBeFocused();

    // Mobile (390px)
    await page.setViewportSize({ width: 390, height: 844 });
    const mobileBar = page.locator('[data-slot="mobile-table-bulk-bar"]');
    const mobileDelete = mobileBar.getByTestId("bulk-action-delete");
    await expect(mobileDelete).toBeVisible();

    await mobileDelete.click();
    await expect(confirmDialog).toBeVisible();
    await page.getByTestId("bulk-delete-cancel").click();
    await expect(confirmDialog).toHaveCount(0);
    await expect(mobileDelete).toBeFocused();

    await mobileDelete.click();
    await expect(confirmDialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(confirmDialog).toHaveCount(0);
    await expect(mobileDelete).toBeFocused();
  });

  test("pressing Back while the Delete dialog is open moves focus to the Transactions heading instead of BODY on desktop and mobile", async ({
    page,
    mintedUser,
  }) => {
    addBulkFixtures(mintedUser.id);
    await signInWithLink(stack, page, mintedUser.email);

    const confirmDialog = page.getByTestId("bulk-delete-confirm-dialog");
    const heading = page.locator('[data-slot="transactions-heading"]');

    // Desktop (1440px): filter Posted -> select row -> open Delete -> browser Back
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/transactions");
    await expect(rowsOn(page)).toHaveCount(4);

    await page.locator('[data-filter-trigger="status"]').click();
    await page.getByRole("checkbox", { name: "Posted" }).click();
    await page.keyboard.press("Escape");
    await expect(page).toHaveURL(/status=posted/);
    await expect(rowsOn(page)).toHaveCount(3);

    const desktopBar = page.locator('[data-slot="table-bulk-bar"]');
    await rowOf(page, "MANUAL GROCERY").getByRole("checkbox").click();
    await expect(desktopBar).toBeVisible();
    await desktopBar.getByTestId("bulk-action-delete").click();
    await expect(confirmDialog).toBeVisible();
    await expect(page.getByTestId("bulk-delete-cancel")).toBeFocused();

    await page.goBack();
    await expect(page).toHaveURL(/\/transactions$/);
    await expect(confirmDialog).toHaveCount(0);
    await expect(desktopBar).toHaveCount(0);
    await expect(heading).toBeFocused();
    expect(await page.evaluate(() => document.activeElement?.tagName ?? "")).toBe("H1");

    // Mobile (390px): filter Posted -> select card -> open Delete -> browser Back
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/transactions");
    const cards = page.locator('[data-slot="transaction-card"]');
    await expect(cards).toHaveCount(4);

    await page.locator('[data-filter-trigger="status"]').click();
    await page.getByRole("checkbox", { name: "Posted" }).click();
    await page.keyboard.press("Escape");
    await expect(page).toHaveURL(/status=posted/);
    await expect(cards).toHaveCount(3);

    const mobileBar = page.locator('[data-slot="mobile-table-bulk-bar"]');
    await cards.filter({ hasText: "MANUAL GROCERY" }).getByRole("checkbox").click();
    await expect(mobileBar).toBeVisible();
    await mobileBar.getByTestId("bulk-action-delete").click();
    await expect(confirmDialog).toBeVisible();
    await expect(page.getByTestId("bulk-delete-cancel")).toBeFocused();

    await page.goBack();
    await expect(page).toHaveURL(/\/transactions$/);
    await expect(confirmDialog).toHaveCount(0);
    await expect(mobileBar).toHaveCount(0);
    await expect(heading).toBeFocused();
    expect(await page.evaluate(() => document.activeElement?.tagName ?? "")).toBe("H1");
  });

  test("bulk Exclude refetches each affected query once without duplicate reads", async ({
    page,
    mintedUser,
  }) => {
    addBulkFixtures(mintedUser.id);
    await signInWithLink(stack, page, mintedUser.email);
    await page.goto("/transactions");
    await expect(rowOf(page, "MANUAL GROCERY")).toBeVisible();
    await page.waitForLoadState("networkidle");

    const called = doorsCalled(page);
    const bulkBar = page.locator('[data-slot="table-bulk-bar"]');
    await selectNamedRows(page, "MANUAL GROCERY");
    await bulkBar.getByTestId("bulk-action-exclude").click();
    await expect(bulkBar).toHaveCount(0);
    await expect(cellOf(page, "MANUAL GROCERY", "status")).toHaveText(LEFT_OUT_WORD);
    await page.waitForLoadState("networkidle");

    const countOf = (door: string) => called.filter((name) => name === door).length;
    expect(countOf("transactions.exclude")).toBe(1);
    expect(countOf("transactions.list")).toBe(1);
    expect(countOf("tags.list")).toBe(1);
    expect(countOf("accounts.list")).toBe(1);
  });

  test("selecting 201 rows shows the ceiling sentence, disables actions, and makes no mutation request", async ({
    page,
    mintedUser,
  }) => {
    addBulkCeilingRows(mintedUser.id);
    await signInWithLink(stack, page, mintedUser.email);
    await page.goto("/transactions");
    await expect(rowsOn(page).first()).toBeVisible();

    const listed = await scrollThrough(
      page,
      '[data-table-id="transactions"] [data-slot="data-table-scroll"]',
      '[data-table-id="transactions"] [data-slot="data-table-row"]',
    );
    expect(listed).toHaveLength(201);

    const bulkMutations: string[] = [];
    page.on("request", (request) => {
      if (/\/trpc\/transactions\.(updateBulk|exclude|delete)/.test(request.url())) {
        bulkMutations.push(request.url());
      }
    });

    await selectAllRows(page, 201);
    const bulkBar = page.locator('[data-slot="table-bulk-bar"]');
    await expect(bulkBar).toBeVisible();
    await expect(bulkBar.locator('[data-slot="table-bulk-count"]')).toHaveText("201 rows selected");
    await expect(bulkBar.locator('[data-slot="bulk-ceiling"]')).toHaveText(
      "Select at most 200 transactions for one action.",
    );
    await expect(bulkBar.getByTestId("bulk-category-disabled")).toBeDisabled();
    await expect(bulkBar.getByTestId("bulk-tags-trigger")).toBeDisabled();
    await expect(bulkBar.getByTestId("bulk-action-exclude")).toBeDisabled();
    await expect(bulkBar.getByTestId("bulk-action-delete")).toBeDisabled();
    expect(bulkMutations).toEqual([]);
  });

  test("at 390px selecting a card opens the mobile bulk bar with no horizontal overflow", async ({
    page,
    mintedUser,
  }) => {
    addBulkFixtures(mintedUser.id);
    await page.setViewportSize({ width: 390, height: 844 });
    await signInWithLink(stack, page, mintedUser.email);
    await page.goto("/transactions");
    const firstCard = page.locator('[data-slot="transaction-card"]').first();
    await expect(firstCard).toBeVisible();
    await selectRows(page, [firstCard.getByRole("checkbox")]);
    const mobileBar = page.locator('[data-slot="mobile-table-bulk-bar"]');
    await expect(mobileBar).toBeVisible();
    await expect(mobileBar.locator('[data-slot="mobile-table-bulk-count"]')).toHaveText(
      "1 row selected",
    );
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
    await mobileBar.getByTestId("mobile-table-bulk-clear").click();
    await expect(mobileBar).toHaveCount(0);
  });

  for (const theme of ["light", "dark"] as const) {
    async function prepareAxe(page: Page, user: { readonly id: string; readonly email: string }) {
      addRows(
        user.id,
        [
          { raw: "RAW SHOP", display: "Corner shop", amount: -1250, manual: true },
          { raw: "RAW SALARY", amount: 325000, synthetic: true },
          { raw: "RAW WAITING", amount: -700, status: "pending" },
          { raw: "RAW HELD", amount: null, status: "needs_review" },
        ],
        "2026-10-02",
      );
      await page.addInitScript((value) => localStorage.setItem("theme", value), theme);
      await signInWithLink(stack, page, user.email);
    }

    for (const [state, width, path, ready] of [
      ["rows", 1440, `/transactions?${MONTH}`, '[data-slot="data-table-row"]'],
      ["cards", 390, `/transactions?${MONTH}`, '[data-slot="transaction-card"]'],
      [
        "filter chips",
        1440,
        `/transactions?${MONTH}&currency=GBP&flowType=uncategorised`,
        '[data-slot="flow-type-chip"]',
      ],
      ["search results", 1440, `/transactions?${MONTH}&q=SHOP`, '[data-filter-chip="search"]'],
      ["an empty result", 1440, `/transactions?status=${LEFT_OUT}`, '[data-variant="no_match"]'],
    ] as const) {
      test(`axe finds nothing in ${state} in ${theme}`, async ({ page, mintedUser }) => {
        await prepareAxe(page, mintedUser);
        await page.setViewportSize({ width, height: 900 });
        await page.goto(path);
        await expect(page.locator(ready).first()).toBeVisible();
        await expect(page.locator("html")).toHaveClass(new RegExp(theme));
        const { violations } = await new AxeBuilder({ page }).analyze();
        expect([width, path, violations]).toEqual([width, path, []]);
      });
    }

    test(`axe finds nothing in the bulk bar and confirm dialog in ${theme}`, async ({
      page,
      mintedUser,
    }) => {
      await prepareAxe(page, mintedUser);
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(`/transactions?${MONTH}`);
      await expect(rowOf(page, "Corner shop")).toBeVisible();
      await expect(page.locator("html")).toHaveClass(new RegExp(theme));
      await selectNamedRows(page, "Corner shop");
      await expect(page.locator('[data-slot="table-bulk-bar"]')).toBeVisible();
      const bulkAxe = await new AxeBuilder({ page }).analyze();
      expect(["bulk-bar", theme, bulkAxe.violations]).toEqual(["bulk-bar", theme, []]);

      await page.locator('[data-slot="table-bulk-bar"]').getByTestId("bulk-action-delete").click();
      const confirmDialog = page.getByTestId("bulk-delete-confirm-dialog");
      await expect(confirmDialog).toBeVisible();
      await expect(confirmDialog).toHaveCSS("opacity", "1");
      const dialogAxe = await new AxeBuilder({ page }).analyze();
      expect(["confirm-dialog", theme, dialogAxe.violations]).toEqual([
        "confirm-dialog",
        theme,
        [],
      ]);
    });
  }
});

test.describe("B09/S5", { tag: "@lane:a" }, () => {
  test.describe.configure({ timeout: 90000 });
  const sheet = (page: Page) => page.locator('[data-slot="transaction-sheet"]');
  const files = (page: Page) => page.locator('[data-slot="transaction-files"]');
  const issues = new WeakMap<Page, string[]>();
  test.beforeEach(({ page }) => {
    const errors: string[] = [];
    issues.set(page, errors);
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error" && !message.text().includes("412 (Precondition Failed)"))
        errors.push(message.text());
    });
  });
  test.afterEach(({ page }) => expect(issues.get(page)).toEqual([]));
  const check = async (page: Page) => {
    const { violations } = await new AxeBuilder({ page }).analyze();
    expect(violations).toEqual([]);
  };
  const beforeSheet = async (page: Page, email: string) => {
    await signInWithLink(stack, page, email);
    const id = z.guid().parse(storedIds(email, "2026-10-01", "2026-10-31")[0]);
    await page.goto(`/transactions?${MONTH}&sheet=transaction&id=${id}`);
    await expect(sheet(page)).toBeVisible();
    return id;
  };

  test("manual form loads only on demand and saves a signed amount", async ({
    page,
    mintedUser,
  }) => {
    addRows(mintedUser.id, [{ raw: "City bakery", amount: -800 }]);
    await signInWithLink(stack, page, mintedUser.email);
    const scripts: Promise<string>[] = [];
    page.on("response", (response) => {
      if (response.request().resourceType() === "script") scripts.push(response.text());
    });
    const loaded = async () =>
      (await Promise.all(scripts)).some((source) =>
        source.includes('"data-slot":"create-transaction-sheet"'),
      );
    await page.goto(`/transactions?${MONTH}`);
    await expect(rowOf(page, "City bakery")).toBeVisible();
    await page.waitForLoadState("networkidle");
    expect(await loaded()).toBe(false);
    await page.getByRole("button", { name: "Add transaction" }).click();
    await expect(page).toHaveURL(/sheet=transaction-create/);
    const form = page.locator('[data-slot="create-transaction-sheet"]');
    await expect(form).toBeVisible();
    expect(await loaded()).toBe(true);
    await form.getByLabel("Description").fill("Market flowers");
    await form.getByLabel("Amount (GBP)").fill("-16.80");
    await form.getByLabel("Booked date").fill("2026-10-23");
    await form.getByLabel("Notes").fill("Autumn bouquet");
    await check(page);
    await captureNamed(page, "transactions--sheet-transaction-create");
    await form.getByRole("button", { name: "Save transaction" }).click();
    await expect(page).not.toHaveURL(/sheet=/);
    await expect(rowOf(page, "Market flowers")).toContainText("16.80");
  });

  test("I1 guard, stale banner, Split count and clearing Splits", async ({ page, mintedUser }) => {
    addRows(mintedUser.id, [{ raw: "Market basket", amount: -4800, manual: true }]);
    const row = z.guid().parse(storedIds(mintedUser.email, "2026-10-01", "2026-10-31")[0]);
    const [first, second] = [crypto.randomUUID(), crypto.randomUUID()].sort();
    runPsql(
      stack.dbUrl,
      `UPDATE public.transactions SET splits_stale=true, base_amount_minor=amount_minor, base_currency=currency,fx_rate=1,fx_rate_date=effective_date WHERE id='${row}';
    INSERT INTO public.transaction_splits(id,space_id,transaction_id,category_id,amount_minor,currency,flow_type,note)
    SELECT part.id::uuid,t.space_id,t.id,t.category_id,part.amount,t.currency,c.flow_type_default,part.note
    FROM public.transactions t JOIN public.categories c ON c.id=t.category_id
    CROSS JOIN (VALUES ('${first}',-3200,'Fruit and vegetables'),('${second}',-1600,'Bread')) part(id,amount,note)
    WHERE t.id='${row}';`,
    );
    const called = doorsCalled(page);
    await beforeSheet(page, mintedUser.email);
    const detail = sheet(page);
    await expect(detail).toContainText("Splits need review");
    await expect(detail).toContainText("This override applies to every split.");
    const saved = detail.locator('[data-slot="split-rows"]');
    await expect(saved.getByRole("listitem")).toHaveCount(2);
    await expect(saved).toContainText("Groceries");
    await expect(saved).toContainText("−£32.00");
    await expect(saved).toContainText("−£16.00");
    await expect(saved).toContainText("Fruit and vegetables");
    await expect(saved.locator('[data-slot="flow-type-chip"]')).toHaveCount(2);
    await captureNamed(page, "transactions--state-splits_stale");
    await detail.getByRole("button", { name: "Edit splits" }).click();
    const editor = detail.locator('[data-slot="split-editor"]');
    const amounts = editor.getByLabel("Amount (GBP)");
    const save = editor.getByRole("button", { name: "Save splits" });
    await amounts.first().fill("-32.00");
    await amounts.last().fill("-16.00");
    await editor.locator('[data-placement="sheet"]').last().click();
    await page
      .getByRole("option", { name: /^Rent\b/ })
      .first()
      .click();
    await expect(save).toBeEnabled();
    await check(page);
    await captureNamed(page, "transactions--state-split_balanced");
    await amounts.last().fill("-12.00");
    await expect(save).toBeDisabled();
    await expect(editor).toContainText("Difference");
    const figures = editor.locator('[data-slot="amount"]');
    await expect(figures.locator('[aria-hidden="true"]')).toHaveText(["−£48.00", "−£4.00"]);
    await expect(figures.locator(".sr-only")).toHaveText(["minus £48.00", "minus £4.00"]);
    await captureNamed(page, "transactions--state-split_unbalanced");
    await amounts.last().fill("0");
    await expect(save).toBeDisabled();
    await editor.getByRole("button", { name: "Remove split 2" }).click();
    await amounts.first().fill("-48.00");
    await expect(save).toBeDisabled();
    expect(called.filter((path) => path.includes("transactions.split"))).toEqual([]);
    await editor.getByRole("button", { name: "Clear category" }).click();
    await expect(editor).toContainText("Choose a Category");
    await editor.getByRole("button", { name: "Add split" }).click();
    await amounts.first().fill("-32.00");
    await amounts.last().fill("-16.00");
    await save.click();
    await expect(editor).toHaveCount(0);
    await expect(detail).not.toContainText("Splits need review");
    await expect(saved.getByRole("listitem")).toHaveCount(2);
    await expect(saved).not.toContainText("Groceries");
    await expect(saved).toContainText("Uncategorised");
    await expect(detail).toContainText("2 splits");
    await expect(cellOf(page, "Market basket", "category")).toContainText("2 splits");
    await detail.getByRole("button", { name: "Edit splits" }).click();
    await editor.getByRole("button", { name: "Clear splits" }).click();
    await expect(detail.getByRole("button", { name: "Split transaction" })).toBeVisible();
    await expect(cellOf(page, "Market basket", "category")).toContainText("Groceries");
  });

  test("the browser signs the upload and download, removal needs confirmation", async ({
    page,
    mintedUser,
  }) => {
    addRows(mintedUser.id, [{ raw: "Station café", amount: -940, manual: true }]);
    const row = z.guid().parse(storedIds(mintedUser.email, "2026-10-01", "2026-10-31")[0]);
    runPsql(
      stack.dbUrl,
      `UPDATE public.transactions SET base_amount_minor=amount_minor, base_currency=currency, fx_rate=1, fx_rate_date=effective_date WHERE id='${row}'`,
    );
    await beforeSheet(page, mintedUser.email);
    const requests: string[] = [];
    page.on("request", (request) => {
      if (request.method() !== "OPTIONS")
        requests.push(request.method() + " " + new URL(request.url()).pathname);
    });
    const panel = files(page);
    await panel.locator('input[type="file"]').setInputFiles({
      name: "receipt.pdf",
      mimeType: "application/pdf",
      buffer: await receiptPdf(),
    });
    const download = panel.getByRole("link", { name: "Open receipt 1" });
    await expect(download).toHaveAttribute(
      "href",
      /\/storage\/v1\/object\/sign\/vault\/.+\/attachments\/.+\.pdf\?token=/,
    );
    expect(
      requests.filter(
        (path) => path.includes("/upload/sign/") || path.includes("transactions.attach"),
      ),
    ).toEqual([
      expect.stringMatching(/^POST .*\/upload\/sign\/vault\/[\da-f-]+\/uploads\/[\da-f-]+$/),
      expect.stringMatching(/^PUT .*\/upload\/sign\/vault\/[\da-f-]+\/uploads\/[\da-f-]+$/),
      expect.stringContaining("transactions.attach"),
    ]);
    await panel.scrollIntoViewIfNeeded();
    await check(page);
    await captureNamed(page, "transactions--state-attachments");
    await panel.getByRole("button", { name: "Remove" }).click();
    const confirm = page.getByRole("dialog", { name: "Remove attachment?" });
    await expect(confirm).toContainText("Station café");
    await expect(download).toBeAttached();
    await confirm.getByRole("button", { name: "Remove", exact: true }).click();
    await expect(download).toHaveCount(0);
  });

  test("other@ sees only their own sheet and no owner attachment", async ({ page }) => {
    await beforeSheet(page, OTHER);
    await expect(sheet(page)).toContainText("BUCHHANDLUNG AM MARKT");
    await expect(files(page).getByRole("link")).toHaveCount(0);
    await files(page).scrollIntoViewIfNeeded();
    await captureNamed(page, "transactions--state-attachments--as-other");
  });
});
