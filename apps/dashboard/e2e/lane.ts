import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseEnv } from "node:util";
import { z } from "zod";

export const REPO_ROOT = join(import.meta.dirname, "../../..");

const NO_LANE = ".env names no lane stack this worktree rendered; run bun run stack:new <lane>";

const LaneEnv = z.object({
  NECH_STACK_LANE: z.string().regex(/^[a-z]+$/),
  NECH_DASHBOARD_PORT: z.coerce.number().int().positive(),
  SUPABASE_URL: z.url({ protocol: /^http$/ }),
  SUPABASE_SECRET_KEY: z.string().min(1),
});

const LaneStatus = z.object({ MAILPIT_URL: z.url({ protocol: /^http$/ }) });

export type Lane = {
  readonly dashboard: URL;
  readonly supabase: URL;
  readonly secretKey: string;
  readonly mailpit: URL;
};

export function lane(): Lane {
  const path = join(REPO_ROOT, ".env");
  const env = LaneEnv.safeParse(parseEnv(existsSync(path) ? readFileSync(path, "utf8") : ""));
  if (!env.success) throw new Error(NO_LANE);
  const status = spawnSync(
    "supabase",
    ["status", "-o", "env", "--workdir", `.stack/${env.data.NECH_STACK_LANE}`],
    { cwd: join(REPO_ROOT, "packages/supabase"), encoding: "utf8" },
  );
  if (status.status !== 0) {
    throw new Error(`supabase status exited ${status.status} for lane ${env.data.NECH_STACK_LANE}`);
  }
  return {
    dashboard: new URL(`http://localhost:${env.data.NECH_DASHBOARD_PORT}`),
    supabase: new URL(env.data.SUPABASE_URL),
    secretKey: env.data.SUPABASE_SECRET_KEY,
    mailpit: new URL(LaneStatus.parse(parseEnv(status.stdout)).MAILPIT_URL),
  };
}
