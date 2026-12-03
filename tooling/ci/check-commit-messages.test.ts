import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { gitEnv } from "../never-name";
import {
  collectCommitsForPairs,
  findSkipCiDirectives,
  parseGitLog,
  parsePairArgs,
} from "./check-commit-messages";

const ZERO_SHA = "0000000000000000000000000000000000000000";
const bracket = (inner: string) => `[${inner}]`;

describe("commit-message skip-CI guard", () => {
  test("detects every GitHub Actions skip directive case-insensitively and ignores clean messages", () => {
    const clean = findSkipCiDirectives([
      { sha: "1".repeat(40), message: "fix(ci): store test timings in actions cache\n" },
      { sha: "2".repeat(40), message: "docs: explain how check.yml handles skip tokens\n" },
    ]);
    expect(clean).toEqual([]);

    const directives = [
      bracket("skip ci"),
      bracket("CI SKIP"),
      bracket("no ci"),
      bracket("skip actions"),
      bracket("Actions Skip"),
      "skip-checks: true",
      "SKIP-CHECKS:true",
    ];
    const commits = directives.map((directive, idx) => ({
      sha: String(idx + 1).repeat(40),
      message: `chore: update\n\nBody mentions ${directive} here.\n`,
    }));
    const violations = findSkipCiDirectives(commits);
    expect(violations).toEqual(
      directives.map((directive, idx) => ({
        sha: String(idx + 1).repeat(40),
        directive,
      })),
    );
  });

  test("parses git log records and --pair CLI arguments", () => {
    const shaA = "a".repeat(40);
    const shaB = "b".repeat(40);
    const raw = `${shaA}\x1ffirst line\n\nbody line\x1e\n${shaB}\x1fsecond\x1e\n`;
    expect(parseGitLog(raw)).toEqual([
      { sha: shaA, message: "first line\n\nbody line" },
      { sha: shaB, message: "second" },
    ]);

    expect(
      parsePairArgs([
        "--pair",
        `${ZERO_SHA}:${shaA}`,
        "--pair",
        "invalid:sha",
        "--pair",
        `${shaA}:${shaB}`,
      ]),
    ).toEqual([
      { remoteSha: ZERO_SHA, localSha: shaA },
      { remoteSha: shaA, localSha: shaB },
    ]);
  });

  test("checks only branch commits above main so historical main commits do not block new branches", () => {
    const sandbox = mkdtempSync(join(tmpdir(), "sumdoor-commit-msg-"));
    const env = { ...gitEnv(), GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
    const git = (...args: string[]) =>
      spawnSync(
        "git",
        ["-C", sandbox, "-c", "user.name=sumdoor", "-c", "user.email=s@example.invalid", ...args],
        { encoding: "utf8", env },
      );

    try {
      expect(git("init", "-q", "-b", "main").status).toBe(0);
      writeFileSync(join(sandbox, "a.txt"), "base\n");
      expect(git("add", "a.txt").status).toBe(0);
      expect(git("commit", "-q", "-m", `historical squash ${bracket("skip ci")}`).status).toBe(0);

      expect(git("checkout", "-q", "-b", "feature-clean").status).toBe(0);
      writeFileSync(join(sandbox, "b.txt"), "clean\n");
      expect(git("add", "b.txt").status).toBe(0);
      expect(git("commit", "-q", "-m", "feat: clean branch commit").status).toBe(0);
      const cleanSha = git("rev-parse", "HEAD").stdout.trim();

      const cleanCommits = collectCommitsForPairs(sandbox, [
        { remoteSha: ZERO_SHA, localSha: cleanSha },
      ]);
      expect(cleanCommits.map((c) => c.sha)).toEqual([cleanSha]);
      expect(findSkipCiDirectives(cleanCommits)).toEqual([]);

      writeFileSync(join(sandbox, "c.txt"), "bad\n");
      expect(git("add", "c.txt").status).toBe(0);
      expect(git("commit", "-q", "-m", `fix: accidental ${bracket("skip ci")} note`).status).toBe(
        0,
      );
      const badSha = git("rev-parse", "HEAD").stdout.trim();

      const badCommits = collectCommitsForPairs(sandbox, [
        { remoteSha: ZERO_SHA, localSha: badSha },
      ]);
      expect(findSkipCiDirectives(badCommits)).toEqual([
        { sha: badSha, directive: bracket("skip ci") },
      ]);
    } finally {
      rmSync(sandbox, { recursive: true, force: true });
    }
  });
});
