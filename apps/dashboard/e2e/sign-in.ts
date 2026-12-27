import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";

import { expect, type Page, test as base } from "@playwright/test";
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
  runPsql(
    dbUrl,
    `UPDATE public.spaces SET home_country = 'GB', base_currency = 'GBP' WHERE owner_id = '${safeId}'::uuid; ` +
      `UPDATE public.users SET locale = 'en-GB', timezone = 'Europe/London', onboarded_at = now() WHERE id = '${safeId}'::uuid;`,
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
