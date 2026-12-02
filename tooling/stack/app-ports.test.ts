import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { appPorts, DEFAULT_APP_BASE, LANE_PORTS } from "./lanes";
import { renderEnv } from "./render";

const REPO = resolve(import.meta.dir, "../..");
const EXAMPLE = readFileSync(join(REPO, ".env.example"), "utf8");
const FAKE_NEXT = `#!/bin/sh\nprintf '%s\\n' "$@" > "$NEXT_ARGS"\n`;

function laneEnvText(): string {
  const env = renderEnv(EXAMPLE, "a", LANE_PORTS.a);
  if (!env.ok) throw new Error(env.problems.join("\n"));
  return env.text;
}

const LANE = appPorts(LANE_PORTS.a.app);
const SHARED = appPorts(DEFAULT_APP_BASE);
const ENVS = [
  { name: "lane a's .env", text: laneEnvText(), ports: LANE },
  { name: "the default stack's .env", text: EXAMPLE, ports: SHARED },
] as const;
const CASES = (["website", "dashboard", "docs"] as const).flatMap((app) =>
  (["dev", "start"] as const).flatMap((script) =>
    ENVS.map((env) => ({ app, script, env: env.name, text: env.text, port: env.ports[app] })),
  ),
);

describe("the dev and start scripts of the three Next apps [control:V-docs-port]", () => {
  let dir: string;
  beforeEach(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), "sumdoor-app-ports-")));
    mkdirSync(join(dir, "bin"));
    writeFileSync(join(dir, "bin/next"), FAKE_NEXT);
    chmodSync(join(dir, "bin/next"), 0o755);
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  for (const { app, script, env, text, port } of CASES) {
    test(`${app} ${script} binds ${port} from ${env}`, () => {
      copyFileSync(join(REPO, "apps", app, "package.json"), join(dir, "package.json"));
      writeFileSync(join(dir, ".env"), text);
      const args = join(dir, "next.args");
      const run = Bun.spawnSync({
        cmd: [process.execPath, "run", script],
        cwd: dir,
        env: { PATH: `${join(dir, "bin")}:${process.env.PATH ?? ""}`, NEXT_ARGS: args },
      });
      expect({ exitCode: run.exitCode, args: readFileSync(args, "utf8") }).toEqual({
        exitCode: 0,
        args: `${script}\n-p\n${port}\n`,
      });
    });
  }
});
