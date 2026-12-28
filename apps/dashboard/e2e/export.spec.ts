import { execFileSync } from "node:child_process";
import { join } from "node:path";

import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, type Route } from "@playwright/test";
import { z } from "zod";

import { lane } from "./lane";
import { runPsql, signInWithLink, test } from "./sign-in";

const stack = lane();
const OWNER = "owner@sumdoor.localhost";
const OTHER = "other@sumdoor.localhost";
const MONTH = "/transactions?from=2026-10-01&to=2026-10-31";
const MISSING = "00000000-0000-4000-8909-000000000005";

const ACCOUNT = "00000000-0000-4000-8002-000000000001";
const ROW = "00000000-0000-4000-8003-000000000712";
const sql = (statement: string) => runPsql(stack.dbUrl, statement);
const listAction = (page: Page) => page.getByRole("button", { name: "Export", exact: true });
const drawer = (page: Page) => page.locator('[data-slot="export-sheet"]');
const START = /\/trpc\/export\.transactions/;
const STATUS = /\/trpc\/job\.status/;
const Job = z.object({
  result: z.object({ data: z.object({ json: z.object({ jobId: z.uuid() }) }) }),
});

async function storage(path: string, method: "POST" | "DELETE") {
  const response = await fetch(new URL("/storage/v1/object/vault/" + path, stack.supabase), {
    method,
    headers: { apikey: stack.secretKey, "content-type": "application/zip" },
    body: method === "POST" ? execFileSync("zip", ["-q", "-", "-"], { input: "[]" }) : null,
  });
  await response.body?.cancel();
  expect(response.ok).toBe(true);
}

async function removeExport(jobId: string) {
  const id = z.uuid().parse(jobId);
  const path = sql(`SELECT path FROM public.exports WHERE id = '${id}' AND status = 'completed'`);
  if (path) await storage(path, "DELETE");
  expect(sql(`DELETE FROM public.exports WHERE id = '${id}' RETURNING id`)).toBe(id);
}

async function startExport(page: Page, verify: (id: string) => Promise<void>) {
  const [response] = await Promise.all([
    page.waitForResponse((res) => START.test(res.url()) && res.request().method() === "POST"),
    page.getByRole("button", { name: "Start export" }).click(),
  ]);
  expect(response.status()).toBe(200);
  const { jobId } = Job.parse(await response.json()).result.data.json;
  try {
    await expect(page).toHaveURL(
      (url) => url.searchParams.get("sheet") === "export" && url.searchParams.get("id") === jobId,
    );
    await expect(drawer(page)).toContainText("Completed");
    await verify(jobId);
  } finally {
    await removeExport(jobId);
  }
}

async function editAndRestore(page: Page) {
  const snapshot = () => sql(`SELECT to_jsonb(t) FROM public.transactions t WHERE id = '${ROW}'`);
  const original = snapshot();
  expect(JSON.parse(original)).toMatchObject({
    notes: null,
    locked_fields: [],
    splits_stale: false,
  });
  const splits = () =>
    sql(
      `SELECT count(*),count(distinct category_id),sum(amount_minor) FROM public.transaction_splits WHERE transaction_id = '${ROW}'`,
    );
  expect(splits()).toBe("0|0|");
  const trigger = page.locator(`[data-row-id="${ROW}"]`).getByTestId("table-row-open");
  await trigger.press("Enter");
  const detail = page.locator('[data-slot="transaction-sheet"]');
  await expect(detail).toHaveAttribute("data-transaction-id", ROW);
  try {
    await detail.getByLabel("Notes", { exact: true }).fill("Market visit");
    await detail.getByRole("button", { name: "Save notes" }).click();
    await expect(detail).toContainText("Locked: Notes");
    expect(JSON.parse(snapshot())).toMatchObject({ notes: "Market visit" });
    await detail.getByRole("button", { name: "Split transaction" }).click();
    const editor = detail.locator('[data-slot="split-editor"]');
    await editor.locator('[data-placement="sheet"]').last().click();
    await page
      .getByRole("option", { name: /^Rent\b/ })
      .first()
      .click();
    const amounts = editor.getByLabel("Amount (GBP)");
    const save = editor.getByRole("button", { name: "Save splits" });
    await amounts.first().fill("-50.00");
    await expect(save).toBeDisabled();
    await amounts.last().fill("-25.45");
    await save.click();
    await expect(detail.locator('[data-slot="split-rows"]').getByRole("listitem")).toHaveCount(2);
    expect(splits()).toBe("2|2|-7545");
    await page.keyboard.press("Escape");
    await expect(trigger).toBeFocused();
  } finally {
    sql(`BEGIN;
      DELETE FROM public.transaction_splits WHERE transaction_id = '${ROW}';
      UPDATE public.transactions SET notes = null, locked_fields = '{}', splits_stale = false WHERE id = '${ROW}';
      COMMIT;`);
    expect(snapshot()).toEqual(original);
    expect(splits()).toBe("0|0|");
  }
}

const FIXED_EXPIRY = "2026-11-07T00:00:00.000Z";
const examples = [
  { status: "pending", word: "Queued", id: "00000000-0000-4000-8909-000000000001" },
  { status: "running", word: "In progress", id: "00000000-0000-4000-8909-000000000002" },
  { status: "completed", word: "Completed", id: "00000000-0000-4000-8909-000000000003" },
  { status: "failed", word: "Failed", id: "00000000-0000-4000-8909-000000000004" },
] as const;
type Example = (typeof examples)[number];

async function withExport({ id, status }: Example, read: () => Promise<void>) {
  const completed = status === "completed";
  const path = sql(`INSERT INTO public.exports
    (id, space_id, kind, status, delimiter, transaction_ids, row_count, completed_at)
    SELECT '${id}', space_id, 'transactions', '${status}', 'comma', ARRAY[id],
      ${completed ? "1, timestamptz '2026-10-31 00:01:00+00'" : "null, null"}
    FROM public.transactions WHERE id = '${ROW}' RETURNING path`);
  try {
    expect(path).toContain("/exports/" + id + ".zip");
    if (completed) await storage(path, "POST");
    await read();
  } finally {
    await removeExport(id);
  }
}

async function fixedExpiry(route: Route) {
  if (route.request().method() === "OPTIONS") return route.continue();
  const response = await route.fetch();
  expect(response.status()).toBe(200);
  const body = await response.text();
  const fixed = body.replace(/"expiresAt":"[^"]+"/, '"expiresAt":"' + FIXED_EXPIRY + '"');
  expect(fixed).not.toBe(body);
  await route.fulfill({ response, body: fixed });
}

async function capture(page: Page, name: string) {
  const control = page.locator(
    name === "dialog" ? '[data-slot="dialog-content"]' : '[data-slot="drawer-content"]',
  );
  await expect(control).toBeVisible();
  await page.mouse.move(0, 0);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.evaluate(() => document.fonts.ready);
  for (const theme of ["light", "dark"]) {
    await page.evaluate((theme) => {
      localStorage.setItem("theme", theme);
      document.documentElement.classList.remove("light", "dark");
      document.documentElement.classList.add(theme);
      document.documentElement.style.colorScheme = theme;
    }, theme);
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 });
      if (name !== "dialog")
        await expect
          .poll(() => control.evaluate((node) => node.getBoundingClientRect().right))
          .toBe(width);
      if (!name.endsWith("--as-other")) {
        const rows = page.locator(
          width === 390 ? '[data-slot="transaction-card"]' : '[data-slot="data-table-row"]',
        );
        await expect(rows.first()).toBeVisible();
      }
      await page.evaluate(
        () =>
          new Promise<void>((done) =>
            requestAnimationFrame(() => requestAnimationFrame(() => done())),
          ),
      );
      const bytes = await page.screenshot({
        animations: "disabled",
        path: join(
          import.meta.dirname,
          "screens",
          "transactions--state-export-" + name + "__" + theme + "__" + width + ".png",
        ),
      });
      expect(bytes.length).toBeLessThanOrEqual(300000);
      const { violations } = await new AxeBuilder({ page }).analyze();
      expect(violations).toEqual([]);
    }
  }
}

async function expired(page: Page, id: string, name: string) {
  const [response] = await Promise.all([
    page.waitForResponse((res) => STATUS.test(res.url()) && res.request().method() === "GET"),
    page.goto(MONTH + "&sheet=export&id=" + id),
  ]);
  expect(response.status()).toBe(403);
  expect(await response.json()).toMatchObject({ error: { json: { data: { code: "FORBIDDEN" } } } });
  await expect(drawer(page)).toContainText("Expired");
  await expect(drawer(page).getByRole("link", { name: "Download" })).toHaveCount(0);
  await capture(page, name);
}

test.describe("Transaction exports", { tag: "@lane:c" }, () => {
  test.describe.configure({ timeout: 90000 });
  const issues = new WeakMap<Page, string[]>();
  test.beforeEach(({ page }) => {
    const errors: string[] = [];
    issues.set(page, errors);
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => {
      if (message.type() !== "error") return;
      if (
        STATUS.test(message.location().url) &&
        message.text() ===
          "Failed to load resource: the server responded with a status of 403 (Forbidden)"
      )
        return;
      errors.push(message.text());
    });
  });
  test.afterEach(({ page }) => expect(issues.get(page)).toEqual([]));

  test("the owner filters October, edits and splits a row, then downloads that month", async ({
    page,
  }) => {
    await signInWithLink(stack, page, OWNER);
    await page.goto("/transactions");
    await page.waitForLoadState("networkidle");
    await page.locator('[data-filter-trigger="period"]').click();
    await page.getByLabel("From date").fill("2026-10-01");
    await expect(page).toHaveURL(/from=2026-10-01/);
    await page.getByLabel("To date").fill("2026-10-31");
    await page.keyboard.press("Escape");
    await expect(page.locator('[data-filter-chip="period"]')).toHaveText(
      "1 Oct 2026 to 31 Oct 2026",
    );
    await page.locator('[data-filter-trigger="account"]').click();
    await page.getByRole("checkbox", { name: "Everyday account" }).click();
    await page.keyboard.press("Escape");
    await expect(page.locator('[data-filter-chip="account"]')).toContainText("Everyday account");
    const rows = page.locator('[data-slot="data-table-row"]');
    await expect(rows).toHaveCount(8);
    const ids = await rows.evaluateAll((nodes) =>
      nodes.map((node) => node.getAttribute("data-row-id")),
    );
    await editAndRestore(page);
    await expect(page).not.toHaveURL(/sheet=/);
    await expect(page.locator('[data-slot="transaction-sheet"]')).toHaveCount(0);
    await page.reload();
    await page.waitForLoadState("networkidle");
    await expect(rows).toHaveCount(8);
    await listAction(page).click();
    await expect(page.getByRole("radio", { name: /Comma/ })).toBeChecked();
    await page.getByRole("radio", { name: /Semicolon/ }).click();
    await startExport(page, async (id) => {
      await expect(drawer(page)).toContainText("8 transactions");
      const link = drawer(page).getByRole("link", { name: "Download" });
      const signed = await link.getAttribute("href");
      expect(signed).toContain("/storage/v1/object/sign/vault/");
      expect(signed).toContain("/exports/" + id + ".zip?");
      const [download] = await Promise.all([page.waitForEvent("download"), link.click()]);
      expect(download.url()).toBe(signed);
      const path = await download.path();
      const read = (...args: string[]) => execFileSync("unzip", args, { encoding: "utf8" });
      read("-t", path);
      expect(read("-Z1", path).split("\n")).toEqual(
        expect.arrayContaining(["transactions.csv", "transactions.json"]),
      );
      expect(read("-p", path, "transactions.csv")).toMatch(/^id;effective_date;/);
      const records = z
        .array(z.object({ id: z.uuid(), account_id: z.uuid(), effective_date: z.iso.date() }))
        .parse(JSON.parse(read("-p", path, "transactions.json")));
      expect(records.map((record) => record.id)).toEqual(ids);
      for (const record of records) {
        expect(record.account_id).toBe(ACCOUNT);
        expect(record.effective_date).toMatch(/^2026-10-/);
      }
      await page.goto("/?sheet=export&id=" + id);
      await expect(drawer(page)).toContainText("8 transactions");
      await expect(drawer(page).getByRole("link", { name: "Download" })).toBeVisible();
    });
  });

  test("the export sheet loads only on demand and a missing export looks expired", async ({
    page,
  }) => {
    await signInWithLink(stack, page, OWNER);
    const scripts: Promise<string>[] = [];
    page.on("response", (response) => {
      if (response.request().resourceType() === "script") scripts.push(response.text());
    });
    const loaded = async () =>
      (await Promise.all(scripts)).some((source) => source.includes('"data-slot":"export-sheet"'));
    await page.goto("/transactions");
    await expect(page.locator('[data-slot="data-table-row"]').first()).toBeVisible();
    await page.waitForLoadState("networkidle");
    expect(await loaded()).toBe(false);
    await expired(page, MISSING, "expired");
    await expect(page.locator('[data-slot="drawer-content"]:focus-within')).toBeVisible();
    expect(await loaded()).toBe(true);
    await page.keyboard.press("Escape");
    await expect(page).not.toHaveURL(/sheet=/);
  });

  test("the dialog names both delimiters and Escape returns to Export", async ({ page }) => {
    await signInWithLink(stack, page, OWNER);
    await page.goto(MONTH);
    await page.waitForLoadState("networkidle");
    await listAction(page).press("Enter");
    await expect(page.getByRole("radio", { name: /Comma/ })).toBeChecked();
    await expect(page.getByRole("radio", { name: /Semicolon/ })).not.toBeChecked();
    await capture(page, "dialog");
    await page.keyboard.press("Escape");
    await expect(listAction(page)).toBeFocused();
  });

  for (const example of examples) {
    test("the owner sees " + example.status, async ({ page }) => {
      await signInWithLink(stack, page, OWNER);
      await withExport(example, async () => {
        await page.route(STATUS, fixedExpiry);
        try {
          await page.goto(MONTH + "&sheet=export&id=" + example.id);
          await expect(drawer(page)).toContainText(example.word);
          if (example.status === "completed") {
            await expect(drawer(page)).toContainText("one transaction");
            await expect(drawer(page)).toContainText("7 November 2026 at 00:00");
          }
          if (example.status === "failed") {
            await expect(drawer(page).getByRole("link")).toHaveAttribute("href", "/transactions");
            await expect(
              drawer(page).getByRole("button", { name: "Start a new export" }),
            ).toBeVisible();
          }
          await capture(page, example.status);
        } finally {
          await page.unroute(STATUS, fixedExpiry);
        }
      });
    });
  }

  test("other@ sees an expired link for the owner's completed export", async ({ page }) => {
    await signInWithLink(stack, page, OTHER);
    await withExport(examples[2], async () => {
      await expired(page, examples[2].id, "expired--as-other");
      await expect(page.locator(`[data-row-id="${ROW}"]`)).toHaveCount(0);
    });
  });

  test("the sheet follows a running job to failure and stops polling", async ({ page }) => {
    await signInWithLink(stack, page, OWNER);
    await page.clock.install();
    const example = examples[0];
    await withExport(example, async () => {
      let calls = 0;
      page.on("request", (request) => {
        if (STATUS.test(request.url()) && request.method() === "GET") calls++;
      });
      await page.goto(MONTH + "&sheet=export&id=" + example.id);
      await expect(drawer(page)).toContainText("Queued");
      sql(`UPDATE public.exports SET status='running' WHERE id='${example.id}'`);
      await expect(drawer(page)).toContainText("In progress", { timeout: 10000 });
      sql(`UPDATE public.exports SET status='failed' WHERE id='${example.id}'`);
      await expect(drawer(page)).toContainText("Failed", { timeout: 10000 });
      const atFailure = calls;
      await page.clock.fastForward(10000);
      expect(calls).toBe(atFailure);
      await drawer(page).getByRole("button", { name: "Start a new export" }).click();
      await expect(page.getByRole("radio", { name: /Comma/ })).toBeChecked();
      await startExport(page, async (id) => {
        expect(id).not.toBe(example.id);
        await expect(page).toHaveURL(/from=2026-10-01&to=2026-10-31/);
      });
    });
  });

  test("a completed sheet renews its link before 24 hours", async ({ page }) => {
    await signInWithLink(stack, page, OWNER);
    await page.clock.install();
    const completed = examples[2];
    await withExport(completed, async () => {
      await page.goto(MONTH + "&sheet=export&id=" + completed.id);
      const link = drawer(page).getByRole("link", { name: "Download" });
      await expect(link).toBeVisible();
      const fresh = page.waitForResponse(
        (res) => STATUS.test(res.url()) && res.request().method() === "GET",
        { timeout: 10000 },
      );
      await page.clock.fastForward(23 * 60 * 60 * 1000);
      expect((await fresh).status()).toBe(200);
      await expect(link).toBeVisible();
    });
  });

  test("Export selection uses just the selected id and defaults to comma", async ({ page }) => {
    await signInWithLink(stack, page, OWNER);
    await page.goto(MONTH);
    await page.waitForLoadState("networkidle");
    await page.locator(`[data-row-id="${ROW}"]`).getByRole("checkbox").click();
    await page.getByRole("button", { name: "Export selection" }).click();
    await startExport(page, async (id) => {
      expect(sql(`SELECT delimiter, transaction_ids FROM public.exports WHERE id = '${id}'`)).toBe(
        "comma|{" + ROW + "}",
      );
    });
  });

  test("Export uses the current search text with the list filters", async ({ page }) => {
    await signInWithLink(stack, page, OWNER);
    await page.goto(MONTH + "&account=" + ACCOUNT + "&q=GREENFIELD");
    const rows = page.locator('[data-slot="data-table-row"]');
    await expect(rows).toHaveCount(3);
    await page.waitForLoadState("networkidle");
    const ids = await rows.evaluateAll((nodes) =>
      nodes.map((node) => node.getAttribute("data-row-id")),
    );
    await listAction(page).click();
    await startExport(page, async (id) => {
      expect(sql(`SELECT transaction_ids FROM public.exports WHERE id = '${id}'`)).toBe(
        "{" + ids.join(",") + "}",
      );
    });
  });

  test("201 selected rows disable Export selection without an export call", async ({
    page,
    mintedUser,
  }) => {
    const owner = z.uuid().parse(mintedUser.id);
    sql(`WITH account AS (
      INSERT INTO public.accounts (space_id, name, kind, classification, currency, manual, history_complete_from)
      SELECT id, 'Everyday', 'checking', 'asset', 'GBP', true, date '2026-01-01'
      FROM public.spaces WHERE owner_id = '${owner}' RETURNING id, space_id
    )
    INSERT INTO public.transactions (space_id, account_id, currency, raw_description, amount_minor, status, manual, booked_date)
    SELECT space_id, id, 'GBP', 'Market ' || n, -100, 'posted', true, date '2026-10-01'
    FROM account, generate_series(1,201) n`);
    await signInWithLink(stack, page, mintedUser.email);
    await page.goto(MONTH);
    const box = page.locator('[data-table-id="transactions"] [data-slot="data-table-scroll"]');
    await expect
      .poll(
        async () => {
          await box.evaluate((node) => {
            node.scrollTop = node.scrollHeight;
          });
          return page.locator('[data-slot="data-table-row"]').last().getAttribute("aria-rowindex");
        },
        { timeout: 15000 },
      )
      .toBe("202");
    const requests: string[] = [];
    page.on("request", (request) => {
      if (START.test(request.url())) requests.push(request.method());
    });
    await page.getByRole("checkbox", { name: "Select all visible rows" }).click();
    const bar = page.locator('[data-slot="table-bulk-bar"]');
    await expect(bar).toContainText("201 rows selected");
    await expect(bar).toContainText("Select at most 200 transactions for one action.");
    const action = bar.getByRole("button", { name: "Export selection" });
    await expect(action).toBeDisabled();
    await action.click({ force: true });
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect(requests).toEqual([]);
  });
});
