import { join } from "node:path";

import { DEFAULT_PROJECT_ID, type Lane, laneProjectId, LANES, parseLane } from "./stack/lanes";

function fail(message: string): never {
  console.error(`pgTAP: ${message}`);
  process.exit(1);
}

const raw = process.env.SUMDOOR_STACK_LANE;
let lane: Lane | undefined;
if (raw !== undefined) {
  const parsed = parseLane(raw);
  if (!parsed.ok) fail(`SUMDOOR_STACK_LANE must be one of ${LANES.join(", ")}.`);
  lane = parsed.lane;
} else if (process.env.CI !== "true") {
  fail("SUMDOOR_STACK_LANE is missing outside CI. Run bun run stack:new <lane>.");
}

const cwd = join(process.cwd(), "packages/supabase");
const workdir = lane === undefined ? undefined : join(".stack", lane);
const configPath = join(cwd, workdir ?? "", "supabase/config.toml");
let config: unknown;
try {
  config = Bun.TOML.parse(await Bun.file(configPath).text());
} catch {
  fail("The selected local stack has no readable config.toml.");
}
const expected = lane === undefined ? DEFAULT_PROJECT_ID : laneProjectId(lane);
if (
  typeof config !== "object" ||
  config === null ||
  !("project_id" in config) ||
  config.project_id !== expected
) {
  fail("The selected config.toml project_id does not match this worktree.");
}

const args = ["supabase", "test", "db", ...(workdir === undefined ? [] : ["--workdir", workdir])];
const child = Bun.spawn(args, { cwd, stdio: ["inherit", "inherit", "inherit"] });
const code = await child.exited;
if (child.signalCode !== null) process.kill(process.pid, child.signalCode);
else process.exit(code);
