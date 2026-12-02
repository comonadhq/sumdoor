import { describe, expect, test } from "bun:test";

import { forwardPostHogRelay } from "./relay";

describe("website PostHog /relay handler [control:V-website-relay-headers]", () => {
  test("strips cookies and authorization outbound and suppresses upstream Set-Cookie", async () => {
    let seenHeaders = new Headers();
    const req = new Request("https://sumdoor.com/relay/e/", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        cookie: "any=secret",
        authorization: "Bearer secret",
      },
      body: JSON.stringify({ event: "$pageview" }),
    });

    const res = await forwardPostHogRelay(req, ["e"], async (_input, init) => {
      seenHeaders = new Headers(init.headers);
      return new Response("{}", {
        status: 200,
        headers: {
          "content-type": "application/json",
          "set-cookie": "ph_session=1; Path=/",
        },
      });
    });

    expect(seenHeaders.get("cookie")).toBeNull();
    expect(seenHeaders.get("authorization")).toBeNull();
    expect(res.headers.get("set-cookie")).toBeNull();
    expect(res.status).toBe(200);
  });

  test("handles 204/304 null-body statuses, turns non-304 3xx redirects into 502, and catches mid-body stream errors", async () => {
    for (const status of [204, 304]) {
      const res = await forwardPostHogRelay(
        new Request("https://sumdoor.com/relay/e/", { method: "POST" }),
        ["e"],
        async () => new Response(null, { status }),
      );
      expect(res.status).toBe(status);
      expect(res.body).toBeNull();
    }

    const redirect = await forwardPostHogRelay(
      new Request("https://sumdoor.com/relay/e", { method: "POST" }),
      ["e"],
      async () => new Response("moved", { status: 301 }),
    );
    expect(redirect.status).toBe(502);

    const brokenBody = new ReadableStream({
      start(controller) {
        controller.error(new Error("socket reset"));
      },
    });
    const streamFail = await forwardPostHogRelay(
      new Request("https://sumdoor.com/relay/e/", { method: "POST" }),
      ["e"],
      async () => new Response(brokenBody, { status: 200 }),
    );
    expect(streamFail.status).toBe(502);
  });
});
