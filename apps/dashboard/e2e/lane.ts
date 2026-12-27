import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseEnv } from "node:util";

import { z } from "zod";

export const REPO_ROOT = join(import.meta.dirname, "../../..");

const NO_LANE = ".env names no lane stack this worktree rendered; run bun run stack:new <lane>";

const NO_PINNED_DAY =
  "SUMDOOR_TODAY is no calendar date in the shell or in the root .env; add the SUMDOOR_TODAY line of .env.example to .env";

const LaneEnv = z.object({
  SUMDOOR_STACK_LANE: z.string().regex(/^[a-z]+$/),
  SUMDOOR_DASHBOARD_PORT: z.coerce.number().int().positive(),
  PORT: z.coerce.number().int().positive(),
  NEXT_PUBLIC_API_URL: z.url({ protocol: /^http$/ }),
  SUPABASE_URL: z.url({ protocol: /^http$/ }),
  NEXT_PUBLIC_SUPABASE_URL: z.url({ protocol: /^http$/ }),
});

const LaneStatus = z.object({
  API_URL: z.url({ protocol: /^http$/ }),
  DB_URL: z.string().min(1),
  PUBLISHABLE_KEY: z.string().min(1),
  SECRET_KEY: z.string().min(1),
  MAILPIT_URL: z.url({ protocol: /^http$/ }),
});

export type Lane = {
  readonly dashboard: URL;
  readonly api: URL;
  readonly supabase: URL;
  readonly dbUrl: string;
  readonly publishableKey: string;
  readonly secretKey: string;
  readonly mailpit: URL;
};

export function pinnedDay(shell: string | undefined, envFile: string): string {
  const day = z.iso.date().safeParse(shell ?? parseEnv(envFile).SUMDOOR_TODAY);
  if (!day.success) throw new Error(NO_PINNED_DAY);
  return day.data;
}

function rootEnvFile(): string {
  const path = join(REPO_ROOT, ".env");
  return existsSync(path) ? readFileSync(path, "utf8") : "";
}

export function requirePinnedDay(): void {
  pinnedDay(process.env.SUMDOOR_TODAY, rootEnvFile());
}

export function apiEncryptionKey(): string {
  const fromShell = process.env.SUMDOOR_ENCRYPTION_KEY?.trim();
  if (fromShell !== undefined && fromShell !== "") return fromShell;
  const fromEnv = parseEnv(rootEnvFile()).SUMDOOR_ENCRYPTION_KEY?.trim();
  if (fromEnv !== undefined && fromEnv !== "") return fromEnv;
  return randomBytes(32).toString("hex");
}

export function lane(): Lane {
  const env = LaneEnv.safeParse(parseEnv(rootEnvFile()));
  if (!env.success) throw new Error(NO_LANE);
  const status = spawnSync(
    "supabase",
    ["status", "-o", "env", "--workdir", `.stack/${env.data.SUMDOOR_STACK_LANE}`],
    { cwd: join(REPO_ROOT, "packages/supabase"), encoding: "utf8" },
  );
  if (status.status !== 0) {
    throw new Error(
      `supabase status exited ${status.status} for lane ${env.data.SUMDOOR_STACK_LANE}`,
    );
  }
  const stack = LaneStatus.parse(parseEnv(status.stdout));
  const api = new URL(stack.API_URL);
  for (const key of ["SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_URL"] as const) {
    if (new URL(env.data[key]).origin !== api.origin) {
      throw new Error(
        `${key} in .env is ${env.data[key]}, not lane ${env.data.SUMDOOR_STACK_LANE}'s ${api.origin}`,
      );
    }
  }
  const laneApi = new URL(`http://localhost:${env.data.PORT}`);
  if (new URL(env.data.NEXT_PUBLIC_API_URL).origin !== laneApi.origin) {
    throw new Error(
      `NEXT_PUBLIC_API_URL in .env is ${env.data.NEXT_PUBLIC_API_URL}, not lane ${env.data.SUMDOOR_STACK_LANE}'s ${laneApi.origin}`,
    );
  }
  return {
    dashboard: new URL(`http://localhost:${env.data.SUMDOOR_DASHBOARD_PORT}`),
    api: laneApi,
    supabase: api,
    dbUrl: stack.DB_URL,
    publishableKey: stack.PUBLISHABLE_KEY,
    secretKey: stack.SECRET_KEY,
    mailpit: new URL(stack.MAILPIT_URL),
  };
}
