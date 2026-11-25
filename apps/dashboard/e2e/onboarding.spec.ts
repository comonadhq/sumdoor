import AxeBuilder from "@axe-core/playwright";
import { expect } from "@playwright/test";
import { lane } from "./lane";
import { HOME_TEXT, signInWithLink, test } from "./sign-in";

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

    const countrySelect = page.locator('[data-slot="home-country-select"]');
    const continueBtn = page.locator('[data-slot="onboarding-continue"]');
    await expect(countrySelect).toHaveValue("");
    await expect(continueBtn).toBeDisabled();

    const step1Axe = await new AxeBuilder({ page }).analyze();
    expect(step1Axe.violations).toEqual([]);

    await countrySelect.selectOption("GB");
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
    await page.locator('[data-slot="base-currency-select"]').selectOption("GBP");

    const step2Axe = await new AxeBuilder({ page }).analyze();
    expect(step2Axe.violations).toEqual([]);

    await page.locator('[data-slot="onboarding-finish"]').click();
    await page.waitForURL("/", { waitUntil: "commit" });
    await expect(page.getByText(HOME_TEXT)).toBeVisible();
    await expect(page.locator('[data-slot="widget-slot"]')).toHaveCount(4);
    await expect(page.locator('[data-slot="assistant-input"]')).toBeVisible();
  });

  test("deep link to /transactions returns there after step 2", async ({ page, freshUser }) => {
    const stack = lane();
    await signInWithLink(stack, page, freshUser.email, { expectOnboarding: true });

    await page.goto("/transactions");
    await expect(page).toHaveURL(/\/onboarding\?next=%2Ftransactions/);

    await page.locator('[data-slot="home-country-select"]').selectOption("GB");
    await page.locator('[data-slot="onboarding-continue"]').click();
    await page.locator('[data-slot="base-currency-select"]').selectOption("GBP");
    await page.locator('[data-slot="onboarding-finish"]').click();

    await page.waitForURL("/transactions", { waitUntil: "commit" });
    await expect(page.getByRole("heading", { name: "Transactions", level: 1 })).toBeVisible();
  });

  test("OAuth consent with next returns to consent after step 2", async ({ page, freshUser }) => {
    const stack = lane();
    await signInWithLink(stack, page, freshUser.email, { expectOnboarding: true });

    await page.goto("/oauth/authorize?client_id=test-client&state=abc");
    await expect(page).toHaveURL(/\/onboarding\?next=%2Foauth%2Fauthorize/);

    await page.locator('[data-slot="home-country-select"]').selectOption("GB");
    await page.locator('[data-slot="onboarding-continue"]').click();
    await page.locator('[data-slot="base-currency-select"]').selectOption("GBP");
    await page.locator('[data-slot="onboarding-finish"]').click();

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
    await page.locator('[data-slot="home-country-select"]').selectOption("GB");
    await page.locator('[data-slot="onboarding-continue"]').click();

    await page.goto("/onboarding?step=base_currency&next=https://evil.example/phish");
    await page.locator('[data-slot="base-currency-select"]').selectOption("GBP");
    await page.locator('[data-slot="onboarding-finish"]').click();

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
      const suggestedXk = pageXk.locator('[data-slot="suggested-country-group"] option');
      await expect(suggestedXk).toHaveAttribute("value", "XK");
      await expect(pageXk.locator('[data-slot="home-country-select"]')).toHaveValue("");

      const pageUnknown = await ctxUnknown.newPage();
      await signInWithLink(stack, pageUnknown, freshUser.email, { expectOnboarding: true });
      await expect(pageUnknown.locator('[data-slot="suggested-country-group"]')).toHaveCount(0);
      await expect(pageUnknown.locator('[data-slot="home-country-select"]')).toHaveValue("");
    } finally {
      await ctxXk.close();
      await ctxUnknown.close();
    }
  });
});
