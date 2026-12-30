import { createHash, randomBytes } from "node:crypto";
import { join } from "node:path";

import AxeBuilder from "@axe-core/playwright";
import { expect, type Page } from "@playwright/test";
import { z } from "zod";

import { lane } from "./lane";
import { HOME_TEXT, runPsql, signInWithLink, test as base } from "./sign-in";

const test = base.extend<{ watchPage: (page: Page) => void }>({
  watchPage: [
    async ({ page }, use) => {
      const errors: string[] = [];
      const watch = (tab: Page) => {
        tab.on("pageerror", (error) => errors.push(error.name));
        tab.on("console", (message) => {
          if (message.type() === "error" || /hydrat/i.test(message.text()))
            errors.push(message.type());
        });
      };
      watch(page);
      await use(watch);
      expect(errors).toEqual([]);
    },
    { auto: true },
  ],
});

const capture = process.env.SUMDOOR_CAPTURE_ONBOARDING === "1";
const firstDataTest = capture
  ? test.extend({ freshUserEmail: "fresh-shot@sumdoor.localhost" })
  : test;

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

test.describe("onboarding flow", { tag: ["@lane:spine", "@lane:c"] }, () => {
  test("no country is preselected, GB suggests GBP, reload after step 1 resumes at step 2, and axe passes", async ({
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
    await expect(page.locator('[data-slot="onboarding-sample-number"]')).toContainText("£");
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
    await expect(page.getByTestId("base-currency-select")).toContainText("GBP");

    const step2Axe = await new AxeBuilder({ page }).analyze();
    expect(step2Axe.violations).toEqual([]);

    await page.getByTestId("onboarding-finish").click();
    await skipOptionalSteps(page);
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
    await expect(page.getByTestId("base-currency-select")).toContainText("GBP");
    await page.getByTestId("onboarding-finish").click();
    await skipOptionalSteps(page);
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
    await expect(sheet.getByText("Import a CSV")).toBeVisible();
    await expect(sheet.getByText("Add an account by hand")).toBeVisible();
    await expect(sheet.getByText("Connect a bank")).toHaveCount(0);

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
    await expect(page.getByTestId("base-currency-select")).toContainText("GBP");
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
    await expect(page.getByTestId("base-currency-select")).toContainText("GBP");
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
    await expect(page.getByTestId("base-currency-select")).toContainText("GBP");
    await page.getByTestId("onboarding-finish").click();

    await skipOptionalSteps(page);
    expect(new URL(page.url()).origin).toBe(stack.dashboard.origin);
  });

  test("x-vercel-ip-country XK is suggested and an unknown code is ignored", async ({
    browser,
    watchPage,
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
      watchPage(pageXk);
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
      watchPage(pageUnknown);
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

async function skipOptionalSteps(page: Page) {
  await expect(page).toHaveURL(/onboarding\?step=first_data/);
  await page.getByText("Skip for now").click();
  await expect(page).toHaveURL(/onboarding\?step=ai_client/);
  await page.getByText("Skip for now").click();
  await expect(page).toHaveURL(/onboarding\?step=inbox_address/);
  await page.getByText("Skip for now").click();
  await page.waitForURL("/", { waitUntil: "commit" });
}

async function checkSurface(page: Page, prefix: string) {
  const before = page.viewportSize();
  for (const theme of ["light", "dark"]) {
    await page.evaluate((value) => {
      localStorage.setItem("theme", value);
      document.documentElement.classList.remove("light", "dark");
      document.documentElement.classList.add(value);
      document.documentElement.style.colorScheme = value;
    }, theme);
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await page.evaluate(() => document.fonts.ready);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        width,
      );
      await expect(page).toHaveTitle(/\S/);
      const { violations } = await new AxeBuilder({ page }).analyze();
      expect(violations, `${prefix} ${theme} ${width}`).toEqual([]);
      const aiClient = prefix === "onboarding--state-ai_client";
      if (capture || (aiClient && process.env.SUMDOOR_CAPTURE_SCREENS === "1")) {
        if (width === 390 && (prefix.startsWith("home--") || aiClient)) {
          const height = await page.evaluate(() => {
            window.scrollTo(0, 0);
            for (const element of document.querySelectorAll("main, main *")) {
              if (element.scrollTop) element.scrollTop = 0;
            }
            return Math.max(window.innerHeight, document.documentElement.scrollHeight);
          });
          await page.setViewportSize({ width, height });
        }
        const png = await page.screenshot({
          path: join(import.meta.dirname, "screens", `${prefix}__${theme}__${width}.png`),
          animations: "disabled",
        });
        expect(png.length).toBeLessThanOrEqual(300_000);
      }
    }
  }
  if (before) await page.setViewportSize(before);
}

test.describe(
  "[control:ONBOARDING-SURFACE] optional onboarding and transaction empty states",
  { tag: "@lane:c" },
  () => {
    firstDataTest(
      "GB overrides a US browser, a manual Account completes first data, and dismissal persists across browsers",
      async ({ page, browser, watchPage, freshUser }) => {
        test.setTimeout(90_000);
        const stack = lane();
        await signInWithLink(stack, page, freshUser.email, { expectOnboarding: true });
        expect(await page.evaluate(() => navigator.language)).toBe("en-US");
        await chooseSelectOption(page, "home-country-select", "data-country-code", "GB");
        await page.getByRole("button", { name: "Edit locale and time zone" }).click();
        await expect(page.locator("#onboarding-locale")).toHaveValue("en-GB");
        await continueAndRefresh(page);
        await expect(page.getByTestId("base-currency-select")).toContainText("GBP");
        await page.getByTestId("onboarding-finish").click();
        await expect(page).toHaveURL(/onboarding\?step=first_data/);
        await expect(page.getByText("Import a CSV", { exact: true })).toBeVisible();
        await expect(page.getByText("Connect a bank")).toHaveCount(0);
        await expect(
          page.getByText(
            "Bank connections for United Kingdom are not enabled yet — import a CSV instead",
            { exact: true },
          ),
        ).toBeVisible();
        const csv = page.getByRole("link", { name: "Import a CSV" });
        await expect(csv).toBeEnabled();
        await expect(csv).toHaveAttribute("href", "/import?next=%2Fonboarding%3Fstep%3Dfirst_data");
        await checkSurface(page, "onboarding--state-first_data");
        await page.getByRole("button", { name: "Add an account by hand" }).click();
        const sheet = page.getByRole("dialog", { name: "Add an account by hand" });
        await sheet.getByLabel("Name", { exact: true }).fill("Pocket");
        await sheet.getByRole("combobox", { name: "Kind" }).click();
        await page.getByRole("option", { name: "Cash", exact: true }).click();
        await sheet.getByRole("combobox", { name: "Currency" }).click();
        await page.getByRole("option", { name: /\(GBP\)$/ }).click();
        await sheet.getByRole("button", { name: "Create account" }).click();
        await expect(sheet).toHaveCount(0);
        await expect(page.getByText("Done", { exact: true })).toBeVisible();
        await page.getByText("Continue", { exact: true }).click();
        await expect(page).toHaveURL(/onboarding\?step=ai_client/);
        const mcp = new URL("/mcp", stack.api).href;
        await expect(page.getByText(mcp, { exact: true })).toBeVisible();
        await expect(
          page.getByText(`claude mcp add --transport http sumdoor ${mcp}`, { exact: true }),
        ).toBeVisible();
        await expect(page.getByText("bunx @sumdoor/cli auth login", { exact: true })).toBeVisible();
        await expect(page.getByText("How to add a custom connector in Claude")).toHaveAttribute(
          "href",
          /^https:\/\/support\.claude\.com\/en\/articles\/11175166-/,
        );
        await expect(page.getByRole("link", { name: "Open ChatGPT Plugins" })).toHaveAttribute(
          "href",
          "https://chatgpt.com/plugins",
        );
        await checkSurface(page, "onboarding--state-ai_client");
        await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
        await page.getByRole("button", { name: "Copy address" }).click();
        await expect(page.getByRole("button", { name: "Copied" })).toBeVisible();
        expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(mcp);
        await page.getByText("Skip for now").click();
        await expect(page).toHaveURL(/onboarding\?step=inbox_address/);
        await page.getByText("Skip for now").click();
        await expect(page).toHaveURL("/");
        const checklist = page.locator('[data-widget-id="get_started"]');
        await expect(checklist.getByText("Connect an AI client")).toBeVisible();
        await expect(checklist.getByText("Add your first account")).toHaveCount(0);
        await expect(page.locator('[data-slot="net-worth-widget"]')).toBeVisible();
        await expect(page.getByText(freshUser.email, { exact: true })).toBeVisible();
        await checkSurface(page, "home--state-get_started");
        await checklist.getByRole("button", { name: "Dismiss" }).click();
        await expect(checklist).toHaveCount(0);
        const second = await browser.newContext();
        try {
          const tab = await second.newPage();
          watchPage(tab);
          await signInWithLink(stack, tab, freshUser.email);
          await expect(tab.locator('[data-slot="net-worth-widget"]')).toBeVisible();
          await expect(tab.locator('[data-widget-id="get_started"]')).toHaveCount(0);
        } finally {
          await second.close();
        }
      },
    );

    test("JP has no suggested currency", async ({ page, freshUser }) => {
      await signInWithLink(lane(), page, freshUser.email, { expectOnboarding: true });
      await chooseSelectOption(page, "home-country-select", "data-country-code", "JP");
      await continueAndRefresh(page);
      await expect(page.getByTestId("base-currency-select")).toHaveAttribute(
        "data-placeholder",
        "",
      );
      await expect(page.getByTestId("onboarding-finish")).toBeDisabled();
    });

    test("[control:S8-RETURN] returning from ChatGPT consent keeps Skip on denial and enables Continue after exchange", async ({
      page,
      request,
      mintedUser,
      watchPage,
    }) => {
      const stack = lane();
      await signInWithLink(stack, page, mintedUser.email);
      await page.goto("/onboarding?step=ai_client");
      const chatgpt = page.getByRole("link", { name: "Open ChatGPT Plugins" });
      await page
        .context()
        .route("https://chatgpt.com/**", (route) =>
          route.fulfill({ status: 200, contentType: "text/plain", body: "Connector" }),
        );
      const popup = page.waitForEvent("popup");
      await chatgpt.click();
      const tab = await popup;
      watchPage(tab);
      await expect(tab).toHaveURL("https://chatgpt.com/plugins");
      const redirect = "https://chatgpt.com/connector/oauth/sumdoor";
      const scope = "profile.read accounts.read profile.write";
      const registration = await request.post(new URL("/oauth/register", stack.api).href, {
        headers: { origin: "https://chatgpt.com" },
        data: {
          client_name: "ChatGPT",
          redirect_uris: [redirect],
          token_endpoint_auth_method: "none",
          scope,
        },
      });
      expect(registration.status()).toBe(201);
      const { client_id } = z.object({ client_id: z.string() }).parse(await registration.json());

      for (const decision of ["Deny", "Allow"]) {
        const verifier = randomBytes(32).toString("base64url");
        const params = new URLSearchParams({
          client_id,
          redirect_uri: redirect,
          scope,
          response_type: "code",
          state: randomBytes(16).toString("hex"),
          code_challenge: createHash("sha256").update(verifier).digest("base64url"),
          code_challenge_method: "S256",
        });
        await tab.goto(new URL(`/oauth/authorize?${params}`, stack.dashboard).href);
        await expect(tab.getByRole("heading", { name: "Authorize ChatGPT" })).toBeVisible();
        await expect(tab.getByRole("checkbox", { name: "Read Profile" })).toBeChecked();
        await expect(tab.getByRole("checkbox", { name: "Modify Profile" })).not.toBeChecked();
        await tab.getByRole("button", { name: decision, exact: true }).click();
        await tab.waitForURL(`${redirect}?**`);
        const callback = new URL(tab.url()).searchParams;
        expect(callback.get("state") === params.get("state")).toBe(true);
        if (decision === "Deny") {
          expect(callback.get("error")).toBe("access_denied");
          expect(callback.has("code")).toBe(false);
        } else {
          const token = await request.post(new URL("/oauth/token", stack.api).href, {
            form: {
              grant_type: "authorization_code",
              client_id,
              redirect_uri: redirect,
              code: callback.get("code") ?? "",
              code_verifier: verifier,
            },
          });
          expect(token.status()).toBe(200);
          expect(z.object({ scope: z.string() }).parse(await token.json()).scope).toBe(
            "profile.read accounts.read",
          );
        }
        await page.bringToFront();
        const refreshed = page.waitForResponse(
          (res) => new URL(res.url()).pathname === "/trpc/onboarding.get",
        );
        await page.evaluate(() => window.dispatchEvent(new Event("focus")));
        await refreshed;
        await expect(page).toHaveURL(/onboarding\?step=ai_client/);
        await expect(
          page.getByText(decision === "Deny" ? "Skip for now" : "Continue", { exact: true }),
        ).toBeVisible();
      }
      await tab.close();
      await page.getByText("Continue", { exact: true }).click();
      await expect(page).toHaveURL(/onboarding\?step=inbox_address/);
    });

    test("focus picks up an active client and Home hides a completed checklist", async ({
      page,
      mintedUser,
    }) => {
      const stack = lane();
      await signInWithLink(stack, page, mintedUser.email);
      await page.getByText("Connect an AI client", { exact: true }).click();
      await expect(page.getByText("Optional", { exact: true })).toBeVisible();
      runPsql(
        stack.dbUrl,
        `insert into private.api_keys (space_id,user_id,name,hash,hint,scopes)
      select id,owner_id,'Focus test',gen_random_uuid()::text,'test',array['profile.read'] from public.spaces where owner_id = '${mintedUser.id}';
      insert into public.accounts(space_id,name,kind,classification,currency,manual)
      select id,'Pocket','cash','asset','GBP',true from public.spaces where owner_id = '${mintedUser.id}';
      insert into public.inbox_items(space_id,source,file_paths,status)
      select id,'email',array[id || '/inbox/focus.pdf'],'processing' from public.spaces where owner_id = '${mintedUser.id}'`,
      );
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      await expect(page.getByText("Done", { exact: true })).toBeVisible();
      await page.getByText("Continue", { exact: true }).click();
      await expect(page).toHaveURL(/onboarding\?step=inbox_address/);
      await page.getByText("Go to Home").click();
      await expect(page.getByText(HOME_TEXT)).toBeVisible();
      await expect(page.locator('[data-widget-id="get_started"]')).toHaveCount(0);
    });

    test("the seeded other User sees their EUR Net worth and the open AI and Inbox steps", async ({
      page,
    }) => {
      const email = "other@sumdoor.localhost";
      await signInWithLink(lane(), page, email);
      await expect(page.getByText(email, { exact: true })).toBeVisible();
      const list = page.locator('[data-widget-id="get_started"]');
      await expect(list.getByText("Connect an AI client")).toBeVisible();
      await expect(list.getByText("Set up your Inbox")).toBeVisible();
      await expect(list.getByText("Add your first account")).toHaveCount(0);
      await expect(page.locator('[data-slot="net-worth-widget"]')).toContainText("12.435,60 €");
      await checkSurface(page, "home--as-other");
    });

    test("a new User sees all open steps and one onboarding read per empty transaction list", async ({
      page,
      mintedUser,
    }) => {
      test.setTimeout(90_000);
      const stack = lane();
      await signInWithLink(stack, page, mintedUser.email);
      const list = page.locator('[data-widget-id="get_started"]');
      await expect(list.getByText("Add your first account")).toBeVisible();
      await expect(list.getByText("Connect an AI client")).toBeVisible();
      await expect(list.getByText("Set up your Inbox")).toBeVisible();
      await expect(page.locator('[data-slot="net-worth-widget"]')).toBeVisible();
      const reads: string[] = [];
      page.on("request", (request) => {
        if (new URL(request.url()).pathname === "/trpc/onboarding.get") reads.push(request.url());
      });
      await page.goto("/transactions");
      await expect(page.locator('[data-variant="no_data"]')).toContainText(
        "There is no account yet.",
      );
      await checkSurface(page, "transactions--state-no_data");
      expect(reads).toHaveLength(1);
      await page.getByText("Add your data", { exact: true }).click();
      await expect(page.getByRole("dialog", { name: "Add data" })).toBeVisible();
      runPsql(
        stack.dbUrl,
        `insert into public.accounts(space_id,name,kind,classification,currency,manual)
      select id,'Pocket','cash','asset','GBP',true from public.spaces where owner_id = '${mintedUser.id}'`,
      );
      await page.goto("/transactions");
      const empty = page.locator('[data-variant="none_yet"]');
      await expect(
        empty.getByText("No transactions yet. Import a CSV, or they arrive with the next sync."),
      ).toBeVisible();
      await checkSurface(page, "transactions--state-none_yet");
      expect(reads).toHaveLength(2);
      await empty.getByText("Import a CSV", { exact: true }).click();
      await expect(page).toHaveURL("/import?next=%2Ftransactions");
    });
  },
);
