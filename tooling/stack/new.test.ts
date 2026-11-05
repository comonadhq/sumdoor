import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  copyFileSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { parseDownArgs } from "./down";
import { FIXTURE_BASES, type StackRepo, stackRepo } from "./fixture";
import {
  appBlock,
  blockPorts,
  LANE_PORTS,
  type Lane,
  type StackBases,
  supabaseBlock,
} from "./lanes";
import { parseArgs, refusals, resolveBases, type Situation } from "./new";

const NEW = join(import.meta.dir, "new.ts");
const RUNBOOK = join(import.meta.dir, "../../docs/RUNBOOK.md");
const USAGE =
  "usage: bun run stack:new <a|b|c|ops> [--base <n>] [--app-base <n>] [--no-start] [--force]";

describe("parseArgs", () => {
  const cases: [string, string[], ReturnType<typeof parseArgs>][] = [
    ["a lane alone", ["b"], { ok: true, flags: { lane: "b", noStart: false, force: false } }],
    [
      "every flag",
      ["ops", "--base", "58020", "--app-base", "3590", "--no-start", "--force"],
      {
        ok: true,
        flags: { lane: "ops", base: 58020, appBase: 3590, noStart: true, force: true },
      },
    ],
    [
      "the last base whose block fits under 65535",
      ["a", "--base", "65526"],
      { ok: true, flags: { lane: "a", base: 65526, noStart: false, force: false } },
    ],
    [
      "the shared stack by name",
      ["default"],
      {
        ok: false,
        problem: "lane default is the shared stack (project nech); pick a, b, c or ops",
      },
    ],
    ["an unknown lane", ["d"], { ok: false, problem: "unknown lane d; pick a, b, c or ops" }],
    ["no lane", [], { ok: false, problem: USAGE }],
    [
      "a base that is not a number",
      ["a", "--base", "5o720"],
      { ok: false, problem: "--base takes a port number whose block fits in 1–65535, got 5o720" },
    ],
    [
      "a base whose block runs past 65535",
      ["a", "--base", "65527"],
      { ok: false, problem: "--base takes a port number whose block fits in 1–65535, got 65527" },
    ],
    [
      "a flag with no value",
      ["a", "--app-base"],
      {
        ok: false,
        problem: "--app-base takes a port number whose block fits in 1–65535, got nothing",
      },
    ],
    ["a flag it does not have", ["a", "--trigger-ref", "x"], { ok: false, problem: USAGE }],
  ];
  for (const [name, argv, expected] of cases) {
    test(name, () => {
      expect(parseArgs(argv)).toEqual(expected);
    });
  }
});

describe("resolveBases: flag, then this worktree's render, then the table", () => {
  const rendered: StackBases = { supabase: 58020, app: 3590 };
  const cases: [
    string,
    Lane,
    { base?: number; appBase?: number },
    StackBases | undefined,
    StackBases,
  ][] = [
    ["the table", "b", {}, undefined, LANE_PORTS.b],
    ["this worktree's render", "b", {}, rendered, rendered],
    ["a flag over the render", "b", { base: 58120 }, rendered, { supabase: 58120, app: 3590 }],
    [
      "an app flag over the table",
      "c",
      { appBase: 3594 },
      undefined,
      { supabase: 56920, app: 3594 },
    ],
  ];
  for (const [name, lane, flags, render, expected] of cases) {
    test(name, () => {
      expect(resolveBases(lane, flags, render)).toEqual(expected);
    });
  }
});

describe("refusals", () => {
  function situation(overrides: Partial<Situation>): Situation {
    return {
      lane: "b",
      bases: LANE_PORTS.b,
      rendered: undefined,
      listening: new Set(),
      envFiles: [],
      force: false,
      volumes: { listed: true, names: [] },
      ...overrides,
    };
  }
  const b = (supabase: number, app = LANE_PORTS.b.app): Partial<Situation> => ({
    bases: { supabase, app },
  });
  const cases: [string, Partial<Situation>, string[]][] = [
    ["lane b on its own table block", {}, []],
    [
      "the shared stack's base",
      b(54820),
      ["Supabase ports 54820–54829 overlap the shared default stack's 54820–54829"],
    ],
    [
      "a block that reaches the shared stack's first port",
      b(54811),
      ["Supabase ports 54811–54820 overlap the shared default stack's 54820–54829"],
    ],
    ["the block just below the shared stack", b(54810), []],
    [
      "the shared stack's app base",
      b(56820, 3500),
      ["app ports 3500–3503 overlap the shared default stack's 3500–3503"],
    ],
    [
      "an app block that reaches 3500",
      b(56820, 3497),
      ["app ports 3497–3500 overlap the shared default stack's 3500–3503"],
    ],
    ["the app block just below 3500", b(56820, 3496), []],
    [
      "a FORBIDDEN_BASES base",
      b(54720),
      [
        "Supabase ports 54720–54729 overlap 54720–54729, a FORBIDDEN_BASES block another local project uses",
      ],
    ],
    [
      "a block that reaches a FORBIDDEN_BASES base",
      b(54711),
      [
        "Supabase ports 54711–54720 overlap 54720–54729, a FORBIDDEN_BASES block another local project uses",
      ],
    ],
    ["the block just past a FORBIDDEN_BASES block", b(54730), []],
    ["another lane's base", b(56720), ["Supabase ports 56720–56729 overlap lane a's 56720–56729"]],
    [
      "a block that reaches another lane's last port",
      b(56729),
      ["Supabase ports 56729–56738 overlap lane a's 56720–56729"],
    ],
    ["the block just past another lane's", b(56730), []],
    [
      "an app block that reaches another lane's last app port",
      b(56820, 3513),
      ["app ports 3513–3516 overlap lane a's 3510–3513"],
    ],
    ["the app block just past another lane's", b(56820, 3514), []],
    [
      "an app block on the shared stack's Supabase block",
      b(56820, 54820),
      ["app ports 54820–54823 overlap the shared default stack's 54820–54829"],
    ],
    [
      "a Supabase block on the shared stack's app block",
      b(3500),
      ["Supabase ports 3500–3509 overlap the shared default stack's 3500–3503"],
    ],
    [
      "an app block on a FORBIDDEN_BASES block",
      b(56820, 54320),
      [
        "app ports 54320–54323 overlap 54320–54329, a FORBIDDEN_BASES block another local project uses",
      ],
    ],
    [
      "a Supabase block on another lane's app block",
      b(3510),
      ["Supabase ports 3510–3519 overlap lane a's 3510–3513"],
    ],
    [
      "an app block on another lane's Supabase block",
      b(56820, 56720),
      ["app ports 56720–56723 overlap lane a's 56720–56729"],
    ],
    [
      "an app block inside the lane's own Supabase block",
      b(56820, 56826),
      ["Supabase ports 56820–56829 overlap this lane's app ports 56826–56829"],
    ],
    ["an app block just past the lane's own Supabase block", b(56820, 56830), []],
    [
      "a lane already rendered on another block",
      { lane: "a", bases: { supabase: 58020, app: 3590 }, rendered: LANE_PORTS.a },
      [
        "lane a is rendered on Supabase 56720 and apps 3510 in this worktree; run bun run stack:down a --purge before moving it",
      ],
    ],
    [
      "a lane rendered on the same block",
      { lane: "a", bases: LANE_PORTS.a, rendered: LANE_PORTS.a },
      [],
    ],
    [
      "Docker volumes of the lane that this worktree did not render",
      { volumes: { listed: true, names: ["supabase_db_nech-b", "supabase_storage_nech-b"] } },
      [
        "Docker holds volumes of project nech-b (supabase_db_nech-b, supabase_storage_nech-b) that this worktree did not render; run bun run stack:down b --purge in the worktree that owns them, or docker volume rm them",
      ],
    ],
    [
      "Docker volumes of a lane this worktree rendered on the same block",
      {
        rendered: LANE_PORTS.b,
        volumes: { listed: true, names: ["supabase_db_nech-b"] },
      },
      [],
    ],
    [
      "a docker that cannot list volumes",
      { volumes: { listed: false, reason: "docker volume ls exited 1" } },
      [
        "docker volume ls exited 1, so stack:new cannot see whether another worktree holds project nech-b",
      ],
    ],
    [
      "the block's last port listening",
      { listening: new Set([56829]) },
      ["ports already listening: 56829"],
    ],
    ["a port just past the block listening", { listening: new Set([56830, 3524]) }, []],
    [
      "an app port listening",
      { listening: new Set([3523, 56821]) },
      ["ports already listening: 3523, 56821"],
    ],
    [
      "an existing .env",
      { envFiles: [".env", "apps/api/.env"] },
      [
        ".env exists; --force moves it aside as .env.bak-<ISO>",
        "apps/api/.env exists; --force moves it aside as apps/api/.env.bak-<ISO>",
      ],
    ],
    ["an existing .env with --force", { envFiles: [".env"], force: true }, []],
    [
      "--force with a port listening",
      { envFiles: [".env"], force: true, listening: new Set([56825]) },
      ["ports already listening: 56825"],
    ],
  ];
  for (const [name, overrides, expected] of cases) {
    test(name, () => {
      expect(refusals(situation(overrides))).toEqual(expected);
    });
  }
});

const FREE = [
  "c",
  "--base",
  String(FIXTURE_BASES.supabase),
  "--app-base",
  String(FIXTURE_BASES.app),
];
const LINKS = ["migrations", "schemas", "seed", "seed.sql", "tests"];

function copiedTemplates(stack: string): string[] | "a link" {
  const templates = join(stack, "templates");
  return lstatSync(templates).isSymbolicLink() ? "a link" : readdirSync(templates);
}

const LANE_ENV = [
  "NECH_STACK_LANE=c",
  "PORT=3592",
  "DATABASE_URL=postgresql://nech_api:nech_api@127.0.0.1:59922/postgres",
  "NECH_CORS_ORIGINS=http://localhost:3591",
  "NECH_WEBSITE_PORT=3590",
  "NECH_DASHBOARD_PORT=3591",
  "",
].join("\n");
const PORT_MAP = [
  "lane c · project nech-c",
  "  website    http://localhost:3590",
  "  dashboard  http://localhost:3591",
  "  api        http://localhost:3592",
  "  docs       http://localhost:3593",
  "  supabase   http://127.0.0.1:59921",
  "  db         127.0.0.1:59922",
  "  studio     http://127.0.0.1:59923",
  "  mailpit    http://127.0.0.1:59924",
  "",
].join("\n");

describe("bun run stack:new", () => {
  let repo: StackRepo;
  beforeEach(() => {
    repo = stackRepo();
  });
  afterEach(() => repo.cleanup());

  const stackNew = (args: readonly string[]) => repo.bun(["--no-env-file", NEW, ...args]);

  test("[control:stack-fixture-render] --no-start renders the lane config, its links and .env, and starts nothing", () => {
    const run = stackNew([...FREE, "--no-start"]);
    expect(run).toEqual({ exitCode: 0, stdout: PORT_MAP, stderr: "" });
    const stack = join(repo.root, "packages/supabase/.stack/c/supabase");
    expect(readdirSync(stack).sort()).toEqual(["config.toml", ...LINKS, "templates"].sort());
    for (const name of LINKS) {
      expect(readlinkSync(join(stack, name))).toBe(`../../../supabase/${name}`);
    }
    expect(copiedTemplates(stack)).toEqual(["x.sql"]);
    const config = Bun.TOML.parse(readFileSync(join(stack, "config.toml"), "utf8"));
    expect(config).toMatchObject({ project_id: "nech-c", db: { port: 59922, shadow_port: 59920 } });
    expect(readFileSync(join(repo.root, ".env"), "utf8")).toBe(LANE_ENV);
    for (const dir of ["apps/api", "apps/dashboard", "packages/db"]) {
      expect(readlinkSync(join(repo.root, dir, ".env"))).toBe("../../.env");
    }
    expect(repo.calls()).toEqual([]);
  });

  test("starts, writes the minted keys, migrates and seeds, every call on the lane's workdir", () => {
    const run = stackNew(FREE);
    expect(run.exitCode).toBe(0);
    const pkg = `${repo.root}/packages/supabase`;
    expect(repo.calls()).toEqual([
      `${pkg}|start --workdir .stack/c`,
      `${pkg}|status -o env --workdir .stack/c`,
      `${pkg}|migration up --local --workdir .stack/c`,
      `${pkg}|status -o env --workdir .stack/c`,
      ...[
        "seed.sql",
        "seed/lanes/a.sql",
        "seed/lanes/b.sql",
        "seed/lanes/c.sql",
        "seed/lanes/ops.sql",
        "seed/screenshots.sql",
      ].map(
        (file) =>
          `psql|postgresql://postgres:postgres@127.0.0.1:59922/postgres -X -q -v ON_ERROR_STOP=1 -f .stack/c/supabase/${file}`,
      ),
    ]);
    expect(readFileSync(join(repo.root, ".env"), "utf8")).toBe(
      `${LANE_ENV}SUPABASE_URL=http://127.0.0.1:59921\nNEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:59921\nNEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=sb_publishable_fixture\nSUPABASE_SECRET_KEY=sb_secret_fixture\n`,
    );
    expect(run.stdout.endsWith(PORT_MAP)).toBe(true);
  });

  test("stops at the first failed step and names it", () => {
    const run = repo.bun(["--no-env-file", NEW, ...FREE], { FAKE_EXIT: "1" });
    expect(run.exitCode).toBe(1);
    expect(run.stderr).toBe("stack:new: supabase start --workdir .stack/c exited 1\n");
    expect(repo.calls()).toEqual([`${repo.root}/packages/supabase|start --workdir .stack/c`]);
  });

  test("refuses an existing .env and writes nothing", () => {
    writeFileSync(join(repo.root, ".env"), "OLD=1\n");
    const before = repo.tree();
    const run = stackNew([...FREE, "--no-start"]);
    expect(run).toEqual({
      exitCode: 2,
      stdout: "",
      stderr:
        "stack:new refused, nothing written:\n  .env exists; --force moves it aside as .env.bak-<ISO>\n",
    });
    expect(repo.tree()).toEqual(before);
  });

  test("--force moves the existing .env aside and renders a new one", () => {
    writeFileSync(join(repo.root, ".env"), "OLD=1\n");
    expect(stackNew([...FREE, "--no-start", "--force"]).exitCode).toBe(0);
    const backups = readdirSync(repo.root).filter((name) => name.startsWith(".env.bak-"));
    expect(backups).toHaveLength(1);
    expect(backups[0]).toMatch(/^\.env\.bak-\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    expect(readFileSync(join(repo.root, backups[0] ?? ""), "utf8")).toBe("OLD=1\n");
    expect(readFileSync(join(repo.root, ".env"), "utf8")).toBe(LANE_ENV);
  });

  test("--force renders a lane again over its own render and keeps one link of each", () => {
    expect(stackNew([...FREE, "--no-start"]).exitCode).toBe(0);
    expect(stackNew([...FREE, "--no-start", "--force"])).toEqual({
      exitCode: 0,
      stdout: PORT_MAP,
      stderr: "",
    });
    expect(readdirSync(join(repo.root, "apps/api")).sort()).toEqual([".env", "package.json"]);
    expect(readlinkSync(join(repo.root, "apps/api/.env"))).toBe("../../.env");
    const stack = join(repo.root, "packages/supabase/.stack/c/supabase");
    for (const name of LINKS) {
      expect(readlinkSync(join(stack, name))).toBe(`../../../supabase/${name}`);
    }
    expect(copiedTemplates(stack)).toEqual(["x.sql"]);
    const backups = readdirSync(repo.root).filter((name) => name.startsWith(".env.bak-"));
    expect(backups).toHaveLength(1);
    expect(readFileSync(join(repo.root, backups[0] ?? ""), "utf8")).toBe(LANE_ENV);
  });

  test("a render that linked the templates gets a copy, and the committed templates stay", () => {
    const stack = join(repo.root, "packages/supabase/.stack/c/supabase");
    mkdirSync(stack, { recursive: true });
    symlinkSync("../../../supabase/templates", join(stack, "templates"));
    expect(stackNew([...FREE, "--no-start"]).exitCode).toBe(0);
    expect(copiedTemplates(stack)).toEqual(["x.sql"]);
    expect(readdirSync(join(repo.root, "packages/supabase/supabase/templates"))).toEqual(["x.sql"]);
  });

  test("refuses each .env file bun or Next loads over .env, and --force moves each aside", () => {
    writeFileSync(join(repo.root, ".env.local"), "DATABASE_URL=stale\n");
    writeFileSync(join(repo.root, "packages/db/.env.test"), "DATABASE_URL=stale\n");
    const before = repo.tree();
    expect(stackNew([...FREE, "--no-start"])).toEqual({
      exitCode: 2,
      stdout: "",
      stderr: [
        "stack:new refused, nothing written:",
        "  .env.local exists; --force moves it aside as .env.local.bak-<ISO>",
        "  packages/db/.env.test exists; --force moves it aside as packages/db/.env.test.bak-<ISO>",
        "",
      ].join("\n"),
    });
    expect(repo.tree()).toEqual(before);
    expect(stackNew([...FREE, "--no-start", "--force"]).exitCode).toBe(0);
    const left = (dir: string) =>
      readdirSync(join(repo.root, dir))
        .filter((name) => name.startsWith(".env"))
        .map((name) => name.replace(/\.bak-.*$/, ".bak"))
        .sort();
    expect(left(".")).toEqual([".env", ".env.example", ".env.local.bak"]);
    expect(left("packages/db")).toEqual([".env", ".env.test.bak"]);
  });

  test("refuses a lane whose Docker volumes another worktree left, and writes nothing", () => {
    const before = repo.tree();
    const run = repo.bun(["--no-env-file", NEW, ...FREE], { FAKE_VOLUMES: "supabase_db_nech-c" });
    expect(run).toEqual({
      exitCode: 2,
      stdout: "",
      stderr:
        "stack:new refused, nothing written:\n  Docker holds volumes of project nech-c (supabase_db_nech-c) that this worktree did not render; run bun run stack:down c --purge in the worktree that owns them, or docker volume rm them\n",
    });
    expect(repo.tree()).toEqual(before);
    expect(repo.calls()).toEqual([]);
  });

  test.each([
    ["IPv4", "127.0.0.1", 59925],
    ["IPv6 only", "::1", 59926],
  ])(
    "[control:stack-fixture-collision] refuses a port listening on %s loopback, with or without --force",
    (_, hostname, port) => {
      const listener = Bun.listen({ hostname, port, socket: { data() {} } });
      try {
        const before = repo.tree();
        const run = stackNew([...FREE, "--force"]);
        expect(run).toEqual({
          exitCode: 2,
          stdout: "",
          stderr: `stack:new refused, nothing written:\n  ports already listening: ${port}\n`,
        });
        expect(repo.tree()).toEqual(before);
        expect(repo.calls()).toEqual([]);
      } finally {
        listener.stop(true);
      }
    },
  );
});

describe("bun run seed and bun run reset", () => {
  let repo: StackRepo;
  beforeEach(() => {
    repo = stackRepo();
  });
  afterEach(() => repo.cleanup());

  test("refuse a worktree whose .env names no rendered lane, and call nothing", () => {
    writeFileSync(join(repo.root, ".env"), "PORT=3502\n");
    for (const script of ["seed", "reset"]) {
      expect(repo.bun(["run", script])).toMatchObject({
        exitCode: 1,
        stderr: expect.stringContaining(
          `${script}: .env names no lane stack this worktree rendered; run bun run stack:new <lane>`,
        ),
      });
    }
    expect(repo.calls()).toEqual([]);
  });

  test("refuse a lane name that leads to a render whose project_id is not nech-<lane>", () => {
    copyFileSync(
      join(import.meta.dir, "../../packages/supabase/supabase/config.toml"),
      join(repo.root, "packages/supabase/supabase/config.toml"),
    );
    mkdirSync(join(repo.root, "packages/supabase/.stack"));
    writeFileSync(join(repo.root, ".env"), "NECH_STACK_LANE=..\n");
    for (const script of ["seed", "reset"]) {
      expect(repo.bun(["run", script])).toMatchObject({
        exitCode: 1,
        stderr: expect.stringContaining(
          `${script}: .env names no lane stack this worktree rendered; run bun run stack:new <lane>`,
        ),
      });
    }
    expect(repo.calls()).toEqual([]);
  });

  test("seed refuses a supabase status with no DB_URL, and runs no psql", () => {
    expect(repo.bun(["--no-env-file", NEW, ...FREE, "--no-start"]).exitCode).toBe(0);
    writeFileSync(join(repo.root, "status.env"), 'API_URL="http://127.0.0.1:59921"\n');
    expect(repo.bun(["run", "seed"])).toMatchObject({
      exitCode: 1,
      stderr: expect.stringContaining("seed: supabase status printed no DB_URL\n"),
    });
    expect(repo.calls()).toEqual([
      `${repo.root}/packages/supabase|status -o env --workdir .stack/c`,
    ]);
  });

  test("seed refuses a lane config that names no seed files, and runs no psql", () => {
    expect(repo.bun(["--no-env-file", NEW, ...FREE, "--no-start"]).exitCode).toBe(0);
    const config = join(repo.root, "packages/supabase/.stack/c/supabase/config.toml");
    const text = readFileSync(config, "utf8");
    const seedPaths = /^sql_paths = .*\n/m;
    expect(seedPaths.test(text)).toBe(true);
    writeFileSync(config, text.replace(seedPaths, ""));
    expect(repo.bun(["run", "seed"])).toMatchObject({
      exitCode: 1,
      stderr: expect.stringContaining(
        "seed: .stack/c/supabase/config.toml names no db.seed.sql_paths\n",
      ),
    });
    expect(repo.calls()).toEqual([
      `${repo.root}/packages/supabase|status -o env --workdir .stack/c`,
    ]);
  });

  test("reset recreates the lane's database on its own workdir", () => {
    expect(repo.bun(["--no-env-file", NEW, ...FREE, "--no-start"]).exitCode).toBe(0);
    expect(repo.bun(["run", "reset"]).exitCode).toBe(0);
    expect(repo.calls()).toEqual([
      `${repo.root}/packages/supabase|db reset --local --workdir .stack/c`,
    ]);
  });
});

function runbookUsage(text: string): string[] {
  const start = text.indexOf("\n## §stack:new");
  if (start < 0) return [];
  const end = text.indexOf("\n## ", start + 1);
  const section = text.slice(start, end < 0 ? undefined : end);
  const block = /```sh\n([\s\S]*?)```/.exec(section)?.[1] ?? "";
  return block
    .split("\n")
    .map((line) => line.trim().replace(/\s+/g, " "))
    .filter((line) => line !== "");
}

describe("RUNBOOK §stack:new", () => {
  test("its usage block lists the flags stack:new and stack:down take", () => {
    const usage = [parseArgs([]), parseDownArgs([])].map((parsed) =>
      parsed.ok ? "parsed with no lane" : parsed.problem.replace(/^usage: /, ""),
    );
    expect(runbookUsage(readFileSync(RUNBOOK, "utf8"))).toEqual(usage);
  });
});

test("[control:stack-fixture-port-ownership] fixture ports are excluded from automatic source allocation", () => {
  const range = /^([0-9]+)\s+([0-9]+)$/.exec(
    readFileSync("/proc/sys/net/ipv4/ip_local_port_range", "utf8").trim(),
  );
  if (!range?.[1] || !range[2]) throw new Error("missing kernel ephemeral port range");
  const first = Number(range[1]);
  const last = Number(range[2]);
  const reserved = readFileSync("/proc/sys/net/ipv4/ip_local_reserved_ports", "utf8")
    .trim()
    .split(",")
    .filter(Boolean)
    .map((text) => {
      const parsed = /^([0-9]+)(?:-([0-9]+))?$/.exec(text);
      if (!parsed?.[1]) throw new Error("invalid kernel reserved port range");
      return { first: Number(parsed[1]), last: Number(parsed[2] ?? parsed[1]) };
    });
  const ports = [
    ...blockPorts(appBlock(FIXTURE_BASES.app)),
    ...blockPorts(supabaseBlock(FIXTURE_BASES.supabase)),
  ];
  expect(
    ports.filter(
      (port) =>
        port >= first &&
        port <= last &&
        !reserved.some((part) => port >= part.first && port <= part.last),
    ),
  ).toEqual([]);
});
