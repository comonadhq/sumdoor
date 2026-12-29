import { randomBytes } from "node:crypto";
import { join } from "node:path";

import { defineConfig, devices } from "@playwright/test";

import { lane, REPO_ROOT, requirePinnedDay } from "./e2e/lane";

requirePinnedDay();
if (process.env.TEST_WORKER_INDEX === undefined)
  process.env.FLAGS_SECRET = randomBytes(32).toString("base64url");
const { dashboard, api } = lane();

export default defineConfig({
  testDir: "e2e",
  forbidOnly: true,
  use: { baseURL: dashboard.origin, trace: "retain-on-failure" },
  projects: [{ name: "chromium", use: devices["Desktop Chrome"] }],
  webServer: [
    {
      command: "bun run start",
      cwd: join(REPO_ROOT, "apps/api"),
      url: new URL("/health", api).href,
      reuseExistingServer: false,
    },
    {
      command: "bun run start",
      url: new URL("/login", dashboard).href,
      reuseExistingServer: false,
    },
  ],
});
