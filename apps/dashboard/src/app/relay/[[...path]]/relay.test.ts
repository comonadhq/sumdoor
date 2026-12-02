import { describe, expect, test } from "bun:test";

import { forwardPostHogRelay, resolvePostHogUpstreamUrl } from "./relay";

describe("dashboard PostHog /relay handler [control:V-relay-headers]", () => {
  test("strips Cookie, Authorization, x-sumdoor-pathname, upstream Set-Cookie, and clamps cache-control", async () => {
    let seenUrl = "";
    let seenHeaders = new Headers();
    let seenBody: ArrayBuffer | undefined;

    const payload = JSON.stringify({ event: "API Request" });
    const req = new Request("https://app.sumdoor.com/relay/e/?ver=1.455.4", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        cookie: "sb-auth-token=secret-jwt-and-refresh-token",
        authorization: "Bearer secret-bearer",
        "x-sumdoor-pathname": "/transactions",
        "x-forwarded-for": "203.0.113.42",
        "x-middleware-request-cookie": "sb-auth-token=rotated-refresh-token",
      },
      body: payload,
    });

    const res = await forwardPostHogRelay(req, ["e"], async (input, init) => {
      seenUrl = input;
      seenHeaders = new Headers(init.headers);
      seenBody = init.body instanceof ArrayBuffer ? init.body : undefined;
      return new Response(JSON.stringify({ status: 1 }), {
        status: 200,
        headers: {
          "content-type": "application/json",
          "cache-control": "public, max-age=3600",
          "set-cookie": "ph_evil=1; Path=/",
          "content-encoding": "gzip",
        },
      });
    });

    expect(seenUrl).toBe("https://eu.i.posthog.com/e/?ver=1.455.4");
    expect(seenHeaders.get("content-type")).toBe("application/json");
    expect(seenHeaders.get("cookie")).toBeNull();
    expect(seenHeaders.get("authorization")).toBeNull();
    expect(seenHeaders.get("x-sumdoor-pathname")).toBeNull();
    expect(seenHeaders.get("x-forwarded-for")).toBeNull();
    expect(seenHeaders.get("x-middleware-request-cookie")).toBeNull();
    expect(new TextDecoder().decode(seenBody)).toBe(payload);

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/json");
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(res.headers.get("set-cookie")).toBeNull();
    expect(res.headers.get("content-encoding")).toBeNull();
    expect(await res.json()).toEqual({ status: 1 });
  });

  test("handles null-body statuses (204, 304) without throwing, converts non-304 3xx redirects to 502, and catches mid-body stream failures", async () => {
    for (const status of [204, 304]) {
      const res = await forwardPostHogRelay(
        new Request("https://app.sumdoor.com/relay/e/", { method: "POST" }),
        ["e"],
        async () => new Response(null, { status }),
      );
      expect(res.status).toBe(status);
      expect(res.body).toBeNull();
    }

    const redirect = await forwardPostHogRelay(
      new Request("https://app.sumdoor.com/relay/e", { method: "POST" }),
      ["e"],
      async () =>
        new Response("moved", {
          status: 308,
          headers: { location: "https://eu.i.posthog.com/e/" },
        }),
    );
    expect(redirect.status).toBe(502);
    expect(redirect.headers.get("location")).toBeNull();

    const brokenBody = new ReadableStream({
      start(controller) {
        controller.error(new Error("mid-body timeout"));
      },
    });
    const streamFail = await forwardPostHogRelay(
      new Request("https://app.sumdoor.com/relay/e/", { method: "POST" }),
      ["e"],
      async () => new Response(brokenBody, { status: 200 }),
    );
    expect(streamFail.status).toBe(502);
  });

  test("routes static assets to eu-assets.i.posthog.com and rejects traversal or empty paths", () => {
    expect(
      resolvePostHogUpstreamUrl("/relay/static/array.js", "", ["static", "array.js"])?.toString(),
    ).toBe("https://eu-assets.i.posthog.com/static/array.js");
    expect(resolvePostHogUpstreamUrl("/relay/e/", "?ip=0", ["e"])?.toString()).toBe(
      "https://eu.i.posthog.com/e/?ip=0",
    );
    expect(resolvePostHogUpstreamUrl("/relay", "", undefined)).toBeUndefined();
    expect(resolvePostHogUpstreamUrl("/relay", "", [])).toBeUndefined();
    expect(resolvePostHogUpstreamUrl("/relay/../secret", "", ["..", "secret"])).toBeUndefined();
    expect(resolvePostHogUpstreamUrl("/relay/@evil.com", "", ["@evil.com"])).toBeUndefined();
  });

  test("returns 404 on invalid path and 502 on upstream failure", async () => {
    const invalid = await forwardPostHogRelay(
      new Request("https://app.sumdoor.com/relay"),
      undefined,
    );
    expect(invalid.status).toBe(404);

    const failed = await forwardPostHogRelay(
      new Request("https://app.sumdoor.com/relay/e/", { method: "POST" }),
      ["e"],
      async () => {
        throw new Error("network down");
      },
    );
    expect(failed.status).toBe(502);
  });
});
