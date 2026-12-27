import { chmodSync, copyFileSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

import { type Run, type StackRepo, stackRepo } from "../stack/fixture";
import { appPorts, DEFAULT_APP_BASE, DEFAULT_PROJECT_ID } from "../stack/lanes";

const REPO = resolve(import.meta.dir, "../..");
const SCRIPT = "tooling/scripts/dev-bootstrap.sh";
const SIGN_IN_LINK = "tooling/auth/sign-in-link.ts";
export const OWNER = "owner@sumdoor.localhost";
const SYSTEM_TOOLS = [
  "bash",
  "sh",
  "env",
  "sed",
  "mkdir",
  "sleep",
  "cat",
  "dirname",
  "nohup",
  "ln",
  "git",
  "cp",
];
export const PORTS = appPorts(DEFAULT_APP_BASE);

export const status = (supabase: string) =>
  [
    "Stopped services: [supabase_imgproxy_sumdoor supabase_pooler_sumdoor]",
    `API_URL="${supabase}"`,
    'DB_URL="postgresql://postgres:postgres@127.0.0.1:59922/postgres"',
    'STUDIO_URL="http://127.0.0.1:59923"',
    'MAILPIT_URL="http://127.0.0.1:59924"',
    'PUBLISHABLE_KEY="sb_publishable_fixture"',
    'SECRET_KEY="sb_secret_fixture"',
    "",
  ].join("\n");

export const FAKES = {
  docker: '#!/bin/sh\n[ "$1" = info ] && [ -e "$FAKE_UP/dockerd" ]\n',
  dockerd: `#!/bin/sh\nprintf 'dockerd|%s\\n' "$*" >> "$FAKE_LOG"\n: > "$FAKE_UP/dockerd"\n`,
  id: `#!/bin/sh\n[ "$1" = -u ] && printf '%s\\n' "\${FAKE_UID:-1000}"\n`,
  curl: `#!/bin/sh\nfor url; do :; done\nport=$(printf '%s' "$url" | sed 's#^[a-z]*://[^:/]*:\\([0-9]*\\).*#\\1#')\n[ -e "$FAKE_UP/$port" ]\n`,
} as const;

export const FAKE_APT_GET = `#!/bin/sh
printf 'apt-get|%s\\n' "$*" >> "$FAKE_LOG"
[ "$1" = install ] || exit 0
cp "$(dirname "$0")/pkg/docker" "$(dirname "$0")/pkg/dockerd" "$(dirname "$0")/"
`;

const FAKE_GOTRUE = `import { appendFileSync, readFileSync } from "node:fs";
let calls = 0;
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request) {
    calls += 1;
    const line = [request.method + " " + new URL(request.url).pathname, request.headers.get("apikey"), request.headers.get("authorization") ?? "no bearer", await request.text()];
    appendFileSync(process.env.FAKE_LOG, "gotrue|" + line.join("|") + "\\n");
    const answer = JSON.parse(readFileSync(process.env.FAKE_GOTRUE_ANSWER, "utf8").replaceAll("{n}", String(calls)));
    return Response.json(answer.body, { status: answer.status });
  },
});
console.log(server.port);
`;

export interface Answer {
  readonly status: number;
  readonly body: Readonly<Record<string, unknown>>;
}

export const MAGIC_LINK: Answer = {
  status: 200,
  body: { email: OWNER, verification_type: "magiclink", hashed_token: "hash{n}" },
};

export const GENERATE_LINK = `gotrue|POST /auth/v1/admin/generate_link|sb_secret_fixture|no bearer|${JSON.stringify({ type: "magiclink", email: OWNER })}`;

export const urlMap = (supabase: string, tokenHash: string) =>
  [
    `default stack · project ${DEFAULT_PROJECT_ID}`,
    `  dashboard  http://localhost:${PORTS.dashboard}`,
    `  sign-in    http://localhost:${PORTS.dashboard}/verify?token_hash=${tokenHash}`,
    `  api        http://localhost:${PORTS.api}`,
    `  supabase   ${supabase}`,
    "  db         127.0.0.1:59922",
    "  studio     http://127.0.0.1:59923",
    "  mailpit    http://127.0.0.1:59924",
    "  logs       .cache/dev-bootstrap/",
    "",
  ].join("\n");

export const bootstrapEnv = (supabase: string) =>
  [
    "PORT=3502",
    "DATABASE_URL=postgresql://sumdoor_api:sumdoor_api@127.0.0.1:54822/postgres",
    "SUMDOOR_CORS_ORIGINS=",
    "SUMDOOR_TODAY=2026-10-31",
    `SUPABASE_URL=${supabase}`,
    `NEXT_PUBLIC_SUPABASE_URL=${supabase}`,
    "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=sb_publishable_fixture",
    "SUPABASE_SECRET_KEY=sb_secret_fixture",
    "SUMDOOR_ENCRYPTION_KEY=<64 hex>",
    "",
  ].join("\n");

export const SCRIPT_LINE = "$ bash tooling/scripts/dev-bootstrap.sh\n";

export function executable(path: string, text: string): void {
  writeFileSync(path, text);
  chmodSync(path, 0o755);
}

export function devScript(app: string, port: number, seconds = 0): string {
  const dev = `printf 'dev|${app}\\n' >> "$FAKE_LOG" && sleep ${seconds} && : > "$FAKE_UP/${port}"`;
  return `${JSON.stringify({ scripts: { dev } })}\n`;
}

export async function outputUntil(
  stream: ReadableStream<Uint8Array>,
  end: string,
): Promise<string> {
  const decoder = new TextDecoder();
  let text = "";
  for await (const chunk of stream) {
    text += decoder.decode(chunk, { stream: true });
    if (text.endsWith(end)) break;
  }
  return text;
}

export interface Bootstrap {
  readonly repo: StackRepo;
  readonly bin: string;
  readonly up: string;
  readonly supabase: string;
  readonly gotrue: Bun.Subprocess<"ignore", "pipe", "inherit">;
  readonly answer: (answer: Answer) => void;
  readonly run: () => Run;
}

export async function bootstrapRepo(): Promise<Bootstrap> {
  const repo = stackRepo();
  try {
    return await fill(repo);
  } catch (error) {
    repo.cleanup();
    throw error;
  }
}

async function fill(repo: StackRepo): Promise<Bootstrap> {
  const bin = join(repo.root, "bin");
  const up = join(bin, "up");
  mkdirSync(up);
  for (const [name, text] of Object.entries(FAKES)) executable(join(bin, name), text);
  symlinkSync(process.execPath, join(bin, "bun"));
  for (const tool of SYSTEM_TOOLS) {
    const path = Bun.which(tool, { PATH: "/usr/bin:/bin" });
    if (path === null) throw new Error(`${tool} is not in /usr/bin or /bin`);
    symlinkSync(path, join(bin, tool));
  }
  for (const file of [SCRIPT, SIGN_IN_LINK]) {
    mkdirSync(dirname(join(repo.root, file)), { recursive: true });
    copyFileSync(join(REPO, file), join(repo.root, file));
  }
  mkdirSync(join(repo.root, "node_modules"));
  writeFileSync(join(repo.root, "apps/api/package.json"), devScript("api", PORTS.api));
  writeFileSync(
    join(repo.root, "apps/dashboard/package.json"),
    devScript("dashboard", PORTS.dashboard),
  );
  writeFileSync(join(up, "dockerd"), "");
  const answerFile = join(bin, "gotrue.json");
  const answer = (value: Answer) => writeFileSync(answerFile, JSON.stringify(value));
  answer(MAGIC_LINK);
  writeFileSync(join(bin, "gotrue.ts"), FAKE_GOTRUE);
  const gotrue = Bun.spawn({
    cmd: [process.execPath, join(bin, "gotrue.ts")],
    env: { FAKE_LOG: repo.log, FAKE_GOTRUE_ANSWER: answerFile },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "inherit",
  });
  const supabase = `http://127.0.0.1:${(await outputUntil(gotrue.stdout, "\n")).trim()}`;
  writeFileSync(join(repo.root, "status.env"), status(supabase));
  return {
    repo,
    bin,
    up,
    supabase,
    gotrue,
    answer,
    run: () => repo.bun(["run", "dev-bootstrap"], { PATH: bin, FAKE_UP: up }),
  };
}

export function devCalls(repo: StackRepo): string[] {
  return repo
    .calls()
    .filter((line) => line.startsWith("dev|"))
    .sort();
}
