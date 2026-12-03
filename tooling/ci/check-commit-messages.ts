import { execFileSync } from "node:child_process";

export interface CommitEntry {
  readonly sha: string;
  readonly message: string;
}

export interface SkipCiViolation {
  readonly sha: string;
  readonly directive: string;
}

export interface RefPair {
  readonly remoteSha: string;
  readonly localSha: string;
}

const SKIP_CI_PATTERN =
  /\[(?:skip ci|ci skip|no ci|skip actions|actions skip)\]|skip-checks:\s*true\b/i;
const ZERO_SHA = "0000000000000000000000000000000000000000";
const HEX_SHA = /^[0-9a-f]{40}$/i;
const GIT_LOCATION_VARS = ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR"] as const;

export function findSkipCiDirectives(commits: readonly CommitEntry[]): readonly SkipCiViolation[] {
  const violations: SkipCiViolation[] = [];
  for (const commit of commits) {
    const match = SKIP_CI_PATTERN.exec(commit.message);
    if (match !== null) {
      violations.push({ sha: commit.sha, directive: match[0] });
    }
  }
  return violations;
}

export function parseGitLog(raw: string): CommitEntry[] {
  const entries: CommitEntry[] = [];
  for (const record of raw.split("\x1e")) {
    const trimmed = record.replace(/^\n+/, "");
    if (trimmed.length === 0) continue;
    const sep = trimmed.indexOf("\x1f");
    if (sep === -1) continue;
    const sha = trimmed.slice(0, sep).trim();
    const message = trimmed.slice(sep + 1);
    if (sha.length > 0) {
      entries.push({ sha, message });
    }
  }
  return entries;
}

export function parsePairArgs(args: readonly string[]): RefPair[] {
  const pairs: RefPair[] = [];
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] !== "--pair") continue;
    const value = args[i + 1];
    if (value === undefined) continue;
    i += 1;
    const [remoteSha, localSha] = value.split(":");
    if (
      remoteSha !== undefined &&
      localSha !== undefined &&
      HEX_SHA.test(remoteSha) &&
      HEX_SHA.test(localSha)
    ) {
      pairs.push({ remoteSha, localSha });
    }
  }
  return pairs;
}

function cleanGitEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of GIT_LOCATION_VARS) delete env[key];
  return env;
}

function runGit(cwd: string, args: readonly string[]): string | undefined {
  try {
    return execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      env: cleanGitEnv(),
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch {
    return undefined;
  }
}

function isCommit(cwd: string, sha: string): boolean {
  return runGit(cwd, ["cat-file", "-e", `${sha}^{commit}`]) !== undefined;
}

export function resolveCommitRange(
  cwd: string,
  localSha: string,
  remoteSha: string,
): string | undefined {
  if (!isCommit(cwd, localSha)) return undefined;

  if (runGit(cwd, ["rev-parse", "--verify", "--quiet", "origin/main"]) !== undefined) {
    return `origin/main..${localSha}`;
  }

  const mainSha = runGit(cwd, ["rev-parse", "--verify", "--quiet", "main"])?.trim();
  if (mainSha !== undefined && mainSha.length > 0 && mainSha !== localSha) {
    return `main..${localSha}`;
  }

  if (remoteSha !== ZERO_SHA && isCommit(cwd, remoteSha)) {
    return `${remoteSha}..${localSha}`;
  }

  return localSha;
}

export function collectCommitsForPairs(cwd: string, pairs: readonly RefPair[]): CommitEntry[] {
  const targets: RefPair[] = [...pairs];
  if (targets.length === 0) {
    const head = runGit(cwd, ["rev-parse", "--verify", "--quiet", "HEAD"])?.trim();
    if (head !== undefined && HEX_SHA.test(head)) {
      targets.push({ remoteSha: ZERO_SHA, localSha: head });
    }
  }

  const bySha = new Map<string, CommitEntry>();
  for (const pair of targets) {
    if (pair.localSha === ZERO_SHA) continue;
    const range = resolveCommitRange(cwd, pair.localSha, pair.remoteSha);
    if (range === undefined) continue;
    const raw = runGit(cwd, ["log", "--format=%H%x1f%B%x1e", range]);
    if (raw === undefined) continue;
    for (const entry of parseGitLog(raw)) {
      if (!bySha.has(entry.sha)) bySha.set(entry.sha, entry);
    }
  }
  return [...bySha.values()];
}

if (import.meta.main) {
  const pairs = parsePairArgs(process.argv.slice(2));
  const commits = collectCommitsForPairs(process.cwd(), pairs);
  const violations = findSkipCiDirectives(commits);
  if (violations.length > 0) {
    for (const violation of violations) {
      process.stderr.write(
        `commit-messages: ${violation.sha.slice(0, 8)} contains skip-CI directive ${JSON.stringify(violation.directive)}; remove it so squash-merge cannot skip main workflows\n`,
      );
    }
    process.exit(1);
  }
  process.stdout.write(
    `commit-messages: checked ${commits.length} commit(s), 0 skip-CI directives\n`,
  );
}
