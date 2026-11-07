import { randomUUID } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { FIXTURE_BASES } from "./fixture";
import { appBlock, blockPorts, supabaseBlock } from "./lanes";

const reservedPorts = [
  ...blockPorts(appBlock(FIXTURE_BASES.app)),
  ...blockPorts(supabaseBlock(FIXTURE_BASES.supabase)),
].join(",");

const root = resolve(import.meta.dir, "../..");
const docker = Bun.which("docker");
if (!docker) throw new Error("stack fixture isolation requires Docker");
const temporary = mkdtempSync(join(tmpdir(), "nech-stack-tests-"));
const files = [
  "package.json",
  ".env.example",
  "docs/RUNBOOK.md",
  "packages/supabase/supabase/config.toml",
  "packages/supabase/supabase/config.toml.template",
  ...readdirSync(join(root, "tooling/stack"))
    .filter((name) => name.endsWith(".ts") || name === "fixture.Dockerfile")
    .map((name) => `tooling/stack/${name}`),
];
try {
  for (const file of files) {
    const destination = join(temporary, file);
    mkdirSync(dirname(destination), { recursive: true });
    copyFileSync(join(root, file), destination);
  }
  const build = Bun.spawnSync(
    [
      docker,
      "build",
      "--quiet",
      "--platform",
      "linux/amd64",
      "--file",
      join(temporary, "tooling/stack/fixture.Dockerfile"),
      temporary,
    ],
    { stdout: "pipe", stderr: "inherit" },
  );
  if (build.exitCode !== 0) throw new Error(`stack fixture image build exited ${build.exitCode}`);
  const image = build.stdout.toString().trim();
  if (!/^sha256:[a-f0-9]{64}$/.test(image))
    throw new Error("stack fixture build did not return an image identity");
  console.log(
    `stack fixtures: ${image}, Bun 1.4.2, Git 2.39.5, linux/amd64, private network namespace`,
  );
  const run = Bun.spawnSync(
    [
      docker,
      "run",
      "--rm",
      "--network",
      "none",
      "--sysctl",
      `net.ipv4.ip_local_reserved_ports=${reservedPorts}`,
      "--platform",
      "linux/amd64",
      "--name",
      `nech-stack-tests-${randomUUID()}`,
      "--mount",
      `type=bind,src=${temporary},dst=/fixture,readonly`,
      "--workdir",
      "/fixture",
      image,
      "test",
      "tooling/stack/new.test.ts",
      "tooling/stack/down.test.ts",
    ],
    { stdin: "ignore", stdout: "inherit", stderr: "inherit" },
  );
  process.exitCode = run.exitCode;
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
