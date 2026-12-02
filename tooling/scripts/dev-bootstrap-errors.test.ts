import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import {
  type Answer,
  type Bootstrap,
  bootstrapRepo,
  executable,
  FAKE_APT_GET,
  FAKES,
  GENERATE_LINK,
  OWNER,
  SCRIPT_LINE,
  status,
  urlMap,
} from "./dev-bootstrap.fixture";

describe("bun run dev-bootstrap (failures and refusals)", () => {
  let box: Bootstrap;
  beforeEach(async () => {
    box = await bootstrapRepo();
  });
  afterEach(async () => {
    box.gotrue.kill();
    await box.gotrue.exited;
    box.repo.cleanup();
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
