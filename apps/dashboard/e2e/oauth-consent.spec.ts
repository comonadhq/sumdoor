import { createHash, randomUUID } from "node:crypto";

import { expect } from "@playwright/test";
import { z } from "zod";

import { lane } from "./lane";
import { runPsql, signInWithLink, test } from "./sign-in";

const stack = lane();
const VERIFIER = "e2e_consent_verifier_abcdefghijklmnopqrstuvwxyz_0123456789";
const CHALLENGE = createHash("sha256").update(VERIFIER, "ascii").digest("base64url");
const CALLBACK_URI = "http://127.0.0.1:41999/callback";

const REGISTERED = z.object({ client_id: z.string().min(1) });
const AS_METADATA = z.object({ issuer: z.string().min(1) });
const MAILPIT_SEARCH = z.object({
  messages: z.array(z.object({ ID: z.string(), Created: z.iso.datetime({ offset: true }) })),
});
const MAILPIT_MESSAGE = z.object({ HTML: z.string() });

async function issuerOf(
  request: Parameters<Parameters<typeof test>[2]>[0]["request"],
): Promise<string> {
  const res = await request.get(new URL("/.well-known/oauth-authorization-server", stack.api).href);
  expect(res.status()).toBe(200);
  return AS_METADATA.parse(await res.json()).issuer;
}

async function latestOtpCode(
  request: Parameters<Parameters<typeof test>[2]>[0]["request"],
  email: string,
  sentAfter: Date,
): Promise<string> {
  const search = new URL("/api/v1/search", stack.mailpit);
  search.searchParams.set("query", `to:"${email}"`);
  let messageId = "";
  await expect
    .poll(async () => {
      const found = MAILPIT_SEARCH.parse(await (await request.get(search.href)).json());
      const recent = found.messages.filter((message) => new Date(message.Created) >= sentAfter);
      messageId = recent[0]?.ID ?? "";
      return recent.length;
    })
    .toBe(1);
  const message = await request.get(new URL(`/api/v1/message/${messageId}`, stack.mailpit).href);
  const html = MAILPIT_MESSAGE.parse(await message.json()).HTML;
  const match = />\s*(\d{6})\s*</.exec(html);
  expect(match?.[1]).toBeDefined();
  return match?.[1] ?? "";
}

async function registerClient(
  request: Parameters<Parameters<typeof test>[2]>[0]["request"],
  name: string,
  scope = "all",
): Promise<string> {
  const clientAddress = `2001:db8::${randomUUID().slice(0, 4)}`;
  const res = await request.post(new URL("/oauth/register", stack.api).href, {
    headers: { "fly-client-ip": clientAddress },
    data: {
      client_name: name,
      redirect_uris: [CALLBACK_URI],
      token_endpoint_auth_method: "none",
      scope,
    },
  });
  expect(res.status()).toBe(201);
  return REGISTERED.parse(await res.json()).client_id;
}

function authorizePath(clientId: string, overrides: Record<string, string> = {}): string {
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: CALLBACK_URI,
    response_type: "code",
    scope: "all",
    state: `st-${randomUUID().slice(0, 8)}`,
    code_challenge: CHALLENGE,
    code_challenge_method: "S256",
    ...overrides,
  });
  return `/oauth/authorize?${params.toString()}`;
}

test.describe("OAuth consent page (B05/S3b)", { tag: "@lane:spine" }, () => {
  test("anonymous visit redirects to /login?next= and OTP sign-in returns to consent with framing headers", async ({
    page,
    request,
    mintedUser,
  }) => {
    const clientId = await registerClient(request, "E2E Consent Client");
    const target = authorizePath(clientId);
    const initial = await page.goto(target);
    expect(initial).not.toBeNull();
    await expect(page).toHaveURL(new RegExp(`^${stack.dashboard.origin}/login\\?next=`));
    const loginUrl = new URL(page.url());
    expect(loginUrl.searchParams.get("next")).toBe(target);

    await page.getByLabel("Email address").fill(mintedUser.email);
    const sentAfter = new Date();
    await page.getByRole("button", { name: "Email me a code" }).click();
    await page.waitForURL((url) => url.pathname === "/verify", { waitUntil: "commit" });
    const otp = await latestOtpCode(request, mintedUser.email, sentAfter);
    await page.getByLabel("Code", { exact: true }).fill(otp);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await page.waitForURL((url) => url.pathname === "/oauth/authorize", { waitUntil: "commit" });
    await expect(page.getByRole("heading", { name: "Authorize E2E Consent Client" })).toBeVisible();

    const headersCheck = await page.request.get(target);
    expect(headersCheck.headers()["x-frame-options"]).toBe("DENY");
    expect(headersCheck.headers()["content-security-policy"]).toContain("frame-ancestors 'none'");
  });

  test("Allow pre-selects read, redirects with code, state and iss, and exchanges for a read-scoped token", async ({
    page,
    request,
    mintedUser,
  }) => {
    const clientId = await registerClient(request, "E2E Claude Client");
    await signInWithLink(stack, page, mintedUser.email);

    const landed: string[] = [];
    await page.route(`${CALLBACK_URI}**`, async (route) => {
      landed.push(route.request().url());
      await route.fulfill({ status: 200, contentType: "text/plain", body: "callback received" });
    });

    const state = `st-allow-${randomUUID().slice(0, 8)}`;
    await page.goto(authorizePath(clientId, { state }));

    await expect(page.getByRole("heading", { name: "Authorize E2E Claude Client" })).toBeVisible();
    await expect(page.getByText("127.0.0.1:41999")).toBeVisible();
    await expect(page.getByRole("checkbox", { name: "Read access" })).toBeChecked();
    await expect(page.getByRole("checkbox", { name: "Read and write access" })).not.toBeChecked();

    await page.getByRole("button", { name: "Allow", exact: true }).click();
    await expect.poll(() => landed.length).toBe(1);

    const expectedIssuer = await issuerOf(request);
    const callbackUrl = new URL(landed[0] ?? "");
    const code = callbackUrl.searchParams.get("code") ?? "";
    expect(code.startsWith("sumdoor_code_")).toBe(true);
    expect(callbackUrl.searchParams.get("state")).toBe(state);
    expect(callbackUrl.searchParams.get("iss")).toBe(expectedIssuer);

    const tokenRes = await request.post(new URL("/oauth/token", stack.api).href, {
      form: {
        grant_type: "authorization_code",
        code,
        redirect_uri: CALLBACK_URI,
        client_id: clientId,
        code_verifier: VERIFIER,
      },
    });
    expect(tokenRes.status()).toBe(200);
    const { access_token: accessToken } = z
      .object({ access_token: z.string() })
      .parse(await tokenRes.json());

    const profileRes = await request.get(new URL("/v1/profile", stack.api).href, {
      headers: { authorization: `Bearer ${accessToken}` },
    });
    expect(profileRes.status()).toBe(200);
    expect(await profileRes.json()).toMatchObject({ email: mintedUser.email });

    const writeRes = await request.patch(new URL("/v1/profile", stack.api).href, {
      headers: { authorization: `Bearer ${accessToken}` },
      data: { fullName: "Blocked Write" },
    });
    expect(writeRes.status()).toBe(403);
  });

  test("Deny redirects with error=access_denied, state and iss", async ({
    page,
    request,
    mintedUser,
  }) => {
    const clientId = await registerClient(request, "E2E Deny Client");
    await signInWithLink(stack, page, mintedUser.email);

    const landed: string[] = [];
    await page.route(`${CALLBACK_URI}**`, async (route) => {
      landed.push(route.request().url());
      await route.fulfill({ status: 200, contentType: "text/plain", body: "denied" });
    });

    const state = `st-deny-${randomUUID().slice(0, 8)}`;
    await page.goto(authorizePath(clientId, { state }));
    await page.getByRole("button", { name: "Deny", exact: true }).click();
    await expect.poll(() => landed.length).toBe(1);

    const expectedIssuer = await issuerOf(request);
    const callbackUrl = new URL(landed[0] ?? "");
    expect(callbackUrl.searchParams.get("error")).toBe("access_denied");
    expect(callbackUrl.searchParams.get("state")).toBe(state);
    expect(callbackUrl.searchParams.get("iss")).toBe(expectedIssuer);
  });

  test("unknown client and mismatched redirect render an error state and never navigate away", async ({
    page,
    request,
    mintedUser,
  }) => {
    const clientId = await registerClient(request, "E2E Bad Redirect Client");
    await signInWithLink(stack, page, mintedUser.email);

    await page.goto(authorizePath("sumdoor_client_does_not_exist"));
    await expect(
      page.getByRole("heading", { name: "Invalid authorization request" }),
    ).toBeVisible();
    await expect(page.locator("main [role=alert]")).toBeVisible();
    expect(new URL(page.url()).pathname).toBe("/oauth/authorize");

    await page.goto(authorizePath(clientId, { redirect_uri: "https://evil.example/steal" }));
    await expect(
      page.getByRole("heading", { name: "Invalid authorization request" }),
    ).toBeVisible();
    await expect(page.locator("main [role=alert]")).toBeVisible();
    expect(new URL(page.url()).pathname).toBe("/oauth/authorize");
  });

  test("unchecking Read clears Read-and-write, empty grant stays inline, and un-onboarded Allow returns 409 while Deny redirects", async ({
    page,
    request,
    mintedUser,
  }) => {
    const clientId = await registerClient(request, "E2E Edge Client");
    await signInWithLink(stack, page, mintedUser.email);

    const landed: string[] = [];
    await page.route(`${CALLBACK_URI}**`, async (route) => {
      landed.push(route.request().url());
      await route.fulfill({ status: 200, contentType: "text/plain", body: "denied" });
    });

    const state = `st-edge-${randomUUID().slice(0, 8)}`;
    await page.goto(authorizePath(clientId, { state }));

    const readBox = page.getByRole("checkbox", { name: "Read access" });
    const allBox = page.getByRole("checkbox", { name: "Read and write access" });
    await expect(readBox).toBeChecked();
    await expect(allBox).not.toBeChecked();

    await allBox.click();
    await expect(allBox).toBeChecked();
    await expect(readBox).toBeChecked();

    await readBox.click();
    await expect(readBox).not.toBeChecked();
    await expect(allBox).not.toBeChecked();

    await page.getByRole("button", { name: "Allow", exact: true }).click();
    await expect(page.locator("main [role=alert]")).toContainText(
      "Select at least one permission before allowing access.",
    );
    await expect(readBox).not.toBeChecked();
    expect(landed).toHaveLength(0);

    runPsql(
      stack.dbUrl,
      `UPDATE public.users SET onboarded_at = NULL WHERE id = '${mintedUser.id}'::uuid;`,
    );
    await readBox.click();
    await expect(readBox).toBeChecked();
    await page.getByRole("button", { name: "Allow", exact: true }).click();
    await expect(page.locator("main [role=alert]")).toContainText(
      "Finish setting up your Space before connecting an AI client.",
    );
    expect(landed).toHaveLength(0);
    expect(new URL(page.url()).pathname).toBe("/oauth/authorize");

    await page.getByRole("button", { name: "Deny", exact: true }).click();
    await expect.poll(() => landed.length).toBe(1);
    const expectedIssuer = await issuerOf(request);
    const callbackUrl = new URL(landed[0] ?? "");
    expect(callbackUrl.searchParams.get("error")).toBe("access_denied");
    expect(callbackUrl.searchParams.get("state")).toBe(state);
    expect(callbackUrl.searchParams.get("iss")).toBe(expectedIssuer);
  });
});
