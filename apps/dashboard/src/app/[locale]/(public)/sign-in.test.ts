import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";

import { NextRequest } from "next/server";
import { z } from "zod";

import {
  AUTH_COOKIE,
  NOW,
  refreshTokenIn,
  session,
  sessionCookieValue,
  USER,
} from "../../../fake-gotrue";

type Cookie = { readonly value: string; readonly options: unknown };

const SIGN_IN_COOKIE = "sumdoor-sign-in-email";
const CODE = "123456";
const TOKEN_HASH = "pkce_hash";
const PUBLISHABLE_KEY = "sb_publishable_test";
const jar = new Map<string, Cookie>();
const received: { readonly path: string; readonly body: unknown }[] = [];
const OtpRequest = z.object({ email: z.string() });
const VerifyRequest = z.object({ token: z.string().optional(), token_hash: z.string().optional() });
const TokenRequest = z.object({ auth_code: z.string().optional() });
const RedirectError = z.object({ digest: z.string() });

mock.module("next/headers", () => ({
  cookies: async () => ({
    getAll: () => [...jar].map(([name, { value }]) => ({ name, value })),
    get: (name: string) => {
      const cookie = jar.get(name);
      return cookie === undefined ? undefined : { name, value: cookie.value };
    },
    set: (name: string, value: string, options?: unknown) => {
      jar.set(name, { value, options });
    },
    delete: (name: string) => {
      jar.delete(name);
    },
  }),
}));

const { continueWithProvider, requestCode } = await import("./login/actions");
const { verifyCode, verifyLink, verifyMfa } = await import("./verify/actions");
const { GET } = await import("./oauth-callback/route");
const { createServerSupabase } = await import("@sumdoor/supabase/clients/server");

function refusal(status: number, errorCode: string): Response {
  return Response.json({ code: status, error_code: errorCode, msg: errorCode }, { status });
}

const gotrue = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request) {
    const path = new URL(request.url).pathname;
    const body: unknown = request.method === "POST" ? await request.json() : null;
    received.push({ path, body });
    if (request.headers.get("apikey") !== PUBLISHABLE_KEY) {
      return Response.json({ message: "Invalid API key" }, { status: 401 });
    }
    switch (path) {
      case "/auth/v1/otp":
        return OtpRequest.parse(body).email === USER.email
          ? Response.json({})
          : refusal(422, "otp_disabled");
      case "/auth/v1/verify": {
        const { token, token_hash: tokenHash } = VerifyRequest.parse(body);
        return token === CODE || tokenHash === TOKEN_HASH
          ? Response.json(session("refresh-signed-in", NOW + 3600))
          : refusal(403, "otp_expired");
      }
      case "/auth/v1/token":
        return TokenRequest.parse(body).auth_code === "bad"
          ? refusal(400, "flow_state_not_found")
          : Response.json(session("refresh-next", NOW + 3600));
      case "/auth/v1/user":
        return Response.json({
          ...USER,
          factors: [
            {
              id: "totp-factor-1",
              factor_type: "totp",
              status: "verified",
              created_at: "2026-10-08T00:00:00Z",
              updated_at: "2026-10-08T00:00:00Z",
            },
          ],
        });
      case "/auth/v1/factors/totp-factor-1/challenge":
        return Response.json({ id: "challenge-1", type: "totp", expires_at: NOW + 300 });
      case "/auth/v1/factors/totp-factor-1/verify": {
        const parsed = z.object({ code: z.string() }).parse(body);
        return parsed.code === CODE
          ? Response.json(session("refresh-aal2", NOW + 3600))
          : refusal(422, "mfa_verification_failed");
      }
      default:
        return Response.json(USER);
    }
  },
});

beforeAll(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = `http://127.0.0.1:${gotrue.port}`;
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = PUBLISHABLE_KEY;
});

afterAll(async () => {
  await gotrue.stop(true);
});

beforeEach(() => {
  jar.clear();
  received.length = 0;
});

function form(fields: Readonly<Record<string, string>>): FormData {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
}

async function redirected(action: Promise<unknown>): Promise<URL> {
  const thrown = await action.then(
    () => null,
    (error: unknown) => error,
  );
  const [, , ...rest] = RedirectError.parse(thrown).digest.split(";");
  return new URL(rest.slice(0, -2).join(";"), "http://localhost:3541");
}

function redirectTo(target: string) {
  return expect.objectContaining({ digest: expect.stringContaining(`;${target};307;`) });
}

describe("requestCode", () => {
  test.each([
    ["an email with a User", USER.email],
    ["an email with no User", "nobody@sumdoor.localhost"],
  ])(
    "%s asks for a code with no sign-up, keeps the email in an httpOnly cookie and goes to /verify",
    async (_case, email) => {
      const answer = requestCode(
        { email: "", problem: null },
        form({ email, next: "https://evil.example/" }),
      );

      await expect(answer).rejects.toEqual(redirectTo("/verify?next=%2F"));
      expect(received.map(({ path }) => path)).toEqual(["/auth/v1/otp"]);
      expect(received[0]?.body).toMatchObject({ email, create_user: false });
      expect(jar.get(SIGN_IN_COOKIE)).toEqual({
        value: email,
        options: { httpOnly: true, path: "/", sameSite: "lax" },
      });
    },
  );
});

describe("verifyCode", () => {
  test("a right code writes the session, deletes the sign-in email and goes to next", async () => {
    jar.set(SIGN_IN_COOKIE, { value: USER.email, options: {} });
    const fields = { email: USER.email, code: CODE, next: "/flow?month=2026-10" };

    await expect(verifyCode({ email: "", problem: null }, form(fields))).rejects.toEqual(
      redirectTo("/flow?month=2026-10"),
    );
    expect(received[0]?.body).toMatchObject({ email: USER.email, token: CODE, type: "email" });
    expect(refreshTokenIn(jar.get(AUTH_COOKIE)?.value)).toBe("refresh-signed-in");
    expect(jar.has(SIGN_IN_COOKIE)).toBe(false);
  });

  test("a right code with an off-origin next goes home", async () => {
    const fields = { email: USER.email, code: CODE, next: "//evil.example" };

    await expect(verifyCode({ email: "", problem: null }, form(fields))).rejects.toEqual(
      redirectTo("/"),
    );
  });

  test("a right code pasted with spaces around it signs in", async () => {
    const fields = { email: USER.email, code: ` ${CODE} `, next: "/flow" };

    await expect(verifyCode({ email: "", problem: null }, form(fields))).rejects.toEqual(
      redirectTo("/flow"),
    );
    expect(received[0]?.body).toMatchObject({ token: CODE });
  });

  test("an email that is not valid marks the email and asks GoTrue nothing", async () => {
    const fields = { email: "a@b", code: CODE, next: "/" };

    expect(await verifyCode({ email: "", problem: null }, form(fields))).toEqual({
      email: "a@b",
      problem: "invalid_email",
    });
    expect(received).toEqual([]);
  });

  test("a wrong code is refused and keeps the sign-in email", async () => {
    jar.set(SIGN_IN_COOKIE, { value: USER.email, options: {} });
    const fields = { email: USER.email, code: "654321", next: "/" };

    expect(await verifyCode({ email: "", problem: null }, form(fields))).toEqual({
      email: USER.email,
      problem: "invalid_code",
    });
    expect(jar.has(SIGN_IN_COOKIE)).toBe(true);
  });
});

describe("verifyLink", () => {
  test("a valid link writes the session, deletes the sign-in email and goes home", async () => {
    jar.set(SIGN_IN_COOKIE, { value: USER.email, options: {} });

    await expect(verifyLink({ problem: null }, form({ token_hash: TOKEN_HASH }))).rejects.toEqual(
      redirectTo("/"),
    );
    expect(received[0]?.body).toMatchObject({ token_hash: TOKEN_HASH, type: "email" });
    expect(refreshTokenIn(jar.get(AUTH_COOKIE)?.value)).toBe("refresh-signed-in");
    expect(jar.has(SIGN_IN_COOKIE)).toBe(false);
  });

  test("a used link is refused as an invalid link", async () => {
    expect(await verifyLink({ problem: null }, form({ token_hash: "pkce_used" }))).toEqual({
      problem: "invalid_link",
    });
  });
});

describe("a publishable key that the gateway refuses", () => {
  beforeEach(() => {
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = "sb_publishable_revoked";
  });

  afterEach(() => {
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = PUBLISHABLE_KEY;
  });

  test("makes /login show unavailable and keep no sign-in email", async () => {
    const fields = { email: USER.email, next: "/" };

    expect(await requestCode({ email: "", problem: null }, form(fields))).toEqual({
      email: USER.email,
      problem: "unavailable",
    });
    expect(jar.has(SIGN_IN_COOKIE)).toBe(false);
  });

  test("makes a typed code show unavailable", async () => {
    const fields = { email: USER.email, code: CODE, next: "/" };

    expect(await verifyCode({ email: "", problem: null }, form(fields))).toEqual({
      email: USER.email,
      problem: "unavailable",
    });
  });

  test("makes a link sign-in show unavailable", async () => {
    expect(await verifyLink({ problem: null }, form({ token_hash: TOKEN_HASH }))).toEqual({
      problem: "unavailable",
    });
  });
});

describe("continueWithProvider", () => {
  afterEach(() => {
    delete process.env.NEXT_PUBLIC_AUTH_GOOGLE;
    delete process.env.NEXT_PUBLIC_APP_URL;
  });

  test("an enabled provider goes to GoTrue with the callback on NEXT_PUBLIC_APP_URL and a safe next", async () => {
    process.env.NEXT_PUBLIC_AUTH_GOOGLE = "true";
    process.env.NEXT_PUBLIC_APP_URL = "http://localhost:3541";

    const target = await redirected(
      continueWithProvider(form({ provider: "google", next: "https://evil.example/" })),
    );

    expect({
      authorize: `${target.origin}${target.pathname}`,
      provider: target.searchParams.get("provider"),
      callback: target.searchParams.get("redirect_to"),
    }).toEqual({
      authorize: `http://127.0.0.1:${gotrue.port}/auth/v1/authorize`,
      provider: "google",
      callback: "http://localhost:3541/oauth-callback?next=%2F",
    });
  });

  test("a provider whose flag is unset goes back to /login with the problem and a safe next", async () => {
    const target = await redirected(
      continueWithProvider(form({ provider: "google", next: "https://evil.example/" })),
    );

    expect(`${target.pathname}${target.search}`).toBe("/login?error=provider_failed&next=%2F");
  });

  test("a provider sign-in keeps a same-origin next and the callback exchanges the code with the verifier that the action stored", async () => {
    process.env.NEXT_PUBLIC_AUTH_GOOGLE = "true";
    process.env.NEXT_PUBLIC_APP_URL = "http://localhost:3541";
    const authorize = await redirected(
      continueWithProvider(form({ provider: "google", next: "/flow" })),
    );
    const callback = new URL(z.string().parse(authorize.searchParams.get("redirect_to")));
    callback.searchParams.set("code", "good");

    const landing = await redirected(GET(new NextRequest(callback)));

    expect({
      landing: landing.href,
      session: refreshTokenIn(jar.get(AUTH_COOKIE)?.value),
    }).toEqual({ landing: "http://localhost:3541/flow", session: "refresh-next" });
  });
});

describe("oauth-callback", () => {
  beforeEach(() => {
    jar.set(`${AUTH_COOKIE}-code-verifier`, {
      value: `base64-${Buffer.from(JSON.stringify("code-verifier")).toString("base64url")}`,
      options: {},
    });
  });

  test("a good code writes the session and refuses an off-origin next", async () => {
    const target = await redirected(
      GET(
        new NextRequest("http://localhost:3541/oauth-callback?code=good&next=%2F%2Fevil.example"),
      ),
    );

    expect(target.href).toBe("http://localhost:3541/");
    expect(refreshTokenIn(jar.get(AUTH_COOKIE)?.value)).toBe("refresh-next");
  });

  test("a code GoTrue refuses goes back to /login with the problem and its next", async () => {
    const target = await redirected(
      GET(new NextRequest("http://localhost:3541/oauth-callback?code=bad&next=%2Fflow")),
    );

    expect(target.href).toBe("http://localhost:3541/login?error=provider_failed&next=%2Fflow");
    expect(jar.has(AUTH_COOKIE)).toBe(false);
  });
});

describe("createServerSupabase", () => {
  test.each([
    ["read-only", "refresh-old"],
    ["read-write", "refresh-next"],
  ] as const)("with %s access, a refreshed session leaves the cookie %s", async (access, kept) => {
    jar.set(AUTH_COOKIE, {
      value: sessionCookieValue(session("refresh-old", NOW - 60)),
      options: {},
    });
    const supabase = await createServerSupabase(access);

    await supabase.auth.getSession();

    expect(refreshTokenIn(jar.get(AUTH_COOKIE)?.value)).toBe(kept);
  });
});

describe("verifyMfa", () => {
  test("a valid TOTP code upgrades the session via challengeAndVerify and goes to safe next", async () => {
    jar.set(AUTH_COOKIE, {
      value: sessionCookieValue(session("refresh-aal1", NOW + 3600)),
      options: {},
    });

    await expect(
      verifyMfa({ problem: null }, form({ code: CODE, next: "/transactions?page=2" })),
    ).rejects.toEqual(redirectTo("/transactions?page=2"));
    expect(refreshTokenIn(jar.get(AUTH_COOKIE)?.value)).toBe("refresh-aal2");
    expect(received.some((req) => req.path === "/auth/v1/factors/totp-factor-1/verify")).toBe(true);
  });

  test("an off-origin next after MFA verification lands on home", async () => {
    jar.set(AUTH_COOKIE, {
      value: sessionCookieValue(session("refresh-aal1", NOW + 3600)),
      options: {},
    });

    await expect(
      verifyMfa({ problem: null }, form({ code: CODE, next: "https://evil.example/steal" })),
    ).rejects.toEqual(redirectTo("/"));
  });

  test("a wrong or malformed MFA code returns invalid_code without redirecting", async () => {
    jar.set(AUTH_COOKIE, {
      value: sessionCookieValue(session("refresh-aal1", NOW + 3600)),
      options: {},
    });

    expect(await verifyMfa({ problem: null }, form({ code: "not-digits", next: "/" }))).toEqual({
      problem: "invalid_code",
    });
    expect(await verifyMfa({ problem: null }, form({ code: "000000", next: "/" }))).toEqual({
      problem: "invalid_code",
    });
  });

  test("an expired or missing session during MFA verification redirects back to /login with safe next", async () => {
    await expect(
      verifyMfa({ problem: null }, form({ code: CODE, next: "/transactions" })),
    ).rejects.toEqual(redirectTo("/login?next=%2Ftransactions"));
  });
});
