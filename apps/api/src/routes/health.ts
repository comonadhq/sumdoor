import { Hono } from "hono";

// Liveness only: answers without touching a dependency. B04/S1 adds the build SHA,
// `/health/ready` and `/health/dependencies`.
export const health = new Hono().get("/health", (c) => c.json({ service: "api", status: "ok" }));
