import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";

import { expect, type Page, test as base } from "@playwright/test";
import owner from "@sumdoor/supabase/seed/owner-market.json" with { type: "json" };
import { z } from "zod";

import { type Lane, lane, REPO_ROOT } from "./lane";

export const HOME_TEXT = "Safe to spend";

function bun(args: readonly string[], env: NodeJS.ProcessEnv = process.env): string {
  const run = spawnSync("bun", args, { cwd: REPO_ROOT, encoding: "utf8", env });
  if (run.status !== 0) {
    throw new Error(`bun ${args.join(" ")} exited ${run.status}: ${run.stderr}`);
  }
  return run.stdout;
}

export function runPsql(dbUrl: string, sql: string): string {
  const run = spawnSync(
    "psql",
    [dbUrl, "-X", "-q", "-t", "-A", "-v", "ON_ERROR_STOP=1", "-c", sql],
    {
      cwd: REPO_ROOT,
      encoding: "utf8",
    },
  );
  if (run.status !== 0) {
    throw new Error(`psql exited ${run.status}: ${run.stderr}`);
  }
  return run.stdout.trim();
}

function markUserOnboarded(dbUrl: string, userId: string): void {
  const safeId = z.uuid().parse(userId);
  const country = z
    .string()
    .regex(/^[A-Z]{2}$/)
    .parse(owner.homeCountry);
  const onboarded = runPsql(
    dbUrl,
    `WITH market AS (
       SELECT p.code, p.currency_default, p.locale_default, p.timezone_default, c.exponent
       FROM public.country_profiles p JOIN public.currencies c ON c.code = p.currency_default
       WHERE p.code = '${country}'
     ), updated AS (
       UPDATE public.spaces SET home_country = market.code, base_currency = market.currency_default
       FROM market WHERE owner_id = '${safeId}'::uuid RETURNING owner_id
     )
     UPDATE public.users SET locale = market.locale_default, timezone = market.timezone_default, onboarded_at = now()
     FROM market, updated WHERE id = updated.owner_id
     RETURNING id, market.currency_default, market.exponent, market.timezone_default;`,
  );
  expect(onboarded).toBe(
    [safeId, owner.currency.code, owner.currency.exponent, owner.timezone].join("|"),
  );
}

export function signInLink(stack: Lane, email: string): string {
  const env = {
    ...process.env,
    SUPABASE_URL: stack.supabase.href,
    SUPABASE_SECRET_KEY: stack.secretKey,
  };
  const args = ["--no-env-file", "tooling/auth/sign-in-link.ts", email, stack.dashboard.href];
  return bun(args, env).trim();
}

export async function signInWithLink(
  stack: Lane,
  page: Page,
  email: string,
  options?: { readonly expectOnboarding?: boolean },
) {
  await page.goto(signInLink(stack, email));
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  if (options?.expectOnboarding === true) {
    await page.waitForURL((url) => url.pathname === "/onboarding", { waitUntil: "commit" });
    await expect(page.locator('[data-slot="onboarding-home-country"]')).toBeVisible();
    return;
  }
  await page.waitForURL("/", { waitUntil: "commit" });
  await expect(page.getByText(HOME_TEXT)).toBeVisible();
}

const MintedUser = z.object({ id: z.uuid(), email: z.email() });
type MintedUser = z.infer<typeof MintedUser>;

export const test = base.extend<{
  mintedUser: MintedUser;
  freshUser: MintedUser;
  freshUserEmail: string | undefined;
}>({
  freshUserEmail: [undefined, { option: true }],
  mintedUser: async ({ request }, use) => {
    const stack = lane();
    const email = `e2e-${randomUUID()}@sumdoor.localhost`;
    const raw: unknown = JSON.parse(bun(["tooling/auth/mint-user.ts", "--email", email]));
    const user = MintedUser.parse(raw);
    markUserOnboarded(stack.dbUrl, user.id);
    await use(user);
    const deleted = await request.delete(
      new URL(`/auth/v1/admin/users/${user.id}`, stack.supabase).href,
      { headers: { apikey: stack.secretKey } },
    );
    expect(deleted.status()).toBe(200);
  },
  freshUser: async ({ request, freshUserEmail }, use) => {
    const stack = lane();
    const email = freshUserEmail ?? `e2e-fresh-${randomUUID()}@sumdoor.localhost`;
    const raw: unknown = JSON.parse(bun(["tooling/auth/mint-user.ts", "--email", email]));
    const user = MintedUser.parse(raw);
    await use(user);
    const deleted = await request.delete(
      new URL(`/auth/v1/admin/users/${user.id}`, stack.supabase).href,
      { headers: { apikey: stack.secretKey } },
    );
    expect(deleted.status()).toBe(200);
  },
});
