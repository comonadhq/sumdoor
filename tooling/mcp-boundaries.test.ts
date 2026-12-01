import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const REPO_ROOT = resolve(import.meta.dir, "..");
const EXACT_SEMVER = /^\d+\.\d+\.\d+$/;
const ALLOWED_MCP_PACKAGES = new Set([
  "@modelcontextprotocol/server",
  "@modelcontextprotocol/ext-apps",
]);
const DEP_FIELDS = [
  "dependencies",
  "devDependencies",
  "peerDependencies",
  "optionalDependencies",
] as const;
const MCP_IMPORT =
  /(?:from\s+["']|import\s*\(\s*["']|require\s*\(\s*["'])(@modelcontextprotocol\/[^"']+)["']/g;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isSkipped(path: string): boolean {
  return path
    .split("/")
    .some((segment) => ["node_modules", ".next", ".turbo", "dist", ".stack"].includes(segment));
}

export function checkMcpBoundaries(root: string = REPO_ROOT): string[] {
  const problems: string[] = [];

  for (const rel of new Bun.Glob("{apps,packages,tooling}/**/package.json").scanSync({
    cwd: root,
    onlyFiles: true,
  })) {
    if (isSkipped(rel)) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(join(root, rel), "utf8"));
    } catch {
      continue;
    }
    if (!isRecord(parsed)) continue;
    for (const field of DEP_FIELDS) {
      const deps = parsed[field];
      if (!isRecord(deps)) continue;
      for (const [pkg, spec] of Object.entries(deps)) {
        if (!pkg.startsWith("@modelcontextprotocol/")) continue;
        if (!ALLOWED_MCP_PACKAGES.has(pkg)) {
          problems.push(`${rel}: ${field}["${pkg}"] is not an allowlisted MCP package (ADR 0011)`);
          continue;
        }
        if (typeof spec !== "string" || !EXACT_SEMVER.test(spec)) {
          problems.push(
            `${rel}: ${field}["${pkg}"] is ${JSON.stringify(spec)}, expected an exact semver version (ADR 0011 D1)`,
          );
        }
        if (pkg === "@modelcontextprotocol/server" && rel !== "packages/mcp/package.json") {
          problems.push(`${rel}: only packages/mcp/package.json may depend on ${pkg}`);
        }
        if (pkg === "@modelcontextprotocol/ext-apps" && rel !== "packages/mcp-apps/package.json") {
          problems.push(`${rel}: only packages/mcp-apps/package.json may depend on ${pkg}`);
        }
      }
    }
  }

  for (const rel of new Bun.Glob("{apps,packages,tooling}/**/*.{ts,tsx,mts,cts,js,mjs}").scanSync({
    cwd: root,
    onlyFiles: true,
  })) {
    if (isSkipped(rel)) continue;
    const text = readFileSync(join(root, rel), "utf8");
    for (const match of text.matchAll(MCP_IMPORT)) {
      const target = match[1] ?? "";
      const inMcp = rel.startsWith("packages/mcp/");
      const inMcpApps =
        rel.startsWith("packages/mcp-apps/") && target.startsWith("@modelcontextprotocol/ext-apps");
      if (!inMcp && !inMcpApps) {
        problems.push(`${rel}: imports ${target} outside packages/mcp (ADR 0011 D1)`);
      }
    }
  }

  return problems.sort();
}

function checkPlanted(files: Record<string, string>): string[] {
  const dir = mkdtempSync(join(tmpdir(), "sumdoor-mcp-boundaries-"));
  try {
    for (const [rel, content] of Object.entries(files)) {
      const full = join(dir, rel);
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, content);
    }
    return checkMcpBoundaries(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("MCP SDK boundaries and exact version pin (ADR 0011) [control:MCP-boundaries]", () => {
  test("the real tree passes", () => {
    expect(checkMcpBoundaries(REPO_ROOT)).toEqual([]);
  });

  test("refuses an MCP SDK import outside packages/mcp", () => {
    const sdk = ["@modelcontextprotocol", "server"].join("/");
    expect(
      checkPlanted({
        "apps/api/src/leak.ts": `import { McpServer } from "${sdk}";\n`,
      }),
    ).toEqual([`apps/api/src/leak.ts: imports ${sdk} outside packages/mcp (ADR 0011 D1)`]);
  });

  test("refuses a version range for @modelcontextprotocol/server and any unallowlisted MCP package", () => {
    expect(
      checkPlanted({
        "packages/mcp/package.json": JSON.stringify({
          name: "@sumdoor/mcp",
          private: true,
          dependencies: {
            "@modelcontextprotocol/server": "^2.4.0",
            "@modelcontextprotocol/sdk": "1.26.0",
          },
        }),
      }),
    ).toEqual([
      'packages/mcp/package.json: dependencies["@modelcontextprotocol/sdk"] is not an allowlisted MCP package (ADR 0011)',
      'packages/mcp/package.json: dependencies["@modelcontextprotocol/server"] is "^2.4.0", expected an exact semver version (ADR 0011 D1)',
    ]);
  });
});
