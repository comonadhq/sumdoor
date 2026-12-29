// Supabase layout (B02 Contracts › Layout, D22; › Bands and versions, programme §3 rules 3 and 8;
// › Roles and grants; ADR 0003 D5): `@sumdoor/supabase` declares the six db:* scripts; the project holds
// config.toml, schemas/, migrations/, tests/ and seed.sql; every SQL file under schemas/, migrations/
// and tests/ opens with a header naming its context, Block and band; schemas/ is DDL only and carries
// no password; a schema file is `NN_<name>.sql` and a band 00–09 one is one of the ten the brief
// names; a migration is `<14 digits>_<name>.sql`, opens with `-- stack lane: <key>` and takes that
// lane's minute decade with seconds 00, and no two share a version; no migration mentions a password;
// seed.sql gives a local password to the two login roles, sumdoor_api and sumdoor_jobs, each its own name,
// and to no other role; no seed file a stack loads writes a table of MIGRATION_ONLY_TABLES;
// a test file is `<name>.test.sql`; pgTAP is test-only: no schema or migration creates it, and every
// test file creates it inside its own BEGIN … ROLLBACK; every schema and extension schemas/ declares
// is created by a migration, and a migration whose header says `Hand-written from schemas/<file>`
// holds exactly that file's statements, while every schema file that holds a statement is named by
// such a header, so the rule cannot lapse by a header going missing (the local `db diff` never
// reads schemas/, so the migrations are written by hand from it). B02/S4's schema:drift compares
// what the two build, through the database, and both rules stay beside it (DS-112): it gives no
// statement for a `create extension` or for the `create schema` of `private` or `util` on one side
// only, for the order of a table's columns or for a statement that changes nothing in the catalog,
// and it does not see a missing header, all of which these rules hold.
// B03/S1's docs:check legs (migration versions, lane ranges) take over the version and band rules
// when they land.
import { describe, expect, test } from "bun:test";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { LANE_MINUTES } from "./seed-reference";
import { parseLane } from "./stack/lanes";

const PACKAGE = resolve(import.meta.dir, "../packages/supabase");

// Source: docs/product/blocks/B02.md, Contracts › Layout.
const SCRIPTS = ["db:start", "db:stop", "db:reset", "db:seed", "db:types", "db:test"];
const REQUIRED = [
  "supabase/config.toml",
  "supabase/schemas",
  "supabase/migrations",
  "supabase/tests",
  "supabase/seed.sql",
];
// Source: docs/product/blocks/B02.md, Contracts › Bands and versions.
export const SPINE_FILES: ReadonlySet<string> = new Set([
  "00_extensions.sql",
  "01_schemas_roles.sql",
  "02_currencies.sql",
  "03_users.sql",
  "04_spaces.sql",
  "05_private_helpers.sql",
  "06_private_platform.sql",
  "07_private_credentials.sql",
  "08_functions.sql",
  "09_realtime.sql",
]);
// Source: docs/product/blocks/B02.md, Contracts › Roles and grants; docs/DEPLOYMENT.md §5.5.
export const LOCAL_PASSWORDS: Readonly<Record<string, string>> = {
  sumdoor_api: "sumdoor_api",
  sumdoor_jobs: "sumdoor_jobs",
};
// Source: B02 Contracts › `currencies`, `countries`; B10 Contracts › Reference files and the
// generator; ADR 0003 D1; ADR 0012 D1.
export const MIGRATION_ONLY_TABLES: readonly string[] = [
  "currencies",
  "countries",
  "country_profiles",
  "account_kind_labels",
  "account_wrappers",
  "tax_rules",
  "category_mappings",
  "import_presets",
];
const HEADER = /^-- Context: .+ · Block: B\d{2}[a-z]?(?:\/S\d+[a-z]?)? · Band: \d{2}–\d{2}(?:\s|$)/;
const MIGRATION = /^(\d{12})(\d{2})_[a-z0-9_]+\.sql$/;
const LANE_HEADER = /^-- stack lane: ([a-z]+)$/;
const SCHEMA_FILE = /^(\d{2})_[a-z0-9_]+\.sql$/;
const TEST_FILE = /^[a-z0-9_]+\.test\.sql$/;
const DML = new Set(["insert", "update", "delete", "merge", "copy", "truncate"]);
const PGTAP = /\bcreate\s+extension\s+(?:if\s+not\s+exists\s+)?"?pgtap"?/i;
const PASSWORD = /\bpassword\b/i;
const ALTER_PASSWORD =
  /^alter\s+(?:role|user)\s+"?([a-z_][a-z0-9_]*)"?\s+(?:with\s+)?(?:encrypted\s+)?password\s+'((?:[^']|'')*)'$/i;
const HAND_WRITTEN =
  /\bHand-written from (schemas\/\d{2}_[a-z0-9_]+\.sql(?: and schemas\/\d{2}_[a-z0-9_]+\.sql)*)/;

// A statement that writes rows of `table`, wherever it sits: at the top level or inside a DO body.
function writes(table: string): RegExp {
  return new RegExp(
    `\\b(?:insert\\s+into|update|delete\\s+from|merge\\s+into|truncate(?:\\s+table)?|copy)\\s+` +
      `(?:only\\s+)?(?:"?public"?\\.)?"?${table}"?(?![a-z0-9_])`,
    "i",
  );
}

// SQL split into statements: comments dropped; string literals, quoted identifiers and dollar-quoted
// bodies kept whole, so a `;` inside one never ends a statement.
export function sqlStatements(source: string): string[] {
  const statements: string[] = [];
  let current = "";
  let i = 0;
  const push = () => {
    const text = current.trim();
    if (text) statements.push(text);
    current = "";
  };
  while (i < source.length) {
    const rest = source.slice(i, i + 2);
    if (rest === "--") {
      const end = source.indexOf("\n", i);
      i = end === -1 ? source.length : end;
      continue;
    }
    if (rest === "/*") {
      const end = source.indexOf("*/", i + 2);
      i = end === -1 ? source.length : end + 2;
      current += " ";
      continue;
    }
    const ch = source.charAt(i);
    if (ch === "'" || ch === '"') {
      let j = i + 1;
      while (j < source.length) {
        if (source.charAt(j) === ch) {
          if (source.charAt(j + 1) === ch) {
            j += 2;
            continue;
          }
          break;
        }
        j += 1;
      }
      current += source.slice(i, j + 1);
      i = j + 1;
      continue;
    }
    if (ch === "$") {
      const tag = /^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/.exec(source.slice(i))?.[0];
      if (tag) {
        const end = source.indexOf(tag, i + tag.length);
        const stop = end === -1 ? source.length : end + tag.length;
        current += source.slice(i, stop);
        i = stop;
        continue;
      }
    }
    if (ch === ";") {
      push();
      i += 1;
      continue;
    }
    current += ch;
    i += 1;
  }
  push();
  return statements;
}

function sqlFiles(dir: string): string[] {
  return existsSync(dir)
    ? readdirSync(dir)
        .filter((name) => name.endsWith(".sql"))
        .sort()
    : [];
}

function leadingComments(source: string): string[] {
  const lines: string[] = [];
  for (const line of source.split("\n")) {
    if (!line.startsWith("--")) break;
    lines.push(line);
  }
  return lines;
}

function checkPackage(root: string, problems: string[]): void {
  let manifest: unknown;
  try {
    manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  } catch {
    problems.push("package.json: not readable as JSON");
    return;
  }
  const record = (manifest ?? {}) as { name?: unknown; scripts?: Record<string, unknown> };
  if (record.name !== "@sumdoor/supabase") {
    problems.push(`package.json: name is ${JSON.stringify(record.name)}, not "@sumdoor/supabase"`);
  }
  for (const script of SCRIPTS) {
    const command = record.scripts?.[script];
    if (typeof command !== "string" || !command.trim()) {
      problems.push(`package.json: script ${script} is missing`);
    }
  }
  for (const path of REQUIRED) {
    if (!existsSync(join(root, path))) problems.push(`${path} is missing`);
  }
}

function checkHeaders(root: string, problems: string[]): void {
  for (const dir of ["schemas", "migrations", "tests"]) {
    for (const name of sqlFiles(join(root, "supabase", dir))) {
      const source = readFileSync(join(root, "supabase", dir, name), "utf8");
      if (!leadingComments(source).some((line) => HEADER.test(line))) {
        problems.push(`supabase/${dir}/${name}: header does not name its context, Block and band`);
      }
    }
  }
}

function checkSchemas(root: string, problems: string[]): void {
  const dir = join(root, "supabase", "schemas");
  for (const name of sqlFiles(dir)) {
    const where = `supabase/schemas/${name}`;
    const band = SCHEMA_FILE.exec(name)?.[1];
    if (band === undefined) problems.push(`${where}: not named NN_<name>.sql`);
    else if (Number(band) <= 9 && !SPINE_FILES.has(name)) {
      problems.push(`${where}: band 00–09 holds only the files B02 names`);
    }
    for (const statement of sqlStatements(readFileSync(join(dir, name), "utf8"))) {
      const head = /^[a-z]+/i.exec(statement)?.[0].toLowerCase() ?? "";
      if (
        name !== "09_realtime.sql" &&
        /^create\s+(?:or\s+replace\s+)?function\s+private\s*\.\s*broadcast_space_change\s*\(/i.test(
          statement.replaceAll('"', ""),
        )
      ) {
        problems.push(`${where}: only 09_realtime.sql may declare private.broadcast_space_change`);
      }
      if (DML.has(head)) problems.push(`${where}: \`${head}\` statement; schemas/ is DDL only`);
      if (PGTAP.test(statement)) problems.push(`${where}: creates pgtap, which is test-only`);
      if (PASSWORD.test(statement)) problems.push(`${where}: a statement mentions a password`);
    }
  }
}

function checkMigrations(root: string, problems: string[]): void {
  const dir = join(root, "supabase", "migrations");
  const versions = new Map<string, string>();
  for (const name of sqlFiles(dir)) {
    const where = `supabase/migrations/${name}`;
    const source = readFileSync(join(dir, name), "utf8");
    if (PASSWORD.test(source)) problems.push(`${where}: mentions a password`);
    if (sqlStatements(source).some((statement) => PGTAP.test(statement))) {
      problems.push(`${where}: creates pgtap, which is test-only`);
    }
    const match = MIGRATION.exec(name);
    if (!match) {
      problems.push(`${where}: not named <14-digit version>_<name>.sql`);
      continue;
    }
    const [, head = "", seconds = ""] = match;
    const version = head + seconds;
    const other = versions.get(version);
    if (other) problems.push(`${where}: shares version ${version} with ${other}`);
    versions.set(version, name);
    const lane = parseLane(LANE_HEADER.exec(source.split("\n")[0] ?? "")?.[1] ?? "");
    if (!lane.ok) {
      problems.push(`${where}: first line is not \`-- stack lane: <a|b|c|ops>\``);
      continue;
    }
    if (Math.floor(Number(head.slice(10, 12)) / 10) !== LANE_MINUTES[lane.lane]) {
      problems.push(`${where}: minute ${head.slice(10, 12)} is outside lane ${lane.lane}'s decade`);
    }
    if (seconds !== "00") problems.push(`${where}: seconds ${seconds}, not 00`);
  }
}

function checkLoadedSeeds(root: string, problems: string[]): void {
  const lanes = sqlFiles(join(root, "supabase/seed/lanes")).map((name) => `seed/lanes/${name}`);
  for (const file of ["seed.sql", ...lanes, "seed/screenshots.sql"]) {
    const path = join(root, "supabase", file);
    if (!existsSync(path)) continue;
    for (const statement of sqlStatements(readFileSync(path, "utf8"))) {
      for (const table of MIGRATION_ONLY_TABLES) {
        if (writes(table).test(statement)) {
          problems.push(`supabase/${file}: writes ${table}, which only a migration writes`);
        }
      }
    }
  }
}

function checkSeed(root: string, problems: string[]): void {
  const path = join(root, "supabase", "seed.sql");
  if (!existsSync(path)) return;
  const set = new Map<string, string>();
  for (const statement of sqlStatements(readFileSync(path, "utf8"))) {
    if (!PASSWORD.test(statement)) continue;
    const match = ALTER_PASSWORD.exec(statement.replace(/\s+/g, " "));
    if (!match) {
      problems.push(
        `supabase/seed.sql: a password statement that is not alter role … password '…'`,
      );
      continue;
    }
    set.set(match[1] ?? "", (match[2] ?? "").replaceAll("''", "'"));
  }
  for (const [role, password] of Object.entries(LOCAL_PASSWORDS)) {
    if (set.get(role) !== password) {
      problems.push(`supabase/seed.sql: ${role} does not get its local password '${password}'`);
    }
  }
  for (const role of set.keys()) {
    if (!(role in LOCAL_PASSWORDS)) {
      problems.push(`supabase/seed.sql: ${role} gets a password; only the login roles do`);
    }
  }
}

// `create schema` and `create extension` as written by hand or emitted by `db diff`: case, quotes,
// spacing, `if not exists`, a pinned `version` and `cascade` aside.
function objectStatement(statement: string): string | null {
  const text = statement
    .toLowerCase()
    .replaceAll('"', "")
    .replace(/\s+/g, " ")
    .replace(/ if not exists/, "")
    .replace(/ version \S+| cascade$/g, "");
  return /^create (?:schema|extension) /.test(text) ? text : null;
}

function checkMirrored(root: string, problems: string[]): void {
  const migrations = new Set<string>();
  const dir = join(root, "supabase", "migrations");
  for (const name of sqlFiles(dir)) {
    for (const statement of sqlStatements(readFileSync(join(dir, name), "utf8"))) {
      const object = objectStatement(statement);
      if (object) migrations.add(object);
    }
  }
  const schemas = join(root, "supabase", "schemas");
  for (const name of sqlFiles(schemas)) {
    for (const statement of sqlStatements(readFileSync(join(schemas, name), "utf8"))) {
      const object = objectStatement(statement);
      if (object && !migrations.has(object)) {
        problems.push(`supabase/schemas/${name}: \`${object}\` has no migration`);
      }
    }
  }
}

// A migration whose header says `Hand-written from schemas/<a>.sql [and schemas/<b>.sql]` holds
// exactly those files' statements, in their order, comments and whitespace aside. It compares the
// two as text, beside B02/S4's schema:drift, which compares what they build (DS-112): this rule
// reports a `create extension`, the `create schema` of `private` or `util`, a `revoke` of what was
// never granted or a grant the default privileges already made on one side only, and two columns
// declared in another order, and check 1 gives no statement for any of them.
// Every schema file that holds a statement is claimed by such a header (B02's session log,
// S2 → S3), so a migration that loses its header reds instead of leaving its schema file unchecked.
const IMPORT_START_MIGRATION = "20261228142000_import_started_at.sql";
const REALTIME_MIGRATION = "20261229000400_realtime_key_only.sql";
const INBOX_MIGRATION = "20261228130000_inbox_address_reservations.sql";
const RENAME_MIGRATION = "20261201000000_rename_to_sumdoor.sql";
const COMMENT_TARGET = /^(comment on (?:schema|table|column|function) [^\s]+)\s+is\s+/i;

function renameMigrationOverlay(
  dir: string,
  statements: (path: string) => string[],
): {
  readonly comments: ReadonlyMap<string, string>;
  readonly apiKeysPrefixDefault: string | undefined;
} {
  const path = join(dir, RENAME_MIGRATION);
  const comments = new Map<string, string>();
  let apiKeysPrefixDefault: string | undefined;
  if (!existsSync(path)) return { comments, apiKeysPrefixDefault };
  for (const statement of statements(path)) {
    const commentMatch = COMMENT_TARGET.exec(statement);
    if (commentMatch?.[1] !== undefined) {
      comments.set(commentMatch[1].toLowerCase(), statement);
      continue;
    }
    const defaultMatch =
      /^alter table private\.api_keys alter column prefix set default ('[^']+')$/i.exec(statement);
    if (defaultMatch?.[1] !== undefined) {
      apiKeysPrefixDefault = defaultMatch[1];
    }
  }
  return { comments, apiKeysPrefixDefault };
}

function projectPreRenameStatement(
  statement: string,
  overlay: ReturnType<typeof renameMigrationOverlay>,
): string {
  const commentMatch = COMMENT_TARGET.exec(statement);
  if (commentMatch?.[1] !== undefined) {
    const updated = overlay.comments.get(commentMatch[1].toLowerCase());
    if (updated !== undefined) return updated;
  }
  if (/^(?:grant|revoke)\b/i.test(statement)) {
    return statement.replace(/\bnech_(api|service|jobs)\b/g, "sumdoor_$1");
  }
  if (
    overlay.apiKeysPrefixDefault !== undefined &&
    /^create table private\.api_keys\b/i.test(statement)
  ) {
    return statement.replace(
      /\bprefix text not null default 'nech_pat_'/,
      `prefix text not null default ${overlay.apiKeysPrefixDefault}`,
    );
  }
  return statement;
}

const SPACE_SERVICE_UPDATE = /^grant update \([^)]+\) on table public\.spaces to sumdoor_service$/;

// ADR 0031 replaces the Space grant and triggers in the same transaction as the backfill.
// Compare each replacement at its original declaration, leaving all other DDL in order.
function inboxAmendments(statements: string[], problems: string[]) {
  const replacements = new Map<string, string>();
  const spaceUpdates: string[] = [];
  const ddl: string[] = [];
  let backfills = 0;
  for (const statement of statements) {
    if (
      statement === "revoke update on table public.spaces from sumdoor_service" ||
      SPACE_SERVICE_UPDATE.test(statement)
    ) {
      spaceUpdates.push(statement);
      continue;
    }
    if (statement.startsWith("do $backfill$ ")) {
      if (
        !statement.includes(
          "perform set_config('lock_timeout', '5s', true); lock table auth.users, public.spaces in share row exclusive mode;",
        )
      ) {
        problems.push(
          `${INBOX_MIGRATION}: set a local five-second timeout before the backfill lock`,
        );
      }
      backfills++;
      continue;
    }
    if (statement.startsWith("create function private.allocate_inbox_slug()") && backfills !== 1) {
      problems.push(`${INBOX_MIGRATION}: backfill must precede the allocator`);
    }
    const declaration = statement.replace(/^create or replace function /, "create function ");
    const target =
      /^(create function private\.(?:handle_new_user|spaces_created_activity|broadcast_space_change)\(\)|comment on function private\.spaces_created_activity\(\)) /.exec(
        declaration,
      )?.[1];
    if (
      target === undefined ||
      replacements.has(target) ||
      (declaration === statement && !target.startsWith("comment"))
    ) {
      ddl.push(statement);
    } else {
      replacements.set(target, declaration);
    }
  }
  if (backfills !== 1 || replacements.size !== 4) {
    problems.push(
      `${INBOX_MIGRATION}: expected one backfill, three trigger replacements and one comment`,
    );
  }
  return { ddl, replacements, spaceUpdates };
}

function realtimeAmendments(statements: string[]) {
  const target = "private.broadcast_space_change()";
  const [body, comment, revoke] = statements;
  if (
    statements.length !== 3 ||
    !body?.startsWith(`create or replace function ${target} `) ||
    !comment?.startsWith(`comment on function ${target} is `) ||
    revoke !== `revoke all on function ${target} from public`
  ) {
    return undefined;
  }
  return new Map([
    [`create function ${target}`, body.replace(/^create or replace /, "create ")],
    [`comment on function ${target}`, comment],
  ]);
}

function checkHandWritten(root: string, problems: string[]): void {
  const dir = join(root, "supabase", "migrations");
  const statements = (path: string): string[] =>
    sqlStatements(readFileSync(path, "utf8")).map((statement) => statement.replace(/\s+/g, " "));
  const overlay = renameMigrationOverlay(dir, statements);
  const importStart = join(dir, IMPORT_START_MIGRATION);
  const columnGrants =
    existsSync(importStart) &&
    statements(importStart).includes(
      "revoke insert, update on table public.import_batches from authenticated",
    );
  const inboxPath = join(dir, INBOX_MIGRATION);
  const inbox = inboxAmendments(existsSync(inboxPath) ? statements(inboxPath) : [], problems);
  const realtimePath = join(dir, REALTIME_MIGRATION);
  const realtime = realtimeAmendments(existsSync(realtimePath) ? statements(realtimePath) : []);
  if (!realtime) {
    problems.push(
      `${REALTIME_MIGRATION}: expected a trigger replacement, comment and public revoke`,
    );
  }
  const replacements = new Map([...inbox.replacements, ...(realtime ?? [])]);
  const claimed = new Set<string>();
  for (const name of sqlFiles(dir)) {
    const header = leadingComments(readFileSync(join(dir, name), "utf8"))
      .map((line) => line.replace(/^--\s?/, ""))
      .join(" ");
    const claim = HAND_WRITTEN.exec(header)?.[1];
    if (claim === undefined) continue;
    const where = `supabase/migrations/${name}`;
    const declared: string[] = [];
    let missing = false;
    for (const file of claim.split(" and ")) {
      claimed.add(file);
      const path = join(root, "supabase", file);
      if (existsSync(path)) declared.push(...statements(path));
      else {
        problems.push(`${where}: says it is hand-written from ${file}, which is missing`);
        missing = true;
      }
    }
    if (missing) continue;
    const applied =
      name === INBOX_MIGRATION
        ? inbox.ddl
        : statements(join(dir, name)).flatMap((stmt) => {
            const current =
              name < RENAME_MIGRATION ? projectPreRenameStatement(stmt, overlay) : stmt;
            if (
              columnGrants &&
              name === "20261129000100_import_batches.sql" &&
              current ===
                "grant select, insert, update on table public.import_batches to authenticated, sumdoor_service, sumdoor_jobs"
            )
              return [
                "grant select on table public.import_batches to authenticated",
                "grant select, insert, update on table public.import_batches to sumdoor_service, sumdoor_jobs",
              ];
            if (name < INBOX_MIGRATION && SPACE_SERVICE_UPDATE.test(current))
              return inbox.spaceUpdates;
            for (const [target, replacement] of replacements) {
              if (current.startsWith(target + " ")) return replacement;
            }
            return current;
          });
    const length = Math.max(applied.length, declared.length);
    for (let i = 0; i < length; i += 1) {
      if (applied[i] === declared[i]) continue;
      const text = (applied[i] ?? declared[i] ?? "").slice(0, 80);
      problems.push(`${where}: statement ${i + 1} is not the one in ${claim}: \`${text}\``);
      break;
    }
  }
  const schemas = join(root, "supabase", "schemas");
  for (const name of sqlFiles(schemas)) {
    if (claimed.has(`schemas/${name}`)) continue;
    if (statements(join(schemas, name)).length === 0) continue;
    problems.push(`supabase/schemas/${name}: no migration says it is hand-written from it`);
  }
}

function checkTests(root: string, problems: string[]): void {
  const dir = join(root, "supabase", "tests");
  for (const name of sqlFiles(dir)) {
    if (!TEST_FILE.test(name)) problems.push(`supabase/tests/${name}: not named <name>.test.sql`);
    const statements = sqlStatements(readFileSync(join(dir, name), "utf8")).map((s) =>
      s.toLowerCase(),
    );
    const begin = statements.findIndex((s) => s === "begin" || s === "begin transaction");
    const pgtap = statements.findIndex((s) => PGTAP.test(s));
    if (begin === -1 || pgtap < begin || statements.at(-1) !== "rollback") {
      problems.push(`supabase/tests/${name}: pgtap is not created inside BEGIN … ROLLBACK`);
    }
  }
}

export function checkLayout(root: string): string[] {
  const problems: string[] = [];
  checkPackage(root, problems);
  checkHeaders(root, problems);
  checkSchemas(root, problems);
  checkMigrations(root, problems);
  checkLoadedSeeds(root, problems);
  checkSeed(root, problems);
  checkTests(root, problems);
  checkMirrored(root, problems);
  checkHandWritten(root, problems);
  return problems;
}

// A scratch copy of packages/supabase (no node_modules) with one file rewritten; the rewrite must
// change the file, so a planted control can never pass by matching nothing.
function plantedCopy(path: string, rewrite: (source: string) => string): string[] {
  const root = mkdtempSync(join(tmpdir(), "sumdoor-supabase-layout-"));
  try {
    cpSync(PACKAGE, root, {
      recursive: true,
      filter: (source) => !source.split("/").includes("node_modules"),
    });
    const file = join(root, path);
    const before = existsSync(file) ? readFileSync(file, "utf8") : "";
    const after = rewrite(before);
    if (after === before) throw new Error(`planted: ${path} unchanged`);
    writeFileSync(file, after);
    return checkLayout(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const ROLES = "supabase/migrations/20261009100100_roles_grants.sql";
const BASE = "supabase/migrations/20261009100000_base_schemas.sql";

describe("sqlStatements", () => {
  test("keeps a `;` inside strings, quoted names and dollar bodies, and drops comments", () => {
    expect(
      sqlStatements(
        "create function f() returns void language sql as $f$ insert into t values (';'); $f$; -- x;\n" +
          "comment on table \"a;b\" is 'it''s; fine'; /* y; */ select 1",
      ),
    ).toEqual([
      "create function f() returns void language sql as $f$ insert into t values (';'); $f$",
      "comment on table \"a;b\" is 'it''s; fine'",
      "select 1",
    ]);
  });
});

describe("supabase layout", () => {
  test("packages/supabase holds the Layout, Bands and versions, and password rules", () => {
    expect(checkLayout(PACKAGE)).toEqual([]);
  });

  test("planted: a two-line migration header with the lane, the context and the claim passes (ADR 0025 D3)", () => {
    const fourLines =
      "-- stack lane: ops\n-- Context: Access · Block: B02/S2 · Band: 00–09\n" +
      "-- Hand-written from schemas/03_users.sql and schemas/04_spaces.sql, because the local `db diff`\n" +
      "-- never reads schemas/ (AGENTS.md §9); B02/S4's schema-drift check proves the two agree.\n";
    const twoLines =
      "-- stack lane: ops\n-- Context: Access · Block: B02/S2 · Band: 00–09 · " +
      "Hand-written from schemas/03_users.sql and schemas/04_spaces.sql\n";
    expect(
      plantedCopy("supabase/migrations/20261009100400_users_spaces.sql", (s) =>
        s.replace(fourLines, twoLines),
      ),
    ).toEqual([]);
  });

  const reds: [string, string, (source: string) => string, string][] = [
    [
      "[control:RT-BODY] the replacement accepts extra arguments",
      `supabase/migrations/${REALTIME_MIGRATION}`,
      (s) => s.replace("tg_nargs > 2", "tg_nargs > 3"),
      "20261009100900_realtime.sql: statement 1",
    ],
    [
      "[control:RT-COMMENT] the function comment differs from its replacement",
      "supabase/schemas/09_realtime.sql",
      (s) => s.replace("Other modes", "Unknown modes"),
      "20261009100900_realtime.sql: statement 2",
    ],
    [
      "[control:RT-REVOKE] the migration omits the public revoke",
      `supabase/migrations/${REALTIME_MIGRATION}`,
      (s) => s.replace("revoke all on function private.broadcast_space_change() from public;", ""),
      "expected a trigger replacement, comment and public revoke",
    ],
    [
      "[control:RT-OWNER] a second schema file replaces the trigger",
      "supabase/schemas/65_inbox_items.sql",
      () =>
        "create or replace function private.broadcast_space_change() returns trigger language plpgsql as $$ begin return null; end $$;",
      "only 09_realtime.sql may declare private.broadcast_space_change",
    ],
    [
      "[control:B11-LAYOUT] the caller keeps table writes after the import start column arrives",
      `supabase/migrations/${IMPORT_START_MIGRATION}`,
      (s) =>
        s.replace("revoke insert, update on table public.import_batches from authenticated;", ""),
      "20261129000100_import_batches.sql: statement",
    ],
    [
      "the import schema restores table writes for the caller",
      "supabase/schemas/18_import_batches.sql",
      (s) =>
        s.replace(
          "grant select on table public.import_batches",
          "grant select, update on table public.import_batches",
        ),
      "20261129000100_import_batches.sql: statement",
    ],
    [
      "[control:T42-LAYOUT] creation trigger differs from its replacement",
      `supabase/migrations/${INBOX_MIGRATION}`,
      (s) => s.replace("'{}'::jsonb, new.id::text", "'null'::jsonb, new.id::text"),
      "20261224190000_space_created_activity.sql: statement",
    ],
    [
      "the service keeps direct access to the Inbox columns",
      `supabase/migrations/${INBOX_MIGRATION}`,
      (s) => s.replace("revoke update on table public.spaces from sumdoor_service;", ""),
      "20261009100400_users_spaces.sql: statement",
    ],
    [
      "the backfill waits indefinitely for a lock",
      `supabase/migrations/${INBOX_MIGRATION}`,
      (s) => s.replace("perform set_config('lock_timeout', '5s', true);", ""),
      "set a local five-second timeout before the backfill lock",
    ],
    [
      "allocator installed without its backfill",
      `supabase/migrations/${INBOX_MIGRATION}`,
      (s) => s.replace(/do \$backfill\$[^]*?\$backfill\$;/, ""),
      "backfill must precede the allocator",
    ],
    [
      "a db:* script dropped",
      "package.json",
      (s) => s.replace(/\s*"db:types": "[^"]*",/, ""),
      "script db:types is missing",
    ],
    [
      "a migration header without its band",
      BASE,
      (s) => s.replace(" · Band: 00–09", ""),
      "header does not name its context, Block and band",
    ],
    [
      "a test header without its band",
      "supabase/tests/roles.test.sql",
      (s) => s.replace(" · Band: 00–09", ""),
      "roles.test.sql: header",
    ],
    [
      "reference data in schemas/",
      "supabase/schemas/00_extensions.sql",
      (s) => `${s}\ninsert into extensions.x values (1);\n`,
      "`insert` statement; schemas/ is DDL only",
    ],
    [
      "a schema file off the NN_<name>.sql form",
      "supabase/schemas/extras.sql",
      () => "-- Context: Access · Block: B02 · Band: 10–19\n",
      "supabase/schemas/extras.sql: not named NN_<name>.sql",
    ],
    [
      "a migration off the <ts>_<name>.sql form",
      "supabase/migrations/202610091002_short.sql",
      () => "-- stack lane: ops\n-- Context: Access · Block: B02/S1 · Band: 00–09\nselect 1;\n",
      "202610091002_short.sql: not named <14-digit version>_<name>.sql",
    ],
    [
      "a test file off the <name>.test.sql form",
      "supabase/tests/users.sql",
      () =>
        "-- Context: Access · Block: B02/S2 · Band: 00–09\nbegin;\n" +
        "create extension if not exists pgtap with schema extensions;\n" +
        "select plan(0);\nselect * from finish();\nrollback;\n",
      "supabase/tests/users.sql: not named <name>.test.sql",
    ],
    [
      "an unlisted file in band 00–09",
      "supabase/schemas/05_extras.sql",
      () => "-- Context: Access · Block: B02 · Band: 00–09\ncreate schema x;\n",
      "05_extras.sql: band 00–09 holds only the files B02 names",
    ],
    [
      "a password in a migration",
      ROLES,
      (s) => `${s}\nalter role sumdoor_api password 'x';\n`,
      "roles_grants.sql: mentions a password",
    ],
    [
      "a migration off its lane header",
      ROLES,
      (s) => s.replace("-- stack lane: ops", "-- lane: ops"),
      "first line is not `-- stack lane",
    ],
    [
      "an ops migration in lane a's minute decade",
      "supabase/migrations/20261009101500_late.sql",
      () => "-- stack lane: ops\n-- Context: Access · Block: B02/S1 · Band: 00–09\nselect 1;\n",
      "minute 15 is outside lane ops's decade",
    ],
    [
      "two migrations sharing a version",
      "supabase/migrations/20261009100100_twin.sql",
      () => "-- stack lane: ops\n-- Context: Access · Block: B02/S1 · Band: 00–09\nselect 1;\n",
      "shares version 20261009100100",
    ],
    [
      "pgtap created by a migration",
      BASE,
      (s) => `${s}\ncreate extension if not exists pgtap with schema extensions;\n`,
      "creates pgtap, which is test-only",
    ],
    [
      "sumdoor_jobs's local password dropped from the seed",
      "supabase/seed.sql",
      (s) => s.replace("alter role sumdoor_jobs password 'sumdoor_jobs';", ""),
      "sumdoor_jobs does not get its local password",
    ],
    [
      "a password for the login-less sumdoor_service",
      "supabase/seed.sql",
      (s) => `${s}alter role sumdoor_service password 'sumdoor_service';\n`,
      "sumdoor_service gets a password",
    ],
    [
      "a schema declared in schemas/ with no migration",
      "supabase/schemas/01_schemas_roles.sql",
      (s) => `${s}\ncreate schema if not exists archive;\n`,
      "`create schema archive` has no migration",
    ],
    [
      "an extension dropped from the migration only",
      BASE,
      (s) => s.replace("create extension if not exists unaccent with schema extensions;\n", ""),
      "`create extension unaccent with schema extensions` has no migration",
    ],
    [
      "reference data written by the seed",
      "supabase/seed.sql",
      (s) => `${s}insert into public.countries (code) values ('QQ') on conflict do nothing;\n`,
      "seed.sql: writes countries, which only a migration writes",
    ],
    [
      "a currency row changed inside the seed's DO block",
      "supabase/seed.sql",
      (s) =>
        s.replace(
          "do $seed$\nbegin\n",
          "do $seed$\nbegin\n  update currencies set exponent = 3;\n",
        ),
      "seed.sql: writes currencies, which only a migration writes",
    ],
    [
      "a wrapper written by a lane's seed",
      "supabase/seed/lanes/b.sql",
      (s) => `${s}\nupdate public.account_wrappers set liquidity = 'locked';\n`,
      "seed/lanes/b.sql: writes account_wrappers, which only a migration writes",
    ],
    [
      "a mapping written by the screenshot seed",
      "supabase/seed/screenshots.sql",
      (s) => `${s}\ndelete from category_mappings;\n`,
      "seed/screenshots.sql: writes category_mappings, which only a migration writes",
    ],
    [
      "a grant dropped from schemas/ only",
      "supabase/schemas/04_spaces.sql",
      (s) =>
        s.replace(
          "grant update (name, base_currency, home_country, settings) on table public.spaces to authenticated;\n",
          "",
        ),
      "20261009100400_users_spaces.sql: statement",
    ],
    [
      "a column purpose dropped from the migration only",
      "supabase/migrations/20261009100400_users_spaces.sql",
      (s) => s.replace(/comment on column public\.users\.email is\n[^\n]*\n/, ""),
      "is not the one in schemas/03_users.sql and schemas/04_spaces.sql",
    ],
    [
      "a migration hand-written from a schema file that is not there",
      "supabase/migrations/20261009100500_private_helpers.sql",
      (s) => s.replace("schemas/05_private_helpers.sql", "schemas/05_helpers.sql"),
      "says it is hand-written from schemas/05_helpers.sql, which is missing",
    ],
    [
      "a migration that loses its Hand-written header",
      "supabase/migrations/20261009100900_realtime.sql",
      (s) =>
        s.replace(
          "-- Hand-written from schemas/09_realtime.sql",
          "-- Written from schemas/09_realtime.sql",
        ),
      "supabase/schemas/09_realtime.sql: no migration says it is hand-written from it",
    ],
    [
      "a schema file no migration is written from",
      "supabase/schemas/10_extras.sql",
      () =>
        "-- Context: Ledger · Block: B07 · Band: 10–19\ncreate table public.extras (id integer);\n",
      "supabase/schemas/10_extras.sql: no migration says it is hand-written from it",
    ],
    [
      "a test file that commits",
      "supabase/tests/roles.test.sql",
      (s) => s.replace(/rollback;\s*$/, "commit;\n"),
      "pgtap is not created inside BEGIN … ROLLBACK",
    ],
  ];
  for (const [name, path, rewrite, problem] of reds) {
    test(`planted: ${name} reds`, () => {
      expect(plantedCopy(path, rewrite).join("\n")).toContain(problem);
    });
  }
});
