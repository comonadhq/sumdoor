import AxeBuilder from "@axe-core/playwright";
import { expect, type Page } from "@playwright/test";

import { lane } from "./lane";
import { HOME_TEXT, signInWithLink, test } from "./sign-in";

async function chooseSelectOption(
  page: Page,
  testId: string,
  codeAttr: "data-country-code" | "data-currency-code",
  code: string,
) {
  await page.getByTestId(testId).click();
  await page.locator(`[role="option"][${codeAttr}="${code}"]`).click();
}

async function continueAndRefresh(page: Page) {
  const refresh = page.waitForResponse(
    (response) =>
      response.request().headers().rsc === "1" &&
      new URL(response.url()).pathname === "/onboarding",
  );
  await page.getByTestId("onboarding-continue").click();
  await refresh;
}

test.describe("onboarding flow (B06/S5)", { tag: "@lane:spine" }, () => {
  test("nothing is preselected, GB -> GBP lands on /, reload after step 1 resumes at step 2, and axe passes", async ({
    page,
    freshUser,
  }) => {
    const stack = lane();
    await signInWithLink(stack, page, freshUser.email, { expectOnboarding: true });

    await page.goto("/onboarding?step=base_currency");
    await expect(page.locator('[data-slot="onboarding-home-country"]')).toBeVisible();
    await expect(page.locator('[data-slot="onboarding-base-currency"]')).toHaveCount(0);

    const countrySelect = page.getByTestId("home-country-select");
    const continueBtn = page.getByTestId("onboarding-continue");
    await expect(countrySelect).toHaveAttribute("data-placeholder", "");
    await expect(continueBtn).toBeDisabled();

    const step1Axe = await new AxeBuilder({ page }).analyze();
    expect(step1Axe.violations).toEqual([]);

    await chooseSelectOption(page, "home-country-select", "data-country-code", "GB");
    await expect(page.locator('[data-slot="onboarding-format-summary"]')).toBeVisible();
    await expect(page.locator('[data-slot="onboarding-sample-number"]')).not.toContainText("£");
    await page.getByRole("button", { name: "Edit locale and time zone" }).click();
    await page.locator("#onboarding-locale").fill("en-");
    await expect(page.locator('[data-slot="onboarding-sample-number"]')).toBeVisible();
    await page.locator("#onboarding-locale").fill("en-GB");
    await page.locator("#onboarding-timezone").fill("Europe/Dublin");
    await expect(continueBtn).toBeEnabled();
    await continueBtn.click();

    await expect(page.locator('[data-slot="onboarding-base-currency"]')).toBeVisible();
    await expect(page).toHaveURL(/step=base_currency/);

    await page.getByRole("button", { name: "Back" }).click();
    await expect(page.locator('[data-slot="onboarding-home-country"]')).toBeVisible();
    await page.getByRole("button", { name: "Edit locale and time zone" }).click();
    await expect(page.locator("#onboarding-locale")).toHaveValue("en-GB");
    await expect(page.locator("#onboarding-timezone")).toHaveValue("Europe/Dublin");
    await continueBtn.click();
    await expect(page.locator('[data-slot="onboarding-base-currency"]')).toBeVisible();

    await page.reload();
    await expect(page.locator('[data-slot="onboarding-base-currency"]')).toBeVisible();
    await chooseSelectOption(page, "base-currency-select", "data-currency-code", "GBP");

    const step2Axe = await new AxeBuilder({ page }).analyze();
    expect(step2Axe.violations).toEqual([]);

    await page.getByTestId("onboarding-finish").click();
    await page.waitForURL("/", { waitUntil: "commit" });
    await expect(page.getByText(HOME_TEXT)).toBeVisible();
    await expect(page.locator('[data-slot="widget-slot"]')).toHaveCount(4);
    await expect(page.locator('[data-slot="assistant-input"]')).toBeVisible();
  });

  test("Back and a second Continue keep the same document to the end of onboarding", async ({
    page,
    freshUser,
  }) => {
    await signInWithLink(lane(), page, freshUser.email, { expectOnboarding: true });
    await chooseSelectOption(page, "home-country-select", "data-country-code", "GB");
    await continueAndRefresh(page);
    await expect(page.locator('[data-slot="onboarding-base-currency"]')).toBeVisible();

    const documentLoads: string[] = [];
    page.on("request", (request) => {
      if (request.isNavigationRequest() && new URL(request.url()).pathname === "/onboarding") {
        documentLoads.push(request.url());
      }
    });
    await page.getByRole("button", { name: "Back" }).click();
    await continueAndRefresh(page);
    await chooseSelectOption(page, "base-currency-select", "data-currency-code", "GBP");
    await page.getByTestId("onboarding-finish").click();
    await page.waitForURL("/", { waitUntil: "commit" });
    await expect(page.getByText(HOME_TEXT)).toBeVisible();
    expect(documentLoads).toEqual([]);
  });

  test("?sheet=add-data opens the add-data sheet over onboarding and closes back to the same step", async ({
    page,
    freshUser,
  }) => {
    await signInWithLink(lane(), page, freshUser.email, { expectOnboarding: true });
    const sheet = page.getByRole("dialog", { name: "Add data" });
    await expect(sheet).toHaveCount(0);

    await page.goto("/onboarding?step=home_country&sheet=add-data");
    await expect(sheet).toBeVisible();
    await expect(sheet.locator('[data-slot="add-data-sheet"]')).toBeVisible();

    await sheet.getByRole("button", { name: "Close" }).click();

    await expect(sheet).toHaveCount(0);
    await expect(page).toHaveURL("/onboarding?step=home_country");
    await chooseSelectOption(page, "home-country-select", "data-country-code", "GB");
    await expect(page.getByTestId("onboarding-continue")).toBeEnabled();
  });

  test("deep link to /transactions returns there after step 2", async ({ page, freshUser }) => {
    const stack = lane();
    await signInWithLink(stack, page, freshUser.email, { expectOnboarding: true });

    await page.goto("/transactions");
    await expect(page).toHaveURL(/\/onboarding\?next=%2Ftransactions/);

    await chooseSelectOption(page, "home-country-select", "data-country-code", "GB");
    await page.getByTestId("onboarding-continue").click();
    await chooseSelectOption(page, "base-currency-select", "data-currency-code", "GBP");
    await page.getByTestId("onboarding-finish").click();

    await page.waitForURL("/transactions", { waitUntil: "commit" });
    await expect(page.getByRole("heading", { name: "Transactions", level: 1 })).toBeVisible();
  });

  test("OAuth consent with next returns to consent after step 2", async ({ page, freshUser }) => {
    const stack = lane();
    await signInWithLink(stack, page, freshUser.email, { expectOnboarding: true });

    await page.goto("/oauth/authorize?client_id=test-client&state=abc");
    await expect(page).toHaveURL(/\/onboarding\?next=%2Foauth%2Fauthorize/);

    await chooseSelectOption(page, "home-country-select", "data-country-code", "GB");
    await page.getByTestId("onboarding-continue").click();
    await chooseSelectOption(page, "base-currency-select", "data-currency-code", "GBP");
    await page.getByTestId("onboarding-finish").click();

    await page.waitForURL(/\/oauth\/authorize\?client_id=test-client&state=abc/, {
      waitUntil: "commit",
    });
  });

  test("unsafe next parameters //evil.example and https://evil.example are dropped", async ({
    page,
    freshUser,
  }) => {
    const stack = lane();
    await signInWithLink(stack, page, freshUser.email, { expectOnboarding: true });

    await page.goto("/onboarding?next=//evil.example");
    await chooseSelectOption(page, "home-country-select", "data-country-code", "GB");
    await page.getByTestId("onboarding-continue").click();
    await expect(page.locator('[data-slot="onboarding-base-currency"]')).toBeVisible();
    await expect(page).toHaveURL(/step=base_currency/);

    await page.goto("/onboarding?step=base_currency&next=https://evil.example/phish");
    await chooseSelectOption(page, "base-currency-select", "data-currency-code", "GBP");
    await page.getByTestId("onboarding-finish").click();

    await page.waitForURL("/", { waitUntil: "commit" });
    expect(new URL(page.url()).origin).toBe(stack.dashboard.origin);
  });

  test("x-vercel-ip-country XK is suggested and an unknown code is ignored", async ({
    browser,
    freshUser,
  }) => {
    const stack = lane();
    const ctxXk = await browser.newContext({
      locale: "en-GB",
      extraHTTPHeaders: { "x-vercel-ip-country": "XK" },
    });
    const ctxUnknown = await browser.newContext({
      locale: "xx-ZZ",
      extraHTTPHeaders: { "x-vercel-ip-country": "ZZ" },
    });
    try {
      const pageXk = await ctxXk.newPage();
      await signInWithLink(stack, pageXk, freshUser.email, { expectOnboarding: true });
      await expect(pageXk.getByTestId("home-country-select")).toHaveAttribute(
        "data-placeholder",
        "",
      );
      await pageXk.getByTestId("home-country-select").click();
      const suggestedXk = pageXk.getByTestId("suggested-country-group").locator('[role="option"]');
      await expect(suggestedXk).toHaveAttribute("data-country-code", "XK");
      await pageXk.keyboard.press("Home");
      await expect(suggestedXk).toHaveAttribute("data-highlighted", "");

      const pageUnknown = await ctxUnknown.newPage();
      await signInWithLink(stack, pageUnknown, freshUser.email, { expectOnboarding: true });
      await expect(pageUnknown.getByTestId("home-country-select")).toHaveAttribute(
        "data-placeholder",
        "",
      );
      await pageUnknown.getByTestId("home-country-select").click();
      await expect(pageUnknown.getByTestId("suggested-country-group")).toHaveCount(0);
    } finally {
      await ctxXk.close();
      await ctxUnknown.close();
    }
  });
});
