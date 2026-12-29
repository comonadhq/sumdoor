import { join } from "node:path";

import AxeBuilder from "@axe-core/playwright";
import { expect, type Page } from "@playwright/test";
import { z } from "zod";

import { lane } from "./lane";
import { runPsql, signInWithLink, test } from "./sign-in";

const stack = lane();
const sql = (statement: string) => runPsql(stack.dbUrl, statement);
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const previewTable = (page: Page) => page.locator('[data-table-id="transactions-preview"]');
const fixture = (name: string) => join(import.meta.dirname, "fixtures", "import", name + ".csv");
const pick = (page: Page, name: string) =>
  page.locator("input[type=file]").setInputFiles(fixture(name));
const batchId = (page: Page) => z.uuid().parse(new URL(page.url()).searchParams.get("batch"));
const transactions = (id: string) =>
  sql(
    "SELECT count(*) FROM public.transactions WHERE import_batch_id='" + z.uuid().parse(id) + "'",
  );
const returnLink = (page: Page) => page.getByText("Return to previous page");
const previewPath = /\/trpc\/imports\.preview/;
const other = "other@sumdoor.localhost";

async function select(page: Page, label: string, option: string | RegExp) {
  await page.getByRole("combobox", { name: label, exact: true }).click();
  await page.getByRole("option", { name: option, exact: typeof option === "string" }).click();
  await expect(page.getByRole("listbox")).toHaveCount(0);
}

async function screen(page: Page, state: string) {
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.evaluate(() => document.fonts.ready);
  for (const theme of ["light", "dark"]) {
    await page.evaluate((value) => {
      localStorage.setItem("theme", value);
      document.documentElement.classList.remove("light", "dark");
      document.documentElement.classList.add(value);
      document.documentElement.style.colorScheme = value;
    }, theme);
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await page.mouse.move(width - 1, 1);
      if (width === 1440)
        await expect(page.locator('[data-slot="sidebar"]')).toHaveAttribute(
          "data-expanded",
          "false",
        );
      await page.evaluate(
        () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
          ),
      );
      const bytes = await page.screenshot({
        animations: "disabled",
        fullPage: state !== "--state-confirm" && state !== "--state-undo-dialog",
        path: join(
          import.meta.dirname,
          "screens",
          "import" + state + "__" + theme + "__" + width + ".png",
        ),
      });
      expect(bytes.length).toBeLessThanOrEqual(300000);
      const { violations } = await new AxeBuilder({ page }).analyze();
      expect(violations).toEqual([]);
    }
  }
  await page.setViewportSize({ width: 1440, height: 900 });
}

async function account(page: Page, name: string, currency: RegExp, capture = false) {
  await button(page, "New Account").click();
  const sheet = page.getByRole("dialog");
  await sheet.getByLabel("Name", { exact: true }).fill(name);
  await select(page, "Kind", /^Savings\b/);
  await expect(sheet.getByRole("switch", { name: "Kept by hand" })).not.toBeChecked();
  await select(page, "Currency", currency);
  if (capture) await screen(page, "--state-new-account");
  await button(page, "Create account").click();
  await expect(sheet).toHaveCount(0);
  await expect(page).toHaveURL(
    (url) =>
      url.pathname === "/import" &&
      url.searchParams.get("step") === "targets" &&
      !url.searchParams.has("sheet"),
  );
}

async function confirm(page: Page) {
  await button(page, "Confirm import").click();
  await button(page, "Import now").click();
  await expect(page.getByText("Completed", { exact: true }).first()).toBeVisible();
}

async function importStatement(page: Page) {
  await pick(page, "statement");
  await expect(page.getByText("Matched the N26 preset.")).toBeVisible();
  await button(page, "Choose accounts").click();
  await button(page, "Preview transactions").click();
  await expect(previewTable(page)).toContainText("Workshop refund");
  const id = batchId(page);
  await confirm(page);
  return id;
}

test.describe("CSV import", { tag: "@lane:b" }, () => {
  test.describe.configure({ timeout: 120000 });
  for (const persona of ["owner", "other"]) {
    test(persona + " can choose a statement", async ({ page }) => {
      await signInWithLink(stack, page, persona + "@sumdoor.localhost");
      await page.goto("/import");
      await expect(button(page, "Choose file")).toBeVisible();
      await expect(page.getByRole("heading", { name: "Import history" })).toBeVisible();
      if (persona === "other") {
        await expect(page.getByText("You haven’t imported any files yet.")).toBeVisible();
        await expect(page.getByText("Statement account")).toHaveCount(0);
        await expect(button(page, "Undo")).toHaveCount(0);
        await screen(page, "--as-other");
        return;
      }
      const seeded = "00000000-0000-4000-8b11-000000000002";
      await expect(page.getByText("Statement account")).toBeVisible();
      await expect(page.getByText("Completed", { exact: true })).toBeVisible();
      await expect(page.getByText("2 rows", { exact: true })).toBeVisible();
      await expect(page.getByRole("link", { name: "View transactions" })).toHaveAttribute(
        "href",
        "/transactions?importBatch=" + seeded,
      );
      await screen(page, "");
      await button(page, "Undo").press("Enter");
      await expect(page.getByRole("dialog")).toContainText("untouched transactions");
      await screen(page, "--state-undo-dialog");
      await button(page, "Cancel").click();
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await expect(button(page, "Undo")).toBeVisible();
      expect(
        sql("SELECT undone_at IS NULL FROM public.import_batches WHERE id='" + seeded + "'"),
      ).toBe("t");
    });
  }

  test.describe("new Space", () => {
    test.afterEach(async ({ mintedUser, request }) => {
      const paths = sql(
        "SELECT file_path FROM public.import_batches WHERE space_id IN (SELECT id FROM public.spaces WHERE owner_id='" +
          z.uuid().parse(mintedUser.id) +
          "')",
      );
      for (const path of paths.split("\n").filter(Boolean)) {
        const response = await request.delete(
          new URL("/storage/v1/object/vault/" + path, stack.supabase).href,
          { headers: { apikey: stack.secretKey } },
        );
        expect(response.ok()).toBe(true);
      }
    });

    test("Undo keeps the linked Transfer leg", { tag: "@lane:a" }, async ({ page, mintedUser }) => {
      await signInWithLink(stack, page, mintedUser.email);
      await page.goto("/import");
      await pick(page, "statement");
      await button(page, "Choose accounts").click();
      await account(page, "Travel account", /\(EUR\)$/);
      await button(page, "Preview transactions").click();
      await expect(previewTable(page)).toContainText("Workshop refund");
      const id = batchId(page);
      sql(`with source as (
        insert into public.accounts (space_id,name,kind,classification,currency,manual,history_complete_from)
        select space_id,'Everyday account','checking','asset','EUR',true,'2026-10-01'
        from public.import_batches where id='${id}' returning id,space_id
      ) insert into public.transactions (space_id,account_id,booked_date,amount_minor,currency,method,status,manual)
        select space_id,id,'2026-10-05',-4200,'EUR','transfer','posted',true from source`);
      await confirm(page);
      const linked = `select id from public.transactions where import_batch_id='${id}' and transfer_id is not null`;
      await expect.poll(() => sql(linked)).not.toBe("");
      const kept = z.uuid().parse(sql(linked));
      await button(page, "Start again").click();
      await button(page, "Undo").click();
      await button(page, "Undo import").click();
      await expect(page.getByText("Linked transfer", { exact: true })).toBeVisible();
      await expect(page.getByRole("link", { name: "Transaction 1" })).toHaveAttribute(
        "href",
        "/transactions?sheet=transaction&id=" + kept,
      );
      expect(
        sql(
          `select id from public.transactions where import_batch_id='${id}' and removed_at is null`,
        ),
      ).toBe(kept);
      await screen(page, "--state-kept-transfer");
    });

    test("M1 signs in, imports a statement, filters by batch and undoes only that import", async ({
      page,
      mintedUser,
    }) => {
      await signInWithLink(stack, page, mintedUser.email);
      await page.goto("/import");
      await page.locator("input[type=file]").setInputFiles({
        name: "book.csv",
        mimeType: "text/csv",
        buffer: Buffer.from("Booked,Memo,Total (EUR)\n2026-10-04,Book,-7.90"),
      });
      await expect(page.getByText("Check the suggested matches before continuing.")).toBeVisible();
      await button(page, "Choose accounts").click();
      await account(page, "Daybook", /\(EUR\)$/);
      await button(page, "Preview transactions").click();
      await select(page, "How are payments shown?", "Payments are negative");
      await button(page, "Show preview").click();
      await expect(previewTable(page)).toContainText("Book");
      await confirm(page);
      await button(page, "Start again").click();
      const id = await importStatement(page);
      const rows = page.locator('[data-table-id="transactions"] [data-slot="data-table-row"]');
      const statementRows = ["Print supplies", "Harbour tram", "Workshop refund"];
      await page.goto("/transactions");
      await expect(rows).toHaveCount(4);
      await expect(rows).toContainText([...statementRows, "Book"]);

      await page.goto("/import");
      const link = page.locator('a[href="/transactions?importBatch=' + id + '"]');
      await link.click();
      await expect(page).toHaveURL("/transactions?importBatch=" + id);
      await expect(page.locator('[data-filter-chip="import_batch"]')).toContainText(
        "From one import",
      );
      await expect(rows).toHaveCount(3);
      await expect(rows).toContainText(statementRows);
      expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);

      await page.goto("/import");
      const batch = page.getByRole("listitem").filter({ has: link });
      await batch.getByRole("button", { name: "Undo", exact: true }).click();
      const dialog = page.getByRole("dialog");
      await expect(dialog).toContainText("untouched transactions");
      await dialog.getByRole("button", { name: "Undo import" }).click();
      await expect(batch).toContainText("Undone");
      await page.goto("/transactions");
      await expect(rows).toHaveCount(1);
      await expect(rows).toContainText("Book");
      expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    });

    test("history links to pending previews and keeps a noted transaction after undo", async ({
      page,
      mintedUser,
    }) => {
      await signInWithLink(stack, page, mintedUser.email);
      await page.goto("/import");
      await pick(page, "statement");
      await button(page, "Choose accounts").click();
      await account(page, "Travel log", /\(EUR\)$/);
      await button(page, "Preview transactions").click();
      await expect(previewTable(page)).toBeVisible();
      const id = batchId(page);
      await button(page, "Start again").click();
      const preview = page.getByRole("link", { name: "Continue preview" });
      await expect(preview).toHaveAttribute("href", "/import?step=preview&batch=" + id);
      await expect(page.getByText("Pending", { exact: true })).toBeVisible();
      await expect(button(page, "Undo")).toHaveCount(0);
      for (const [status, word] of [
        ["running", "Running"],
        ["failed", "Failed"],
        ["pending", "Pending"],
      ] as const) {
        sql("UPDATE public.import_batches SET status='" + status + "' WHERE id='" + id + "'");
        await expect(page.getByText(word, { exact: true })).toBeVisible();
        await expect(button(page, "Undo")).toHaveCount(0);
      }
      await preview.click();
      await expect(previewTable(page)).toContainText("Workshop refund");
      await confirm(page);
      const kept = z
        .uuid()
        .parse(
          sql(
            "UPDATE public.transactions SET notes='Keep receipt' WHERE import_batch_id='" +
              id +
              "' AND booked_date='2026-10-06' RETURNING id",
          ),
        );
      await button(page, "Start again").click();
      await expect(page.getByText("Travel log")).toBeVisible();
      await expect(page.getByText("3 rows", { exact: true })).toBeVisible();
      await button(page, "Undo").click();
      await expect(page.getByRole("dialog")).toContainText("untouched transactions");
      await button(page, "Undo import").click();
      await expect(page.getByText("Undone", { exact: true })).toBeVisible();
      await expect(button(page, "Undo")).toHaveCount(0);
      await expect(page.getByText("Note", { exact: true })).toBeVisible();
      await expect(page.getByRole("link", { name: "Transaction 1" })).toHaveAttribute(
        "href",
        "/transactions?sheet=transaction&id=" + kept,
      );
      await expect(page.getByRole("link", { name: "View transactions" })).toHaveAttribute(
        "href",
        "/transactions?importBatch=" + id,
      );
      for (const theme of ["light", "dark"]) {
        await page.evaluate((value) => {
          document.documentElement.classList.remove("light", "dark");
          document.documentElement.classList.add(value);
        }, theme);
        expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
      }
    });

    test("invalid files stay at file selection and oversized files never leave the browser", async ({
      page,
      mintedUser,
    }) => {
      await signInWithLink(stack, page, mintedUser.email);
      await page.goto("/import");
      let sent = 0;
      page.on("request", (request) => {
        if (request.method() === "POST" && request.url().includes("/trpc/imports.proposeMapping"))
          sent++;
      });
      const selectFile = (buffer: Buffer) =>
        page
          .locator("input[type=file]")
          .setInputFiles({ name: "test.csv", mimeType: "text/csv", buffer });
      const error = page.getByRole("alert").filter({ hasText: "Error" });
      await selectFile(Buffer.alloc(5 * 1024 * 1024 + 1));
      await expect(error).toContainText("Choose a file up to 5 MiB.");
      expect(sent).toBe(0);
      await selectFile(Buffer.alloc(0));
      await expect(error).toContainText("This file is empty.");
      await selectFile(Buffer.from('Calendar stamp,Line memo,Movement,Unit\n"unfinished'));
      await expect(error).toContainText("We could not read this file.");
      await selectFile(Buffer.from("Calendar stamp,Movement,Movement,Unit\n2026-10-02,3,4,EUR"));
      await expect(error).toContainText("Column headings must be unique.");
      expect(sent).toBe(3);
      await expect(button(page, "Choose file")).toBeEnabled();
    });

    test("a single proposal survives refocus and remount, a pending batch reopens, then completes without navigation", async ({
      page,
      mintedUser,
      browser,
    }) => {
      const proposals: string[] = [];
      page.on("request", (request) => {
        if (
          request.method() !== "OPTIONS" &&
          request.url().includes("/trpc/imports.proposeMapping")
        )
          proposals.push(request.method());
      });
      await signInWithLink(stack, page, mintedUser.email);
      await page.goto("/accounts?from=2026-10-01");
      await button(page, "Add your data").click();
      await expect(page.getByRole("link", { name: "Import a CSV" })).toBeVisible();
      await screen(page, "--state-add-data");
      await page.getByRole("link", { name: "Import a CSV" }).click();
      const next = "/accounts?from=2026-10-01";
      await expect(page).toHaveURL(
        (url) => url.pathname === "/import" && url.searchParams.get("next") === next,
      );
      await pick(page, "statement");
      await expect(page.getByText("Matched the N26 preset.")).toBeVisible();
      await screen(page, "--state-mapping");
      await page.evaluate(() => {
        window.dispatchEvent(new Event("focus"));
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await button(page, "Choose accounts").click();
      await expect(page.getByText("You have no account in EUR.")).toBeVisible();
      await screen(page, "--state-empty-targets");
      await button(page, "Back").click();
      await button(page, "Choose accounts").click();
      await account(page, "Daybook", /\(EUR\)$/, true);
      await expect(page.getByRole("combobox", { name: "Account for EUR" })).toContainText(
        "Daybook",
      );
      await screen(page, "--state-targets");
      expect(proposals).toEqual(["POST"]);
      await button(page, "Preview transactions").click();
      const table = previewTable(page);
      await expect(table).toBeVisible();
      await expect(
        table.locator('[data-slot="data-table-row"]').filter({ hasText: "Harbour tram" }),
      ).toContainText("Not available");
      await expect(page.getByText("Unrecognised amount")).toBeVisible();
      await expect(page.getByText("0 possible duplicates")).toBeVisible();
      const id = batchId(page);
      expect(transactions(id)).toBe("0");
      await screen(page, "--state-preview");
      await page.goto("/import?batch=" + id);
      await expect(table).toContainText("Workshop refund");
      const otherContext = await browser.newContext({ baseURL: stack.dashboard.origin });
      const foreign = await otherContext.newPage();
      try {
        await signInWithLink(stack, foreign, other);
        const refusal = foreign.waitForResponse(
          (response) => previewPath.test(response.url()) && response.request().method() === "GET",
        );
        await foreign.goto("/import?batch=" + id);
        expect((await refusal).status()).toBe(403);
        await expect(foreign.getByText("This import is unavailable.")).toBeVisible();
        await expect(foreign.getByText("Workshop refund")).toHaveCount(0);
        await screen(foreign, "--state-preview--as-other");
      } finally {
        await otherContext.close();
      }
      await page.goto("/import?" + new URLSearchParams({ step: "preview", batch: id, next }));
      await expect(table).toContainText("Workshop refund");
      await button(page, "Confirm import").click();
      await expect(page.getByRole("dialog")).toBeVisible();
      await screen(page, "--state-confirm");
      expect(transactions(id)).toBe("0");
      const refresh = page.waitForResponse(
        (response) => previewPath.test(response.url()) && response.request().method() === "GET",
      );
      sql("UPDATE public.import_batches SET row_count=row_count WHERE id='" + id + "'");
      expect((await refresh).status()).toBe(200);
      const navigations: string[] = [];
      page.on("framenavigated", (frame) => {
        if (frame === page.mainFrame()) navigations.push(frame.url());
      });
      await button(page, "Import now").click();
      await expect(page.getByText("Completed", { exact: true })).toBeVisible();
      expect(navigations).toEqual([]);
      expect(transactions(id)).toBe("3");
      await expect(page.getByRole("link", { name: "View transactions" })).toHaveAttribute(
        "href",
        "/transactions?importBatch=" + id,
      );
      await screen(page, "--state-completed");
      await returnLink(page).click();
      await expect(page).toHaveURL(next);
      expect(proposals).toEqual(["POST"]);
    });

    test("one batch per selected currency, with no cross-origin return", async ({
      page,
      mintedUser,
    }) => {
      await signInWithLink(stack, page, mintedUser.email);
      await page.goto("/import?next=" + encodeURIComponent("//outside.invalid/"));
      await pick(page, "travel");
      await button(page, "Choose accounts").click();
      await expect(page.getByRole("combobox", { name: /Account for/ })).toHaveCount(2);
      await account(page, "Reserve", /\(EUR\)$/);
      await account(page, "Daybook", /\(EUR\)$/);
      const eur = page.getByRole("combobox", { name: "Account for EUR" });
      await expect(eur).toContainText("Daybook");
      await select(page, "Account for USD", "Leave out");
      await expect(button(page, "Preview transactions")).toBeEnabled();
      await account(page, "Travel", /\(USD\)$/);
      await expect.soft(eur).toContainText("Daybook");
      await expect(page.getByRole("combobox", { name: "Account for USD" })).toContainText("Travel");
      await screen(page, "--state-currencies");
      await button(page, "Preview transactions").click();
      await expect(page.getByRole("tab")).toHaveCount(2);
      await page.getByRole("tab", { name: "EUR" }).click();
      await expect(previewTable(page)).toContainText("Island ferry");
      await page.getByRole("tab", { name: "USD" }).click();
      await expect(previewTable(page)).toContainText("Lake museum");
      await expect(page).toHaveURL((url) => url.searchParams.has("view"));
      await expect(page.getByText("1 row uses a different currency.")).toBeVisible();
      await screen(page, "--state-batches");
      await confirm(page);
      await expect(page.getByText("Completed", { exact: true })).toHaveCount(2);
      await expect(returnLink(page)).toHaveCount(0);
      const ids = z
        .array(z.uuid())
        .length(2)
        .parse(new URL(page.url()).searchParams.get("batch")?.split(","));
      for (const id of ids) {
        expect(transactions(id)).toBe("1");
        await expect(page.locator('a[href="/transactions?importBatch=' + id + '"]')).toHaveCount(1);
      }
    });

    test("cancelling a rejected mapping clears the alert across account selection", async ({
      page,
      mintedUser,
    }) => {
      await signInWithLink(stack, page, mintedUser.email);
      await page.goto("/import");
      await pick(page, "statement");
      await button(page, "Edit columns").click();
      await select(page, "Description", "Date");
      await button(page, "Check mapping").click();
      const error = page.getByRole("alert").filter({ hasText: "Check your columns" });
      await expect(error).toBeVisible();
      const details = error.getByRole("button", { name: "Error" });
      await details.press("Enter");
      const popover = page.getByRole("dialog", { name: "Error" });
      await expect(popover.locator("code")).toHaveText(/^[0-9a-f-]{36}$/);
      await page.keyboard.press("Escape");
      await expect(popover).toHaveCount(0);
      await expect(details).toBeFocused();
      await button(page, "Cancel").click();
      await expect.soft(error).toHaveCount(0);
      await button(page, "Choose accounts").click();
      await button(page, "Back").click();
      await expect(button(page, "Edit columns")).toBeVisible();
      await expect(error).toHaveCount(0);
    });

    test("manual matching requires date, decimal and sign choices before rows", async ({
      page,
      mintedUser,
    }) => {
      await signInWithLink(stack, page, mintedUser.email);
      await page.goto("/import?next=" + encodeURIComponent("https://outside.invalid/"));
      await pick(page, "ambiguous");
      await expect(button(page, "Check mapping")).toBeDisabled();
      await select(page, "Date", "Calendar stamp");
      await select(page, "Description", "Line memo");
      await select(page, "Amount", "Movement");
      await select(page, "Currency", "Unit");
      await screen(page, "--state-manual");
      await button(page, "Check mapping").click();
      await button(page, "Choose accounts").click();
      await account(page, "Supplies", /\(EUR\)$/);
      await button(page, "Preview transactions").click();
      await expect(page.getByRole("combobox", { name: "Date order" })).toBeVisible();
      await expect(previewTable(page)).toHaveCount(0);
      await expect(page.getByText("Studio materials")).toHaveCount(0);
      await screen(page, "--state-choices");
      await select(page, "Date order", "Day / month / year");
      await select(page, "Decimal separator", "Point");
      await expect(button(page, "Show preview")).toBeDisabled();
      await select(page, "How are payments shown?", "Payments are positive");
      await button(page, "Show preview").click();
      await expect(previewTable(page)).toContainText("Studio materials");
      const id = batchId(page);
      await confirm(page);
      await expect(returnLink(page)).toHaveCount(0);
      expect(
        sql(
          "SELECT booked_date, amount_minor FROM public.transactions WHERE import_batch_id='" +
            id +
            "' ORDER BY booked_date",
        ),
      ).toBe("2026-10-06|-120000\n2026-10-07|-140000");
    });
  });
});
