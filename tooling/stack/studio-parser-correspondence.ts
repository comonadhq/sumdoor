import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";

const [archive, jar, moduleCache, buildCache, proxy = "off"] = process.argv.slice(2);
if (
  archive === undefined ||
  jar === undefined ||
  moduleCache === undefined ||
  buildCache === undefined
) {
  throw new Error(
    "Usage: bun tooling/stack/studio-parser-correspondence.ts <CLI archive> <TLC jar> <module cache> <build cache> [Go proxy]",
  );
}
for (const path of [archive, jar, moduleCache, buildCache]) {
  if (!isAbsolute(path)) throw new Error("Correspondence inputs must use absolute paths");
}
const sha = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");
if (sha(archive) !== "97b9f345efe773c289cd302d04e9a74dc6a679b80d4bf363cd6d32a2891f6681") {
  throw new Error("The CLI source archive does not match the pinned 2.117.0 bytes");
}
if (sha(jar) !== "936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88") {
  throw new Error("The TLC jar does not match the pinned 1.7.4 bytes");
}
const root = join(import.meta.dir, "../..");
const fixture = mkdtempSync(join(tmpdir(), "sumdoor-studio-correspondence-"));
const env: Record<string, string> = {
  PATH: process.env.PATH ?? "",
  GOENV: "off",
  GOTOOLCHAIN: "local",
  GOPROXY: proxy,
  GOMODCACHE: moduleCache,
  GOCACHE: buildCache,
  SUMDOOR_STUDIO_MODEL: join(root, "formal/studio/Studio.tla"),
  ASTACK_TLC_JAR: jar,
};
if (process.env.HOME !== undefined) env.HOME = process.env.HOME;
if (process.env.JAVA_HOME !== undefined) env.JAVA_HOME = process.env.JAVA_HOME;
try {
  const listed = spawnSync("tar", ["-tzf", archive], { encoding: "utf8" });
  if (listed.status !== 0) throw new Error(listed.stderr);
  const prefix = listed.stdout.split("/")[0];
  if (prefix !== "supabase-cli-cdcb8e4") throw new Error("Unexpected pinned archive root");
  const extracted = spawnSync(
    "tar",
    ["-xzf", archive, "--strip-components=4", "-C", fixture, `${prefix}/apps/cli-go/pkg/`],
    { encoding: "utf8" },
  );
  if (extracted.status !== 0) throw new Error(extracted.stderr);
  writeFileSync(
    join(fixture, "config/model_observations_test.go"),
    readFileSync(join(root, "formal/studio/parser_probe_test.go")),
  );
  const probe = spawnSync(
    "go",
    [
      "test",
      "-mod=readonly",
      "./config",
      "-run",
      "^TestStudioModelObservations$",
      "-count=1",
      "-timeout=30s",
      "-v",
    ],
    { cwd: fixture, env, encoding: "utf8" },
  );
  process.stdout.write(probe.stdout);
  process.stderr.write(probe.stderr);
  if (probe.status !== 0) throw new Error("The real pinned parser observation failed");
  console.log(
    "[control:studio-parser-model] six actual parser classes match Resolved across every model state",
  );
} finally {
  rmSync(fixture, { recursive: true, force: true });
}
