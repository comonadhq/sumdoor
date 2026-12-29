import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { BRAND_PUBLIC_FILES } from "@sumdoor/ui/brand";
import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { NextRequest, type NextResponse } from "next/server";

import {
  accessToken,
  AUTH_COOKIE,
  ISSUED_SIGNATURE,
  NOW,
  refreshTokenIn,
  session,
  sessionCookieValue,
  USER,
} from "./fake-gotrue";
import { config, proxy, type ProxyRoute, proxyRoute } from "./proxy";

const ORIGIN = "http://localhost:3541";
const NEXT_REFRESH = "refresh-next";
const OUTAGE_SIGNATURE = "ZG93bg";
const REFRESH_BEFORE_OUTAGE = "refresh-before-outage";
const PUBLISHABLE_KEY = "sb_publishable_test";

function sessionCookie(stored: object): string {
  return `${AUTH_COOKIE}=${sessionCookieValue(stored)}`;
}

function forwardedSession(response: NextResponse): string | null {
  const cookies = response.headers.get("x-middleware-request-cookie")?.split("; ") ?? [];
  const pair = cookies.find((cookie) => cookie.startsWith(`${AUTH_COOKIE}=`));
  return refreshTokenIn(pair?.slice(AUTH_COOKIE.length + 1));
}

const gotrue = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request) {
    if (request.headers.get("apikey") !== PUBLISHABLE_KEY) {
      return Response.json({ message: "Invalid API key" }, { status: 401 });
    }
    if (new URL(request.url).pathname !== "/auth/v1/user") {
      const refreshed = session(NEXT_REFRESH, NOW + 3600);
      return (await request.text()).includes(REFRESH_BEFORE_OUTAGE)
        ? Response.json({ ...refreshed, access_token: accessToken(NOW + 3600, OUTAGE_SIGNATURE) })
        : Response.json(refreshed);
    }
    if (request.headers.get("authorization")?.endsWith(`.${ISSUED_SIGNATURE}`)) {
      return Response.json(USER);
    }
    if (request.headers.get("authorization")?.endsWith(`.${OUTAGE_SIGNATURE}`)) {
      return new Response("upstream down", { status: 503 });
    }
    return Response.json({ code: 403, error_code: "bad_jwt", msg: "invalid JWT" }, { status: 403 });
  },
});

beforeAll(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = `http://127.0.0.1:${gotrue.port}`;
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = PUBLISHABLE_KEY;
});

afterAll(async () => {
  await gotrue.stop(true);
});

describe("proxyRoute", () => {
  test.each<[string, string, boolean, ProxyRoute]>([
    [
      "sends an anonymous (app) route to sign-in with its path and query",
      "/flow?month=2026-10",
      false,
      { kind: "sign-in", next: "/flow?month=2026-10" },
    ],
    ["sends the anonymous root to sign-in", "/", false, { kind: "sign-in", next: "/" }],
    [
      "rewrites a signed-in (app) route under the locale",
      "/flow",
      true,
      { kind: "rewrite", pathname: "/en-GB/flow" },
    ],
    [
      "rewrites the signed-in root to the locale root",
      "/",
      true,
      { kind: "rewrite", pathname: "/en-GB" },
    ],
    [
      "rewrites an anonymous public page with no sign-in",
      "/oauth-callback",
      false,
      { kind: "rewrite", pathname: "/en-GB/oauth-callback" },
    ],
    [
      "rewrites an anonymous /verify with no sign-in",
      "/verify",
      false,
      { kind: "rewrite", pathname: "/en-GB/verify" },
    ],
    [
      "sends an anonymous path that only starts like a public page to sign-in",
      "/loginx",
      false,
      { kind: "sign-in", next: "/loginx" },
    ],
    ["passes a prefixed public page", "/en-GB/login", false, { kind: "pass" }],
    [
      "sends an anonymous prefixed (app) route to sign-in",
      "/en-GB/flow",
      false,
      { kind: "sign-in", next: "/en-GB/flow" },
    ],
    [
      "rewrites a segment that only starts like the locale",
      "/en-GBx",
      true,
      { kind: "rewrite", pathname: "/en-GB/en-GBx" },
    ],
  ])("%s", (_case, path, isSignedIn, expected) => {
    expect(proxyRoute(new URL(path, ORIGIN), isSignedIn)).toEqual(expected);
  });

  test("redirects a signed-in user who needs MFA to /verify?mfa=1&next=..., while allowing /verify [control:proxy-mfa]", () => {
    expect(proxyRoute(new URL("/transactions?page=2", ORIGIN), true, true)).toEqual({
      kind: "mfa",
      next: "/transactions?page=2",
    });
    expect(proxyRoute(new URL("/verify", ORIGIN), true, true)).toEqual({
      kind: "rewrite",
      pathname: "/en-GB/verify",
    });
  });

  test("passes signed-in PostHog /relay requests without locale prefix and gates unauthenticated or MFA-pending calls [control:V-relay-proxy]", () => {
    expect(proxyRoute(new URL("/relay/e/", ORIGIN), false)).toEqual({
      kind: "sign-in",
      next: "/relay/e/",
    });
    expect(proxyRoute(new URL("/relay/e/", ORIGIN), true, true)).toEqual({
      kind: "mfa",
      next: "/relay/e/",
    });
    expect(proxyRoute(new URL("/relay/e/", ORIGIN), true, false)).toEqual({ kind: "pass" });
  });
});

describe("proxy", () => {
  test("redirects an anonymous (app) request to /login with the encoded next", async () => {
    const response = await proxy(new NextRequest(`${ORIGIN}/flow?month=2026-10`));

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe(`${ORIGIN}/login?next=%2Fflow%3Fmonth%3D2026-10`);
  });

  test("redirects an anonymous /brand/ request to /login so no prefix bypass reaches [locale]", async () => {
    const response = await proxy(new NextRequest(`${ORIGIN}/brand/`));

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe(`${ORIGIN}/login/?next=%2Fbrand%2F`);
  });

  test("rewrites an anonymous /login under the locale and keeps its query", async () => {
    const response = await proxy(new NextRequest(`${ORIGIN}/login?next=%2Fflow`));

    expect(response.headers.get("location")).toBeNull();
    expect(response.headers.get("x-middleware-rewrite")).toBe(`${ORIGIN}/en-GB/login?next=%2Fflow`);
  });

  test("redirects an anonymous /relay/e/ request to /login", async () => {
    const response = await proxy(new NextRequest(`${ORIGIN}/relay/e/`));

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe(`${ORIGIN}/login/?next=%2Frelay%2Fe%2F`);
  });
});

describe("proxy with a session cookie", () => {
  test.each([
    ["/accounts?sheet=account&id=one&sort=name", "/accounts?sort=name"],
    ["/accounts?sheet=account-create", "/accounts"],
    ["/accounts?createdAccount=one", "/accounts"],
    ["/accounts?id=one", "/accounts?id=one"],
    [
      "/flow?basis=cash&focus=groceries&sheet=flow&id=groceries",
      "/flow?basis=cash&focus=groceries",
    ],
    ["/transactions?sheet=account&id=one", "/transactions?sheet=account&id=one"],
  ])("keeps the requested URL %s while the server renders %s", async (path, rendered) => {
    const response = await proxy(
      new NextRequest(`${ORIGIN}${path}`, {
        headers: { cookie: sessionCookie(session("refresh-old", NOW + 3600)) },
      }),
    );
    expect(response.headers.get("x-middleware-rewrite")).toBe(`${ORIGIN}/en-GB${rendered}`);
    expect(response.headers.get("x-middleware-request-x-sumdoor-pathname")).toBe(path);
  });

  test.each([
    ["rewrites an (app) request", "/flow", "x-middleware-rewrite", `${ORIGIN}/en-GB/flow`],
    ["passes a prefixed request", "/en-GB/flow", "x-middleware-next", "1"],
    [
      "passes a signed-in /relay/e/ request without locale prefix",
      "/relay/e/",
      "x-middleware-next",
      "1",
    ],
  ])(
    "%s with an expired session and sends the new one to the page and the browser, uncached",
    async (_case, path, header, value) => {
      const response = await proxy(
        new NextRequest(`${ORIGIN}${path}`, {
          headers: { cookie: sessionCookie(session("refresh-old", NOW - 60)) },
        }),
      );

      expect({
        route: response.headers.get(header),
        page: forwardedSession(response),
        browser: refreshTokenIn(response.cookies.get(AUTH_COOKIE)?.value),
        cacheControl: response.headers.get("cache-control"),
      }).toEqual({
        route: value,
        page: NEXT_REFRESH,
        browser: NEXT_REFRESH,
        cacheControl: "private, no-cache, no-store, must-revalidate, max-age=0",
      });
    },
  );

  test("sends a request whose cookie holds no session to sign-in and clears the cookie", async () => {
    const response = await proxy(
      new NextRequest(`${ORIGIN}/flow`, {
        headers: { cookie: sessionCookie({ access_token: "not-a-session" }) },
      }),
    );

    expect(response.headers.get("location")).toBe(`${ORIGIN}/login?next=%2Fflow`);
    expect(response.cookies.get(AUTH_COOKIE)).toMatchObject({ value: "", maxAge: 0 });
  });

  test("sends a request whose unexpired token GoTrue does not accept to sign-in", async () => {
    const forged = {
      ...session("refresh-old", NOW + 3600),
      access_token: accessToken(NOW + 3600, "Zm9yZ2Vk"),
    };
    const response = await proxy(
      new NextRequest(`${ORIGIN}/flow`, { headers: { cookie: sessionCookie(forged) } }),
    );

    expect(response.headers.get("location")).toBe(`${ORIGIN}/login?next=%2Fflow`);
  });

  test("answers 503 and keeps the session when Auth answers 503 for an (app) request", async () => {
    const pending = {
      ...session("refresh-old", NOW + 3600),
      access_token: accessToken(NOW + 3600, OUTAGE_SIGNATURE),
    };
    const response = await proxy(
      new NextRequest(`${ORIGIN}/flow`, { headers: { cookie: sessionCookie(pending) } }),
    );

    expect({
      status: response.status,
      location: response.headers.get("location"),
      body: await response.text(),
      cookie: response.cookies.get(AUTH_COOKIE),
    }).toEqual({
      status: 503,
      location: null,
      body: "Sign-in is not available right now. Try again in a few minutes.",
      cookie: undefined,
    });
  });

  test("answers 503 and sends the rotated session to the browser when Auth answers 503 after a refresh", async () => {
    const response = await proxy(
      new NextRequest(`${ORIGIN}/flow`, {
        headers: { cookie: sessionCookie(session(REFRESH_BEFORE_OUTAGE, NOW - 60)) },
      }),
    );

    expect({
      status: response.status,
      browser: refreshTokenIn(response.cookies.get(AUTH_COOKIE)?.value),
      cacheControl: response.headers.get("cache-control"),
    }).toEqual({
      status: 503,
      browser: NEXT_REFRESH,
      cacheControl: "private, no-cache, no-store, must-revalidate, max-age=0",
    });
  });

  test("rewrites /login and sends the rotated session to the page and the browser when Auth answers 503 after a refresh", async () => {
    const response = await proxy(
      new NextRequest(`${ORIGIN}/login`, {
        headers: { cookie: sessionCookie(session(REFRESH_BEFORE_OUTAGE, NOW - 60)) },
      }),
    );

    expect({
      route: response.headers.get("x-middleware-rewrite"),
      page: forwardedSession(response),
      browser: refreshTokenIn(response.cookies.get(AUTH_COOKIE)?.value),
    }).toEqual({ route: `${ORIGIN}/en-GB/login`, page: NEXT_REFRESH, browser: NEXT_REFRESH });
  });

  test("answers 503 and sends the rotated session to the browser when a refresh that shrinks a chunked session meets a 503", async () => {
    const stored = sessionCookieValue({
      ...session(REFRESH_BEFORE_OUTAGE, NOW - 60),
      user: { ...USER, user_metadata: { note: "x".repeat(4000) } },
    });
    const response = await proxy(
      new NextRequest(`${ORIGIN}/flow`, {
        headers: {
          cookie: `${AUTH_COOKIE}.0=${stored.slice(0, 3000)}; ${AUTH_COOKIE}.1=${stored.slice(3000)}`,
        },
      }),
    );

    expect({
      status: response.status,
      browser: refreshTokenIn(response.cookies.get(AUTH_COOKIE)?.value),
      chunks: [0, 1].map((chunk) => response.cookies.get(`${AUTH_COOKIE}.${chunk}`)?.value),
    }).toEqual({ status: 503, browser: NEXT_REFRESH, chunks: ["", ""] });
  });

  test.each([
    ["an unexpired session", NOW + 3600],
    ["an expired session", NOW - 60],
  ])(
    "answers 503 and keeps %s when the gateway refuses the publishable key",
    async (_case, expiresAt) => {
      process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = "sb_publishable_revoked";
      try {
        const response = await proxy(
          new NextRequest(`${ORIGIN}/flow`, {
            headers: { cookie: sessionCookie(session("refresh-old", expiresAt)) },
          }),
        );

        expect({
          status: response.status,
          location: response.headers.get("location"),
          cookie: response.cookies.get(AUTH_COOKIE),
        }).toEqual({ status: 503, location: null, cookie: undefined });
      } finally {
        process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = PUBLISHABLE_KEY;
      }
    },
  );

  test("rewrites /login and forwards an expired session as it came when the gateway refuses the publishable key", async () => {
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = "sb_publishable_revoked";
    try {
      const response = await proxy(
        new NextRequest(`${ORIGIN}/login`, {
          headers: { cookie: sessionCookie(session("refresh-old", NOW - 60)) },
        }),
      );

      expect({
        route: response.headers.get("x-middleware-rewrite"),
        page: forwardedSession(response),
        browser: response.cookies.get(AUTH_COOKIE),
      }).toEqual({ route: `${ORIGIN}/en-GB/login`, page: "refresh-old", browser: undefined });
    } finally {
      process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = PUBLISHABLE_KEY;
    }
  });
});

describe("config.matcher", () => {
  test.each([
    ["runs the proxy for a path with a dot", "/page.html", true],
    ["runs the proxy for a first segment that starts with an underscore", "/_vercel", true],
    ["runs the proxy for /brand/ directory path (no prefix bypass)", "/brand/", true],
    ["runs the proxy for an unknown path under /brand/", "/brand/anything", true],
    ["runs the proxy for /relay root", "/relay", true],
    ["runs the proxy for /relay/e/ ingest path", "/relay/e/", true],
    ["runs the proxy for /relay/static/array.js asset path", "/relay/static/array.js", true],
    ["skips the proxy for a Next.js build asset", "/_next/static/chunks/main.js", false],
    ["skips the proxy for the Open Graph image route", "/opengraph-image", false],
    ["skips the proxy for the dynamic /icon route", "/icon", false],
  ])("%s", (_case, url, expected) => {
    expect(unstable_doesMiddlewareMatch({ config, url })).toBe(expected);
  });

  test("skips the proxy for every exact file in BRAND_PUBLIC_FILES", () => {
    for (const file of BRAND_PUBLIC_FILES) {
      expect(unstable_doesMiddlewareMatch({ config, url: `/${file}` })).toBe(false);
    }
  });
});
