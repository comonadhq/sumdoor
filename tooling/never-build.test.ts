import { afterAll, describe, expect, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  depPatterns,
  formatHit,
  formatUnusedAllow,
  gitEnv,
  type Hit,
  LIST_FILE,
  loadNeverBuild,
  type NeverBuildList,
  NeverBuildParseError,
  parseNeverBuild,
  REPO_ROOT,
  type Rule,
  scanNeverBuild,
} from "./never-build";

// Code and SQL spellings are assembled at runtime, so no content scan of the real tree meets one
// (ADR 0002 D2, DS-64); path and dep patterns match paths and manifests, never file text, so this
// file may also carry them verbatim.
const RAILWAY = `rail${"way"}.json`;
const QUEUE_DEP = `bull${"mq"}`;
const PG_CHANGES = `postgres${"_changes"}`;
const DECIMAL = `numeric(${10},${2})`;
const STANDALONE = `out${"put"}: "standalone"`;
const LOADER = `loader${"File"}`;
const NEXT_IMAGE = `next/${"image"}`;
const LEGACY_IMAGE = `next/legacy/${"image"}`;
const INVOICES = `invoi${"ces"}`;
const POSTMARK = `POST${"MARK_"}`;
const OPENAPI_HONO = `OpenAPI${"Hono"}`;
const REALTIME_HOOK = `useRealtime${"Run"}`;
const SPACE_MEMBERS = `space${"_members"}`;

const listText = readFileSync(join(REPO_ROOT, LIST_FILE), "utf8");
const list = loadNeverBuild();

function rule(l: NeverBuildList, kind: Rule["kind"], test: (r: Rule) => boolean): Rule {
  const found = l.rules.find((r) => r.kind === kind && test(r));
  if (!found) throw new Error(`no ${kind} rule matched`);
  return found;
}

const report = (hits: Hit[]) => hits.map(formatHit);

const tmpRoots: string[] = [];
afterAll(() => {
  for (const root of tmpRoots) rmSync(root, { recursive: true, force: true });
});

// A source file encoded as UTF-16 with its byte-order mark, in either byte order: tsc reads both.
function utf16(text: string, order: "le" | "be"): Uint8Array {
  const bytes = Buffer.from(`\uFEFF${text}`, "utf16le");
  return order === "le" ? bytes : bytes.swap16();
}

function plantTree(files: Record<string, string | Uint8Array>): string {
  const root = mkdtempSync(join(tmpdir(), "nech-never-build-"));
  tmpRoots.push(root);
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  execFileSync("git", ["-C", root, "init", "-q"], { stdio: "ignore", env: gitEnv() });
  // The machine's global excludes file (a `node_modules/` line, say) would hide a planted file
  // from git on one machine and not on CI; only the tree's own .gitignore counts.
  execFileSync("git", ["-C", root, "config", "core.excludesFile", "/dev/null"], {
    stdio: "ignore",
    env: gitEnv(),
  });
  return root;
}

const manifest = (name: string, extra: Record<string, unknown>) =>
  `${JSON.stringify({ name, private: true, ...extra }, null, 2)}\n`;

// ADR 0002 D1's "Seed spellings" column, read at runtime so every seed is checked against the ADR
// itself rather than a copy here. No code or sql seed is spelled in this file; path and dep seeds
// may be (`apps/worker/**`, `@tauri-apps/*`, `@ai-sdk/openai` in the controls below; see the header).
// The column's form:
// `<kind> \`<pattern>\`, \`<pattern>\` [in \`<glob>\`, \`<glob>\`]` segments split by `;`.
type Seed = { row: number; kind: string; pattern: string; in: string[] | null };

function adrSeeds(): Seed[] {
  const dir = join(REPO_ROOT, "docs/adr");
  const file = readdirSync(dir).find((name) => name.startsWith("0002-"));
  if (!file) throw new Error("ADR 0002 not found");
  const text = readFileSync(join(dir, file), "utf8");
  const d1 = text.slice(text.indexOf("### D1"), text.indexOf("### D2"));
  const seeds: Seed[] = [];
  for (const line of d1.split("\n")) {
    const cells = line.split(/(?<!\\)\|/).map((cell) => cell.trim().replaceAll("\\|", "|"));
    if (!/^\d+$/.test(cells[1] ?? "")) continue;
    const row = Number(cells[1]);
    for (const segment of (cells[5] ?? "").split(";")) {
      const head = /^(path|dep|code|sql)\s+(.*)$/.exec(segment.trim());
      if (!head?.[1] || head[2] === undefined) continue;
      const parts = head[2].split("`");
      const patterns: string[] = [];
      let globs: string[] | null = null;
      for (let i = 1; i < parts.length; i += 2) {
        if (/\bin\b/.test(parts[i - 1] ?? "")) globs = [];
        (globs ?? patterns).push(parts[i] ?? "");
      }
      for (const pattern of patterns) seeds.push({ row, kind: head[1], pattern, in: globs });
    }
  }
  return seeds;
}

const toRegExp = (pattern: string): RegExp => {
  const m = /^\/(.*)\/([imsu]*)$/s.exec(pattern);
  if (!m) throw new Error(`not a /regex/: ${pattern}`);
  return new RegExp(m[1] ?? "", m[2]);
};

describe("never-build.txt", () => {
  test("parses, and every ADR 0002 D1 row 1–18 has at least one spelling", () => {
    const rows = new Set(list.rules.map((r) => r.row));
    expect([...rows].sort((a, b) => a - b)).toEqual(Array.from({ length: 18 }, (_, i) => i + 1));
    for (const kind of ["path", "dep", "code", "sql"] as const) {
      expect(list.rules.some((r) => r.kind === kind)).toBe(true);
    }
  });

  // B01 contract: the eighteen rows as seed lines. A seed is a list line of the same kind, row,
  // pattern and `in` globs; DS-67 widens row 3's sql spelling, so there the list's line must match
  // every table name the seed matches (probes built from the seed's own alternatives).
  test("every seed spelling of ADR 0002 D1 is a list line of the same kind, row and scope", () => {
    const seeds = adrSeeds();
    expect([...new Set(seeds.map((s) => s.row))].sort((a, b) => a - b)).toEqual(
      Array.from({ length: 18 }, (_, i) => i + 1),
    );
    const sameGlobs = (a: string[] | null, b: string[] | null) =>
      JSON.stringify(a && [...a].sort()) === JSON.stringify(b && [...b].sort());
    const widened = (seed: Seed): boolean => {
      if (seed.row !== 3 || seed.kind !== "sql") return false;
      const names = (/\(([^()]*\|[^()]*)\)/.exec(seed.pattern)?.[1] ?? "")
        .split("|")
        .map((name) => name.replaceAll("\\w+", "x"));
      const probes = names.flatMap((n) => [`create table ${n} (`, `create table public.${n} (`]);
      if (names.length < 2 || !probes.every((p) => toRegExp(seed.pattern).test(p))) return false;
      return list.rules.some(
        (r) =>
          r.row === seed.row &&
          r.kind === seed.kind &&
          r.in === null &&
          probes.every((p) => toRegExp(r.pattern).test(p)),
      );
    };
    const missing = seeds.filter(
      (seed) =>
        !list.rules.some(
          (r) =>
            r.row === seed.row &&
            r.kind === seed.kind &&
            r.pattern === seed.pattern &&
            sameGlobs(r.in, seed.in),
        ) && !widened(seed),
    );
    expect(missing.map((s) => `row ${s.row} ${s.kind} ${s.pattern}`)).toEqual([]);
    expect(seeds.length).toBeGreaterThan(50);
  });

  test("exposes the dep lines for the workspace-deps leg", () => {
    const deps = depPatterns(list);
    expect(deps).toContain(QUEUE_DEP);
    expect(deps).toContain("@tauri-apps/*");
    expect(deps.every((d) => !d.includes(" "))).toBe(true);
  });

  test("the real tree is clean, and no allow line is stale", () => {
    const result = scanNeverBuild(REPO_ROOT, list);
    expect(report(result.hits)).toEqual([]);
    expect(result.unusedAllows.map((a) => formatUnusedAllow(a))).toEqual([]);
  });
});

describe("planted controls", () => {
  const files: Record<string, string | Uint8Array> = {
    [RAILWAY]: "{}\n",
    "apps/api/package.json": manifest("@nech/api", { dependencies: { [QUEUE_DEP]: "5.0.0" } }),
    "apps/jobs/package.json": manifest("@nech/jobs", {
      devDependencies: { queue: `npm:${QUEUE_DEP}@5.0.0` },
    }),
    "packages/shell/package.json": manifest("@nech/shell", {
      optionalDependencies: { "@tauri-apps/api": "2.0.0" },
    }),
    "packages/ui/package.json": manifest("@nech/ui", {
      peerDependencies: { [QUEUE_DEP]: "5.0.0" },
    }),
    "packages/ai/package.json": manifest("@nech/ai", {
      dependencies: { llm: "npm:@ai-sdk/openai@1.0.0" },
    }),
    "package.json": manifest("nech", {
      devDependencies: { [QUEUE_DEP]: "5.0.0" },
      overrides: { [QUEUE_DEP]: "5.0.0" },
    }),
    // Outside the scanned set: dep reads every package.json, code only the scanned files (D2).
    "scripts/probe/package.json": manifest("probe", { dependencies: { [QUEUE_DEP]: "5.0.0" } }),
    "apps/dashboard/src/realtime.ts": `const topic = "space:1";\nchannel.on("${PG_CHANGES}", topic);\n`,
    "apps/api/src/nul.ts": `// a stray\u0000 byte\nchannel.on("${PG_CHANGES}");\n`,
    "apps/api/src/utf16le.ts": utf16(`// UTF-16\nchannel.on("${PG_CHANGES}");\n`, "le"),
    "apps/api/src/utf16be.ts": utf16(`// UTF-16\nchannel.on("${PG_CHANGES}");\n`, "be"),
    "apps/api/src/utf8bom.ts": `\uFEFFchannel.on("${PG_CHANGES}");\n`,
    "packages/db/migrations/0001_money.sql": `create table t (\n  amount ${DECIMAL} not null\n);\n`,
    "packages/db/src/money.ts": `export const legacy = "${DECIMAL}";\n`,
    "apps/worker/src/index.ts": "export {};\n",
    "docs/realtime.md": `Nech never uses ${PG_CHANGES}.\n`,
    "apps/api/src/client.generated.ts": `"${PG_CHANGES}"\n`,
    ".gitignore": "out/\n",
    // Ignored output inside a scanned directory: only git's --exclude-standard keeps it out.
    "apps/api/out/x.ts": `"${PG_CHANGES}"\n`,
    "node_modules/x/package.json": manifest("x", { dependencies: { [QUEUE_DEP]: "5.0.0" } }),
  };
  const root = plantTree(files);
  const result = scanNeverBuild(root, list);
  const hits = report(result.hits);

  test("path: a Railway config file reds, on line 0", () => {
    const r = rule(list, "path", (x) => x.pattern === `**/${RAILWAY}`);
    expect(hits).toContain(`${RAILWAY}:0: path **/${RAILWAY} — row 12: ${r.reason}`);
  });

  test("path: a directory glob reports the directory once", () => {
    const r = rule(list, "path", (x) => x.pattern === "apps/worker/**");
    expect(hits.filter((h) => h.includes(" path apps/worker/** "))).toEqual([
      `apps/worker:0: path apps/worker/** — row 2: ${r.reason}`,
    ]);
  });

  test("dep: a direct, an npm-aliased (plain and scoped), a peer, a @scope/* and a root-manifest dependency red; overrides do not", () => {
    const queue = rule(list, "dep", (x) => x.pattern === QUEUE_DEP);
    const tauri = rule(list, "dep", (x) => x.pattern === "@tauri-apps/*");
    const openai = rule(list, "dep", (x) => x.pattern === "@ai-sdk/openai");
    expect(hits).toContain(`apps/api/package.json:5: dep ${QUEUE_DEP} — row 2: ${queue.reason}`);
    expect(hits).toContain(`apps/jobs/package.json:5: dep ${QUEUE_DEP} — row 2: ${queue.reason}`);
    expect(hits).toContain(`packages/ui/package.json:5: dep ${QUEUE_DEP} — row 2: ${queue.reason}`);
    expect(hits).toContain(
      `packages/shell/package.json:5: dep @tauri-apps/* — row 4: ${tauri.reason}`,
    );
    expect(hits).toContain(
      `packages/ai/package.json:5: dep @ai-sdk/openai — row ${openai.row}: ${openai.reason}`,
    );
    // The root manifest's devDependencies line (5) reds; its overrides line (8) does not.
    expect(hits.filter((h) => h.startsWith("package.json:"))).toEqual([
      `package.json:5: dep ${QUEUE_DEP} — row 2: ${queue.reason}`,
    ]);
  });

  test("dep: a package.json outside the scanned set reds too, since dep reads every package.json", () => {
    const queue = rule(list, "dep", (x) => x.pattern === QUEUE_DEP);
    expect(hits).toContain(
      `scripts/probe/package.json:5: dep ${QUEUE_DEP} — row 2: ${queue.reason}`,
    );
  });

  test("code: a Postgres Changes subscription in a .ts file reds on its line", () => {
    const r = rule(list, "code", (x) => x.pattern === PG_CHANGES);
    expect(hits).toContain(
      `apps/dashboard/src/realtime.ts:2: code ${PG_CHANGES} — row 9: ${r.reason}`,
    );
  });

  test("code: a source file holding a NUL byte is still scanned, and reds on its line", () => {
    const r = rule(list, "code", (x) => x.pattern === PG_CHANGES);
    expect(hits).toContain(`apps/api/src/nul.ts:2: code ${PG_CHANGES} — row 9: ${r.reason}`);
  });

  test("code: a file is decoded as tsc decodes it (UTF-16 in either byte order by its BOM, UTF-8 with or without one), and reds on its line", () => {
    const r = rule(list, "code", (x) => x.pattern === PG_CHANGES);
    expect(hits).toContain(`apps/api/src/utf16le.ts:2: code ${PG_CHANGES} — row 9: ${r.reason}`);
    expect(hits).toContain(`apps/api/src/utf16be.ts:2: code ${PG_CHANGES} — row 9: ${r.reason}`);
    expect(hits).toContain(`apps/api/src/utf8bom.ts:1: code ${PG_CHANGES} — row 9: ${r.reason}`);
  });

  test("sql: a decimal money column reds in a .sql file and only there", () => {
    const r = rule(list, "sql", (x) => x.row === 8 && x.pattern.startsWith("/numeric"));
    expect(hits).toContain(
      `packages/db/migrations/0001_money.sql:2: sql ${r.pattern} — row 8: ${r.reason}`,
    );
    expect(hits.some((h) => h.startsWith("packages/db/src/money.ts:"))).toBe(false);
  });

  test("docs/, *.generated.ts, ignored output and node_modules are not scanned", () => {
    const skipped = ["docs/", "apps/api/src/client.generated.ts", "apps/api/out/", "node_modules/"];
    for (const prefix of skipped) {
      expect(hits.filter((h) => h.startsWith(prefix))).toEqual([]);
    }
  });

  test("exactly the planted hits, nothing else", () => {
    expect(result.hits.map((h) => `${h.file}:${h.line}`)).toEqual([
      "apps/api/package.json:5",
      "apps/api/src/nul.ts:2",
      "apps/api/src/utf16be.ts:2",
      "apps/api/src/utf16le.ts:2",
      "apps/api/src/utf8bom.ts:1",
      "apps/dashboard/src/realtime.ts:2",
      "apps/jobs/package.json:5",
      "apps/worker:0",
      "package.json:5",
      "packages/ai/package.json:5",
      "packages/db/migrations/0001_money.sql:2",
      "packages/shell/package.json:5",
      "packages/ui/package.json:5",
      `${RAILWAY}:0`,
      "scripts/probe/package.json:5",
    ]);
  });
});

describe("scoped rules, DS-67 spellings and the scanned set (planted)", () => {
  // Rows 10–11 apply only `in` their globs; DS-67 adds spellings to rows 3 and 10; ADR 0002 D2
  // scans tooling/, .github/ and the root config files besides apps/ and packages/.
  const logo = [
    `import Image from "${NEXT_IMAGE}";`,
    `import Legacy from "${LEGACY_IMAGE}";`,
    `const Lazy = await import("${NEXT_IMAGE}");`,
    "",
  ].join("\n");
  const nextConfig = `export default {\n  ${STANDALONE},\n  images: { ${LOADER}: "./l.ts" },\n};\n`;
  const root = plantTree({
    "apps/dashboard/src/logo.tsx": logo,
    "packages/ui/src/logo.tsx": `import Image from "${NEXT_IMAGE}";\n`,
    "apps/website/src/logo.tsx": logo,
    "apps/dashboard/next.config.ts": nextConfig,
    "apps/dashboard/src/config.ts": nextConfig,
    "packages/db/migrations/0002_scope.sql": `create table if not exists "public"."${INVOICES}" (id int);\n`,
    "tooling/gates.ts": `channel.on("${PG_CHANGES}");\n`,
    ".github/workflows/x.yml": `# ${PG_CHANGES}\n`,
    "package.json": manifest("nech", { scripts: { realtime: `echo ${PG_CHANGES}` } }),
    "turbo.json": `{\n  "globalEnv": ["${POSTMARK}API_TOKEN"]\n}\n`,
    "biome.json": `{\n  "files": { "includes": ["**/${PG_CHANGES}.ts"] }\n}\n`,
    "vitest.config.ts": `// ${PG_CHANGES}\n`,
    "README.md": `${PG_CHANGES}\n`,
  });
  const hits = scanNeverBuild(root, list).hits.map((h) => `${h.file}:${h.line} row ${h.rule.row}`);

  test("next/image, next/legacy/image and import(next/image) red in apps/dashboard and packages/ui", () => {
    expect(hits).toContain("apps/dashboard/src/logo.tsx:1 row 10");
    expect(hits).toContain("apps/dashboard/src/logo.tsx:2 row 10");
    expect(hits).toContain("apps/dashboard/src/logo.tsx:3 row 10");
    expect(hits).toContain("packages/ui/src/logo.tsx:1 row 10");
  });

  test("the same lines in apps/website stay green: row 10 applies only in its globs", () => {
    expect(hits.filter((h) => h.startsWith("apps/website/"))).toEqual([]);
  });

  test("standalone output and a loader file red in an app's next.config, and only there", () => {
    expect(hits).toContain("apps/dashboard/next.config.ts:2 row 11");
    expect(hits).toContain("apps/dashboard/next.config.ts:3 row 11");
    expect(hits.filter((h) => h.startsWith("apps/dashboard/src/config.ts"))).toEqual([]);
  });

  test("a quoted, if-not-exists out-of-scope table reds in a .sql file (row 3)", () => {
    expect(hits).toContain("packages/db/migrations/0002_scope.sql:1 row 3");
  });

  test("tooling/, .github/, the root package.json, turbo.json, biome.json and *.config.* are scanned; a root README is not", () => {
    expect(hits).toContain("tooling/gates.ts:1 row 9");
    expect(hits).toContain(".github/workflows/x.yml:1 row 9");
    expect(hits).toContain("package.json:5 row 9");
    expect(hits).toContain("turbo.json:2 row 6");
    expect(hits).toContain("biome.json:2 row 9");
    expect(hits).toContain("vitest.config.ts:1 row 9");
    expect(hits.filter((h) => h.startsWith("README.md"))).toEqual([]);
  });

  test("exactly the planted hits, nothing else", () => {
    expect(hits).toEqual([
      ".github/workflows/x.yml:1 row 9",
      "apps/dashboard/next.config.ts:2 row 11",
      "apps/dashboard/next.config.ts:3 row 11",
      "apps/dashboard/src/logo.tsx:1 row 10",
      "apps/dashboard/src/logo.tsx:2 row 10",
      "apps/dashboard/src/logo.tsx:3 row 10",
      "biome.json:2 row 9",
      "package.json:5 row 9",
      "packages/db/migrations/0002_scope.sql:1 row 3",
      "packages/ui/src/logo.tsx:1 row 10",
      "tooling/gates.ts:1 row 9",
      "turbo.json:2 row 6",
      "vitest.config.ts:1 row 9",
    ]);
  });
});

describe("kinds and the skipped set, clause by clause (planted)", () => {
  // ADR 0002 D2: node_modules, .next, .turbo, dist and bun.lock are skipped for every kind — a path
  // rule included — while the same spelling one directory over still reds (*.generated.ts and
  // ignored output are planted above).
  test("the skipped set holds no hit of any kind; the same spelling outside it reds", () => {
    const root = plantTree({
      "apps/dashboard/.next/server/page.js": `"${PG_CHANGES}"\n`,
      "apps/api/.turbo/turbo-test.log": `${PG_CHANGES}\n`,
      "packages/ui/dist/index.js": `"${PG_CHANGES}"\n`,
      "packages/ui/node_modules/x/index.js": `"${PG_CHANGES}"\n`,
      "apps/api/bun.lock": `"${PG_CHANGES}"\n`,
      "apps/dashboard/.next/railway.json": "{}\n",
      "apps/api/.turbo/railway.json": "{}\n",
      "packages/ui/dist/railway.json": "{}\n",
      "node_modules/x/railway.json": "{}\n",
      "apps/api/src/live.ts": `"${PG_CHANGES}"\n`,
    });
    const hits = scanNeverBuild(root, list).hits.map(
      (h) => `${h.file}:${h.line} row ${h.rule.row}`,
    );
    expect(hits).toEqual(["apps/api/src/live.ts:1 row 9"]);
  });

  test("path: a directory glob reports the directory once, however many files it holds", () => {
    const root = plantTree({
      "apps/worker/src/a.ts": "export {};\n",
      "apps/worker/src/b.ts": "export {};\n",
      "apps/worker/package.json": manifest("@nech/worker", {}),
    });
    const r = rule(list, "path", (x) => x.pattern === "apps/worker/**");
    expect(report(scanNeverBuild(root, list).hits)).toEqual([
      `apps/worker:0: path apps/worker/** — row 2: ${r.reason}`,
    ]);
  });

  test("a rule's regex flags apply: an upper-case decimal column reds under row 8's /i", () => {
    const root = plantTree({
      "packages/db/migrations/0003_upper.sql": `ALTER TABLE t ADD amount ${DECIMAL.toUpperCase()};\n`,
    });
    const hits = scanNeverBuild(root, list).hits.map(
      (h) => `${h.file}:${h.line} row ${h.rule.row}`,
    );
    expect(hits).toEqual(["packages/db/migrations/0003_upper.sql:1 row 8"]);
  });

  // ADR 0002 D2: `code` applies to every scanned file, whatever its type — a .sql file included, so
  // row 1's tenancy spellings (code lines only) red in a schema file — and `sql` to every *.sql file,
  // not only migrations; an `in` glob's `*` takes any extension, so next.config.mjs is an app's config.
  test("code reds in every scanned file whatever its type, sql in every .sql file, and an app's next.config.mjs is its config", () => {
    const root = plantTree({
      "packages/supabase/supabase/schemas/10_access.sql": `create table public.${SPACE_MEMBERS} (id uuid);\nalter table t add amount ${DECIMAL};\n`,
      "apps/website/next.config.mjs": `export default { ${STANDALONE} };\n`,
      "apps/api/scripts/a.js": `on("${PG_CHANGES}");\n`,
      "apps/api/scripts/b.mjs": `on("${PG_CHANGES}");\n`,
      "apps/api/scripts/c.cjs": `on("${PG_CHANGES}");\n`,
      "apps/dashboard/src/d.jsx": `on("${PG_CHANGES}");\n`,
      "apps/api/README.md": `${PG_CHANGES}\n`,
      "packages/ui/src/e.css": `/* ${PG_CHANGES} */\n`,
      "apps/website/public/f.html": `<!-- ${PG_CHANGES} -->\n`,
      "apps/api/fly.toml": `# ${PG_CHANGES}\n`,
      "packages/db/g.yaml": `# ${PG_CHANGES}\n`,
      "tooling/h.sh": `# ${PG_CHANGES}\n`,
      "apps/api/Dockerfile": `# ${PG_CHANGES}\n`,
    });
    const hits = scanNeverBuild(root, list).hits.map(
      (h) => `${h.file}:${h.line} ${h.rule.kind} row ${h.rule.row}`,
    );
    expect(hits).toEqual([
      "apps/api/Dockerfile:1 code row 9",
      "apps/api/README.md:1 code row 9",
      "apps/api/fly.toml:1 code row 9",
      "apps/api/scripts/a.js:1 code row 9",
      "apps/api/scripts/b.mjs:1 code row 9",
      "apps/api/scripts/c.cjs:1 code row 9",
      "apps/dashboard/src/d.jsx:1 code row 9",
      "apps/website/next.config.mjs:1 code row 11",
      "apps/website/public/f.html:1 code row 9",
      "packages/db/g.yaml:1 code row 9",
      "packages/supabase/supabase/schemas/10_access.sql:1 code row 1",
      "packages/supabase/supabase/schemas/10_access.sql:2 sql row 8",
      "packages/ui/src/e.css:1 code row 9",
      "tooling/h.sh:1 code row 9",
    ]);
  });

  test("dep: a package.json that is not JSON fails the scan, naming it", () => {
    const root = plantTree({ "apps/api/package.json": '{ "name": \n' });
    expect(() => scanNeverBuild(root, list)).toThrow(
      "never-build: apps/api/package.json is not valid JSON",
    );
  });
});

describe("allow", () => {
  const root = plantTree({
    "apps/dashboard/src/allowed.ts": `channel.on("${PG_CHANGES}");\n`,
    "apps/dashboard/src/other.ts": `channel.on("${PG_CHANGES}");\n`,
  });

  test("an allow line silences exactly its own file; the same spelling elsewhere still reds", () => {
    const withAllow = parseNeverBuild(
      `${listText}\nallow apps/dashboard/src/allowed.ts ${PG_CHANGES} | planted control for row 9\n`,
    );
    const result = scanNeverBuild(root, withAllow);
    expect(result.hits.map((h) => `${h.file}:${h.line}`)).toEqual([
      "apps/dashboard/src/other.ts:1",
    ]);
    expect(result.silenced.map((h) => `${h.file}:${h.line}`)).toEqual([
      "apps/dashboard/src/allowed.ts:1",
    ]);
    expect(result.unusedAllows).toEqual([]);
  });

  test("an allow pattern matching the hit silences it as the rule's own spelling does", () => {
    const withAllow = parseNeverBuild(
      `${listText}\nallow apps/dashboard/src/allowed.ts /${PG_CHANGES}/i | planted control for row 9\n`,
    );
    const result = scanNeverBuild(root, withAllow);
    expect(result.hits.map((h) => h.file)).toEqual(["apps/dashboard/src/other.ts"]);
  });

  // A path hit's text is the directory and a @scope/* hit's is the package, neither of which the
  // pattern matches as text: the allow names the rule's own spelling instead.
  test("an allow naming a path or @scope/* rule's own spelling silences its hit", () => {
    const planted = plantTree({
      "apps/worker/src/index.ts": "export {};\n",
      "packages/shell/package.json": manifest("@nech/shell", {
        optionalDependencies: { "@tauri-apps/api": "2.0.0" },
      }),
    });
    const withAllow = parseNeverBuild(
      [
        listText,
        "allow apps/worker/** apps/worker/** | planted control for row 2",
        "allow packages/shell/package.json @tauri-apps/* | planted control for row 4",
        "",
      ].join("\n"),
    );
    const result = scanNeverBuild(planted, withAllow);
    expect(result.hits).toEqual([]);
    expect(result.silenced.map((h) => `${h.file}:${h.line}`)).toEqual([
      "apps/worker:0",
      "packages/shell/package.json:5",
    ]);
    expect(result.unusedAllows).toEqual([]);
  });

  // ADR 0002 D2: an allow is a glob *plus the pattern it may contain*, so it exempts its file for
  // that pattern only; D3 reports one line per hit, so a second spelling on the allowed line and a
  // third on the next still red.
  test("an allow silences only its own pattern: another spelling on the same line, or the next, still reds", () => {
    const planted = plantTree({
      "apps/api/src/live.ts": `channel.on("${PG_CHANGES}"); const app = new ${OPENAPI_HONO}();\n${REALTIME_HOOK}(id);\n`,
    });
    const withAllow = parseNeverBuild(
      `${listText}\nallow apps/api/src/live.ts ${PG_CHANGES} | planted control for row 9\n`,
    );
    const result = scanNeverBuild(planted, withAllow);
    const at = (h: Hit) => `${h.file}:${h.line} row ${h.rule.row} ${h.match}`;
    expect(result.hits.map(at)).toEqual([
      `apps/api/src/live.ts:1 row 13 ${OPENAPI_HONO}`,
      `apps/api/src/live.ts:2 row 9 ${REALTIME_HOOK}`,
    ]);
    expect(result.silenced.map(at)).toEqual([`apps/api/src/live.ts:1 row 9 ${PG_CHANGES}`]);
    expect(result.unusedAllows).toEqual([]);
  });

  test("an allow that silences nothing is reported", () => {
    const text = `${listText}\nallow apps/website/** ${PG_CHANGES} | nothing to silence\n`;
    const withAllow = parseNeverBuild(text);
    const result = scanNeverBuild(root, withAllow);
    const line = text.split("\n").length - 1;
    expect(result.unusedAllows.map((a) => formatUnusedAllow(a))).toEqual([
      `${LIST_FILE}:${line}: allow apps/website/** ${PG_CHANGES} — silences nothing; remove it`,
    ]);
  });
});

describe("symlinks", () => {
  // A tracked symlink is scanned through to its target, under the link's own path.
  test("a linked apps/*/next.config.ts reds as the app's config, under the link's path", () => {
    const root = plantTree({
      "packages/next-config/next.config.ts": `export default { ${STANDALONE} };\n`,
    });
    mkdirSync(join(root, "apps/dashboard"), { recursive: true });
    symlinkSync(
      "../../packages/next-config/next.config.ts",
      join(root, "apps/dashboard/next.config.ts"),
    );
    const r = rule(list, "code", (x) => x.row === 11 && x.pattern.includes("standalone"));
    expect(report(scanNeverBuild(root, list).hits)).toEqual([
      `apps/dashboard/next.config.ts:1: code ${r.pattern} — row 11: ${r.reason}`,
    ]);
  });

  test("a link out of the repository, or a dangling one, fails the scan naming it", () => {
    const outside = plantTree({ "shared.ts": `channel.on("${PG_CHANGES}");\n` });
    for (const target of [join(outside, "shared.ts"), "../missing.ts"]) {
      const root = plantTree({ "apps/dashboard/src/index.ts": "export {};\n" });
      symlinkSync(target, join(root, "apps/dashboard/src/realtime.ts"));
      expect(() => scanNeverBuild(root, list)).toThrow(
        `never-build: apps/dashboard/src/realtime.ts is a symlink to ${target}, not a regular file inside the repository, so it cannot be scanned`,
      );
    }
  });
});

describe("the command", () => {
  // `bun tooling/never-build.ts` scans the repository it sits in, so each run copies the module and
  // a list into a planted tree's tooling/ and runs that copy; its exit code is what a gate reads.
  function run(root: string, text = listText) {
    mkdirSync(join(root, "tooling"), { recursive: true });
    copyFileSync(join(REPO_ROOT, "tooling/never-build.ts"), join(root, "tooling/never-build.ts"));
    writeFileSync(join(root, LIST_FILE), text);
    return spawnSync(process.execPath, [join(root, "tooling/never-build.ts")], {
      cwd: root,
      encoding: "utf8",
      env: gitEnv(),
    });
  }

  test("a clean tree exits 0 and says so", () => {
    const result = run(plantTree({ "apps/api/src/index.ts": "export {};\n" }));
    expect(result.stdout).toBe(`never-build: ${list.rules.length} rules, clean\n`);
    expect(result.status).toBe(0);
  });

  test("a hit exits 1, printing the hit and no clean line", () => {
    const result = run(plantTree({ [RAILWAY]: "{}\n" }));
    const r = rule(list, "path", (x) => x.pattern === `**/${RAILWAY}`);
    expect(result.stdout).toBe(`${RAILWAY}:0: path **/${RAILWAY} — row 12: ${r.reason}\n`);
    expect(result.status).toBe(1);
  });

  test("an allow that silences nothing exits 1, naming its line", () => {
    const text = `${listText}\nallow apps/website/** ${PG_CHANGES} | nothing to silence\n`;
    const result = run(plantTree({}), text);
    const line = text.split("\n").length - 1;
    expect(result.stdout).toBe(
      `${LIST_FILE}:${line}: allow apps/website/** ${PG_CHANGES} — silences nothing; remove it\n`,
    );
    expect(result.status).toBe(1);
  });

  test("a malformed list line exits 1, naming its line", () => {
    const text = `${listText}\nfile apps/x | 2 reason\n`;
    const result = run(plantTree({}), text);
    const line = text.split("\n").indexOf("file apps/x | 2 reason") + 1;
    expect(result.stdout).toContain(
      `${LIST_FILE}:${line}: unknown kind "file" (path, dep, code, sql, allow)`,
    );
    expect(result.stdout).not.toContain("clean");
    expect(result.status).toBe(1);
  });

  test("a symlink it cannot scan exits 1, naming the link", () => {
    const outside = plantTree({ "shared.ts": "export {};\n" });
    const root = plantTree({ "apps/dashboard/src/index.ts": "export {};\n" });
    const target = join(outside, "shared.ts");
    symlinkSync(target, join(root, "apps/dashboard/src/realtime.ts"));
    const result = run(root);
    expect(result.stdout).toBe(
      `never-build: apps/dashboard/src/realtime.ts is a symlink to ${target}, not a regular file inside the repository, so it cannot be scanned\n`,
    );
    expect(result.status).toBe(1);
  });
});

describe("parser", () => {
  function problems(text: string): string[] {
    try {
      parseNeverBuild(text, "list.txt");
    } catch (e) {
      if (e instanceof NeverBuildParseError) return e.message.split("\n");
      throw e;
    }
    return [];
  }

  test("reads kinds, regexes with spaces and pipes, in-globs with braces, and comments", () => {
    const parsed = parseNeverBuild(
      [
        "# comment",
        "",
        "code /a (b|c) d/i in apps/{x,y}/**,packages/ui/** | 3 a reason | with a pipe",
        "dep @scope/* | 4 scoped",
        "path apps/thing/** | 5 a path",
        "allow tooling/** /a b/ | a reason",
      ].join("\n"),
    );
    expect(parsed.rules.map((r) => [r.kind, r.pattern, r.in, r.row, r.reason, r.line])).toEqual([
      ["code", "/a (b|c) d/i", ["apps/{x,y}/**", "packages/ui/**"], 3, "a reason | with a pipe", 3],
      ["dep", "@scope/*", null, 4, "scoped", 4],
      ["path", "apps/thing/**", null, 5, "a path", 5],
    ]);
    expect(parsed.allows).toEqual([
      { glob: "tooling/**", pattern: "/a b/", reason: "a reason", line: 6 },
    ]);
  });

  test("an unknown kind fails with its line number", () => {
    expect(problems("# header\nfile apps/x | 2 reason")).toEqual([
      'list.txt:2: unknown kind "file" (path, dep, code, sql, allow)',
    ]);
  });

  test("an allow without a reason fails", () => {
    expect(problems("allow tooling/** foo")).toEqual([
      "list.txt:1: allow without a reason: expected | <reason>",
    ]);
    expect(problems("allow tooling/** foo |   ")).toEqual(["list.txt:1: allow without a reason"]);
  });

  test("malformed lines fail, each with its line number, all reported together", () => {
    const lines = [
      "dep",
      `dep ${QUEUE_DEP}`,
      `dep ${QUEUE_DEP} | 2`,
      `dep ${QUEUE_DEP} | two reasons`,
      "dep Not A Name | 2 reason",
      "code /unterminated | 9 reason",
      "code /x/g | 9 reason",
      "code /(/ | 9 reason",
      "path /abs/** | 12 reason",
      "dep x in apps/** | 2 reason",
      "allow tooling/**",
      "code foo | 0 reason",
      "code /x/i| 9 reason",
      "path ./apps/** | 12 reason",
      "code foo in apps/**,,packages/** | 9 reason",
      "dep Upper | 2 reason",
    ];
    const got = problems(lines.join("\n"));
    expect(got).toHaveLength(lines.length);
    got.forEach((p, i) => {
      expect(p.startsWith(`list.txt:${i + 1}: `)).toBe(true);
    });
    expect(got[1]).toContain("expected | <row> <reason>");
    expect(got[5]).toContain("unterminated /regex/");
    expect(got[6]).toContain('regex flags "g"');
    expect(got[7]).toContain("invalid regex");
    expect(got[11]).toContain("is not an ADR 0002 D1 row");
    expect(got[12]).toContain("text directly after a /regex/");
    expect(got[13]).toContain("must be relative to the repository root");
    expect(got[14]).toContain('empty glob in "in"');
    expect(got[15]).toContain('"Upper" is not a package name or @scope/*');
  });
});

describe("report", () => {
  test("one line per hit: <file>:<line>: <kind> <pattern> — row <n>: <reason>", () => {
    const tiny = parseNeverBuild(
      `code ${PG_CHANGES} | 9 Broadcast-from-DB only\npath **/${RAILWAY} | 12 Fly and Vercel only\n`,
    );
    const root = plantTree({
      [RAILWAY]: "{}\n",
      "apps/a.ts": `\n\n// ${PG_CHANGES}\n`,
    });
    expect(report(scanNeverBuild(root, tiny).hits)).toEqual([
      `apps/a.ts:3: code ${PG_CHANGES} — row 9: Broadcast-from-DB only`,
      `${RAILWAY}:0: path **/${RAILWAY} — row 12: Fly and Vercel only`,
    ]);
  });

  // Two rules on one manifest line (a key and its npm: alias target) or one directory (two path
  // globs) are two hits, each its own line; the allow describe above holds the same for a code line.
  test("two rules on one manifest line or one directory each report", () => {
    const tiny = parseNeverBuild(
      [
        "path apps/worker/** | 2 Trigger.dev only",
        "path **/worker/** | 2 no worker anywhere",
        "dep openai | 7 Anthropic only",
        "dep @ai-sdk/openai | 7 Anthropic only, via the Gateway",
        "",
      ].join("\n"),
    );
    const root = plantTree({
      "apps/worker/src/index.ts": "export {};\n",
      "packages/ai/package.json": manifest("@nech/ai", {
        dependencies: { openai: "npm:@ai-sdk/openai@1.0.0" },
      }),
    });
    expect(report(scanNeverBuild(root, tiny).hits)).toEqual([
      "apps/worker:0: path apps/worker/** — row 2: Trigger.dev only",
      "apps/worker:0: path **/worker/** — row 2: no worker anywhere",
      "packages/ai/package.json:5: dep openai — row 7: Anthropic only",
      "packages/ai/package.json:5: dep @ai-sdk/openai — row 7: Anthropic only, via the Gateway",
    ]);
  });
});
