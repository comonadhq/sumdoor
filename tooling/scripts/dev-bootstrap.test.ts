import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { type Run, type StackRepo, stackRepo } from "../stack/fixture";
import { appPorts, DEFAULT_APP_BASE, DEFAULT_PROJECT_ID } from "../stack/lanes";

const REPO = resolve(import.meta.dir, "../..");
const SCRIPT = "tooling/scripts/dev-bootstrap.sh";
const SIGN_IN_LINK = "tooling/auth/sign-in-link.ts";
const OWNER = "owner@sumdoor.localhost";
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
const PORTS = appPorts(DEFAULT_APP_BASE);

const status = (supabase: string) =>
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

const FAKES = {
  docker: '#!/bin/sh\n[ "$1" = info ] && [ -e "$FAKE_UP/dockerd" ]\n',
  dockerd: `#!/bin/sh\nprintf 'dockerd|%s\\n' "$*" >> "$FAKE_LOG"\n: > "$FAKE_UP/dockerd"\n`,
  id: `#!/bin/sh\n[ "$1" = -u ] && printf '%s\\n' "\${FAKE_UID:-1000}"\n`,
  curl: `#!/bin/sh\nfor url; do :; done\nport=$(printf '%s' "$url" | sed 's#^[a-z]*://[^:/]*:\\([0-9]*\\).*#\\1#')\n[ -e "$FAKE_UP/$port" ]\n`,
} as const;

const FAKE_APT_GET = `#!/bin/sh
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

interface Answer {
  readonly status: number;
  readonly body: Readonly<Record<string, unknown>>;
}

const MAGIC_LINK: Answer = {
  status: 200,
  body: { email: OWNER, verification_type: "magiclink", hashed_token: "hash{n}" },
};

const GENERATE_LINK = `gotrue|POST /auth/v1/admin/generate_link|sb_secret_fixture|no bearer|${JSON.stringify({ type: "magiclink", email: OWNER })}`;

const urlMap = (supabase: string, tokenHash: string) =>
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

const bootstrapEnv = (supabase: string) =>
  [
    "PORT=3502",
    "DATABASE_URL=postgresql://sumdoor_api:sumdoor_api@127.0.0.1:54822/postgres",
    "SUMDOOR_CORS_ORIGINS=",
    `SUPABASE_URL=${supabase}`,
    `NEXT_PUBLIC_SUPABASE_URL=${supabase}`,
    "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=sb_publishable_fixture",
    "SUPABASE_SECRET_KEY=sb_secret_fixture",
    "",
  ].join("\n");

const SCRIPT_LINE = "$ bash tooling/scripts/dev-bootstrap.sh\n";

function executable(path: string, text: string): void {
  writeFileSync(path, text);
  chmodSync(path, 0o755);
}

function devScript(app: string, port: number, seconds = 0): string {
  const dev = `printf 'dev|${app}\\n' >> "$FAKE_LOG" && sleep ${seconds} && : > "$FAKE_UP/${port}"`;
  return `${JSON.stringify({ scripts: { dev } })}\n`;
}

async function outputUntil(stream: ReadableStream<Uint8Array>, end: string): Promise<string> {
  const decoder = new TextDecoder();
  let text = "";
  for await (const chunk of stream) {
    text += decoder.decode(chunk, { stream: true });
    if (text.endsWith(end)) break;
  }
  return text;
}

interface Bootstrap {
  readonly repo: StackRepo;
  readonly bin: string;
  readonly up: string;
  readonly supabase: string;
  readonly gotrue: Bun.Subprocess<"ignore", "pipe", "inherit">;
  readonly answer: (answer: Answer) => void;
  readonly run: () => Run;
}

async function bootstrapRepo(): Promise<Bootstrap> {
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

function devCalls(repo: StackRepo): string[] {
  return repo
    .calls()
    .filter((line) => line.startsWith("dev|"))
    .sort();
}

describe("bun run dev-bootstrap", () => {
  let box: Bootstrap;
  beforeEach(async () => {
    box = await bootstrapRepo();
  });
  afterEach(async () => {
    box.gotrue.kill();
    await box.gotrue.exited;
    box.repo.cleanup();
  });

  test("run twice, starts the stack and each app once, writes .env and prints the URL map with a new sign-in link", () => {
    const { repo } = box;
    const pkg = `${repo.root}/packages/supabase`;
    const first = box.run();
    expect(first).toEqual({
      exitCode: 0,
      stdout: urlMap(box.supabase, "hash1"),
      stderr: SCRIPT_LINE,
    });
    expect(repo.calls().filter((line) => !line.startsWith("dev|"))).toEqual([
      `${pkg}|start`,
      `${pkg}|status -o env`,
      GENERATE_LINK,
    ]);
    expect(devCalls(repo)).toEqual(["dev|api", "dev|dashboard"]);
    expect(readFileSync(join(repo.root, ".env"), "utf8")).toBe(bootstrapEnv(box.supabase));
    expect(readlinkSync(join(repo.root, "apps/api/.env"))).toBe("../../.env");
    expect(readlinkSync(join(repo.root, "apps/dashboard/.env"))).toBe("../../.env");

    const second = box.run();
    expect(second).toEqual({ ...first, stdout: urlMap(box.supabase, "hash2") });
    expect(readdirSync(repo.root).filter((name) => name.startsWith(".env.bak-"))).toEqual([]);
    expect(devCalls(repo)).toEqual(["dev|api", "dev|dashboard"]);
    expect(readFileSync(join(repo.root, ".env"), "utf8")).toBe(bootstrapEnv(box.supabase));
  });

  for (const [app, other] of [
    ["api", "dashboard"],
    ["dashboard", "api"],
  ] as const) {
    test(`waits for the ${app} to answer before it prints the URL map`, async () => {
      const port = PORTS[app];
      writeFileSync(join(box.up, String(PORTS[other])), "");
      writeFileSync(join(box.repo.root, `apps/${app}/package.json`), devScript(app, port, 1));
      const run = box.repo.spawn(["run", "dev-bootstrap"], { PATH: box.bin, FAKE_UP: box.up });
      const map = urlMap(box.supabase, "hash1");
      const printed = await outputUntil(run.stdout, map);
      const answeredBeforeTheMap = existsSync(join(box.up, String(port)));
      expect({ printed, answeredBeforeTheMap, exitCode: await run.exited }).toEqual({
        printed: map,
        answeredBeforeTheMap: true,
        exitCode: 0,
      });
    });
  }

  test("moves an .env with other keys aside, keeps its other lines and rewrites the keys", () => {
    const env = join(box.repo.root, ".env");
    writeFileSync(env, "SUPABASE_SECRET_KEY=stale\nAI_GATEWAY_API_KEY=kept\n");
    expect(box.run().exitCode).toBe(0);
    const backups = readdirSync(box.repo.root).filter((name) => name.startsWith(".env.bak-"));
    expect(backups).toHaveLength(1);
    expect(readFileSync(join(box.repo.root, backups[0] ?? ""), "utf8")).toBe(
      "SUPABASE_SECRET_KEY=stale\nAI_GATEWAY_API_KEY=kept\n",
    );
    expect(readFileSync(env, "utf8")).toBe(
      [
        "SUPABASE_SECRET_KEY=sb_secret_fixture",
        "AI_GATEWAY_API_KEY=kept",
        `SUPABASE_URL=${box.supabase}`,
        `NEXT_PUBLIC_SUPABASE_URL=${box.supabase}`,
        "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=sb_publishable_fixture",
        "",
      ].join("\n"),
    );
  });

  test("starts the Docker daemon when Docker is installed and its daemon is not running", () => {
    rmSync(join(box.up, "dockerd"));
    expect(box.run()).toMatchObject({ exitCode: 0, stdout: urlMap(box.supabase, "hash1") });
    expect(box.repo.calls().filter((line) => line.startsWith("dockerd|"))).toEqual(["dockerd|"]);
  });

  test("installs Docker with apt-get as root when Docker is not installed, then starts it", () => {
    const { bin, up, repo } = box;
    mkdirSync(join(bin, "pkg"));
    for (const tool of ["docker", "dockerd"] as const) {
      executable(join(bin, "pkg", tool), FAKES[tool]);
      rmSync(join(bin, tool));
    }
    rmSync(join(up, "dockerd"));
    executable(join(bin, "apt-get"), FAKE_APT_GET);
    const run = repo.bun(["run", "dev-bootstrap"], { PATH: bin, FAKE_UP: up, FAKE_UID: "0" });
    expect(run).toEqual({
      exitCode: 0,
      stdout: urlMap(box.supabase, "hash1"),
      stderr: SCRIPT_LINE,
    });
    expect(repo.calls().filter((line) => /^(apt-get|dockerd)\|/.test(line))).toEqual([
      "apt-get|update",
      "apt-get|install -y docker.io",
      "dockerd|",
    ]);
  });

  test("stops at a failed supabase start and names it", () => {
    const run = box.repo.bun(["run", "dev-bootstrap"], {
      PATH: box.bin,
      FAKE_UP: box.up,
      FAKE_EXIT: "1",
    });
    expect(run).toEqual({
      exitCode: 1,
      stdout: "",
      stderr: `${SCRIPT_LINE}dev-bootstrap: supabase start exited 1\nerror: script "dev-bootstrap" exited with code 1\n`,
    });
    expect(box.repo.calls()).toEqual([`${box.repo.root}/packages/supabase|start`]);
  });

  const signedUp = "7f0b1a52-3c9e-4d41-9a57-2f6d0c8e1b33";
  const unsigned: [string, Answer, string, readonly string[]][] = [
    [
      "GoTrue refuses the secret key",
      {
        status: 401,
        body: {
          code: 401,
          error_code: "no_authorization",
          msg: "This endpoint requires a valid Bearer token",
        },
      },
      "GoTrue answered 401 no_authorization",
      [GENERATE_LINK],
    ],
    [
      "no User has the owner's email, so GoTrue signs one up and the helper deletes it",
      {
        status: 200,
        body: { id: signedUp, email: OWNER, verification_type: "signup", hashed_token: "hash{n}" },
      },
      `no User had ${OWNER}, so GoTrue created one, and sign-in-link deleted it`,
      [
        GENERATE_LINK,
        `gotrue|DELETE /auth/v1/admin/users/${signedUp}|sb_secret_fixture|no bearer|`,
      ],
    ],
  ];
  for (const [name, answer, problem, calls] of unsigned) {
    test(`prints no URL map and names the sign-in when ${name}`, () => {
      box.answer(answer);
      expect(box.run()).toEqual({
        exitCode: 1,
        stdout: "",
        stderr: `${SCRIPT_LINE}sign-in-link: ${problem}\ndev-bootstrap: sign-in-link for ${OWNER} exited 1\nerror: script "dev-bootstrap" exited with code 1\n`,
      });
      expect(box.repo.calls().filter((line) => line.startsWith("gotrue|"))).toEqual([...calls]);
    });
  }

  for (const [name, api] of [
    ["a localhost alias", (supabase: string) => supabase.replace("127.0.0.1", "localhost")],
    ["a hosted project", () => "https://abcdefghijklmnopqrst.supabase.co"],
  ] as const) {
    test(`asks GoTrue for no link when the stack's API is ${name}`, () => {
      const url = api(box.supabase);
      writeFileSync(join(box.repo.root, "status.env"), status(url));
      expect(box.run()).toEqual({
        exitCode: 1,
        stdout: "",
        stderr: `${SCRIPT_LINE}sign-in-link: SUPABASE_URL is ${url}, not a local stack's http://127.0.0.1:<port>\ndev-bootstrap: sign-in-link for ${OWNER} exited 2\nerror: script "dev-bootstrap" exited with code 1\n`,
      });
      expect(box.repo.calls().filter((line) => line.startsWith("gotrue|"))).toEqual([]);
    });
  }

  const refused: [string, (box: Bootstrap) => void, (box: Bootstrap) => void, string][] = [
    [
      "Docker that is not installed, with apt-get but not as root",
      ({ bin }) => {
        rmSync(join(bin, "docker"));
        executable(join(bin, "apt-get"), FAKE_APT_GET);
      },
      ({ bin }) => executable(join(bin, "docker"), FAKES.docker),
      "docker is not installed, and only root with apt-get can install it here; install Docker, then run this again",
    ],
    [
      "a Docker daemon that is not running when dockerd is not installed",
      ({ bin, up }) => {
        rmSync(join(up, "dockerd"));
        rmSync(join(bin, "dockerd"));
      },
      ({ bin }) => executable(join(bin, "dockerd"), FAKES.dockerd),
      "the Docker daemon is not running and dockerd is not installed; start Docker, then run this again",
    ],
    [
      "a .env that a lane stack rendered",
      ({ repo }) => writeFileSync(join(repo.root, ".env"), "SUMDOOR_STACK_LANE=a\nPORT=3512\n"),
      ({ repo }) => rmSync(join(repo.root, ".env")),
      ".env belongs to lane a (SUMDOOR_STACK_LANE=a), and dev-bootstrap runs only the shared default stack; move .env aside first",
    ],
    [
      "a linked git worktree",
      ({ repo }) => {
        const main = join(repo.root, "bin/main");
        const git = (args: string[], cwd: string) =>
          Bun.spawnSync(["git", "-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd });
        git(["init", "-q", main], repo.root);
        git(["commit", "-q", "--allow-empty", "-m", "x"], main);
        git(["worktree", "add", "-q", "--detach", join(main, "linked")], main);
        rmSync(join(repo.root, ".git"), { recursive: true });
        copyFileSync(join(main, "linked/.git"), join(repo.root, ".git"));
      },
      ({ repo }) => {
        rmSync(join(repo.root, ".git"));
        Bun.spawnSync(["git", "init", "-q"], { cwd: repo.root });
      },
      "this checkout is a linked git worktree, and the shared default stack runs only from the main checkout; run bun run stack:new <lane> here",
    ],
    [
      "a worktree with no node_modules",
      ({ repo }) => rmSync(join(repo.root, "node_modules"), { recursive: true }),
      ({ repo }) => mkdirSync(join(repo.root, "node_modules")),
      "node_modules is missing; run bun install first",
    ],
  ];
  for (const [name, plant, heal, problem] of refused) {
    test(`refuses ${name}, writes nothing and starts nothing; healed, it runs`, () => {
      plant(box);
      const before = box.repo.tree();
      expect(box.run()).toEqual({
        exitCode: 2,
        stdout: "",
        stderr: `${SCRIPT_LINE}dev-bootstrap refused, nothing started: ${problem}\n`,
      });
      expect(box.repo.tree()).toEqual(before);
      expect(box.repo.calls()).toEqual([]);
      expect(existsSync(join(box.repo.root, ".cache"))).toBe(false);

      heal(box);
      expect(box.run()).toMatchObject({ exitCode: 0, stdout: urlMap(box.supabase, "hash1") });
    });
  }
});
