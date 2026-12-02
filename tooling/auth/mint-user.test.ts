import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import postgres from "postgres";

import { type Run, type StackRepo, stackRepo } from "../stack/fixture";
import { parseEnv } from "../stack/render";
import {
  grantPlatformAdmin,
  hostedTarget,
  isLocalOrPrivateHost,
  mintUser,
  parseCapabilities,
  parseMintArgs,
  redactSecrets,
  USAGE,
} from "./mint-user";

const MINT_USER = join(import.meta.dir, "mint-user.ts");
const REPO_ROOT = resolve(import.meta.dir, "../..");
const EMAIL = "minted@sumdoor.localhost";
const SECRET = "sb_secret_fixture";
const USER_ID = "91d7e119-7065-449b-a94c-585fa7bb1c0f";
const NO_LANE =
  "mint-user: .env names no lane stack this worktree rendered; run bun run stack:new <lane>\n";

interface Answer {
  readonly status: number;
  readonly body: Readonly<Record<string, unknown>> | string;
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

function localOwnerDbUrl(): string {
  const raw =
    process.env.DATABASE_URL ??
    (() => {
      const envPath = join(REPO_ROOT, ".env");
      if (!existsSync(envPath)) return undefined;
      return parseEnv(readFileSync(envPath, "utf8")).get("DATABASE_URL");
    })();
  const parsed = raw === undefined ? null : URL.parse(raw);
  const port = parsed?.port && /^\d+$/.test(parsed.port) ? parsed.port : "54822";
  return `postgresql://postgres:postgres@127.0.0.1:${port}/postgres`;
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
        const body: unknown = request.method === "POST" ? await request.json() : null;
        received.push({
          method: request.method,
          path: new URL(request.url).pathname,
          apikey: request.headers.get("apikey"),
          body,
        });
        if (request.method === "DELETE") {
          return Response.json({ deleted: true }, { status: 200 });
        }
        if (typeof answer.body === "string") {
          return new Response(answer.body, {
            status: answer.status,
            headers: { "content-type": "text/plain" },
          });
        }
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
    const lane = env.SUMDOOR_STACK_LANE ?? "ops";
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
    SUMDOOR_STACK_LANE: "ops",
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
    arrange({ projectId: "sumdoor-ops", env: opsEnv() });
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
    arrange({ projectId: "sumdoor-ops", env: opsEnv() });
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

  test("exits 1 cleanly on non-JSON GoTrue proxy error without crashing", async () => {
    arrange({ projectId: "sumdoor-ops", env: opsEnv() });
    answer = { status: 502, body: "<html>Bad Gateway</html>" };
    expect(await mint(["--email", EMAIL])).toEqual({
      exitCode: 1,
      stdout: "",
      stderr: "mint-user: GoTrue answered 502 with non-JSON body\n",
    });
  });

  test("mintUser returns redacted problem on unreachable host", async () => {
    const result = await mintUser(new URL("http://127.0.0.1:1"), SECRET, EMAIL);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.problem).toContain("GoTrue request failed");
      expect(result.problem).not.toContain(SECRET);
    }
  });

  test("rolls back minted Auth user when --platform-admin DB grant fails", async () => {
    arrange({ projectId: "sumdoor-ops", dbPort: 1, env: opsEnv() });
    const run = await mint(["--email", EMAIL, "--platform-admin", "governance"]);
    expect(run.exitCode).toBe(1);
    expect(run.stderr).toContain("rolled back minted Auth user");
    expect(received.map((r) => `${r.method} ${r.path}`)).toEqual([
      "POST /auth/v1/admin/users",
      `DELETE /auth/v1/admin/users/${USER_ID}`,
    ]);
  });

  const refused: [string, () => Worktree, readonly string[], () => string][] = [
    ["no --email", () => ({ projectId: "sumdoor-ops", env: opsEnv() }), [], () => USAGE],
    [
      "an unknown flag",
      () => ({ projectId: "sumdoor-ops", env: opsEnv() }),
      ["--email", EMAIL, "--unknown-flag"],
      () => USAGE,
    ],
    [
      "an invalid platform capability",
      () => ({ projectId: "sumdoor-ops", dbPort: 57022, env: opsEnv() }),
      ["--email", EMAIL, "--platform-admin", "superadmin"],
      () => 'mint-user: unknown platform capability "superadmin" (expected governance, support)\n',
    ],
    [
      "a duplicate platform capability",
      () => ({ projectId: "sumdoor-ops", dbPort: 57022, env: opsEnv() }),
      ["--email", EMAIL, "--platform-admin", "governance,governance"],
      () => 'mint-user: duplicate platform capability "governance"\n',
    ],
    [
      "--platform-admin when rendered config.toml has no [db] port",
      () => ({ projectId: "sumdoor-ops", env: opsEnv() }),
      ["--email", EMAIL, "--platform-admin", "governance"],
      () => "mint-user: lane ops's rendered config.toml has no [db] port for --platform-admin\n",
    ],
    [
      "the main checkout's .env, which names no lane",
      () => {
        const { SUMDOOR_STACK_LANE: _, ...env } = opsEnv();
        return { projectId: "sumdoor-ops", env };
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
      () => ({ projectId: "sumdoor", env: opsEnv() }),
      ["--email", EMAIL],
      () => NO_LANE,
    ],
    [
      "the shared default stack's API",
      () => ({
        projectId: "sumdoor-ops",
        env: { ...opsEnv(), SUPABASE_URL: "http://127.0.0.1:54821" },
      }),
      ["--email", EMAIL],
      () =>
        `mint-user: SUPABASE_URL in .env is http://127.0.0.1:54821, not lane ops's ${laneUrl}\n`,
    ],
    [
      "the lane's port under another host name",
      () => ({
        projectId: "sumdoor-ops",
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
        return { projectId: "sumdoor-ops", env };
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

  test("isLocalOrPrivateHost rejects loopback, empty, IPv4-mapped IPv6, octal/int IPv4, trailing-dot localhost, and private ranges", () => {
    const blocked = [
      "",
      "localhost",
      "localhost.",
      "app.localhost",
      "app.localhost.",
      "127.0.0.1",
      "127.0.0.2",
      "127.1",
      "0177.0.0.1",
      "2130706433",
      "0.0.0.0",
      "10.0.0.1",
      "172.16.0.1",
      "192.168.1.1",
      "169.254.169.254",
      "::1",
      "[::1]",
      "::",
      "[0:0:0:0:0:0:0:1]",
      "[::ffff:127.0.0.1]",
      "[::ffff:7f00:1]",
      "[::ffff:0.0.0.0]",
      "[::127.0.0.1]",
      "[::ffff:0:127.0.0.1]",
      "[ff02::1]",
      "224.0.0.1",
      "255.255.255.255",
      "[fe80::1]",
      "[fc00::1]",
    ];
    for (const host of blocked) {
      expect(isLocalOrPrivateHost(host)).toBe(true);
    }
    expect(isLocalOrPrivateHost("auth.sumdoor.com")).toBe(false);
    expect(isLocalOrPrivateHost("aws-0-eu-west-2.pooler.supabase.com")).toBe(false);
  });

  test("hostedTarget refuses embedded credentials, local/SSRF URLs, directory CA files, and never echoes secrets", () => {
    const withCreds = hostedTarget(
      {
        HOSTED_SUPABASE_URL: "http://user:SUPER_SECRET_PW@auth.sumdoor.com",
        HOSTED_SUPABASE_SECRET_KEY: "sb_secret_x",
      },
      false,
    );
    expect(withCreds.ok).toBe(false);
    if (!withCreds.ok) {
      expect(withCreds.problem).not.toContain("SUPER_SECRET_PW");
    }
    expect(
      hostedTarget(
        {
          HOSTED_SUPABASE_URL: "https://user:SUPER_SECRET_PW@auth.sumdoor.com",
          HOSTED_SUPABASE_SECRET_KEY: "sb_secret_x",
        },
        false,
      ).ok,
    ).toBe(false);
    expect(
      hostedTarget(
        {
          HOSTED_SUPABASE_URL: "https://[::ffff:127.0.0.1]:54821",
          HOSTED_SUPABASE_SECRET_KEY: "sb_secret_x",
        },
        false,
      ).ok,
    ).toBe(false);
    expect(
      hostedTarget(
        {
          HOSTED_SUPABASE_URL: "https://auth.sumdoor.com",
          HOSTED_SUPABASE_SECRET_KEY: "sb_secret_x",
          HOSTED_SUPABASE_DB_URL: "postgresql:///postgres",
        },
        true,
      ).ok,
    ).toBe(false);
    expect(
      hostedTarget(
        {
          HOSTED_SUPABASE_URL: "https://auth.sumdoor.com",
          HOSTED_SUPABASE_SECRET_KEY: "sb_secret_x",
          HOSTED_SUPABASE_DB_URL:
            "postgresql://postgres:pw@aws-0-eu-west-2.pooler.supabase.com:5432/postgres",
          HOSTED_SUPABASE_CA_FILE: repo.root,
        },
        true,
      ).ok,
    ).toBe(false);
    const valid = hostedTarget(
      {
        HOSTED_SUPABASE_URL: "https://auth.sumdoor.com",
        HOSTED_SUPABASE_SECRET_KEY: "sb_secret_x",
        HOSTED_SUPABASE_DB_URL:
          "postgresql://postgres:pw@aws-0-eu-west-2.pooler.supabase.com:5432/postgres",
      },
      true,
    );
    expect(valid.ok).toBe(true);
    if (valid.ok) {
      expect(valid.api.origin).toBe("https://auth.sumdoor.com");
      expect(valid.dbSsl).toBe("require");
    }
  });

  test("redactSecrets strips URL userinfo including passwords containing @ and malformed percent escapes", async () => {
    const out = redactSecrets(
      "connect postgresql://postgres:p@ss@db.example.com:5432/postgres failed for TOP_SECRET_123",
      ["TOP_SECRET_123", "p@ss"],
    );
    expect(out).not.toContain("TOP_SECRET_123");
    expect(out).not.toContain("p@ss");
    expect(out).not.toContain("ss@");
    expect(out).toContain("postgresql://[REDACTED]@db.example.com:5432/postgres");

    const malformed = await grantPlatformAdmin({
      dbUrl: "postgresql://postgres:100%ZZpass@127.0.0.1:1/postgres",
      ssl: false,
      userId: USER_ID,
      capabilities: ["governance"],
    });
    expect(malformed.ok).toBe(false);
    if (!malformed.ok) {
      expect(malformed.problem).not.toContain("100%ZZpass");
    }
  });

  test("grantPlatformAdmin writes private.platform_admin and JSONB private.platform_audit on local Postgres and rolls back missing users", async () => {
    const dbUrl = localOwnerDbUrl();
    const sql = postgres(dbUrl, { max: 1, connect_timeout: 5, onnotice: () => {} });
    const missingId = randomUUID();
    const testUserId = randomUUID();
    const testEmail = `mint-admin-test-${Date.now()}-${testUserId.slice(0, 8)}@sumdoor.localhost`;
    try {
      const missingRes = await grantPlatformAdmin({
        dbUrl,
        ssl: false,
        userId: missingId,
        capabilities: ["governance"],
      });
      expect(missingRes.ok).toBe(false);
      if (!missingRes.ok) {
        expect(missingRes.problem).toContain("public.users row missing");
      }
      const noAdmin = await sql`
        select user_id from private.platform_admin where user_id = ${missingId}::uuid
      `;
      expect(noAdmin).toHaveLength(0);

      await sql`
        insert into auth.users (
          id, instance_id, aud, role, email, encrypted_password,
          email_confirmed_at, raw_app_meta_data, raw_user_meta_data,
          created_at, updated_at, is_sso_user, is_anonymous
        ) values (
          ${testUserId}::uuid,
          '00000000-0000-0000-0000-000000000000'::uuid,
          'authenticated',
          'authenticated',
          ${testEmail},
          '',
          now(),
          '{"provider":"email","providers":["email"]}'::jsonb,
          '{}'::jsonb,
          now(),
          now(),
          false,
          false
        )
      `;
      const granted = await grantPlatformAdmin({
        dbUrl,
        ssl: false,
        userId: testUserId,
        capabilities: ["governance", "support"],
      });
      expect(granted.ok).toBe(true);
      if (!granted.ok) return;

      const adminRows = await sql<
        { user_id: string; capabilities: string[]; granted_by: string | null }[]
      >`
        select user_id, capabilities, granted_by
        from private.platform_admin
        where user_id = ${testUserId}::uuid
      `;
      expect([...adminRows]).toEqual([
        { user_id: testUserId, capabilities: ["governance", "support"], granted_by: null },
      ]);

      const auditRows = await sql<
        {
          admin_id: string | null;
          capability: string | null;
          door: string;
          target_kind: string;
          target_id: string;
          after_type: string;
          after: unknown;
        }[]
      >`
        select admin_id, capability, door, target_kind, target_id,
               jsonb_typeof(after) as after_type, after
        from private.platform_audit
        where id = ${granted.auditId}::uuid
      `;
      expect([...auditRows]).toEqual([
        {
          admin_id: null,
          capability: null,
          door: "bootstrap.mint_user",
          target_kind: "platform_admin",
          target_id: testUserId,
          after_type: "object",
          after: { user_id: testUserId, capabilities: ["governance", "support"] },
        },
      ]);
    } finally {
      await sql`delete from auth.users where id = ${testUserId}::uuid`.catch(() => {});
      await sql.end({ timeout: 2 }).catch(() => {});
    }
  });
});
