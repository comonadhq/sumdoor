import { join } from "node:path";

import { defineConfig, devices } from "@playwright/test";

import { apiEncryptionKey, lane, REPO_ROOT, requirePinnedDay } from "./e2e/lane";

requirePinnedDay();
const { dashboard, api } = lane();

const definedEnv = (): Record<string, string> =>
  Object.fromEntries(
    Object.entries(process.env).filter(
      (entry): entry is [string, string] => entry[1] !== undefined,
    ),
  );

export default defineConfig({
  testDir: "e2e",
  forbidOnly: true,
  use: { baseURL: dashboard.origin, trace: "retain-on-failure" },
  projects: [{ name: "chromium", use: devices["Desktop Chrome"] }],
  webServer: [
    {
      command: "bun run start",
      cwd: join(REPO_ROOT, "apps/api"),
      env: { ...definedEnv(), SUMDOOR_ENCRYPTION_KEY: apiEncryptionKey() },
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
