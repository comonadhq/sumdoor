import { describe, expect, test } from "bun:test";
import { forwardPostHogRelay } from "./relay";

describe("website PostHog /relay handler [control:V-website-relay-headers]", () => {
  test("strips cookies and authorization outbound and suppresses upstream Set-Cookie", async () => {
    let seenHeaders = new Headers();
    const req = new Request("https://nech.ai/relay/e/", {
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
});
