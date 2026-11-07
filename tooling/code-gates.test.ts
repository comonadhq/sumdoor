import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { gateExit } from "./source";

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

test("[control:gate-admission] strict diagnostics fail while explicit pending results cannot claim a strict pass", () => {
  expect([
    gateExit({ diagnostics: ["forbidden import"], pending: [] }),
    gateExit({ diagnostics: [], pending: ["jobs: layer not built"] }),
    gateExit({ diagnostics: [], pending: [] }),
  ]).toEqual([1, 0, 0]);
});

test("[control:gate-command] the real boundary command rejects a planted file and accepts its repaired import", () => {
  const root = mkdtempSync(join(tmpdir(), "nech-code-gate-"));
  roots.push(root);
  for (const dir of ["docs/product/domain", "packages/db/src"])
    mkdirSync(join(root, dir), { recursive: true });
  writeFileSync(
    join(root, "docs/product/domain/context-map.md"),
    readFileSync(new URL("../docs/product/domain/context-map.md", import.meta.url), "utf8"),
  );
  const git = (args: readonly string[]) => {
    const run = Bun.spawnSync(["git", ...args], { cwd: root });
    if (run.exitCode !== 0) throw new Error(run.stderr.toString());
  };
  git(["init", "-q"]);
  git([
    "-c",
    "user.name=Gate Control",
    "-c",
    "user.email=gate@example.invalid",
    "commit",
    "--allow-empty",
    "-qm",
    "fixture",
  ]);
  git(["update-ref", "refs/remotes/origin/main", "HEAD"]);
  const planted = join(root, "packages/db/src/probe.ts");
  writeFileSync(planted, 'import { x } from "@nech/api";');
  const command = resolve(import.meta.dir, "code-gates.ts");
  const refused = Bun.spawnSync([process.execPath, command, "boundaries", root]);
  expect(refused.exitCode).toBe(1);
  expect(refused.stderr.toString().trim()).toBe(
    "packages/db/src/probe.ts: packages-never-import-apps: @nech/api",
  );
  writeFileSync(planted, "export const value = 1;");
  const accepted = Bun.spawnSync([process.execPath, command, "boundaries", root]);
  expect(accepted.exitCode).toBe(0);
  expect(accepted.stdout.toString()).toContain(
    "pending: jobs-wrap-services-only: guarded layer not built",
  );
  mkdirSync(join(root, "packages/cache/src"), { recursive: true });
  writeFileSync(join(root, "packages/cache/src/probe.ts"), "export const value = 1;");
  git(["add", "."]);
  git([
    "-c",
    "user.name=Gate Control",
    "-c",
    "user.email=gate@example.invalid",
    "commit",
    "-qm",
    "fixture change",
  ]);
  git(["checkout", "--detach", "-q"]);
  const ci = Bun.spawnSync([process.execPath, command, "boundaries", root], {
    env: { ...process.env, GITHUB_HEAD_REF: "alex/b06-s1b-primitives" },
  });
  expect(ci.exitCode).toBe(0);
  const vocabulary = join(root, "packages/db/src/vocabularies.ts");
  const initial =
    "/* ═══ Lane A ═══ */\nconst old = 1;\n/* ═══ Lane B ═══ */\nconst foreign = 2;\n";
  writeFileSync(vocabulary, initial);
  git(["add", "."]);
  git([
    "-c",
    "user.name=Gate Control",
    "-c",
    "user.email=gate@example.invalid",
    "commit",
    "-qm",
    "lane baseline",
  ]);
  git(["update-ref", "refs/remotes/origin/main", "HEAD"]);
  writeFileSync(vocabulary, initial.replace("/* ═══ Lane B", "const appended = 3;\n/* ═══ Lane B"));
  const lane = Bun.spawnSync([process.execPath, command, "boundaries", root], {
    env: { ...process.env, GITHUB_HEAD_REF: "alex/b07-s1-ledger", NECH_STACK_LANE: "a" },
  });
  expect(lane.exitCode).toBe(0);
});
