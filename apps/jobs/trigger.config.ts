import { defineConfig } from "@trigger.dev/sdk";

// Source: ADR 0005 D1, D6; docs/DEPLOYMENT.md §5.3 (TRIGGER_PROJECT_REF only; zero forbidden vars).
export default defineConfig({
  project: process.env.TRIGGER_PROJECT_REF ?? "",
  dirs: ["./src/tasks"],
  maxDuration: 300,
});
