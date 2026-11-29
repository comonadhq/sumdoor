import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Run, type StackRepo, stackRepo } from "../stack/fixture";
import { hostedTarget, parseCapabilities, parseMintArgs, USAGE } from "./mint-user";

const MINT_USER = join(import.meta.dir, "mint-user.ts");
const EMAIL = "minted@nech.localhost";
const SECRET = "sb_secret_fixture";
const USER_ID = "91d7e119-7065-449b-a94c-585fa7bb1c0f";
const NO_LANE =
  "mint-user: .env names no lane stack this worktree rendered; run bun run stack:new <lane>\n";

interface Answer {
  readonly status: number;
  readonly body: Readonly<Record<string, unknown>>;
}

interface Received {
  readonly method: string;
  readonly path: string;
  readonly apikey: string | null;
  readonly body: unknown;
}

const CREATED: Answer = {
  status: 200,
  body: {
    id: USER_ID,
    aud: "authenticated",
    email: EMAIL,
    email_confirmed_at: "2026-10-25T01:05:35.364966351Z",
  },
};

interface Worktree {
  readonly projectId?: string;
  readonly dbPort?: number;
  readonly env: Readonly<Record<string, string>>;
}

describe("bun tooling/auth/mint-user.ts", () => {
  let repo: StackRepo;
  let received: Received[];
  let answer: Answer;
  let gotrue: ReturnType<typeof Bun.serve>;
  let laneUrl: string;
  let lanePort: number;

  beforeEach(() => {
    repo = stackRepo();
    received = [];
    answer = CREATED;
    gotrue = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        received.push({
          method: request.method,
          path: new URL(request.url).pathname,
          apikey: request.headers.get("apikey"),
          body: await request.json(),
        });
        return Response.json(answer.body, { status: answer.status });
      },
    });
    if (gotrue.port === undefined) throw new Error("the fake GoTrue listens on no port");
    lanePort = gotrue.port;
    laneUrl = `http://127.0.0.1:${lanePort}`;
  });
  afterEach(async () => {
    await gotrue.stop(true);
    repo.cleanup();
  });

  const arrange = ({ projectId, dbPort, env }: Worktree) => {
    const lane = env.NECH_STACK_LANE ?? "ops";
    if (projectId !== undefined) {
      const dir = join(repo.root, "packages/supabase/.stack", lane, "supabase");
      mkdirSync(dir, { recursive: true });
      const dbBlock = dbPort !== undefined ? `\n[db]\nport = ${dbPort}\n` : "";
      writeFileSync(
        join(dir, "config.toml"),
        `project_id = "${projectId}"\n\n[api]\nenabled = true\nport = ${lanePort}\n${dbBlock}`,
      );
    }
    const lines = Object.entries(env).map(([key, value]) => `${key}=${value}`);
    writeFileSync(join(repo.root, ".env"), `${lines.join("\n")}\n`);
  };

  const opsEnv = () => ({
    NECH_STACK_LANE: "ops",
    SUPABASE_URL: laneUrl,
    SUPABASE_SECRET_KEY: SECRET,
  });

  const mint = async (args: readonly string[]): Promise<Run> => {
    const child = repo.spawn(["--no-env-file", MINT_USER, ...args]);
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    return { exitCode, stdout, stderr };
  };

  test("[control:V-mint-user] creates a confirmed User on the worktree's lane stack and prints its id and email", async () => {
    arrange({ projectId: "nech-ops", env: opsEnv() });
    expect(await mint(["--email", EMAIL])).toEqual({
      exitCode: 0,
      stdout: `${JSON.stringify({ id: USER_ID, email: EMAIL })}\n`,
      stderr: "",
    });
    expect(received).toEqual([
      {
        method: "POST",
        path: "/auth/v1/admin/users",
        apikey: SECRET,
        body: { email: EMAIL, email_confirm: true },
      },
    ]);
  });

  test("names GoTrue's error code and exits 1 when the email already has a User", async () => {
    arrange({ projectId: "nech-ops", env: opsEnv() });
    answer = {
      status: 422,
      body: {
        code: 422,
        error_code: "email_exists",
        msg: "A user with this email address has already been registered",
      },
    };
    expect(await mint(["--email", EMAIL])).toEqual({
      exitCode: 1,
      stdout: "",
      stderr: "mint-user: GoTrue answered 422 email_exists\n",
    });
    expect(received).toHaveLength(1);
  });

  const refused: [string, () => Worktree, readonly string[], () => string][] = [
    ["no --email", () => ({ projectId: "nech-ops", env: opsEnv() }), [], () => USAGE],
    [
      "an unknown flag",
      () => ({ projectId: "nech-ops", env: opsEnv() }),
      ["--email", EMAIL, "--unknown-flag"],
      () => USAGE,
    ],
    [
      "an invalid platform capability",
      () => ({ projectId: "nech-ops", dbPort: 57022, env: opsEnv() }),
      ["--email", EMAIL, "--platform-admin", "superadmin"],
      () => 'mint-user: unknown platform capability "superadmin" (expected governance, support)\n',
    ],
    [
      "a duplicate platform capability",
      () => ({ projectId: "nech-ops", dbPort: 57022, env: opsEnv() }),
      ["--email", EMAIL, "--platform-admin", "governance,governance"],
      () => 'mint-user: duplicate platform capability "governance"\n',
    ],
    [
      "--platform-admin when rendered config.toml has no [db] port",
      () => ({ projectId: "nech-ops", env: opsEnv() }),
      ["--email", EMAIL, "--platform-admin", "governance"],
      () => "mint-user: lane ops's rendered config.toml has no [db] port for --platform-admin\n",
    ],
    [
      "the main checkout's .env, which names no lane",
      () => {
        const { NECH_STACK_LANE: _, ...env } = opsEnv();
        return { projectId: "nech-ops", env };
      },
      ["--email", EMAIL],
      () => NO_LANE,
    ],
    [
      "a lane this worktree never rendered",
      () => ({ env: opsEnv() }),
      ["--email", EMAIL],
      () => NO_LANE,
    ],
    [
      "a lane config that holds the shared project",
      () => ({ projectId: "nech", env: opsEnv() }),
      ["--email", EMAIL],
      () => NO_LANE,
    ],
    [
      "the shared default stack's API",
      () => ({
        projectId: "nech-ops",
        env: { ...opsEnv(), SUPABASE_URL: "http://127.0.0.1:54821" },
      }),
      ["--email", EMAIL],
      () =>
        `mint-user: SUPABASE_URL in .env is http://127.0.0.1:54821, not lane ops's ${laneUrl}\n`,
    ],
    [
      "the lane's port under another host name",
      () => ({
        projectId: "nech-ops",
        env: { ...opsEnv(), SUPABASE_URL: `http://localhost:${lanePort}` },
      }),
      ["--email", EMAIL],
      () =>
        `mint-user: SUPABASE_URL in .env is http://localhost:${lanePort}, not lane ops's ${laneUrl}\n`,
    ],
    [
      "no secret key",
      () => {
        const { SUPABASE_SECRET_KEY: _, ...env } = opsEnv();
        return { projectId: "nech-ops", env };
      },
      ["--email", EMAIL],
      () => "mint-user: .env has no SUPABASE_SECRET_KEY for lane ops\n",
    ],
  ];
  for (const [name, worktree, args, stderr] of refused) {
    test(`exits 2 and sends nothing for ${name}`, async () => {
      arrange(worktree());
      expect(await mint(args)).toEqual({ exitCode: 2, stdout: "", stderr: stderr() });
      expect(received).toEqual([]);
    });
  }

  test("parseCapabilities and parseMintArgs validate --platform-admin and --hosted", () => {
    expect(parseCapabilities("governance,support")).toEqual({
      ok: true,
      capabilities: ["governance", "support"],
    });
    expect(parseCapabilities("")).toEqual({
      ok: false,
      problem: "mint-user: --platform-admin requires governance and/or support\n",
    });
    expect(parseMintArgs(["--email", EMAIL, "--platform-admin", "governance", "--hosted"])).toEqual(
      {
        ok: true,
        email: EMAIL,
        capabilities: ["governance"],
        hosted: true,
      },
    );
  });

  test("hostedTarget refuses local URLs, non-https URLs, and missing DB URL for --platform-admin", () => {
    expect(
      hostedTarget(
        { HOSTED_SUPABASE_URL: "http://auth.nech.ai", HOSTED_SUPABASE_SECRET_KEY: "sb_secret_x" },
        false,
      ).ok,
    ).toBe(false);
    expect(
      hostedTarget(
        {
          HOSTED_SUPABASE_URL: "https://localhost:54821",
          HOSTED_SUPABASE_SECRET_KEY: "sb_secret_x",
        },
        false,
      ).ok,
    ).toBe(false);
    expect(
      hostedTarget(
        { HOSTED_SUPABASE_URL: "https://auth.nech.ai", HOSTED_SUPABASE_SECRET_KEY: "sb_secret_x" },
        true,
      ).ok,
    ).toBe(false);
    expect(
      hostedTarget(
        {
          HOSTED_SUPABASE_URL: "https://auth.nech.ai",
          HOSTED_SUPABASE_SECRET_KEY: "sb_secret_x",
          HOSTED_SUPABASE_DB_URL: "postgresql://postgres:pw@127.0.0.1:54822/postgres",
        },
        true,
      ).ok,
    ).toBe(false);
    const valid = hostedTarget(
      {
        HOSTED_SUPABASE_URL: "https://auth.nech.ai",
        HOSTED_SUPABASE_SECRET_KEY: "sb_secret_x",
        HOSTED_SUPABASE_DB_URL:
          "postgresql://postgres:pw@aws-0-eu-west-2.pooler.supabase.com:5432/postgres",
      },
      true,
    );
    expect(valid.ok).toBe(true);
    if (valid.ok) {
      expect(valid.api.origin).toBe("https://auth.nech.ai");
      expect(valid.dbSsl).toBe("require");
    }
  });
});
