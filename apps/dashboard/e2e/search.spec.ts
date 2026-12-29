import { join } from "node:path";

import AxeBuilder from "@axe-core/playwright";
import { expect, type Page } from "@playwright/test";

import { lane } from "./lane";
import { signInWithLink, test } from "./sign-in";

const stack = lane();

async function capture(page: Page, name: string) {
  for (const theme of ["light", "dark"] as const) {
    await page.evaluate((value) => {
      document.documentElement.classList.remove("light", "dark");
      document.documentElement.classList.add(value);
      document.documentElement.style.colorScheme = value;
    }, theme);
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await page.evaluate(() => document.fonts.ready);
      const axe = await new AxeBuilder({ page }).analyze();
      expect(axe.violations).toEqual([]);
      const png = await page.screenshot({
        ...(process.env.SUMDOOR_CAPTURE_SCREENS === "0"
          ? {}
          : {
              path: join(
                import.meta.dirname,
                "screens",
                `transactions--state-${name}__${theme}__${width}.png`,
              ),
            }),
        animations: "disabled",
      });
      expect(png.length).toBeLessThanOrEqual(300000);
    }
  }
}
test.describe("global search", { tag: "@lane:a" }, () => {
  for (const persona of ["owner", "other"] as const) {
    test(`[control:B09-S6-CMDK] ${persona} sees only their Space in search`, async ({ page }) => {
      test.setTimeout(60000);
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      page.on("console", (message) => {
        if (message.type() === "error") errors.push(message.text());
      });
      await signInWithLink(stack, page, `${persona}@sumdoor.localhost`);
      await page.goto("/transactions?from=2026-10-01&to=2026-10-31");
      await expect(page.locator("[data-row-id]").first()).toBeVisible();
      const dialog = page.getByRole("dialog");
      const input = dialog.getByRole("combobox");
      const options = dialog.getByRole("option");
      await page.keyboard.press("Meta+k");
      await expect(dialog.getByRole("option", { name: "Transactions", exact: true })).toBeVisible();
      const search = async (query: string) => {
        const response = page.waitForResponse(
          (res) => res.url().includes("/trpc/search.global") && res.url().includes(query),
        );
        await input.fill(query);
        expect((await response).ok()).toBe(true);
      };
      await search("travel");
      const travel = options.filter({ hasText: "METROLINE TRAVEL" });
      const wallet = options.filter({ hasText: "Travel Wallet" });
      if (persona === "owner") {
        await expect(travel).toHaveCount(5);
        await expect(wallet).toHaveCount(3);
        await expect(dialog).not.toContainText(/Girokonto|BUCHHANDLUNG/);
        await capture(page, "search_results");
        await travel.first().click();
        await expect(page).toHaveURL(/sheet=transaction&id=[0-9a-f-]+/);
        const sheet = page.locator('[data-slot="transaction-sheet"]');
        await expect(sheet).toHaveAttribute(
          "data-transaction-id",
          new URL(page.url()).searchParams.get("id") ?? "",
        );
        await expect(sheet).toContainText("METROLINE TRAVEL");
        await page.keyboard.press("Escape");
        await expect(sheet).toHaveCount(0);
        await page.keyboard.press("Meta+k");
        await dialog.getByRole("option", { name: "Keyboard shortcuts" }).click();
        const pageContent = dialog.locator('[data-slot="command-page"]');
        await expect(pageContent.locator("kbd")).toHaveText([
          "⌘K",
          "↑",
          "↓",
          "Enter",
          "[",
          "]",
          "Esc",
        ]);
        await capture(page, "shortcuts_help");
        await pageContent.getByRole("button", { name: "Back to search" }).click();
        await expect(input).toBeFocused();
      } else {
        await expect(dialog.getByText("No matching commands.")).toBeVisible();
        await expect(travel).toHaveCount(0);
        await expect(wallet).toHaveCount(0);
        await search("buchhandlung");
        const purchase = options.filter({ hasText: "BUCHHANDLUNG AM MARKT" });
        await expect(purchase).toHaveCount(1);
        await expect(purchase.locator("time")).toHaveText("14.10.2026");
        await capture(page, "search_results--as-other");
      }
      expect(errors).toEqual([]);
    });
  }
});
