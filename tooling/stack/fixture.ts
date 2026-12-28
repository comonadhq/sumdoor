import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";

const REPO = resolve(import.meta.dir, "../..");

export const TEST_BASES = { supabase: 29920, app: 3590 };
export const STACK_ARGS = [
  "c",
  "--base",
  String(TEST_BASES.supabase),
  "--app-base",
  String(TEST_BASES.app),
];

const PORT_MAP = [
  "lane c · project sumdoor-c",
  "  website    http://localhost:3590",
  "  dashboard  http://localhost:3591",
  "  api        http://localhost:3592",
  "  docs       http://localhost:3593",
  "  supabase   http://127.0.0.1:29921",
  "  db         127.0.0.1:29922",
  "  studio     http://127.0.0.1:29923",
  "  mailpit    http://127.0.0.1:29924",
  "",
].join("\n");

export const RENDERED = { exitCode: 0, stdout: PORT_MAP, stderr: "" };

export const STATUS_ENV = [
  'API_URL="http://127.0.0.1:29921"',
  'DB_URL="postgresql://postgres:postgres@127.0.0.1:29922/postgres"',
  'PUBLISHABLE_KEY="sb_publishable_fixture"',
  'SECRET_KEY="sb_secret_fixture"',
  'STUDIO_URL="http://127.0.0.1:29923"',
  "",
].join("\n");

const FAKE_SUPABASE = `#!/bin/sh
printf '%s|%s\\n' "$(pwd -P)" "$*" >> "$FAKE_LOG"
if [ "$1" = status ]; then cat "$FAKE_STATUS"; fi
exit "\${FAKE_EXIT:-0}"
`;

const FAKE_DOCKER = `#!/bin/sh
[ "$1 $2" = "volume ls" ] || exit 64
if [ -n "$FAKE_VOLUMES" ]; then printf '%s\\n' "$FAKE_VOLUMES"; fi
exit "\${FAKE_DOCKER_EXIT:-0}"
`;

const FAKE_PSQL = `#!/bin/sh
printf 'psql|%s\\n' "$*" >> "$FAKE_LOG"
`;

export interface StackRepo {
  readonly root: string;
  readonly log: string;
  readonly bun: (args: readonly string[], env?: Record<string, string>) => Run;
  readonly spawn: (
    args: readonly string[],
    env?: Record<string, string>,
  ) => Bun.Subprocess<"ignore", "pipe", "pipe">;
  readonly calls: () => string[];
  readonly tree: () => Record<string, string>;
  readonly cleanup: () => void;
}

export interface Run {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

const ENCRYPTION_KEY = /^SUMDOOR_ENCRYPTION_KEY=([0-9a-f]{64})$/gm;
const EMAIL_LINK_SECRET = /^SUMDOOR_EMAIL_LINK_SECRET=([0-9a-f]{64})$/gm;

export function encryptionKeys(envFile: string): string[] {
  return [...readFileSync(envFile, "utf8").matchAll(ENCRYPTION_KEY)].map(([, key = ""]) => key);
}

export function emailLinkSecrets(envFile: string): string[] {
  return [...readFileSync(envFile, "utf8").matchAll(EMAIL_LINK_SECRET)].map(([, key = ""]) => key);
}

export function maskedEnv(envFile: string): string {
  return readFileSync(envFile, "utf8")
    .replace(ENCRYPTION_KEY, "SUMDOOR_ENCRYPTION_KEY=<64 hex>")
    .replace(EMAIL_LINK_SECRET, "SUMDOOR_EMAIL_LINK_SECRET=<64 hex>");
}

function write(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

function snapshot(root: string, dir: string, into: Record<string, string>): void {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    const key = relative(root, path);
    if (key === ".git" || key === "bin" || key === "fake.log") continue;
    if (statSync(path, { throwIfNoEntry: false })?.isDirectory()) snapshot(root, path, into);
    else into[key] = existsSync(path) ? readFileSync(path, "utf8") : "<dangling>";
  }
}

export function stackRepo(): StackRepo {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sumdoor-stack-")));
  copyFileSync(join(REPO, "package.json"), join(root, "package.json"));
  copyFileSync(join(REPO, ".env.example"), join(root, ".env.example"));
  for (const file of ["tooling/stack/render.ts", "tooling/stack/lanes.ts"]) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    copyFileSync(join(REPO, file), join(root, file));
  }
  const supabase = join(root, "packages/supabase/supabase");
  mkdirSync(supabase, { recursive: true });
  copyFileSync(
    join(REPO, "packages/supabase/supabase/config.toml.template"),
    join(supabase, "config.toml.template"),
  );
  for (const dir of ["migrations", "schemas", "seed", "templates", "tests"]) {
    write(join(supabase, dir, "x.sql"), "");
  }
  write(join(supabase, "seed.sql"), "select 1;\n");
  for (const dir of ["apps/api", "apps/dashboard", "packages/db"]) {
    write(join(root, dir, "package.json"), "{}\n");
  }
  write(join(root, "bin/supabase"), FAKE_SUPABASE);
  write(join(root, "bin/psql"), FAKE_PSQL);
  write(join(root, "bin/docker"), FAKE_DOCKER);
  for (const tool of ["supabase", "psql", "docker"]) chmodSync(join(root, "bin", tool), 0o755);
  write(join(root, "status.env"), STATUS_ENV);
  Bun.spawnSync(["git", "init", "-q"], { cwd: root });
  const log = join(root, "fake.log");
  const environment = (env: Record<string, string>) => ({
    PATH: `${join(root, "bin")}:${process.env.PATH ?? ""}`,
    HOME: process.env.HOME ?? root,
    FAKE_LOG: log,
    FAKE_STATUS: join(root, "status.env"),
    ...env,
  });
  return {
    root,
    log,
    bun: (args, env = {}) => {
      const run = Bun.spawnSync({
        cmd: [process.execPath, ...args],
        cwd: root,
        env: environment(env),
      });
      return {
        exitCode: run.exitCode,
        stdout: run.stdout.toString(),
        stderr: run.stderr.toString(),
      };
    },
    spawn: (args, env = {}) =>
      Bun.spawn({
        cmd: [process.execPath, ...args],
        cwd: root,
        env: environment(env),
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
      }),
    calls: () =>
      existsSync(log)
        ? readFileSync(log, "utf8")
            .split("\n")
            .filter((line) => line !== "")
        : [],
    tree: () => {
      const into: Record<string, string> = {};
      snapshot(root, root, into);
      return into;
    },
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}
