import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

import { encryptionKeys, maskedEnv } from "../stack/fixture";
import {
  type Bootstrap,
  bootstrapEnv,
  bootstrapRepo,
  devCalls,
  devScript,
  executable,
  FAKE_APT_GET,
  FAKES,
  GENERATE_LINK,
  outputUntil,
  PORTS,
  SCRIPT_LINE,
  urlMap,
} from "./dev-bootstrap.fixture";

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
    const env = join(repo.root, ".env");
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
    expect(maskedEnv(env)).toBe(bootstrapEnv(box.supabase));
    expect(readlinkSync(join(repo.root, "apps/api/.env"))).toBe("../../.env");
    expect(readlinkSync(join(repo.root, "apps/dashboard/.env"))).toBe("../../.env");

    const keys = encryptionKeys(env);
    const second = box.run();
    expect(second).toEqual({ ...first, stdout: urlMap(box.supabase, "hash2") });
    expect(readdirSync(repo.root).filter((name) => name.startsWith(".env.bak-"))).toEqual([]);
    expect(devCalls(repo)).toEqual(["dev|api", "dev|dashboard"]);
    expect(maskedEnv(env)).toBe(bootstrapEnv(box.supabase));
    expect(encryptionKeys(env)).toEqual(keys);
  });

  test.each([
    ["no encryption key", ""],
    ["a blank encryption key", "SUMDOOR_ENCRYPTION_KEY=\n"],
    [
      "a blank encryption key and then a blank export of it",
      "SUMDOOR_ENCRYPTION_KEY=\nexport SUMDOOR_ENCRYPTION_KEY=\n",
    ],
    [
      "an encryption key that a later blank line clears",
      "SUMDOOR_ENCRYPTION_KEY=mine\nSUMDOOR_ENCRYPTION_KEY=\n",
    ],
  ])(
    "[control:DEV-BOOTSTRAP-FILL] appends a key that Bun loads to an .env with %s, keeps each line and moves no file aside",
    (_, keyLines) => {
      const env = join(box.repo.root, ".env");
      const generated = "SUMDOOR_ENCRYPTION_KEY=<64 hex>\n";
      const held = bootstrapEnv(box.supabase).replace(generated, keyLines);
      writeFileSync(env, held);
      expect(box.run().exitCode).toBe(0);
      expect(maskedEnv(env)).toBe(`${held}${generated}`);
      const loaded = box.repo.bun(["-p", "process.env.SUMDOOR_ENCRYPTION_KEY"]);
      expect([loaded.stdout.trim()]).toEqual(encryptionKeys(env));
      expect(readdirSync(box.repo.root).filter((name) => name.startsWith(".env.bak-"))).toEqual([]);
    },
  );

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

  test("[control:DEV-BOOTSTRAP-KEEP] moves an .env with other keys aside, keeps its other lines and rewrites the keys", () => {
    const env = join(box.repo.root, ".env");
    writeFileSync(
      env,
      "SUPABASE_SECRET_KEY=stale\nSUMDOOR_ENCRYPTION_KEY=kept\nAI_GATEWAY_API_KEY=kept\n",
    );
    expect(box.run().exitCode).toBe(0);
    const backups = readdirSync(box.repo.root).filter((name) => name.startsWith(".env.bak-"));
    expect(backups).toHaveLength(1);
    expect(readFileSync(join(box.repo.root, backups[0] ?? ""), "utf8")).toBe(
      "SUPABASE_SECRET_KEY=stale\nSUMDOOR_ENCRYPTION_KEY=kept\nAI_GATEWAY_API_KEY=kept\n",
    );
    expect(readFileSync(env, "utf8")).toBe(
      [
        "SUPABASE_SECRET_KEY=sb_secret_fixture",
        "SUMDOOR_ENCRYPTION_KEY=kept",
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
});
