import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, type Response } from "@playwright/test";
import { z } from "zod";

import { lane } from "./lane";
import { runPsql, signInWithLink, test } from "./sign-in";

const stack = lane();
const settings = "/settings/general";
const update = /\/trpc\/profile\.update$/;
const input = z.object({ json: z.record(z.string(), z.unknown()) });

function seed(userId: string) {
  const owner = z.uuid().parse(userId);
  const space = runPsql(stack.dbUrl, `select id from public.spaces where owner_id = '${owner}'`);
  const spaceId = z.uuid().parse(space);
  runPsql(
    stack.dbUrl,
    `with account as (
    insert into public.accounts (space_id, name, kind, classification, currency, manual, history_complete_from)
    values ('${spaceId}', 'Everyday', 'checking', 'asset', 'GBP', true, '2026-10-01')
    returning id, space_id
  )
  insert into public.transactions (space_id, account_id, booked_date, amount_minor, currency, status)
  select space_id, id, '2026-10-05', -100, 'GBP', 'posted' from account`,
  );
  return spaceId;
}

function putRun(spaceId: string, status: "running" | "failed") {
  runPsql(
    stack.dbUrl,
    `insert into public.base_currency_runs
    (space_id, from_currency, to_currency, status, finished_at)
    values ('${spaceId}', 'GBP', 'EUR', '${status}', ${status === "failed" ? "now()" : "null"})`,
  );
}

const save = (page: Page) => page.getByRole("button", { name: "Save changes" });

test.describe("Base currency", { tag: "@lane:spine" }, () => {
  for (const status of ["running", "failed"] as const) {
    test(`an unrelated edit omits Base currency while the run is ${status}`, async ({
      page,
      mintedUser,
    }) => {
      const spaceId = seed(mintedUser.id);
      putRun(spaceId, status);
      await signInWithLink(stack, page, mintedUser.email);
      await page.goto(settings);
      if (status === "running") await updating(page);
      await page.getByLabel("Full name").fill("Ada");
      const response = page.waitForResponse(update);
      await save(page).click();
      const result = await response;
      expect(input.parse(result.request().postDataJSON()).json).not.toHaveProperty("baseCurrency");
      expect(result.status()).toBe(200);
      await expect(page.getByText("Profile updated.")).toBeVisible();
      expect(
        runPsql(stack.dbUrl, `select full_name from public.users where id = '${mintedUser.id}'`),
      ).toBe("Ada");
    });
  }

  test("a Space without Accounts saves directly and the next name edit omits the new currency", async ({
    page,
    mintedUser,
  }) => {
    await signInWithLink(stack, page, mintedUser.email);
    await page.goto(settings);
    await selectEuro(page);
    const response = page.waitForResponse(update);
    await save(page).click();
    expect((await response).status()).toBe(200);
    await expect(page.getByText("Profile updated.")).toBeVisible();
    await expect(page.locator("#settings-base-currency")).toContainText("Euro (EUR)");
    await page.getByLabel("Full name").fill("Ada");
    const edit = page.waitForResponse(update);
    await save(page).click();
    const result = await edit;
    expect(input.parse(result.request().postDataJSON()).json).not.toHaveProperty("baseCurrency");
    expect(result.status()).toBe(200);
  });

  test("Cancel writes nothing and Confirm replays the same edit through completion", async ({
    page,
    mintedUser,
  }) => {
    const spaceId = seed(mintedUser.id);
    await signInWithLink(stack, page, mintedUser.email);
    await page.goto(settings);
    await subscribed(page);
    await page.getByLabel("Full name").fill("Ada");
    await selectEuro(page);
    await ask(page, "Save changes", "EUR");
    await page.getByRole("button", { name: "Cancel" }).click();
    await expect(page.getByRole("dialog")).toBeHidden();
    expect(
      runPsql(stack.dbUrl, `select full_name from public.users where id = '${mintedUser.id}'`),
    ).toBe("");
    expect(
      runPsql(
        stack.dbUrl,
        `select count(*) from public.base_currency_runs where space_id = '${spaceId}'`,
      ),
    ).toBe("0");
    await selectEuro(page);
    const replay = await ask(page, "Save changes", "EUR");
    expect(replay.fields).toMatchObject({ fullName: "Ada", baseCurrency: "EUR" });

    const release = Promise.withResolvers<void>();
    await page.route(update, async (route) => {
      await release.promise;
      await route.continue();
    });
    const result = page.waitForResponse(update);
    const refresh = page.waitForResponse(/\/trpc\/profile\.get\?/);
    await page.getByRole("button", { name: "Confirm", exact: true }).click();
    try {
      await updating(page);
    } finally {
      release.resolve();
    }
    checkReplay(await result, replay);
    await refresh;
    await completed(page, spaceId, "EUR");
    expect(
      runPsql(stack.dbUrl, `select full_name from public.users where id = '${mintedUser.id}'`),
    ).toBe("Ada");
  });

  test("a competing switch returns 409 and broadcasts both run and Space changes", async ({
    page,
    mintedUser,
  }) => {
    const spaceId = seed(mintedUser.id);
    await signInWithLink(stack, page, mintedUser.email);
    await page.goto(settings);
    await subscribed(page);
    await selectEuro(page);
    await page.route(update, async (route) => {
      putRun(spaceId, "running");
      await route.continue();
    });
    const response = page.waitForResponse(update);
    await save(page).click();
    expect((await response).status()).toBe(409);
    await expect(page.getByText("A Base currency change is already running.")).toBeVisible();
    await updating(page);
    await axe(page);
    const refresh = page.waitForResponse(/\/trpc\/profile\.get\?/);
    runPsql(
      stack.dbUrl,
      `update public.base_currency_runs set status = 'failed', finished_at = now()
      where space_id = '${spaceId}'`,
    );
    await refresh;
    await expect(page.getByText("Failed", { exact: true })).toBeVisible();
    await expect(page.getByText("A Base currency change is already running.")).toBeHidden();
    const spaceRefresh = page.waitForResponse(/\/trpc\/profile\.get\?/);
    runPsql(stack.dbUrl, `update public.spaces set updated_at = now() where id = '${spaceId}'`);
    await spaceRefresh;
  });

  test("a 503 when the inline calculation fails shows an alert and the recovery actions", async ({
    page,
    mintedUser,
  }) => {
    const spaceId = seed(mintedUser.id);
    runPsql(
      stack.dbUrl,
      `update public.transactions set amount_minor = ${Number.MAX_SAFE_INTEGER} where space_id = '${spaceId}'`,
    );
    await signInWithLink(stack, page, mintedUser.email);
    await page.goto(settings);
    await selectEuro(page);
    await ask(page, "Save changes", "EUR");
    const response = page.waitForResponse(update);
    await page.getByRole("button", { name: "Confirm", exact: true }).click();
    expect((await response).status()).toBe(503);
    await expect(
      page
        .getByRole("alert")
        .filter({ hasText: "We couldn’t complete your Base currency change." }),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Try Euro again" })).toBeVisible();
  });

  for (const theme of ["light", "dark"] as const) {
    const target = theme === "light" ? "EUR" : "GBP";
    const action = target === "EUR" ? "Try Euro again" : "Keep British Pound";
    test(`${action} confirms and completes, with axe clean in ${theme}`, async ({
      page,
      mintedUser,
    }) => {
      const spaceId = seed(mintedUser.id);
      await page.addInitScript((value) => localStorage.setItem("theme", value), theme);
      await signInWithLink(stack, page, mintedUser.email);
      await page.goto(settings);
      await subscribed(page);
      await expect(page.locator("html")).toHaveClass(new RegExp(theme));
      await axe(page);
      putRun(spaceId, "failed");
      await expect(page.getByText("Failed", { exact: true })).toHaveClass(/text-danger-ink/);
      await expect(page.getByRole("button", { name: "Try Euro again" })).toBeVisible();
      await expect(page.getByRole("button", { name: "Keep British Pound" })).toBeVisible();
      await axe(page);
      const replay = await ask(page, action, target);
      expect(replay.fields).toEqual({ baseCurrency: target });
      await axe(page);
      const result = page.waitForResponse(update);
      await page.getByRole("button", { name: "Confirm", exact: true }).click();
      checkReplay(await result, replay);
      await completed(page, spaceId, target);
    });

    test(`onboarding explains the change and passes axe in ${theme}`, async ({
      page,
      freshUser,
    }) => {
      await page.addInitScript((value) => localStorage.setItem("theme", value), theme);
      await signInWithLink(stack, page, freshUser.email, { expectOnboarding: true });
      await page.getByTestId("home-country-select").click();
      await page.locator('[role="option"][data-country-code="GB"]').click();
      await page.getByTestId("onboarding-continue").click();
      await expect(page).toHaveURL(/\/onboarding\?step=base_currency/);
      await expect(page.locator("html")).toHaveClass(new RegExp(theme));
      await expect(
        page.getByText("You can change your Base currency later in Settings."),
      ).toBeVisible();
      await axe(page);
    });
  }
});

const subscribed = (page: Page) =>
  expect(page.locator('[data-slot="realtime-bridge"]')).toHaveAttribute(
    "data-realtime-status",
    "subscribed",
    { timeout: 10_000 },
  );

async function axe(page: Page) {
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
}

async function selectEuro(page: Page) {
  await page.locator("#settings-base-currency").click();
  await page.getByRole("option", { name: "Euro (EUR)", exact: true }).click();
}

async function ask(page: Page, action: string, target: "EUR" | "GBP") {
  const answer = page.waitForResponse(update);
  await page.getByRole("button", { name: action, exact: true }).click();
  const response = await answer;
  expect(response.status()).toBe(412);
  const { confirmToken, reason } = z
    .object({
      error: z.object({
        json: z.object({
          data: z.object({
            code: z.literal("CONFIRM_REQUIRED"),
            confirmToken: z.string().min(1),
            reason: z.string(),
          }),
        }),
      }),
    })
    .parse(await response.json()).error.json.data;
  expect(reason).toContain(
    target === "EUR" ? "from British Pound to Euro" : "current Base currency (British Pound)",
  );
  expect(reason).toContain("1 Transaction");
  expect(reason).toContain("Updating…");
  await expect(page.getByRole("dialog").locator('[data-slot="dialog-description"]')).toHaveText(
    reason,
  );
  return { fields: input.parse(response.request().postDataJSON()).json, token: confirmToken };
}

function checkReplay(response: Response, replay: Awaited<ReturnType<typeof ask>>) {
  expect(response.status()).toBe(200);
  const { confirmToken, ...fields } = input.parse(response.request().postDataJSON()).json;
  expect(confirmToken === replay.token).toBe(true);
  expect(fields).toEqual(replay.fields);
}

async function updating(page: Page) {
  const currency = page.locator("#settings-base-currency");
  await expect(page.getByText("Updating…", { exact: true })).toHaveClass(/text-info-ink/);
  await expect(currency).toBeDisabled();
  await expect(currency).toContainText("British Pound (GBP)");
  await expect(currency.locator('[data-slot="select-value"]')).toHaveClass(/text-muted-foreground/);
}

async function completed(page: Page, spaceId: string, target: "EUR" | "GBP") {
  await expect(page.getByRole("dialog")).toBeHidden();
  await expect(page.getByText("Updating…", { exact: true })).toBeHidden();
  await expect(page.getByText("Failed", { exact: true })).toBeHidden();
  await expect(page.locator("#settings-base-currency")).toBeEnabled();
  await expect(page.locator("#settings-base-currency")).toContainText(`(${target})`);
  expect(
    runPsql(
      stack.dbUrl,
      `select to_currency from public.base_currency_runs where space_id = '${spaceId}' and status = 'completed'`,
    ),
  ).toBe(target);
  expect(
    runPsql(
      stack.dbUrl,
      `select base_currency from public.transactions where space_id = '${spaceId}'`,
    ),
  ).toBe(target);
}
