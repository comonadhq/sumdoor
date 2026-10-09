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
