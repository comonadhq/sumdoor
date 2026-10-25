import { defineConfig, devices } from "@playwright/test";
import { lane } from "./e2e/lane";

const { dashboard } = lane();

export default defineConfig({
  testDir: "e2e",
  forbidOnly: true,
  use: { baseURL: dashboard.origin, trace: "retain-on-failure" },
  projects: [{ name: "chromium", use: devices["Desktop Chrome"] }],
  webServer: {
    command: "bun run start",
    url: new URL("/login", dashboard).href,
    reuseExistingServer: false,
  },
});
