import { readFileSync } from "node:fs";
import { join } from "node:path";

import AxeBuilder from "@axe-core/playwright";
import { expect, type Page } from "@playwright/test";
import { z } from "zod";

import { lane } from "./lane";
import { readBack } from "./ledger-readback";
import { runPsql, signInWithLink, test } from "./sign-in";

const stack = lane();
const id = (n: number) => "00000000-0000-4000-8149-" + String(n).padStart(12, "0");
const row = (page: Page, n: number) =>
  page.locator(`[data-slot="data-table-row"][data-row-id="${id(n)}"]`);
const rows = (page: Page) => page.locator('[data-slot="data-table-row"]');
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });

async function capture(page: Page, state: string, other = false) {
  const prefix = "transactions" + (other ? "--as-other" : "") + "--state-" + state;
  await page.evaluate(() => document.fonts.ready);
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const theme of ["light", "dark"]) {
    await page.evaluate((value) => {
      localStorage.setItem("theme", value);
      document.documentElement.classList.remove("light", "dark");
      document.documentElement.classList.add(value);
      document.documentElement.style.colorScheme = value;
    }, theme);
    for (const width of [390, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      const drawer = page.locator('[data-slot="drawer-content"]');
      if (await drawer.isVisible())
        await expect
          .poll(() => drawer.evaluate((node) => Math.round(node.getBoundingClientRect().right)))
          .toBe(width);
      const { violations } = await new AxeBuilder({ page }).analyze();
      expect
        .soft(
          violations.map((v) => [v.id, v.nodes.map((n) => n.target)]),
          prefix + " " + theme + " " + width,
        )
        .toEqual([]);
      const path = join(
        import.meta.dirname,
        "screens",
        prefix + "__" + theme + "__" + width + ".png",
      );
      const bytes = await page.screenshot({
        ...(process.env.SUMDOOR_CAPTURE_SCREENS === "0" ? {} : { path }),
        animations: "disabled",
      });
      expect(bytes.length).toBeLessThanOrEqual(300000);
    }
  }
}

test.describe("Transfers", { tag: "@lane:a" }, () => {
  test.describe.configure({ timeout: 180000, mode: "serial" });
  test("[control:B14-REVIEW] Transfer review, exact selection and keyboard actions", async ({
    page,
    mintedUser,
  }) => {
    const fixture = readFileSync(
      join(import.meta.dirname, "fixtures/transfer-review.sql"),
      "utf8",
    ).replace("OWNER_ID", z.uuid().parse(mintedUser.id));
    runPsql(stack.dbUrl, fixture);
    runPsql(stack.dbUrl, fixture);
    await signInWithLink(stack, page, mintedUser.email);
    const requests: string[] = [];
    page.on("request", (request) => {
      const path = new URL(request.url()).pathname;
      if (
        path.includes("transactions.list") ||
        path.includes("transfers.suggestions") ||
        path.includes("rules.applyRule")
      )
        requests.push(path);
    });
    await page.goto("/transactions?transfer=true&synthetic=false");
    await expect(rows(page)).toHaveCount(2);
    const visible = () =>
      rows(page).evaluateAll((list) => list.map((r) => r.getAttribute("data-row-id")));
    const first = await visible();
    expect(first).toEqual([id(2), id(1)]);
    await page.reload();
    await expect(rows(page)).toHaveCount(2);
    expect(await visible()).toEqual(first);
    expect(requests).toEqual([]);
    await capture(page, "transfer-chip");
    const chip = page.locator('[data-filter-chip="transfer"]');
    await chip.getByRole("button").click();
    await expect(page).toHaveURL(/synthetic=false$/);
    await expect(rows(page)).toHaveCount(11);
    await page.locator('[data-filter-trigger="transfer"]').click();
    await page.getByRole("radio", { name: "Linked transfers", exact: true }).click();
    await page.keyboard.press("Escape");
    await expect(rows(page)).toHaveCount(2);
    const opener = row(page, 1).getByTestId("table-row-open");
    await opener.focus();
    await page.keyboard.press("Enter");
    const sheet = page.locator('[data-slot="transaction-sheet"]');
    await expect(sheet).toContainText("Currency exchange fee");
    await expect(sheet).toContainText("0.38");
    await expect(sheet).toContainText("Implied FX cost (est.)");
    await expect(sheet).toContainText("Not available");
    await capture(page, "transfer-missing");
    await sheet.getByRole("button", { name: "Euro reserve", exact: true }).click();
    await expect(sheet).toHaveAttribute("data-transaction-id", id(2));
    await page.keyboard.press("Escape");
    await expect(sheet).toHaveCount(0);
    await expect(row(page, 2).getByTestId("table-row-open")).toBeFocused();

    requests.length = 0;
    await page.goto("/transactions?view=review");
    await expect(page.getByText("Matching amounts")).toHaveCount(2);
    await expect(button(page, "Add a cash account")).toBeVisible();
    await capture(page, "transfer-review");
    expect(requests).toEqual([]);
    await button(page, "Dismiss").click();
    await page.reload();
    await expect(page.getByText("Matching amounts")).toHaveCount(2);
    await expect(button(page, "Add a cash account")).toHaveCount(0);
    await button(page, "Not a transfer").last().click();
    await expect(page.getByText("Matching amounts")).toHaveCount(1);
    await button(page, "Accept transfer").click();
    await expect(page.getByText("There are no transfers to review.")).toBeVisible();
    await page.goto("/transactions?transfer=true");
    await row(page, 4).getByTestId("table-row-open").click();
    await expect(sheet).toContainText("Rainy day");
    await capture(page, "transfer-linked");
    await button(page, "Unlink transfer").click();
    const dialog = page.locator('[data-slot="dialog-content"]');
    await dialog.getByRole("button", { name: "Unlink transfer" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(sheet.getByRole("button", { name: "Mark as transfer" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(sheet).toHaveCount(0);

    await page.goto("/transactions?q=Reserve%20deposit&transfer=false");
    await expect(rows(page)).toHaveCount(2);
    for (const n of [5, 4]) await row(page, n).getByRole("checkbox").click();
    const bulk = page.locator('[data-slot="transactions-bulk-controls"]:visible');
    const mark = bulk.getByText("Mark as transfer");
    await expect(mark).toBeVisible();
    await capture(page, "transfer-bulk");
    await mark.focus();
    await page.keyboard.press("Enter");
    await expect(dialog).toContainText("Rainy day");
    await page.keyboard.press("Escape");
    await expect(mark).toBeFocused();
    await mark.click();
    await dialog.getByRole("button", { name: "Mark as transfer" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(rows(page)).toHaveCount(0);

    await page.goto("/transactions?transfer=true");
    await row(page, 4).getByRole("checkbox").click();
    await bulk.getByRole("button", { name: "Not a transfer" }).click();
    await dialog.getByRole("button", { name: "Not a transfer" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(rows(page)).toHaveCount(2);
    const ids = readBack({
      kind: "replay",
      userId: mintedUser.id,
      ids: [id(5), id(4), id(6), id(7)],
    });
    expect(ids).toEqual([id(5), id(4)]);
    await page.goto("/transactions?view=review");
    await expect(page.getByText("There are no transfers to review.")).toBeVisible();
    await page.goto("/transactions?q=Reserve%20deposit&transfer=false");
    await expect(rows(page)).toHaveCount(2);
    expect(await visible()).toEqual(ids);

    await page.goto("/transactions?q=Orchard");
    await row(page, 9).getByTestId("table-row-open").click();
    const similar = button(page, "Apply to similar");
    await similar.click();
    await dialog.getByLabel("New nice name").fill("Bakery");
    await button(page, "Find similar transactions").click();
    await expect(dialog).toContainText("AI found 2 similar");
    await expect(dialog.getByRole("checkbox")).toHaveCount(2);
    const selected = dialog.getByRole("checkbox").first();
    await selected.focus();
    await page.keyboard.press("Space");
    await expect(selected).toBeChecked();
    await expect(dialog.getByRole("checkbox").last()).not.toBeChecked();
    await button(page, "Review selected transactions").click();
    await expect(dialog).toContainText("1 Transaction would change");
    await expect(dialog).toContainText("Orchard Bakery");
    await capture(page, "similar-preview");
    await button(page, "Create rule and apply").click();
    await expect(dialog).toContainText("1 Transaction changed", { timeout: 30000 });
    expect(requests.filter((path) => path.includes("rules.applyRule"))).toHaveLength(1);
    await button(page, "Done").click();
    await expect(similar).toBeFocused();
    expect(
      runPsql(
        stack.dbUrl,
        `select id from public.transactions where account_id='00000000-0000-4000-8148-000000000001' and display_name='Bakery'`,
      ),
    ).toBe(id(10));
  });

  test("other Space has no access to owner suggestions", async ({ page }) => {
    await signInWithLink(stack, page, "other@sumdoor.localhost");
    await page.goto("/transactions?view=review");
    await expect(page.getByText("There are no transfers to review.")).toBeVisible();
    await capture(page, "transfer-review", true);
    await page.goto("/transactions?transfer=true");
    await expect(page.locator('[data-filter-chip="transfer"]')).toBeVisible();
    await expect(page.getByText("Euro reserve")).toHaveCount(0);
    await capture(page, "transfer-chip", true);
  });
});
