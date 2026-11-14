import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { test as base, expect, type Page } from "@playwright/test";
import { z } from "zod";
import { type Lane, lane, REPO_ROOT } from "./lane";

export const HOME_TEXT = "The dashboard is being built.";

function bun(args: readonly string[], env: NodeJS.ProcessEnv = process.env): string {
  const run = spawnSync("bun", args, { cwd: REPO_ROOT, encoding: "utf8", env });
  if (run.status !== 0) {
    throw new Error(`bun ${args.join(" ")} exited ${run.status}: ${run.stderr}`);
  }
  return run.stdout;
}

function signInLink(stack: Lane, email: string): string {
  const env = {
    ...process.env,
    SUPABASE_URL: stack.supabase.href,
    SUPABASE_SECRET_KEY: stack.secretKey,
  };
  const args = ["--no-env-file", "tooling/auth/sign-in-link.ts", email, stack.dashboard.href];
  return bun(args, env).trim();
}

export async function signInWithLink(stack: Lane, page: Page, email: string) {
  await page.goto(signInLink(stack, email));
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.waitForURL("/", { waitUntil: "commit" });
  await expect(page.getByText(HOME_TEXT)).toBeVisible();
}

const MintedUser = z.object({ id: z.uuid(), email: z.email() });
type MintedUser = z.infer<typeof MintedUser>;

export const test = base.extend<{ mintedUser: MintedUser }>({
  mintedUser: async ({ request }, use) => {
    const stack = lane();
    const email = `e2e-${randomUUID()}@nech.localhost`;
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
