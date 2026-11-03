import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type APIRequestContext, test as base, expect, type Page } from "@playwright/test";
import { z } from "zod";
import { lane, REPO_ROOT } from "./lane";

const stack = lane();
const PERSONAS = [
  "owner@nech.localhost",
  "other@nech.localhost",
  "admin@nech.localhost",
  "fresh@nech.localhost",
  "empty@nech.localhost",
];
const HOME_TEXT = "The dashboard is being built.";
const GOTRUE_VALUES: Readonly<Record<string, string>> = {
  "{{.Token}}": "(?<code>\\d+)",
  "{{.TokenHash}}": "(?<tokenHash>[\\w-]+)",
  "{{.SiteURL}}": escapeRegExp(stack.dashboard.origin),
};
// GoTrue drops the template's HTML comments when it renders the mail.
const SIGN_IN_MAIL = new RegExp(
  `^${readFileSync(join(REPO_ROOT, "packages/supabase/supabase/templates/magic_link.html"), "utf8")
    .replace(/<!--.*?-->/gs, "")
    .split(/(\{\{\.\w+\}\})/)
    .map((part) => GOTRUE_VALUES[part] ?? escapeRegExp(part))
    .join("")}$`,
);

const MintedUser = z.object({ id: z.uuid(), email: z.email() });
type MintedUser = z.infer<typeof MintedUser>;
const MailpitHit = z.object({ ID: z.string(), Created: z.iso.datetime({ offset: true }) });
const MailpitSearch = z.object({ messages: z.array(MailpitHit) });
const MailpitMessage = z.object({ HTML: z.string() });
const SentValues = z.object({ code: z.string(), tokenHash: z.string() });
const AuthUsers = z.object({ users: z.array(z.object({ id: z.uuid(), email: z.string() })) });

const test = base.extend<{ mintedUser: MintedUser }>({
  mintedUser: async ({ request }, use) => {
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

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function bun(args: readonly string[], env: NodeJS.ProcessEnv = process.env): string {
  const run = spawnSync("bun", args, { cwd: REPO_ROOT, encoding: "utf8", env });
  if (run.status !== 0) {
    throw new Error(`bun ${args.join(" ")} exited ${run.status}: ${run.stderr}`);
  }
  return run.stdout;
}

function signInLink(email: string): string {
  const env = {
    ...process.env,
    SUPABASE_URL: stack.supabase.href,
    SUPABASE_SECRET_KEY: stack.secretKey,
  };
  const args = ["--no-env-file", "tooling/auth/sign-in-link.ts", email, stack.dashboard.href];
  return bun(args, env).trim();
}

async function newMail(request: APIRequestContext, email: string, sentAfter: Date) {
  const search = new URL("/api/v1/search", stack.mailpit);
  search.searchParams.set("query", `to:"${email}"`);
  const found = MailpitSearch.parse(await (await request.get(search.href)).json());
  return found.messages.filter((message) => new Date(message.Created) >= sentAfter);
}

async function emailCode(page: Page, request: APIRequestContext, email: string) {
  await page.getByLabel("Email address").fill(email);
  const sentAfter = new Date();
  await page.getByRole("button", { name: "Email me a code" }).click();
  await page.waitForURL((url) => url.pathname === "/verify", { waitUntil: "commit" });
  await expect.poll(async () => (await newMail(request, email, sentAfter)).length).toBe(1);
  const [mail] = z.tuple([MailpitHit]).parse(await newMail(request, email, sentAfter));
  const message = await request.get(new URL(`/api/v1/message/${mail.ID}`, stack.mailpit).href);
  const html = MailpitMessage.parse(await message.json()).HTML.replaceAll("\r\n", "\n");
  expect(html).toMatch(SIGN_IN_MAIL);
  return SentValues.parse(SIGN_IN_MAIL.exec(html)?.groups);
}

async function enterCode(page: Page, code: string, landing: string) {
  await page.getByLabel("Code", { exact: true }).fill(code);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.waitForURL(landing, { waitUntil: "commit" });
  await expect(page.getByText(HOME_TEXT)).toBeVisible();
}

async function usersWithEmail(request: APIRequestContext, email: string) {
  const list = new URL("/auth/v1/admin/users", stack.supabase);
  list.searchParams.set("filter", email);
  const found = AuthUsers.parse(
    await (await request.get(list.href, { headers: { apikey: stack.secretKey } })).json(),
  ).users.filter((user) => user.email === email);
  for (const user of found) {
    await request.delete(new URL(`/auth/v1/admin/users/${user.id}`, stack.supabase).href, {
      headers: { apikey: stack.secretKey },
    });
  }
  return found.map((user) => user.email);
}

async function signInWithLink(page: Page, email: string) {
  await page.goto(signInLink(email));
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.waitForURL("/", { waitUntil: "commit" });
  await expect(page.getByText(HOME_TEXT)).toBeVisible();
}

test.describe("sign-in", { tag: "@lane:spine" }, () => {
  for (const email of PERSONAS) {
    test(`${email} signs in with a one-time link and then reads the home with no redirect`, async ({
      page,
    }) => {
      await signInWithLink(page, email);
      const home = await page.request.get("/", { maxRedirects: 0 });
      expect(home.status()).toBe(200);
    });
  }

  test("a minted User signs in with a one-time link like the personas", async ({
    page,
    mintedUser,
  }) => {
    await signInWithLink(page, mintedUser.email);
  });

  test("an anonymous visit goes to /login with next, and the emailed code lands on that page", async ({
    page,
    request,
    mintedUser,
  }) => {
    await page.goto("/?from=e2e");
    await expect(page).toHaveURL("/login?next=%2F%3Ffrom%3De2e");
    const { code } = await emailCode(page, request, mintedUser.email);
    await expect(page).toHaveURL("/verify?next=%2F%3Ffrom%3De2e");
    await enterCode(page, code, "/?from=e2e");
  });

  test("an off-origin next on /login ends the code sign-in on the home", async ({
    page,
    request,
    mintedUser,
  }) => {
    await page.goto(`/login?${new URLSearchParams({ next: "https://evil.example/" })}`);
    const { code } = await emailCode(page, request, mintedUser.email);
    await expect(page).toHaveURL("/verify?next=%2F");
    await enterCode(page, code, "/");
  });

  test("an email with no User gets the answer of a known one, and no User and no mail", async ({
    page,
    request,
  }) => {
    const email = `e2e-unknown-${randomUUID()}@nech.localhost`;
    await page.goto("/login");
    await page.getByLabel("Email address").fill(email);
    const sentAfter = new Date();
    await page.getByRole("button", { name: "Email me a code" }).click();
    await page.waitForURL((url) => url.pathname === "/verify", { waitUntil: "commit" });
    await expect(page).toHaveURL("/verify?next=%2F");
    const mails = await newMail(request, email, sentAfter);
    expect({ mails, users: await usersWithEmail(request, email) }).toEqual({
      mails: [],
      users: [],
    });
  });

  for (const next of ["https://evil.example/", "//evil.example"]) {
    test(`an off-origin next=${next} on /verify ends the code sign-in on the home`, async ({
      page,
      request,
      mintedUser,
    }) => {
      await page.goto("/login");
      const { code } = await emailCode(page, request, mintedUser.email);
      await page.goto(`/verify?${new URLSearchParams({ next })}`);
      await enterCode(page, code, "/");
    });
  }

  for (const [next, landing] of [
    ["//evil.example", "/"],
    ["/?from=e2e", "/?from=e2e"],
  ] as const) {
    test(`the code exchange on /oauth-callback with next=${next} ends on ${landing}`, async ({
      page,
      request,
      mintedUser,
    }) => {
      await page.goto("/login");
      const { tokenHash } = await emailCode(page, request, mintedUser.email);
      const callback = new URL("/oauth-callback", stack.dashboard);
      callback.searchParams.set("next", next);
      const verify = new URL("/auth/v1/verify", stack.supabase);
      verify.searchParams.set("token", tokenHash);
      verify.searchParams.set("type", "magiclink");
      verify.searchParams.set("redirect_to", callback.href);
      await page.goto(verify.href);
      await expect(page).toHaveURL(landing);
      await expect(page.getByText(HOME_TEXT)).toBeVisible();
    });
  }

  test("a provider sign-in that fails keeps its next on /login", async ({ page }) => {
    await page.goto(`/oauth-callback?${new URLSearchParams({ next: "/?from=e2e" })}`);
    await expect(page).toHaveURL("/login?error=provider_failed&next=%2F%3Ffrom%3De2e");
    await expect(page.locator("main [role=alert]")).toHaveText(
      "That sign-in did not finish. Try again.",
    );
  });

  const refusals = [
    {
      page: "/login",
      fill: async (page: Page) => page.getByLabel("Email address").fill("a@b"),
      field: "Email address",
      alert: "Enter a valid email address.",
    },
    {
      page: "/verify",
      fill: async (page: Page) => {
        await page.getByLabel("Email address").fill(`e2e-${randomUUID()}@nech.localhost`);
        await page.getByLabel("Code", { exact: true }).fill("000000");
      },
      field: "Code",
      alert: "That code did not work. Check it, or ask for a new one.",
    },
    {
      page: "/verify?token_hash=pkce_unused",
      fill: async () => {},
      field: null,
      alert: "This link has expired or has already been used. Ask for a new code.",
    },
  ] as const;

  for (const refusal of refusals) {
    test(`on ${refusal.page}, Enter on the focused submit button keeps focus on it after the problem shows`, async ({
      page,
    }) => {
      await page.goto(refusal.page);
      await refusal.fill(page);
      const submit = page.locator("button[type=submit]");
      await submit.focus();
      await page.keyboard.press("Enter");
      await expect(page.locator("main [role=alert]")).toHaveText(refusal.alert);
      await expect(submit).toBeFocused();
    });
  }

  for (const refusal of refusals) {
    const { field } = refusal;
    if (field === null) continue;
    test(`on ${refusal.page}, the ${field} field is invalid and described by its problem`, async ({
      page,
    }) => {
      await page.goto(refusal.page);
      await refusal.fill(page);
      await page.locator("button[type=submit]").click();
      await expect(page.locator("main [role=alert]")).toHaveText(refusal.alert);
      const input = page.getByLabel(field, { exact: true });
      await expect(input).toHaveAttribute("aria-invalid", "true");
      await expect(input).toHaveAccessibleDescription(refusal.alert);
    });
  }

  for (const path of ["/page.html", "/_vercel"]) {
    test(`an anonymous ${path} goes to /login, so no (app) page renders for it`, async ({
      request,
    }) => {
      const response = await request.get(path, { maxRedirects: 0 });
      expect(response.status()).toBe(307);
      expect(response.headers().location).toBe(`/login?${new URLSearchParams({ next: path })}`);
    });
  }
});

test.describe("the sign-in pages on the tokens", { tag: "@lane:spine" }, () => {
  for (const path of ["/login", "/verify"]) {
    test(`on ${path}, the email field has the --input edge and the submit button the --primary fill`, async ({
      page,
    }) => {
      await page.goto(path);
      const paint = await page.evaluate(() => {
        const role = (name: string) => {
          const probe = document.createElement("i");
          probe.style.color = `var(${name})`;
          document.body.append(probe);
          const colour = getComputedStyle(probe).color;
          probe.remove();
          return colour;
        };
        const style = (selector: string) => {
          const element = document.querySelector(selector);
          return element === null ? null : getComputedStyle(element);
        };
        const field = style("input[type=email]");
        const submit = style("button[type=submit]");
        return {
          field: [field?.borderTopWidth, field?.borderTopColor],
          submit: submit?.backgroundColor,
          roles: { input: role("--input"), primary: role("--primary") },
        };
      });
      expect(paint.field).toEqual(["1px", paint.roles.input]);
      expect(paint.submit).toBe(paint.roles.primary);
    });
  }

  for (const theme of ["light", "dark"] as const) {
    test(`a ${theme} system theme puts .${theme} on <html> and the ${theme} roles on the page`, async ({
      page,
    }) => {
      await page.emulateMedia({ colorScheme: theme });
      await page.goto("/login");
      const html = page.locator("html");
      await expect(html).toHaveClass(new RegExp(`(?:^|\\s)${theme}(?:\\s|$)`));
      await expect(html).toHaveCSS("color-scheme", theme);
    });
  }
});
