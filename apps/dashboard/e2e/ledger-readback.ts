import { execFileSync } from "node:child_process";

import { z } from "zod";

import { lane, REPO_ROOT } from "./lane";

export function readBack(
  input: { kind: "fares"; runId: string } | { kind: "replay"; userId: string; ids: string[] },
) {
  const { api, dbUrl } = lane();
  const output = execFileSync(
    "bun",
    ["--no-env-file", "apps/api/src/__tests__/dashboard-readback.ts", JSON.stringify(input)],
    {
      cwd: REPO_ROOT,
      encoding: "utf8",
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        PORT: api.port,
        DATABASE_URL: dbUrl,
        NODE_ENV: "test",
      },
    },
  );
  return z.array(z.uuid()).parse(JSON.parse(output));
}
