import { createHash, createHmac } from "node:crypto";
import AxeBuilder from "@axe-core/playwright";
import { expect } from "@playwright/test";
import { z } from "zod";
import { lane } from "./lane";
import { runPsql, signInWithLink, test } from "./sign-in";

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

function decodeBase32(secret: string): Buffer {
  const cleaned = secret.toUpperCase().replace(/[^A-Z2-7]/g, "");
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const ch of cleaned) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx < 0) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((value >>> bits) & 0xff);
    }
  }
  return Buffer.from(bytes);
}

function generateTotpCode(secret: string, nowMs: number = Date.now()): string {
  const key = decodeBase32(secret);
  const counter = Math.floor(nowMs / 1000 / 30);
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(counter), 0);
  const digest = createHmac("sha1", key).update(buf).digest();
  const offset = (digest.at(-1) ?? 0) & 0x0f;
  const code =
    (((digest[offset] ?? 0) & 0x7f) << 24) |
    (((digest[offset + 1] ?? 0) & 0xff) << 16) |
    (((digest[offset + 2] ?? 0) & 0xff) << 8) |
    ((digest[offset + 3] ?? 0) & 0xff);
  return String(code % 1_000_000).padStart(6, "0");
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
    await expect(page.locator('[data-slot="create-api-key-trigger"]')).toBeDisabled();

    await page.locator('[data-slot="developer-aal2-setup-trigger"]').click();
    const totpSecretInput = page.locator('[data-slot="mfa-totp-secret"]');
    await expect(totpSecretInput).toBeVisible();
    const mfaDialogAxe = await new AxeBuilder({ page }).analyze();
    expect(mfaDialogAxe.violations).toEqual([]);

    const totpSecret = await totpSecretInput.inputValue();
    await page.locator("#developer-mfa-code").fill(generateTotpCode(totpSecret));
    await page.locator('[data-slot="mfa-verify-submit"]').click();

    await expect(page.locator('[data-slot="dialog-content"]')).toHaveCount(0);
    await expect(page.locator('[data-slot="developer-aal2-notice"]')).toHaveCount(0);
    await expect(page.locator('[data-slot="create-api-key-trigger"]')).toBeEnabled();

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

    await page.locator('[data-slot="create-api-key-trigger"]').click();
    await expect(page.locator('[data-slot="create-api-key-form"]')).toBeVisible();
    const createDialogAxe = await new AxeBuilder({ page }).analyze();
    expect(createDialogAxe.violations).toEqual([]);
    await page.locator("#api-key-name").fill("E2E Read Key");
    await page.locator('[data-slot="create-api-key-submit"]').click();

    const secretInput = page.locator('[data-slot="created-api-key-secret"]');
    await expect(secretInput).toBeVisible();
    const secret = await secretInput.inputValue();
    expect(secret.startsWith("nech_pat_")).toBe(true);
    await page.locator('[data-slot="created-api-key-done"]').click();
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
    expect(dbCheck).toBe(`${expectedHash}|nech_pat_|${secret.slice(-4)}`);

    await page.reload();
    await expect(page.locator('[data-slot="api-key-row"]')).toHaveCount(1);
    await expect(page.locator('[data-slot="api-key-row"]')).toContainText(
      `nech_pat_…${secret.slice(-4)}`,
    );
    await expect(page.locator("body")).not.toContainText(secret);

    await page.locator('[data-slot="revoke-api-key-trigger"]').click();
    await page.locator('[data-slot="confirm-revoke-api-key"]').click();
    await expect(page.locator('[data-slot="api-key-row"]')).toContainText("Revoked");

    const revokedRes = await page.request.get(new URL("/v1/profile", stack.api).href, {
      headers: { authorization: `Bearer ${secret}` },
    });
    expect(revokedRes.status()).toBe(401);
  });
});
