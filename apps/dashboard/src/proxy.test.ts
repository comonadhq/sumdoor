import { describe, expect, test } from "bun:test";
import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { NextRequest } from "next/server";
import { config, type ProxyRoute, proxy, proxyRoute } from "./proxy";

const ORIGIN = "http://localhost:3541";

process.env.NEXT_PUBLIC_SUPABASE_URL = "http://127.0.0.1:57021";
process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = "sb_publishable_test";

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
});

describe("proxy", () => {
  test("redirects an anonymous (app) request to /login with the encoded next", async () => {
    const response = await proxy(new NextRequest(`${ORIGIN}/flow?month=2026-10`));

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe(`${ORIGIN}/login?next=%2Fflow%3Fmonth%3D2026-10`);
  });

  test("rewrites an anonymous /login under the locale and keeps its query", async () => {
    const response = await proxy(new NextRequest(`${ORIGIN}/login?next=%2Fflow`));

    expect(response.headers.get("location")).toBeNull();
    expect(response.headers.get("x-middleware-rewrite")).toBe(`${ORIGIN}/en-GB/login?next=%2Fflow`);
  });
});

describe("config.matcher", () => {
  test.each([
    ["runs the proxy for a path with a dot", "/page.html", true],
    ["runs the proxy for a first segment that starts with an underscore", "/_vercel", true],
    ["skips the proxy for a Next.js build asset", "/_next/static/chunks/main.js", false],
  ])("%s", (_case, url, expected) => {
    expect(unstable_doesMiddlewareMatch({ config, url })).toBe(expected);
  });
});
