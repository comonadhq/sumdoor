import { describe, expect, test } from "bun:test";
import { app } from "./app";

describe("GET /health", () => {
  test("answers 200 with the service status", async () => {
    const res = await app.request("/health");

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toStartWith("application/json");
    expect(await res.text()).toBe('{"service":"api","status":"ok"}');
  });

  test("an unknown path is a 404, not a health answer", async () => {
    const res = await app.request("/healthz");

    expect(res.status).toBe(404);
  });
});

describe("CORS on the app", () => {
  test("a preflight from the local dashboard is allowed with credentials", async () => {
    const res = await app.request("/health", {
      method: "OPTIONS",
      headers: { Origin: "http://localhost:3501", "Access-Control-Request-Method": "GET" },
    });

    expect(res.status).toBe(204);
    expect(res.headers.get("access-control-allow-origin")).toBe("http://localhost:3501");
    expect(res.headers.get("access-control-allow-credentials")).toBe("true");
  });
});
