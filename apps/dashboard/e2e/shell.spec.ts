import AxeBuilder from "@axe-core/playwright";
import { expect } from "@playwright/test";

import { lane } from "./lane";
import { runPsql, signInWithLink, test } from "./sign-in";

const MANIFEST_ROUTES = [
  "/",
  "/transactions",
  "/accounts",
  "/flow",
  "/calendar",
  "/recurring",
  "/merchants",
  "/trips",
  "/debts",
  "/investments",
  "/budgets",
  "/inbox",
  "/settings/categories",
  "/settings/general",
] as const;

test.describe("dashboard shell", { tag: "@lane:spine" }, () => {
  test("every manifest route renders under strict messages with no errors, cmdk navigates, theme persists, scroll hides header, and axe passes", async ({
    page,
    mintedUser,
  }) => {
    const stack = lane();
    const pageErrors: string[] = [];
    const missingReports: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    page.on("console", (msg) => {
      if (msg.type() === "error" && msg.text().includes("i18n_missing_message")) {
        missingReports.push(msg.text());
      }
    });

    await signInWithLink(stack, page, mintedUser.email);

    for (const route of MANIFEST_ROUTES) {
      await page.goto(route);
      await expect(page.locator("html")).toHaveAttribute("data-messages", "strict");
      await expect(page.locator("html")).toHaveAttribute("lang", "en-GB");
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    }

    await page.goto("/");
    await page.keyboard.press("Control+k");
    const cmdDialog = page.getByRole("dialog");
    await expect(cmdDialog).toBeVisible();
    await page.keyboard.press("Control+k");
    await expect(cmdDialog).toHaveCount(0);
    await page.keyboard.press("Control+k");
    await expect(cmdDialog).toBeVisible();
    await cmdDialog.getByRole("option", { name: "Transactions" }).click();
    await page.waitForURL("/transactions");

    await page.goto("/transactions?sheet=add-data");
    const addDataSheet = page.getByRole("dialog", { name: "Add data" });
    await expect(addDataSheet).toBeVisible();
    const content = addDataSheet.locator('[data-slot="add-data-sheet"]');
    await expect(
      content.getByText("Add an account to track its balance in Sumdoor.", { exact: true }),
    ).toBeVisible();
    await addDataSheet.getByRole("button", { name: "Close" }).click();
    await expect(addDataSheet).toHaveCount(0);
    await expect(page).toHaveURL("/transactions");

    await page.getByTestId("theme-switch").click();
    await page.getByRole("menuitemradio", { name: "Dark" }).click();
    await expect(page.locator("html")).toHaveClass(/\bdark\b/);
    await page.reload();
    await expect(page.locator("html")).toHaveClass(/\bdark\b/);

    await page.evaluate(() => {
      document.body.style.minHeight = "2500px";
      window.scrollTo(0, 400);
    });
    await expect
      .poll(() =>
        page.evaluate(() =>
          getComputedStyle(document.documentElement).getPropertyValue("--header-offset").trim(),
        ),
      )
      .toBe("-70px");

    await page.evaluate(() => window.scrollTo(0, 0));
    await expect
      .poll(() =>
        page.evaluate(() =>
          getComputedStyle(document.documentElement).getPropertyValue("--header-offset").trim(),
        ),
      )
      .toBe("0px");

    const darkAxe = await new AxeBuilder({ page }).analyze();
    expect(darkAxe.violations).toEqual([]);

    await page.getByTestId("theme-switch").click();
    await page.getByRole("menuitemradio", { name: "Light" }).click();
    await expect(page.getByRole("menu")).toHaveCount(0);
    await expect(page.locator("html")).not.toHaveClass(/\bdark\b/);
    const lightAxe = await new AxeBuilder({ page }).analyze();
    expect(lightAxe.violations).toEqual([]);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByTestId("mobile-menu-trigger").click();
    const navSheet = page.getByRole("dialog");
    await expect(navSheet).toBeVisible();
    const navBox = await navSheet.boundingBox();
    expect(navBox?.width).toBeCloseTo(288, 0);
    await navSheet.getByRole("link", { name: "Settings" }).click();
    await page.waitForURL(/\/settings/);

    expect(pageErrors).toEqual([]);
    expect(missingReports).toEqual([]);
  });

  test("persona isolation: user menu displays only the signed-in user's own email", async ({
    browser,
    mintedUser,
    freshUser: otherUser,
  }) => {
    const stack = lane();
    runPsql(
      stack.dbUrl,
      `UPDATE public.spaces SET home_country = 'IE', base_currency = 'EUR' WHERE owner_id = '${otherUser.id}'::uuid; ` +
        `UPDATE public.users SET onboarded_at = now() WHERE id = '${otherUser.id}'::uuid;`,
    );
    const ctxA = await browser.newContext();
    const ctxB = await browser.newContext();
    try {
      const pageA = await ctxA.newPage();
      const pageB = await ctxB.newPage();
      await signInWithLink(stack, pageA, mintedUser.email);
      await signInWithLink(stack, pageB, otherUser.email);

      await pageA.getByTestId("user-menu-trigger").click();
      await expect(pageA.getByRole("menu").getByText(mintedUser.email)).toBeVisible();
      await expect(pageA.getByText(otherUser.email)).toHaveCount(0);

      await pageB.getByTestId("user-menu-trigger").click();
      await expect(pageB.getByRole("menu").getByText(otherUser.email)).toBeVisible();
      await expect(pageB.getByText(mintedUser.email)).toHaveCount(0);
    } finally {
      await ctxA.close();
      await ctxB.close();
    }
  });
});
