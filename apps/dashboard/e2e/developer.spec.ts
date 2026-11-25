import { createHash, createHmac } from "node:crypto";
import AxeBuilder from "@axe-core/playwright";
import { expect, type Page } from "@playwright/test";
import { z } from "zod";
import { type Lane, lane } from "./lane";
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

function readAuthCookieMeta(
  cookies: readonly {
    readonly name: string;
    readonly value: string;
    readonly domain: string;
    readonly path: string;
    readonly httpOnly: boolean;
    readonly secure: boolean;
    readonly sameSite: "Strict" | "Lax" | "None";
  }[],
) {
  const chunks = cookies
    .filter((cookie) => /-auth-token(?:\.\d+)?$/.test(cookie.name))
    .sort((a, b) => a.name.localeCompare(b.name));
  const first = chunks[0];
  if (first === undefined) throw new Error("No Supabase auth cookie found");
  const baseName = first.name.replace(/\.\d+$/, "");
  const raw = chunks.map((cookie) => cookie.value).join("");
  const decoded = raw.startsWith("base64-")
    ? Buffer.from(raw.slice("base64-".length), "base64url").toString("utf8")
    : decodeURIComponent(raw);
  const accessToken = z
    .object({ access_token: z.string() })
    .parse(JSON.parse(decoded)).access_token;
  return {
    baseName,
    chunkNames: chunks.map((cookie) => cookie.name),
    template: first,
    accessToken,
  };
}

async function upgradeSessionToAal2(stack: Lane, page: Page): Promise<void> {
  const cookies = await page.context().cookies(stack.dashboard.href);
  const meta = readAuthCookieMeta(cookies);

  const authHeaders = {
    apikey: stack.publishableKey,
    authorization: `Bearer ${meta.accessToken}`,
    "content-type": "application/json",
  };

  const enrollRes = await page.request.post(new URL("/auth/v1/factors", stack.supabase).href, {
    headers: authHeaders,
    data: { factor_type: "totp", friendly_name: "e2e-totp" },
  });
  expect(enrollRes.status()).toBe(200);
  const enrolled = z
    .object({
      id: z.string(),
      totp: z.object({ secret: z.string() }),
    })
    .parse(await enrollRes.json());

  const challengeRes = await page.request.post(
    new URL(`/auth/v1/factors/${enrolled.id}/challenge`, stack.supabase).href,
    { headers: authHeaders, data: {} },
  );
  expect(challengeRes.status()).toBe(200);
  const challenge = z.object({ id: z.string() }).parse(await challengeRes.json());

  const verifyRes = await page.request.post(
    new URL(`/auth/v1/factors/${enrolled.id}/verify`, stack.supabase).href,
    {
      headers: authHeaders,
      data: {
        challenge_id: challenge.id,
        code: generateTotpCode(enrolled.totp.secret),
      },
    },
  );
  expect(verifyRes.status()).toBe(200);
  const aal2Session: unknown = await verifyRes.json();

  const encoded = `base64-${Buffer.from(JSON.stringify(aal2Session), "utf8").toString("base64url")}`;
  const CHUNK_SIZE = 3180;
  const parts: string[] = [];
  for (let offset = 0; offset < encoded.length; offset += CHUNK_SIZE) {
    parts.push(encoded.slice(offset, offset + CHUNK_SIZE));
  }

  for (const name of meta.chunkNames) {
    await page.context().clearCookies({ name });
  }
  await page.context().addCookies(
    parts.map((value, index) => ({
      name: parts.length === 1 ? meta.baseName : `${meta.baseName}.${index}`,
      value,
      domain: meta.template.domain,
      path: meta.template.path,
      httpOnly: meta.template.httpOnly,
      secure: meta.template.secure,
      sameSite: meta.template.sameSite,
    })),
  );

  await page.goto("/settings/developer");
  await expect(page.locator('[data-slot="settings-developer"]')).toBeVisible();
}

test.describe("Settings > Developer (B05/S6)", { tag: "@lane:spine" }, () => {
  test("mints a show-once read-only key at AAL2, answers /v1/profile, stores hash only, revokes to 401, and passes axe in both themes", async ({
    page,
    mintedUser,
  }) => {
    const stack = lane();
    await signInWithLink(stack, page, mintedUser.email);

    // At AAL1, Settings > Developer lists keys and shows the AAL2 requirement notice.
    await page.goto("/settings/developer");
    await expect(page.locator('[data-slot="settings-developer"]')).toBeVisible();
    await expect(page.locator('[data-slot="developer-aal2-notice"]')).toBeVisible();
    await expect(page.locator('[data-slot="create-api-key-trigger"]')).toBeDisabled();

    // Upgrade to AAL2 via real Supabase TOTP enrollment + /verify?mfa=1.
    await upgradeSessionToAal2(stack, page);
    await expect(page.locator('[data-slot="developer-aal2-notice"]')).toHaveCount(0);
    await expect(page.locator('[data-slot="create-api-key-trigger"]')).toBeEnabled();

    // Axe check in light and dark themes.
    await page.emulateMedia({ reducedMotion: "reduce" });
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

    // Mint a read-only API key on the page.
    await page.locator('[data-slot="create-api-key-trigger"]').click();
    await page.locator("#api-key-name").fill("E2E Read Key");
    await page.locator('[data-slot="create-api-key-submit"]').click();

    const secretInput = page.locator('[data-slot="created-api-key-secret"]');
    await expect(secretInput).toBeVisible();
    const secret = await secretInput.inputValue();
    expect(secret.startsWith("nech_pat_")).toBe(true);
    await page.locator('[data-slot="created-api-key-done"]').click();
    await expect(secretInput).toHaveCount(0);

    // Goal sentence: minted read-only key answers GET /v1/profile and refuses PATCH /v1/profile.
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

    // Verify DB row holds only sha256 hash, prefix, and 4-char hint (never plaintext).
    const expectedHash = createHash("sha256").update(secret).digest("hex");
    const dbCheck = runPsql(
      stack.dbUrl,
      `SELECT hash || '|' || prefix || '|' || hint FROM private.api_keys WHERE user_id = '${mintedUser.id}'::uuid AND name = 'E2E Read Key'`,
    );
    expect(dbCheck).toBe(`${expectedHash}|nech_pat_|${secret.slice(-4)}`);

    // Reloading never shows the secret again, only the masked hint row.
    await page.reload();
    await expect(page.locator('[data-slot="api-key-row"]')).toHaveCount(1);
    await expect(page.locator('[data-slot="api-key-row"]')).toContainText(
      `nech_pat_…${secret.slice(-4)}`,
    );
    await expect(page.locator("body")).not.toContainText(secret);

    // Revoke key via confirmation dialog -> immediate 401 on /v1/profile.
    await page.locator('[data-slot="revoke-api-key-trigger"]').click();
    await page.locator('[data-slot="confirm-revoke-api-key"]').click();
    await expect(page.locator('[data-slot="api-key-row"]')).toContainText("Revoked");

    const revokedRes = await page.request.get(new URL("/v1/profile", stack.api).href, {
      headers: { authorization: `Bearer ${secret}` },
    });
    expect(revokedRes.status()).toBe(401);
  });
});
