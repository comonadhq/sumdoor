import { describe, expect, test } from "bun:test";

import {
  forwardPlausibleProxy,
  PLAUSIBLE_EVENT_UPSTREAM,
  PLAUSIBLE_SCRIPT_UPSTREAM,
} from "./proxy";

const PAGE = "https://sumdoor.com";

describe("website Plausible /q proxy [control:V-website-plausible-proxy]", () => {
  test("event posts forward the visitor and strip credentials", async () => {
    let seenUrl = "";
    let seenMethod = "";
    let seenHeaders = new Headers();
    let seenBody = "";
    const req = new Request(`${PAGE}/q/event?ignored=1`, {
      method: "POST",
      headers: {
        "content-type": "text/plain",
        cookie: "any=secret",
        authorization: "Bearer secret",
        "user-agent": "SumdoorTest",
        "sec-ch-ua": '"Test";v="1"',
        "sec-fetch-site": "same-origin",
        "x-vercel-forwarded-for": "203.0.113.8",
        "x-forwarded-for": "198.51.100.4",
        "x-real-ip": "198.51.100.9",
      },
      body: JSON.stringify({ n: "pageview", d: "sumdoor.com" }),
    });

    const res = await forwardPlausibleProxy(req, ["event"], async (input, init) => {
      seenUrl = input;
      seenMethod = init.method ?? "";
      seenHeaders = new Headers(init.headers);
      seenBody = new TextDecoder().decode(init.body as ArrayBuffer);
      return new Response("ok", {
        status: 202,
        headers: {
          "content-type": "text/plain",
          "set-cookie": "sid=1; Path=/",
        },
      });
    });

    expect(seenUrl).toBe(PLAUSIBLE_EVENT_UPSTREAM);
    expect(seenMethod).toBe("POST");
    expect(seenBody).toContain("pageview");
    expect(seenHeaders.get("cookie")).toBeNull();
    expect(seenHeaders.get("authorization")).toBeNull();
    expect(seenHeaders.get("user-agent")).toBe("SumdoorTest");
    expect(seenHeaders.get("sec-ch-ua")).toBe('"Test";v="1"');
    expect(seenHeaders.get("sec-fetch-site")).toBe("same-origin");
    expect(seenHeaders.get("content-type")).toBe("text/plain");
    expect(seenHeaders.get("x-forwarded-for")).toBe("203.0.113.8");
    expect(res.status).toBe(202);
    expect(res.headers.get("set-cookie")).toBeNull();
    expect(await res.text()).toBe("ok");
  });

  test("picks the visitor address from x-real-ip when Vercel has not set its own", async () => {
    const seen = { forwarded: "" };
    await forwardPlausibleProxy(
      new Request(`${PAGE}/q/event`, {
        method: "POST",
        headers: {
          "x-real-ip": "203.0.113.20",
          "x-forwarded-for": "198.51.100.1, 203.0.113.20",
        },
        body: "{}",
      }),
      ["event"],
      async (_input, init) => {
        seen.forwarded = new Headers(init.headers).get("x-forwarded-for") ?? "";
        return new Response(null, { status: 202 });
      },
    );
    expect(seen.forwarded).toBe("203.0.113.20");
  });

  test("script loads from the official file and sends no cookies", async () => {
    let seenUrl = "";
    let seenHeaders = new Headers();
    const res = await forwardPlausibleProxy(
      new Request(`${PAGE}/q/script.js`, {
        method: "GET",
        headers: { cookie: "any=secret", accept: "*/*" },
      }),
      ["script.js"],
      async (input, init) => {
        seenUrl = input;
        seenHeaders = new Headers(init.headers);
        return new Response("function(){}", {
          status: 200,
          headers: {
            "content-type": "application/javascript",
            "cache-control": "public, max-age=60",
          },
        });
      },
    );
    expect(seenUrl).toBe(PLAUSIBLE_SCRIPT_UPSTREAM);
    expect(seenHeaders.get("cookie")).toBeNull();
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/javascript");
    expect(res.headers.get("cache-control")).toBe("public, max-age=60");
    expect(await res.text()).toBe("function(){}");
  });

  test("refuses unknown paths, the wrong method, and an oversized event without calling upstream", async () => {
    let calls = 0;
    const fetchImpl = async () => {
      calls += 1;
      return new Response(null, { status: 200 });
    };
    const oversized = new Uint8Array(64 * 1024 + 1).buffer;
    const cases: Array<{
      method: string;
      path: string;
      segments: string[] | undefined;
      body?: ArrayBuffer;
    }> = [
      { method: "GET", path: "/q", segments: undefined },
      { method: "POST", path: "/q/script.js", segments: ["script.js"] },
      { method: "GET", path: "/q/event", segments: ["event"] },
      { method: "POST", path: "/q/event/extra", segments: ["event", "extra"] },
      { method: "POST", path: "/q/other", segments: ["other"] },
      { method: "POST", path: "/q/event", segments: ["event"], body: oversized },
    ];

    for (const item of cases) {
      const res = await forwardPlausibleProxy(
        new Request(`${PAGE}${item.path}`, {
          method: item.method,
          body: item.body,
        }),
        item.segments,
        fetchImpl,
      );
      expect(res.status).toBe(item.body === undefined ? 404 : 413);
    }
    expect(calls).toBe(0);
  });

  test("turns upstream redirects and failures into 502", async () => {
    const redirect = await forwardPlausibleProxy(
      new Request(`${PAGE}/q/event`, { method: "POST", body: "{}" }),
      ["event"],
      async () =>
        new Response("moved", { status: 302, headers: { location: "https://evil.example" } }),
    );
    expect(redirect.status).toBe(502);
    expect(redirect.headers.get("location")).toBeNull();

    const failed = await forwardPlausibleProxy(
      new Request(`${PAGE}/q/script.js`),
      ["script.js"],
      async () => {
        throw new Error("socket reset");
      },
    );
    expect(failed.status).toBe(502);
  });
});
