import { existsSync, readFileSync, rmSync } from "node:fs";
import { join, relative } from "node:path";

import { type Lane, laneProjectId, parseLane } from "./lanes";
import { repoRoot, stackDir, supabase } from "./new";

const USAGE = "usage: bun run stack:down <a|b|c|ops> [--purge]";

export type DownArgs =
  | { readonly ok: true; readonly lane: Lane; readonly purge: boolean }
  | { readonly ok: false; readonly problem: string };

export function parseDownArgs(argv: readonly string[]): DownArgs {
  const [raw, ...rest] = argv;
  if (raw === undefined || raw.startsWith("--")) return { ok: false, problem: USAGE };
  const lane = parseLane(raw);
  if (!lane.ok) return lane;
  if (rest.some((flag) => flag !== "--purge")) return { ok: false, problem: USAGE };
  return { ok: true, lane: lane.lane, purge: rest.length > 0 };
}

function projectIdOf(config: string): unknown {
  const parsed: unknown = Bun.TOML.parse(config);
  return typeof parsed === "object" && parsed !== null && "project_id" in parsed
    ? parsed.project_id
    : undefined;
}

function refuse(problem: string): never {
  process.stderr.write(`stack:down refused: ${problem}\n`);
  process.exit(2);
}

export function main(argv: readonly string[]): void {
  const parsed = parseDownArgs(argv);
  if (!parsed.ok) refuse(parsed.problem);
  const { lane, purge } = parsed;
  const root = repoRoot();
  const stack = stackDir(root, lane);
  const config = join(stack, "supabase/config.toml");
  const shown = relative(root, config);
  if (!existsSync(config)) refuse(`lane ${lane} is not rendered in this worktree (${shown})`);
  const projectId = projectIdOf(readFileSync(config, "utf8"));
  if (projectId !== laneProjectId(lane)) {
    refuse(
      `${shown} names project ${JSON.stringify(projectId)}, not ${JSON.stringify(laneProjectId(lane))}`,
    );
  }
  const args = ["stop", "--workdir", `.stack/${lane}`, ...(purge ? ["--no-backup"] : [])];
  const stop = supabase(root, args, "inherit");
  if (!stop.ok) {
    process.stderr.write(`stack:down: supabase ${args.join(" ")} exited ${stop.exitCode}\n`);
    process.exit(1);
  }
  if (purge) rmSync(stack, { recursive: true });
}

if (import.meta.main) main(process.argv.slice(2));
