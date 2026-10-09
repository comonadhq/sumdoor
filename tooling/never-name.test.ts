import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  checkNeverName,
  formatHit,
  gitEnv,
  LIST_PATH,
  parseList,
  REPO_ROOT,
  readList,
  scanTree,
  sha256,
} from "./never-name";

const SEED = [
  "13d8e677e4660d138b7cd66aa7b773c6de2b067542923f5045a5a1f8f34fc3c4",
  "483c63fd22ad79460e46b5bd407d85b68f9cc57068f95548385be50f52a0c2f0",
  "6893bbbb6561e9bcbcccebf79cfe599d1fca42a27cbe3a88e9ad26416a41566b",
  "8d9ecc207d67978603166b4e8018228a8b20bb72b8ac5cd49dcfa2382d16934c",
  "830fb3fa0ba8e885414c2b7c59d5949f60d6738a0f0b0b163b030c204f03f9bb",
];

describe("never-name.sha256", () => {
  test("parses clean and carries the five seed hashes", () => {
    const list = readList();
    expect(list.errors).toEqual([]);
    for (const hash of SEED) expect(list.hashes.has(hash)).toBe(true);
  });

  test("ends with exactly one newline", () => {
    const text = readFileSync(LIST_PATH, "utf8");
    expect(text.endsWith("\n")).toBe(true);
    expect(text.endsWith("\n\n")).toBe(false);
  });
});

describe("parser", () => {
  const good = SEED[0] ?? "";

  test("accepts hash lines with or without a trailing newline", () => {
    expect(parseList(`${good}\n`).errors).toEqual([]);
    expect(parseList(good).errors).toEqual([]);
    expect(parseList(`${good}\n`).hashes.size).toBe(1);
  });

  test.each([
    ["a word", "notahash"],
    ["upper-case hex", good.toUpperCase()],
    ["63 characters", good.slice(1)],
    ["65 characters", `${good}0`],
    ["a non-hex character", `${good.slice(1)}g`],
    ["a carriage return", `${good}\r`],
    ["a comment", "# seed"],
    ["surrounding space", ` ${good}`],
    ["a blank line", ""],
  ])("fails on %s", (_, bad) => {
    const list = parseList(`${good}\n${bad}\n${good}\n`, "list");
    expect(list.errors).toEqual(["list:2: not 64 lowercase hex characters"]);
  });

  test("a second trailing newline is a blank line and fails", () => {
    expect(parseList(`${good}\n\n`, "list").errors).toEqual([
      "list:2: not 64 lowercase hex characters",
    ]);
  });

  test("never echoes the bad line", () => {
    const word = `w${randomBytes(6).toString("hex")}`;
    const { errors } = parseList(`${word}\n`);
    expect(errors).toHaveLength(1);
    expect(errors.join("\n")).not.toContain(word);
  });
});

describe("real tree", () => {
  test("is green with the real list", () => {
    const report = checkNeverName();
    expect(report.problems).toEqual([]);
    expect(report.ok).toBe(true);
  });

  test("scans tracked text files and skips bun.lock", () => {
    const { scanned } = scanTree(REPO_ROOT, readList().hashes);
    expect(scanned.length).toBeGreaterThan(50);
    expect(scanned).toContain("AGENTS.md");
    expect(scanned).toContain("package.json");
    expect(scanned).toContain("tooling/never-name.ts");
    expect(scanned).not.toContain("bun.lock");
  });
});

describe("planted control", () => {
  // The token exists only for this run: random, never written to a committed file.
  const token = `z${randomBytes(12).toString("hex")}`;
  const hash = sha256(token);
  let root = "";
  let list = "";

  const git = (...args: string[]) =>
    execFileSync("git", ["-C", root, ...args], { stdio: "pipe", encoding: "utf8", env: gitEnv() });
  const put = (path: string, content: string | Uint8Array) => {
    const full = join(root, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  };

  beforeAll(() => {
    const base = mkdtempSync(join(tmpdir(), "never-name-"));
    root = join(base, "tree");
    list = join(base, "test-only.sha256");
    mkdirSync(root);
    git("init", "-q");
    writeFileSync(list, `${hash}\n`);

    put("src/tracked.ts", `export const a = 1;\n\n// ${token}\n`);
    put("src/gone.ts", `${token}\n`);
    git("add", "src/tracked.ts", "src/gone.ts");
    rmSync(join(root, "src/gone.ts"));

    put("docs/note.md", `# Note\nsee ${token.toUpperCase()}-v2.\n`);
    put("docs/glued.md", `${token}x x${token}\nsnake_${token}_case\n`);
    put(".gitignore", "ignored/\n");
    put("ignored/out.txt", `${token}\n`);
    put("bun.lock", `${token}\n`);
    put("blob.txt", new Uint8Array([...Buffer.from(token), 0, 10]));
    symlinkSync("docs", join(root, "docs-link"));
  });

  afterAll(() => {
    if (root !== "") rmSync(dirname(root), { recursive: true, force: true });
  });

  test("a file holding the token reds with file:line and the hash prefix", () => {
    const { hits, scanned } = scanTree(root, readList(list).hashes);
    const prefix = hash.slice(0, 8);
    expect(hits).toEqual([
      { file: "docs/glued.md", line: 2, prefix },
      { file: "docs/note.md", line: 2, prefix },
      { file: "src/tracked.ts", line: 3, prefix },
    ]);
    expect(hits.map(formatHit)).toContain(`docs/note.md:2: ${prefix}`);
    expect(scanned).not.toContain("ignored/out.txt");
    expect(scanned).not.toContain("bun.lock");
    expect(scanned).not.toContain("blob.txt");
    expect(scanned).not.toContain("src/gone.ts");
  });

  test("the report never holds the token", () => {
    const report = checkNeverName(root, list);
    expect(report.ok).toBe(false);
    expect(report.problems).toHaveLength(3);
    expect(report.problems.join("\n").toLowerCase()).not.toContain(token);
  });

  test("the command exits 1 and prints no token", () => {
    const run = spawnSync(
      process.execPath,
      [join(import.meta.dir, "never-name.ts"), "--root", root, "--list", list],
      { encoding: "utf8" },
    );
    expect(run.status).toBe(1);
    expect(run.stderr).toContain(`docs/note.md:2: ${hash.slice(0, 8)}`);
    expect(`${run.stdout}${run.stderr}`.toLowerCase()).not.toContain(token);
  });

  test("a list with a non-hex line fails the check", () => {
    const bad = join(dirname(list), "bad.sha256");
    writeFileSync(bad, `${hash}\nnot-a-hash\n`);
    const report = checkNeverName(root, bad);
    expect(report.ok).toBe(false);
    expect(report.problems).toContain("bad.sha256:2: not 64 lowercase hex characters");
  });

  test("an empty test-only list leaves the planted tree green", () => {
    const empty = join(dirname(list), "empty.sha256");
    writeFileSync(empty, "");
    expect(checkNeverName(root, empty)).toMatchObject({ ok: true, problems: [] });
  });
});

describe("path control", () => {
  // A path that carries the token reds without the content holding it, and the report names the
  // path only by its position in the file list.
  const token = `p${randomBytes(12).toString("hex")}`;
  const hash = sha256(token);
  let root = "";
  let list = "";

  beforeAll(() => {
    const base = mkdtempSync(join(tmpdir(), "never-name-path-"));
    root = join(base, "tree");
    list = join(base, "test-only.sha256");
    mkdirSync(join(root, "src", `${token}-dir`), { recursive: true });
    execFileSync("git", ["-C", root, "init", "-q"], { stdio: "pipe", env: gitEnv() });
    writeFileSync(list, `${hash}\n`);
    writeFileSync(join(root, "src", "a-clean.ts"), "export const a = 1;\n");
    writeFileSync(join(root, "src", `${token}-dir`, "index.ts"), "export const b = 2;\n");
  });

  afterAll(() => {
    if (root !== "") rmSync(dirname(root), { recursive: true, force: true });
  });

  test("a path holding the token reds by list position and hash prefix only", () => {
    const { hits, pathHits } = scanTree(root, readList(list).hashes);
    expect(hits).toEqual([]);
    expect(pathHits).toEqual([{ index: 2, prefix: hash.slice(0, 8) }]);
    const report = checkNeverName(root, list);
    expect(report.ok).toBe(false);
    expect(report.problems).toEqual([
      `path #2 in \`git ls-files -co --exclude-standard\`: ${hash.slice(0, 8)}`,
    ]);
    expect(report.problems.join("\n").toLowerCase()).not.toContain(token);
  });
});
