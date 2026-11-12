import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type StackRepo, stackRepo } from "./fixture";
import { laneProjectId } from "./lanes";

const DOWN = join(import.meta.dir, "down.ts");

describe("bun run stack:down", () => {
  let repo: StackRepo;
  let stack: string;
  beforeEach(() => {
    repo = stackRepo();
    stack = join(repo.root, "packages/supabase/.stack/c");
  });
  afterEach(() => repo.cleanup());

  const render = () => {
    const configDir = join(stack, "supabase");
    mkdirSync(configDir, { recursive: true });
    writeFileSync(join(configDir, "config.toml"), `project_id = "${laneProjectId("c")}"\n`);
    for (const path of ["migrations", "schemas", "seed", "tests", "seed.sql"]) {
      symlinkSync(`../../../supabase/${path}`, join(configDir, path));
    }
  };
  const down = (args: readonly string[], env?: Record<string, string>) =>
    repo.bun(["--no-env-file", DOWN, ...args], env);

  test("stops the lane's containers on its own workdir and keeps its volumes and render", () => {
    render();
    expect(down(["c"])).toMatchObject({ exitCode: 0, stderr: "" });
    expect(repo.calls()).toEqual([`${repo.root}/packages/supabase|stop --workdir .stack/c`]);
    expect(existsSync(join(stack, "supabase/config.toml"))).toBe(true);
  });

  test("[control:stack-down-host-independent] --purge drops the volumes and the render, and leaves the committed SQL it linked to", () => {
    writeFileSync(join(repo.root, "bin/docker"), "#!/bin/sh\nexit 1\n");
    render();
    expect(down(["c", "--purge"])).toMatchObject({ exitCode: 0, stderr: "" });
    expect(repo.calls()).toEqual([
      `${repo.root}/packages/supabase|stop --workdir .stack/c --no-backup`,
    ]);
    expect(existsSync(stack)).toBe(false);
    for (const path of ["migrations/x.sql", "schemas/x.sql", "tests/x.sql", "seed.sql"]) {
      expect(existsSync(join(repo.root, "packages/supabase/supabase", path))).toBe(true);
    }
  });

  test("--purge keeps the render when supabase stop fails", () => {
    render();
    expect(down(["c", "--purge"], { FAKE_EXIT: "1" })).toMatchObject({
      exitCode: 1,
      stderr: "stack:down: supabase stop --workdir .stack/c --no-backup exited 1\n",
    });
    expect(existsSync(join(stack, "supabase/config.toml"))).toBe(true);
  });

  const refused: [string, () => void, string[], string][] = [
    [
      "a lane this worktree never rendered",
      () => {},
      ["c"],
      "stack:down refused: lane c is not rendered in this worktree (packages/supabase/.stack/c/supabase/config.toml)\n",
    ],
    [
      "a render whose project id is not the lane's",
      () => {
        render();
        const config = join(stack, "supabase/config.toml");
        const text = readFileSync(config, "utf8");
        writeFileSync(config, text.replace('project_id = "nech-c"', 'project_id = "nech"'));
      },
      ["c"],
      'stack:down refused: packages/supabase/.stack/c/supabase/config.toml names project "nech", not "nech-c"\n',
    ],
    [
      "the shared stack by name",
      () => {},
      ["default", "--purge"],
      "stack:down refused: lane default is the shared stack (project nech); pick a, b, c or ops\n",
    ],
    [
      "a flag it does not have",
      () => {},
      ["c", "--all"],
      "stack:down refused: usage: bun run stack:down <a|b|c|ops> [--purge]\n",
    ],
  ];
  for (const [name, arrange, args, stderr] of refused) {
    test(`refuses ${name} and calls nothing`, () => {
      arrange();
      expect(down(args)).toEqual({ exitCode: 2, stdout: "", stderr });
      expect(repo.calls()).toEqual([]);
    });
  }
});
