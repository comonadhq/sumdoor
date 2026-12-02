import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import {
  AGENT_TOOLING_PATHS,
  checkNeverName,
  formatHit,
  gitEnv,
  LIST_PATH,
  listFiles,
  parseList,
  readList,
  REPO_ROOT,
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

// How the report names path n: the command that prints it, spelled out so the text is pinned.
const where = (n: number) =>
  `path #${n} (\`git ls-files -co --exclude-standard | sed -n '${n}p'\`)`;

const command = (problem: string) => problem.match(/\(`([^`]+)`\)/)?.[1] ?? "";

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

  // The planted lists below are written with the module's own sha256, so this pins the digest
  // itself: the seed hashes are SHA-256 hex, and nothing else would ever match them.
  test("a token's hash is its SHA-256 in lower-case hex", () => {
    expect(sha256("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    const token = `h${randomBytes(8).toString("hex")}`;
    expect(sha256(token)).toBe(createHash("sha256").update(token).digest("hex"));
  });
});

describe("real tree", () => {
  test("is green with the real list", () => {
    const report = checkNeverName();
    expect(report.problems).toEqual([]);
    expect(report.ok).toBe(true);
  });

  test("scans tracked text files and skips bun.lock and the agent tooling paths", () => {
    const { scanned, agentTooling } = scanTree(REPO_ROOT, readList().hashes);
    expect(scanned.length).toBeGreaterThan(50);
    expect(scanned).toContain("AGENTS.md");
    expect(scanned).toContain("package.json");
    expect(scanned).toContain("tooling/never-name.ts");
    expect(scanned).not.toContain("bun.lock");
    expect(agentTooling).toContain(".claude/skills/pr-review-hardening/SKILL.md");
    expect(agentTooling).toContain(".astack/profile.json");
    expect(
      scanned.filter((path) => AGENT_TOOLING_PATHS.some((entry) => path.startsWith(entry))),
    ).toEqual([]);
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
    expect(report.problems).toEqual([`${where(2)}: ${hash.slice(0, 8)}`]);
    expect(report.problems.join("\n").toLowerCase()).not.toContain(token);
  });
});

describe("path and content control", () => {
  // A file whose path and content both carry the token: its content hits are named by the path's
  // list position too, so neither the report nor the command's output ever holds the token —
  // whether it sits in the file name (mixed case here) or in a directory above the file.
  const token = `q${randomBytes(12).toString("hex")}`;
  const mixed = `${token.slice(0, 7).toUpperCase()}${token.slice(7)}`;
  const hash = sha256(token);
  const prefix = hash.slice(0, 8);
  let root = "";
  let list = "";

  const put = (path: string, content: string) => {
    const full = join(root, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  };

  beforeAll(() => {
    const base = mkdtempSync(join(tmpdir(), "never-name-both-"));
    root = join(base, "tree");
    list = join(base, "test-only.sha256");
    mkdirSync(root);
    execFileSync("git", ["-C", root, "init", "-q"], { stdio: "pipe", env: gitEnv() });
    writeFileSync(list, `${hash}\n`);
    // Listed as 1 docs/clean.md, 2 docs/<token>-notes.md, 3 <token>/index.ts, 4 src/<MIXED>-Client.ts.
    put("docs/clean.md", "# Clean\n");
    put(`docs/${token}-notes.md`, `# Notes\nsee ${token}\n`);
    put(`${token}/index.ts`, `export const t = "${token}";\n`);
    put(`src/${mixed}-Client.ts`, `// ${mixed}\nexport const c = 3;\n`);
  });

  afterAll(() => {
    if (root !== "") rmSync(dirname(root), { recursive: true, force: true });
  });

  test("content hits in such a file are named by list position, never by path", () => {
    const { hits, pathHits } = scanTree(root, readList(list).hashes);
    expect(JSON.stringify({ hits, pathHits }).toLowerCase()).not.toContain(token);
    expect(hits).toEqual([]);
    expect(pathHits).toEqual([
      { index: 2, prefix },
      { index: 2, line: 2, prefix },
      { index: 3, prefix },
      { index: 3, line: 1, prefix },
      { index: 4, prefix },
      { index: 4, line: 1, prefix },
    ]);
  });

  test("the report never holds the token", () => {
    const report = checkNeverName(root, list);
    expect(report.ok).toBe(false);
    expect(report.problems.join("\n").toLowerCase()).not.toContain(token);
    expect(report.problems).toEqual([
      `${where(2)}: ${prefix}`,
      `${where(2)}:2: ${prefix}`,
      `${where(3)}: ${prefix}`,
      `${where(3)}:1: ${prefix}`,
      `${where(4)}: ${prefix}`,
      `${where(4)}:1: ${prefix}`,
    ]);
  });

  test("the command exits 1 and prints no token", () => {
    const run = spawnSync(
      process.execPath,
      [join(import.meta.dir, "never-name.ts"), "--root", root, "--list", list],
      { encoding: "utf8" },
    );
    expect(run.status).toBe(1);
    expect(`${run.stdout}${run.stderr}`.toLowerCase()).not.toContain(token);
    expect(run.stderr).toContain(`${where(2)}:2: ${prefix}`);
  });
});

describe("path position control", () => {
  // Positions count in git's own order — untracked files first, an unmerged path once per stage —
  // so the command a path hit prints names the file it means. Sorting or de-duplicating the
  // listing would send the reader to a clean file.
  const token = `r${randomBytes(12).toString("hex")}`;
  const hash = sha256(token);
  const prefix = hash.slice(0, 8);
  const untracked = `m-${token}.ts`;
  const tracked = `y-${token}.ts`;
  let root = "";
  let list = "";

  // Setup runs without the machine's git config, so no hook, signing or merge default interferes.
  const setupEnv = { ...gitEnv(), GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
  const identity = ["-c", "user.name=sumdoor", "-c", "user.email=sumdoor@example.invalid"];
  const git = (...args: string[]) =>
    spawnSync("git", ["-C", root, ...identity, ...args], { encoding: "utf8", env: setupEnv });
  const must = (...args: string[]) => {
    const run = git(...args);
    if (run.status !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr}`);
  };

  beforeAll(() => {
    const base = mkdtempSync(join(tmpdir(), "never-name-order-"));
    root = join(base, "tree");
    list = join(base, "test-only.sha256");
    mkdirSync(root);
    writeFileSync(list, `${hash}\n`);
    must("init", "-q");
    writeFileSync(join(root, "a.ts"), "export const a = 1;\n");
    writeFileSync(join(root, "c.ts"), "export const c = 0;\n");
    writeFileSync(join(root, tracked), "export const y = 1;\n");
    must("add", "-A");
    must("commit", "-q", "-m", "base");
    must("checkout", "-q", "-b", "side");
    writeFileSync(join(root, "c.ts"), "export const c = 2;\n");
    must("commit", "-q", "-am", "side");
    must("checkout", "-q", "-");
    writeFileSync(join(root, "c.ts"), "export const c = 1;\n");
    must("commit", "-q", "-am", "main");
    // Conflicts on c.ts, so git lists it once per stage.
    if (git("merge", "-q", "--no-ff", "--no-edit", "side").status === 0) {
      throw new Error("the merge was meant to conflict on c.ts");
    }
    // Untracked: git lists it before every tracked path, though it sorts between them.
    writeFileSync(join(root, untracked), "export const m = 2;\n");
  });

  afterAll(() => {
    if (root !== "") rmSync(dirname(root), { recursive: true, force: true });
  });

  test("the tree lists an untracked file first and an unmerged path three times", () => {
    expect(listFiles(root)).toEqual([untracked, "a.ts", "c.ts", "c.ts", "c.ts", tracked]);
  });

  test("a path hit's number is its line in git's output, so the printed command names it", () => {
    expect(scanTree(root, readList(list).hashes).pathHits).toEqual([
      { index: 1, prefix },
      { index: 6, prefix },
    ]);
    const report = checkNeverName(root, list);
    expect(report.problems).toEqual([`${where(1)}: ${prefix}`, `${where(6)}: ${prefix}`]);
    const named = report.problems.map((problem) => {
      const run = spawnSync("sh", ["-c", command(problem)], {
        cwd: root,
        encoding: "utf8",
        env: gitEnv(),
      });
      return run.stdout.trim();
    });
    expect(named).toEqual([untracked, tracked]);
  });
});

describe("token inside a longer word in the path", () => {
  // `<Token>Client.ts` is not a path hit (the path token is longer), yet printing the path would
  // print the token, so its content hit must be named by position as well.
  const token = `q${randomBytes(12).toString("hex")}`;
  const hash = sha256(token);
  const pascal = `${token.charAt(0).toUpperCase()}${token.slice(1)}`;
  let root = "";
  let list = "";

  beforeAll(() => {
    const base = mkdtempSync(join(tmpdir(), "never-name-word-"));
    root = join(base, "tree");
    list = join(base, "test-only.sha256");
    mkdirSync(join(root, "src", `my${token}lib`), { recursive: true });
    execFileSync("git", ["-C", root, "init", "-q"], { stdio: "pipe", env: gitEnv() });
    writeFileSync(list, `${hash}\n`);
    writeFileSync(join(root, "src", `${pascal}Client.ts`), `// ${token}\n`);
    writeFileSync(join(root, "src", `my${token}lib`, "a.ts"), `// ${token}\n`);
  });

  afterAll(() => {
    if (root !== "") rmSync(dirname(root), { recursive: true, force: true });
  });

  test("the report and the command output never hold the token", () => {
    const report = checkNeverName(root, list);
    expect(report.ok).toBe(false);
    expect(report.problems).toHaveLength(2);
    expect(report.problems.join("\n").toLowerCase()).not.toContain(token);
    const run = spawnSync(
      process.execPath,
      [join(import.meta.dir, "never-name.ts"), "--root", root, "--list", list],
      { encoding: "utf8" },
    );
    expect(run.status).toBe(1);
    expect(`${run.stdout}${run.stderr}`.toLowerCase()).not.toContain(token);
  });
});

describe("a path holding one listed token, a file holding another", () => {
  // `src/<A>Client.ts` holds token A inside a longer word, its content holds token B: the content
  // hit must be named by position, or printing the path would print token A.
  const alpha = `q${randomBytes(12).toString("hex")}`;
  const beta = `q${randomBytes(12).toString("hex")}`;
  const pascal = `${alpha.charAt(0).toUpperCase()}${alpha.slice(1)}`;
  let root = "";
  let list = "";

  beforeAll(() => {
    const base = mkdtempSync(join(tmpdir(), "never-name-two-"));
    root = join(base, "tree");
    list = join(base, "test-only.sha256");
    mkdirSync(join(root, "src"), { recursive: true });
    execFileSync("git", ["-C", root, "init", "-q"], { stdio: "pipe", env: gitEnv() });
    writeFileSync(list, `${sha256(alpha)}\n${sha256(beta)}\n`);
    writeFileSync(join(root, "src", `${pascal}Client.ts`), `// ${beta}\n`);
  });

  afterAll(() => {
    if (root !== "") rmSync(dirname(root), { recursive: true, force: true });
  });

  test("the content hit is named by position; neither token is printed", () => {
    const report = checkNeverName(root, list);
    expect(report.ok).toBe(false);
    expect(report.problems).toEqual([`${where(1)}:1: ${sha256(beta).slice(0, 8)}`]);
    const run = spawnSync(
      process.execPath,
      [join(import.meta.dir, "never-name.ts"), "--root", root, "--list", list],
      { encoding: "utf8" },
    );
    expect(run.status).toBe(1);
    const output = `${run.stdout}${run.stderr}`.toLowerCase();
    expect(output).not.toContain(alpha);
    expect(output).not.toContain(beta);
  });
});

describe("symlink and clean-run controls", () => {
  // Git stores a symlink as its target path, so that string is the tracked text: a target path
  // holding a listed token reds under the link's own path, and the target is never followed. The
  // list is hashed with node:crypto here, independent of the module.
  const token = `s${randomBytes(12).toString("hex")}`;
  const hash = createHash("sha256").update(token).digest("hex");
  let root = "";
  let list = "";
  let clean = "";

  beforeAll(() => {
    const base = mkdtempSync(join(tmpdir(), "never-name-link-"));
    root = join(base, "tree");
    list = join(base, "test-only.sha256");
    clean = join(base, "clean.sha256");
    mkdirSync(join(root, "src"), { recursive: true });
    execFileSync("git", ["-C", root, "init", "-q"], { stdio: "pipe", env: gitEnv() });
    writeFileSync(list, `${hash}\n`);
    writeFileSync(clean, `${createHash("sha256").update(`u${token}`).digest("hex")}\n`);
    writeFileSync(join(root, "src", "index.ts"), "export const a = 1;\n");
    symlinkSync(`../vendor/${token}/index.ts`, join(root, "src", "linked.ts"));
  });

  afterAll(() => {
    if (root !== "") rmSync(dirname(root), { recursive: true, force: true });
  });

  test("a symlink whose target path holds the token reds under the link's path", () => {
    const report = checkNeverName(root, list);
    expect(report.problems).toEqual([`src/linked.ts:1: ${hash.slice(0, 8)}`]);
    expect(report.problems.join("\n")).not.toContain(token);
  });

  test("the command exits 0 on a clean tree and says so", () => {
    const run = spawnSync(
      process.execPath,
      [join(import.meta.dir, "never-name.ts"), "--root", root, "--list", clean],
      { encoding: "utf8" },
    );
    expect(run.stderr).toBe("");
    expect(run.stdout).toBe(
      "never-name: 2 files scanned, 0 agent tooling files skipped, 0 problem(s)\n",
    );
    expect(run.status).toBe(0);
  });
});

describe("agent tooling paths (ADR 0025 D1)", () => {
  const token = `t${randomBytes(12).toString("hex")}`;
  const hash = sha256(token);
  const prefix = hash.slice(0, 8);
  const settingsNotice = ".astack/NOTICE";
  const skipped = [
    settingsNotice,
    ".claude/pr-review-hardening.profile.md",
    ".claude/rules/standards/coding.md",
    ".claude/skills/pr-review-hardening/SKILL.md",
    "docs/agents/domain.md",
    `docs/agents/${token}.md`,
  ];
  const outside = [
    settingsNotice.replace("/", "-old/"),
    ".claude/rules/other.md",
    ".claude/rules/standards.md",
    ".claude/skills/other/SKILL.md",
    ".claude/skills/pr-review-hardening/SKILL.md.orig",
    ".claude/skills/pr-review-hardening/extra.md",
    "apps/api/src/a.ts",
    "docs/adr/0025-x.md",
    "docs/agents.md",
  ];
  const pathHit = `docs/agentsx/${token}.md`;
  let root = "";
  let list = "";

  beforeAll(() => {
    const base = mkdtempSync(join(tmpdir(), "never-name-agent-"));
    root = join(base, "tree");
    list = join(base, "test-only.sha256");
    mkdirSync(root);
    execFileSync("git", ["-C", root, "init", "-q"], { stdio: "pipe", env: gitEnv() });
    writeFileSync(list, `${hash}\n`);
    for (const path of [...skipped, ...outside, pathHit]) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), `# x\n${token}\n`);
    }
  });

  afterAll(() => {
    if (root !== "") rmSync(dirname(root), { recursive: true, force: true });
  });

  test("the skip list is exactly ADR 0025 D1's five paths", () => {
    expect(AGENT_TOOLING_PATHS).toEqual([
      ".claude/rules/standards/",
      ".claude/skills/pr-review-hardening/SKILL.md",
      ".claude/pr-review-hardening.profile.md",
      ".astack/",
      "docs/agents/",
    ]);
  });

  test("a token under each agent tooling path is skipped, and the same token one path outside reds", () => {
    const scan = scanTree(root, readList(list).hashes);
    expect(scan.agentTooling).toEqual(skipped);
    expect(scan.hits).toEqual(outside.map((file) => ({ file, line: 2, prefix })));
    for (const path of skipped) expect(scan.scanned).not.toContain(path);
  });

  test("a path hit after a skipped path keeps its position in git's listing", () => {
    expect(listFiles(root)[15]).toBe(pathHit);
    const report = checkNeverName(root, list);
    expect(report.problems.filter((problem) => problem.startsWith("path #"))).toEqual([
      `${where(16)}: ${prefix}`,
      `${where(16)}:2: ${prefix}`,
    ]);
    expect(report.agentTooling).toBe(6);
  });

  test("the command prints how many agent tooling files it skipped", () => {
    const run = spawnSync(
      process.execPath,
      [join(import.meta.dir, "never-name.ts"), "--root", root, "--list", list],
      { encoding: "utf8" },
    );
    expect(run.status).toBe(1);
    expect(run.stdout).toBe(
      "never-name: 10 files scanned, 6 agent tooling files skipped, 11 problem(s)\n",
    );
    expect(`${run.stdout}${run.stderr}`.toLowerCase()).not.toContain(token);
  });
});
