import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { z } from "zod";

import { RESERVE_STEP, verifyStackPorts } from "./stack-ports";

const ROOT = resolve(import.meta.dir, "../..");
const setupAction = readFileSync(
  resolve(ROOT, ".github/actions/setup-supabase/action.yml"),
  "utf8",
);
const configToml = readFileSync(resolve(ROOT, "packages/supabase/supabase/config.toml"), "utf8");

const step = z.looseObject({
  name: z.string().optional(),
  env: z.record(z.string(), z.string()).optional(),
  run: z.string().optional(),
});
const action = z.looseObject({ runs: z.looseObject({ steps: z.array(step) }) });
type Step = z.infer<typeof step>;

function planted(change: (steps: readonly Step[]) => readonly Step[]): string {
  const parsed = action.parse(Bun.YAML.parse(setupAction));
  return JSON.stringify({ ...parsed, runs: { ...parsed.runs, steps: change(parsed.runs.steps) } });
}

const reserving = (change: (found: Step) => readonly Step[]) =>
  planted((steps) =>
    steps.flatMap((found) => (found.name === RESERVE_STEP ? change(found) : [found])),
  );

const violations = (sources: { readonly setupAction?: string; readonly configToml?: string }) => {
  const verdict = verifyStackPorts({ setupAction, configToml, ...sources });
  return verdict.ok ? [] : verdict.violations;
};

describe("the ports of the local stack on a CI runner", () => {
  test("[control:NOISE-PORT-CONFIG] setup-supabase reserves every port of config.toml before it starts the stack", () => {
    expect(verifyStackPorts({ setupAction, configToml })).toEqual({
      ok: true,
      ports: [54820, 54821, 54822, 54823, 54824, 54825, 54826, 54827, 54829],
    });
  });

  test("[control:NOISE-PORT-REFUSED] a config port with no reservation and a reservation that cannot hold are refused", () => {
    expect(violations({ configToml: `${configToml}\n[probe]\nport = 40000\n` })).toEqual([
      "config.toml probe.port = 40000 is an ephemeral port that setup-supabase does not reserve",
    ]);
    expect(violations({ configToml: `${configToml}\n[probe]\nport = 3500\n` })).toEqual([]);
    for (const port of ['"40000"', '"env(PROBE_PORT)"', "40000.5"]) {
      expect(violations({ configToml: `${configToml}\n[probe]\nport = ${port}\n` })).toEqual([
        `config.toml probe.port is ${port}, which is not a whole number`,
      ]);
    }
    expect(
      violations({
        setupAction: reserving((found) => [
          { ...found, env: { STACK_PORTS: "54820-54821,54823-54829" } },
        ]),
      }),
    ).toEqual([
      "config.toml db.port = 54822 is an ephemeral port that setup-supabase does not reserve",
    ]);
    expect(
      violations({
        setupAction: reserving((found) => [{ ...found, env: { STACK_PORTS: "all" } }]),
      }),
    ).toEqual(["setup-supabase must give STACK_PORTS as a list of ports and ranges"]);
    expect(violations({ setupAction: reserving(() => []) })).toEqual([
      "setup-supabase must reserve the stack ports before supabase start",
    ]);
    expect(
      violations({
        setupAction: planted((steps) => [
          ...steps.filter((found) => found.name !== RESERVE_STEP),
          ...steps.filter((found) => found.name === RESERVE_STEP),
        ]),
      }),
    ).toEqual(["setup-supabase must reserve the stack ports before supabase start"]);
    for (const weak of [
      { if: undefined },
      { "continue-on-error": true },
      { run: "sudo sysctl -w net.ipv4.ip_local_reserved_ports=$STACK_PORTS || true" },
    ]) {
      expect(violations({ setupAction: reserving((found) => [{ ...found, ...weak }]) })).toEqual([
        "setup-supabase must reserve the stack ports in each job and fail the job when it cannot",
      ]);
    }
  });
});

describe("[control:NOISE-PORT-KEEP] the reservation step", () => {
  const root = mkdtempSync(join(tmpdir(), "stack-ports-"));
  const state = join(root, "reserved");
  afterAll(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, "sudo"), '#!/bin/sh\nexec "$@"\n', { mode: 0o755 });
  writeFileSync(
    join(root, "sysctl"),
    `#!/bin/sh
key=net.ipv4.ip_local_reserved_ports
case "$1 $2" in
  "-n $key") cat "$STATE" ;;
  "-w $key="*) [ -z "$REFUSE" ] || exit 1; printf '%s\\n' "\${2#"$key="}" > "$STATE" ;;
  *) exit 64 ;;
esac
`,
    { mode: 0o755 },
  );

  const reserve = (reserved: string, refuse = "") => {
    writeFileSync(state, `${reserved}\n`);
    const found = action
      .parse(Bun.YAML.parse(setupAction))
      .runs.steps.find((candidate) => candidate.name === RESERVE_STEP);
    const run = spawnSync(
      "bash",
      ["--noprofile", "--norc", "-eo", "pipefail", "-c", found?.run ?? "exit 65"],
      {
        encoding: "utf8",
        env: { ...found?.env, PATH: `${root}:/usr/bin:/bin`, STATE: state, REFUSE: refuse },
      },
    );
    return { code: run.status, reserved: readFileSync(state, "utf8").trim() };
  };

  test("keeps the ports that the runner reserved before", () => {
    expect(reserve("8080,9000-9010")).toEqual({ code: 0, reserved: "8080,9000-9010,54820-54829" });
    expect(reserve("")).toEqual({ code: 0, reserved: "54820-54829" });
  });

  test("fails the job when the kernel refuses the reservation", () => {
    expect(reserve("8080", "yes")).toEqual({ code: 1, reserved: "8080" });
  });
});
