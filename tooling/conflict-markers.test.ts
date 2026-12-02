import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { checkConflictMarkers, readTextFiles } from "./conflict-markers";
import { gitEnv, REPO_ROOT } from "./never-name";

const OPEN = "<".repeat(7);
const BASE = "|".repeat(7);
const SPLIT = "=".repeat(7);
const CLOSE = ">".repeat(7);
const CONFLICT = ["a", `${OPEN} HEAD`, "ours", `${SPLIT}`, "theirs", `${CLOSE} main`, "b", ""].join(
  "\n",
);

function check(text: string): string[] {
  return checkConflictMarkers(new Map([["docs/a.md", text]]));
}

function scanPlanted(files: Record<string, string>, tracked: readonly string[]): string[] {
  const dir = mkdtempSync(join(tmpdir(), "sumdoor-conflict-markers-"));
  try {
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), text);
    }
    const git = (args: string[]) => execFileSync("git", ["-C", dir, ...args], { env: gitEnv() });
    git(["init", "-q"]);
    git(["config", "core.excludesFile", "/dev/null"]);
    git(["add", "--", ...tracked]);
    return checkConflictMarkers(readTextFiles(dir));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("conflict markers", () => {
  test("the real tree holds no conflict marker", () => {
    expect(checkConflictMarkers(readTextFiles(REPO_ROOT))).toEqual([]);
  });

  test("the scan reads the tracked text files and no symlink", () => {
    const files = [...readTextFiles(REPO_ROOT).keys()];
    expect(files).toContain("AGENTS.md");
    expect(files).toContain("bun.lock");
    expect(files).not.toContain("CLAUDE.md");
  });

  test("a planted conflict reds at each of its three markers", () => {
    expect(check(CONFLICT)).toEqual([
      `docs/a.md:2: conflict marker "${OPEN}"`,
      `docs/a.md:4: conflict marker "${SPLIT}"`,
      `docs/a.md:6: conflict marker "${CLOSE}"`,
    ]);
  });

  test("a diff3 base marker reds inside a conflict, and CRLF lines are read too", () => {
    const text = [`${OPEN} HEAD`, "ours", `${BASE} base`, "base", SPLIT, `${CLOSE} main`].join(
      "\r\n",
    );
    expect(check(text)).toEqual([
      `docs/a.md:1: conflict marker "${OPEN}"`,
      `docs/a.md:3: conflict marker "${BASE}"`,
      `docs/a.md:5: conflict marker "${SPLIT}"`,
      `docs/a.md:6: conflict marker "${CLOSE}"`,
    ]);
  });

  test("an opening or closing marker left alone reds", () => {
    expect(check(`a\n${OPEN} HEAD\nb\n`)).toEqual([`docs/a.md:2: conflict marker "${OPEN}"`]);
    expect(check(`a\n${CLOSE}\nb\n`)).toEqual([`docs/a.md:2: conflict marker "${CLOSE}"`]);
  });

  test("a heading underlined with seven = outside a conflict passes, and so do eight < or a mid-line marker", () => {
    expect(check(`Title\n${SPLIT}\n${OPEN}<\nx ${OPEN} y\n${BASE}|\n`)).toEqual([]);
  });

  test("a heading underlined with seven = after a closed conflict passes", () => {
    const text = [`${OPEN} HEAD`, "ours", SPLIT, "theirs", `${CLOSE} main`, "", "Title", SPLIT, ""];
    expect(check(text.join("\n"))).toEqual([
      `docs/a.md:1: conflict marker "${OPEN}"`,
      `docs/a.md:3: conflict marker "${SPLIT}"`,
      `docs/a.md:5: conflict marker "${CLOSE}"`,
    ]);
  });

  test("tracked and untracked files red, and ignored or binary files are skipped", () => {
    expect(
      scanPlanted(
        {
          ".gitignore": "*.log\n",
          "docs/tracked.md": CONFLICT,
          "docs/new.md": `${OPEN} HEAD\n`,
          "notes.log": CONFLICT,
          "image.bin": `\u0000${CONFLICT}`,
        },
        [".gitignore", "docs/tracked.md", "image.bin"],
      ).sort(),
    ).toEqual([
      `docs/new.md:1: conflict marker "${OPEN}"`,
      `docs/tracked.md:2: conflict marker "${OPEN}"`,
      `docs/tracked.md:4: conflict marker "${SPLIT}"`,
      `docs/tracked.md:6: conflict marker "${CLOSE}"`,
    ]);
  });
});
