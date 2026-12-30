import { createHash } from "node:crypto";
import { join } from "node:path";

import AxeBuilder from "@axe-core/playwright";
import { expect, type Page } from "@playwright/test";
import { generateTotpCode } from "@sumdoor/supabase/test/totp";
import { z } from "zod";

import { lane } from "./lane";
import { runPsql, signInWithLink, test } from "./sign-in";

async function verifyOwner(page: Page) {
  await page.getByTestId("developer-aal2-setup-trigger").click();
  const totpSecretInput = page.getByTestId("mfa-totp-secret");
  await expect(totpSecretInput).toBeVisible();
  const mfaDialogAxe = await new AxeBuilder({ page }).analyze();
  expect(mfaDialogAxe.violations).toEqual([]);

  const totpSecret = await totpSecretInput.inputValue();
  await page.locator("#developer-mfa-code").fill(generateTotpCode(totpSecret, Date.now()));
  await page.getByTestId("mfa-verify-submit").click();

  await expect(page.locator('[data-slot="dialog-content"]')).toHaveCount(0);
  await expect(page.locator('[data-slot="developer-aal2-notice"]')).toHaveCount(0);
  await expect(page.getByTestId("create-api-key-trigger")).toBeEnabled();
}

test.describe("Settings > Developer (B05/S6)", { tag: "@lane:spine" }, () => {
  test("enrolls TOTP to AAL2 in-app, mints a show-once read-only key, answers /v1/profile, stores hash only, revokes to 401, and passes axe in both themes", async ({
    page,
    mintedUser,
  }) => {
    const stack = lane();
    await page.emulateMedia({ reducedMotion: "reduce" });
    await signInWithLink(stack, page, mintedUser.email);

    await page.goto("/settings/developer");
    await expect(page.locator('[data-slot="settings-developer"]')).toBeVisible();
    await expect(page.locator('[data-slot="developer-aal2-notice"]')).toBeVisible();
    await expect(page.getByTestId("create-api-key-trigger")).toBeDisabled();

    await verifyOwner(page);

    const lightAxe = await new AxeBuilder({ page }).analyze();
    expect(lightAxe.violations).toEqual([]);

    await page.evaluate(() => {
      document.documentElement.classList.remove("light");
      document.documentElement.classList.add("dark");
      document.documentElement.style.colorScheme = "dark";
    });
    const darkAxe = await new AxeBuilder({ page }).analyze();
    expect(darkAxe.violations).toEqual([]);
    await page.evaluate(() => {
      document.documentElement.classList.remove("dark");
      document.documentElement.classList.add("light");
      document.documentElement.style.colorScheme = "light";
    });

    await page.getByTestId("create-api-key-trigger").click();
    await expect(page.locator('[data-slot="create-api-key-form"]')).toBeVisible();
    const createDialogAxe = await new AxeBuilder({ page }).analyze();
    expect(createDialogAxe.violations).toEqual([]);
    await page.locator("#api-key-name").fill("E2E Read Key");
    await page.getByTestId("create-api-key-submit").click();

    const secretInput = page.getByTestId("created-api-key-secret");
    await expect(secretInput).toBeVisible();
    const secret = await secretInput.inputValue();
    expect(secret.startsWith("sumdoor_pat_")).toBe(true);
    await page.getByTestId("created-api-key-done").click();
    await expect(secretInput).toHaveCount(0);

    const profileRes = await page.request.get(new URL("/v1/profile", stack.api).href, {
      headers: { authorization: `Bearer ${secret}` },
    });
    expect(profileRes.status()).toBe(200);
    const profileBody = z
      .object({
        id: z.guid(),
        email: z.email(),
        space: z.object({ id: z.guid(), baseCurrency: z.string(), homeCountry: z.string() }),
      })
      .parse(await profileRes.json());
    expect(profileBody.id).toBe(mintedUser.id);
    expect(profileBody.email).toBe(mintedUser.email);

    const writeRes = await page.request.patch(new URL("/v1/profile", stack.api).href, {
      headers: {
        authorization: `Bearer ${secret}`,
        "content-type": "application/json",
      },
      data: { fullName: "Refused" },
    });
    expect(writeRes.status()).toBe(403);

    const expectedHash = createHash("sha256").update(secret).digest("hex");
    const dbCheck = runPsql(
      stack.dbUrl,
      `SELECT hash || '|' || prefix || '|' || hint FROM private.api_keys WHERE user_id = '${mintedUser.id}'::uuid AND name = 'E2E Read Key'`,
    );
    expect(dbCheck).toBe(`${expectedHash}|sumdoor_pat_|${secret.slice(-4)}`);

    await page.reload();
    await expect(page.locator('[data-slot="api-key-row"]')).toHaveCount(1);
    await expect(page.locator('[data-slot="api-key-row"]')).toContainText(
      `sumdoor_pat_…${secret.slice(-4)}`,
    );
    await expect(page.locator("body")).not.toContainText(secret);

    await page.getByTestId("revoke-api-key-trigger").click();
    await page.getByTestId("confirm-revoke-api-key").click();
    await expect(page.locator('[data-slot="api-key-row"]')).toContainText("Revoked");

    const revokedRes = await page.request.get(new URL("/v1/profile", stack.api).href, {
      headers: { authorization: `Bearer ${secret}` },
    });
    expect(revokedRes.status()).toBe(401);
  });
});

async function capture(page: Page, state: string, theme: string, width: number) {
  await page.evaluate(() => document.fonts.ready);
  await page.setViewportSize({
    width,
    height: await page.evaluate(() => document.documentElement.scrollHeight),
  });
  await page.mouse.move(width - 1, 1);
  await page.evaluate(() => window.scrollTo(0, 0));
  expect(
    await page.evaluate(() => document.documentElement.scrollHeight <= window.innerHeight),
  ).toBe(true);
  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(violations.map((v) => [v.id, v.nodes.map((n) => n.target)])).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
  const path = join(
    import.meta.dirname,
    "screens",
    `settings-developer${state}__${theme}__${width}.png`,
  );
  const png = await page.screenshot({
    ...(process.env.SUMDOOR_CAPTURE_SCREENS === "1" ? { path } : {}),
    animations: "disabled",
    fullPage: true,
  });
  expect(png.length).toBeGreaterThan(10000);
  expect(png.length).toBeLessThanOrEqual(300000);
}

test.describe("Developer tool restrictions", { tag: "@lane:c" }, () => {
  test.describe.configure({ timeout: 120000 });
  test("[control:KEY-ui] the owner can cancel, save, reload and clear disabled tools", async ({
    page,
    mintedUser,
    browser,
  }) => {
    const stack = lane();
    const errors: string[] = [];
    function observe(target: Page) {
      target.on("pageerror", (error) => errors.push(error.message));
      target.on("console", (msg) => {
        if (msg.type() === "error" || /hydrat/i.test(msg.text())) errors.push(msg.text());
      });
    }
    observe(page);
    await page.emulateMedia({ reducedMotion: "reduce" });
    runPsql(
      stack.dbUrl,
      `insert into private.api_keys (space_id,user_id,name,hash,hint,scopes,disabled_tools)
      select id,owner_id,'Monthly reports',gen_random_uuid()::text,'8nQ2',
        '{accounts.read,profile.read,reports.read,transactions.read}', '{profile_get}'
      from public.spaces where owner_id='${mintedUser.id}'`,
    );
    await signInWithLink(stack, page, mintedUser.email);
    await page.goto("/settings/developer");
    const row = page.locator('[data-slot="api-key-row"]');
    const edit = row.getByRole("button", { name: "Edit tools" });
    const dialog = page.getByRole("dialog");
    const profile = dialog.getByRole("checkbox", { name: "profile_get", exact: true });
    const accounts = dialog.getByRole("checkbox", { name: "accounts_list", exact: true });
    const save = dialog.getByRole("button", { name: "Save changes" });
    await expect(edit).toBeDisabled();
    await verifyOwner(page);
    await edit.click();
    await profile.uncheck();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await edit.click();
    await expect(profile).toBeChecked();
    await dialog.getByRole("searchbox").fill("accounts_list");
    await accounts.check();
    await save.click();
    await expect(dialog).toHaveCount(0);
    await expect(row).toContainText("2 tools disabled");
    for (const theme of ["light", "dark"]) {
      await page.evaluate((value) => localStorage.setItem("theme", value), theme);
      await page.reload();
      await expect(page.locator("html")).toHaveClass(new RegExp(theme));
      await expect(row).toContainText("2 tools disabled");
      for (const width of [1440, 390]) {
        await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
        await capture(page, "", theme, width);
        await edit.click();
        await expect(profile).toBeChecked();
        await expect(accounts).toBeChecked();
        await expect(page.getByTestId("created-api-key-secret")).toHaveCount(0);
        await capture(page, "--edit", theme, width);
        await page.keyboard.press("Escape");
        await expect(dialog).toHaveCount(0);
      }
    }
    await edit.click();
    await profile.uncheck();
    await accounts.uncheck();
    await save.click();
    await expect(row).toContainText("No tools disabled");
    await page.reload();
    await edit.click();
    await expect(profile).not.toBeChecked();
    await expect(accounts).not.toBeChecked();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    const other = await browser.newPage();
    observe(other);
    try {
      await signInWithLink(stack, other, "other@sumdoor.localhost");
      await other.goto("/settings/developer");
      await expect(other.locator('[data-slot="developer-api-keys-section"]')).toBeVisible();
      await expect(other.getByText("Monthly reports", { exact: true })).toHaveCount(0);
    } finally {
      await other.close();
    }
    expect(errors).toEqual([]);
  });
});
