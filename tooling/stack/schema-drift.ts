// schema:drift (ADR 0003 D5): SQL is the schema's source, so two derived things must keep agreeing with
// it. Two checks, each run and reported whatever the other does (gates compose, never chain):
//
//   1. declarative  what `packages/supabase/supabase/schemas/` builds against what the replayed
//                   migrations build — zero statements expected. The migrations are hand-written
//                   from schemas/, and this compares the two as databases. It does not see
//                   everything: the list is below, and tooling/supabase-layout.test.ts compares the
//                   two as text beside it.
//   2. pull         a `drizzle-kit pull` of the local stack against packages/db/src/schema/*.ts: the
//                   set of tables, columns, types (money as minorUnits()/fxRate()), nullability,
//                   primary keys, defaults and vocabulary typing, then each file byte for byte
//                   against a fresh `bun run schema:derive`.
//
//   bun run schema:drift                  check 1 on this tree's Supabase directory, check 2 against
//                                         the default stack
//   bun run schema:drift --db-url <url>   check 2 against another database (a lane stack);
//                                         `--db-url=<url>` is the same
//
// Any other argument, and a `--db-url` with no value, exits 1 before either check runs: an argument
// that was ignored would report on the default stack while the caller named another.
// It exits 0 only when both checks ran and reported nothing. A check that could not run — the CLI not
// installed or failing, the stack stopped, drizzle-kit failing — is reported as such and exits 1; it
// is never read as zero. A stale stack is reported by check 2 as differences, one for each migration
// out of step, each saying to reset the stack first.
//
// Check 1 runs `supabase db schema declarative sync --no-apply` (measured on Supabase CLI 2.117.0
// with pg-delta) in a scratch copy of the Supabase directory: the CLI builds one shadow database from
// the migrations and another from the declarative files and prints the statements that would turn
// the first into the second. It was chosen over `supabase db diff` because that command compares the
// migrations with a live database and never reads schemas/ (the CLI says so, and a column added to
// schemas/ alone leaves its output at "No schema changes found"), so it would need a database built
// from schemas/, and building one means re-implementing Supabase's base image initialisation. The
// schemas given to the CLI are DECLARED_SCHEMAS and those `migrationSchemas` reads from the
// migrations at run time, `storage` and `extensions` aside (below), so a schema only a migration
// creates comes back as DROP … and DROP SCHEMA ….
//
// What check 1 sees, each kind held by a planted control in schema-drift.test.ts on the schemas/ side
// and on the migration side: a table, a view or a function on one side only; a column's type,
// nullability and default; primary, unique and foreign keys with their target and delete rule;
// CHECKs; indexes; RLS enabled and forced; policies, the one on `realtime.messages` too; triggers,
// those on `auth.users` too; a function's body, SECURITY DEFINER, search_path and volatility;
// comments on schemas, tables, columns and functions; grants on tables, columns and functions; and,
// made outside the prelude, a grant on schema `private` and a default privilege `in schema public`.
//
// What it does not see (each measured on CLI 2.117.0, the version derive-schema.test.ts pins; `storage`
// and `extensions` are never given to it):
//   - roles. A role, its attributes (BYPASSRLS, a `set statement_timeout`), its memberships and its
//     comment are cluster objects: schemas/ never holds them and the sync reports none, wherever a
//     migration makes them.
//   - the prelude. PRELUDE_MIGRATIONS — roles, schema grants and default privileges (B02/S1) — are
//     loaded into BOTH shadows as the CLI's `roles.sql`, so that tables and functions are created
//     under the same default privileges on both sides. Nothing in a prelude migration is compared
//     with anything; roles.test.sql holds what it grants. `roles.sql` first creates each schema the
//     prelude grants on (`preludeSql`), so a `create schema private` or `create schema util` made
//     on one side only gives no statement either; tooling/supabase-layout.test.ts holds the two to
//     their migration. Loading it first moves it ahead of every other migration, so a prelude
//     migration may not follow one that creates a table, function, procedure, aggregate, view,
//     sequence, type or domain (`preludeOutOfOrder`, refused before the CLI runs).
//   - schema `storage` (MIGRATION_ONLY_SCHEMAS): buckets, their policies and the TRUNCATE trigger on
//     storage.objects are migration-only (B02/S3) and never compared; storage.test.sql holds them.
//   - schema `extensions` (UNSEEN_SCHEMAS): an extension on one side only, or a function a migration
//     creates there, gives no statement. tooling/supabase-layout.test.ts holds the three
//     `create extension` statements of schemas/ to their migration. One of the three is not silent
//     when the migrations alone lose it: without `create extension unaccent` the replay stops at
//     the functions migration, whose `util.immutable_unaccent` names the extension's dictionary,
//     and the check could not run. `pg_trgm` or `pgcrypto` dropped from the migrations alone, and
//     each of the three dropped from schemas/ alone, gave zero statements.
//   - rows: reference data and bucket rows.
//   - a statement that changes nothing in the catalog: a `revoke` of what was never granted, a grant
//     the default privileges already made.
//   - the order of the columns in a `create table`: the catalog records it (pg_attribute.attnum),
//     and the sync gives no statement for two columns declared in another order.
//   - whether schemas/ applies on its own in file order: the sync applied a trigger declared ahead
//     of its function, and a table declared ahead of the table its foreign key names, as it applies
//     the real tree.
// An object kind pg-delta does not manage (a text search configuration, an operator, a cast) is not
// skipped: `--strict-coverage` makes the CLI fail on it. `--no-cache` keeps the CLI from reusing the
// shadow baseline it keeps under ~/.supabase/cache, outside the scratch copy. `--agent no` keeps its
// output the same whatever agent runs it (CLAUDECODE, AI_AGENT), with the error last. When the CLI
// exits non-zero, or writes a migration in which no statement is read, the scratch copy is kept — the
// CLI's debug folder with it after a non-zero exit — and its path is in the message.
//
// The CLI starts its two shadow Postgres containers on random host ports on
// supabase_network_<project_id> (never [db] shadow_port), with throwaway gotrue, realtime and
// storage-api containers. Measured: concurrent runs, a planted one beside clean ones, neither collide
// nor cross-contaminate. It needs Docker and the images, so in CI it runs in check.yml's `test` step,
// after the stack is started, and never among the static gates (AGENTS.md §8's `test` job once B03/S3
// splits the workflow).
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import type { PgTable } from "drizzle-orm/pg-core";
import {
  type ColumnModel,
  DeriveError,
  dbUrlArgument,
  derivedBuilder,
  errorText,
  type FileFor,
  fileForDeclared,
  type ImportPaths,
  importTables,
  isSumdoorType,
  localDbUrl,
  migrationsOutOfStep,
  modelOf,
  pullModel,
  REPO_ROOT,
  readColumnCatalog,
  renderDerived,
  SCHEMA_DIR,
  SUPABASE_DIR,
  type TableModel,
  tableKey,
  vocabularyFor,
} from "./derive-schema";

/**
 * The schemas a test reads in schemas/, and holds this list to. Check 1 gives the CLI these and the
 * schemas `migrationSchemas` reads from the migrations, except MIGRATION_ONLY_SCHEMAS and
 * UNSEEN_SCHEMAS.
 */
export const DECLARED_SCHEMAS: readonly string[] = [
  "public",
  "private",
  "util",
  "auth",
  "realtime",
];

/** Migration-only by design (B02/S3: buckets and their policies); never compared. */
export const MIGRATION_ONLY_SCHEMAS: readonly string[] = ["storage"];

/**
 * Schemas the sync reports nothing for, so passing them would claim a comparison that is not made
 * (measured on CLI 2.117.0 with `extensions` in `--schema`: `pg_trgm` or `pgcrypto` dropped from
 * either side, `unaccent` dropped from schemas/, `citext` added to either side and a function a
 * migration creates in `extensions` each give zero statements; `unaccent` dropped from the
 * migrations stops their replay, as the header says).
 */
export const UNSEEN_SCHEMAS: readonly string[] = ["extensions"];

/**
 * Migrations that hold only what schemas/ never declares — roles, schema grants and default
 * privileges (B02/S1) — loaded ahead of everything into both shadows. Only a migration that sorts
 * before every migration creating a table, function, procedure, aggregate, view, sequence, type or
 * domain may be listed: one loaded ahead of objects it followed in the real replay would give them
 * its default privileges in both shadows and hide their ACL drift. So a later
 * default-privileges change never joins this list. It stays in order, says `grant … on all tables in
 * schema …` (or the matching revoke) for the objects that already exist, mirrored in their schemas/
 * grants blocks. Check 1 reports an `alter default privileges … in schema public` made outside the
 * prelude (the planted control), so such a statement shows there until the board decides where
 * schemas/ declares it. `create extension` does not count: Supabase creates an extension's members
 * as supabase_admin, which the prelude's `for role postgres` defaults never reach (measured:
 * `extensions.similarity` is owned by supabase_admin, PUBLIC keeps EXECUTE).
 */
export const PRELUDE_MIGRATIONS: readonly string[] = ["20261009100100_roles_grants.sql"];

/** Additive migration that renamed runtime roles from nech_* to sumdoor_* in place. */
export const ROLE_RENAME_MIGRATION = "20261201000000_rename_to_sumdoor.sql";

const LEGACY_ROLE_IDENT = /\bnech_(api|service|jobs)\b/g;
const LEGACY_ROLNAME_LITERAL = /rolname\s*=\s*'nech_(api|service|jobs)'/g;

function renameRoleIdentifiersOutsideLiterals(sql: string): string {
  let out = "";
  let i = 0;
  while (i < sql.length) {
    const pair = sql.slice(i, i + 2);
    if (pair === "--") {
      const end = sql.indexOf("\n", i);
      const stop = end === -1 ? sql.length : end;
      out += sql.slice(i, stop);
      i = stop;
      continue;
    }
    if (pair === "/*") {
      const end = sql.indexOf("*/", i + 2);
      const stop = end === -1 ? sql.length : end + 2;
      out += sql.slice(i, stop);
      i = stop;
      continue;
    }
    if (sql.charAt(i) === "'") {
      let j = i + 1;
      while (j < sql.length) {
        if (sql.charAt(j) === "'") {
          if (sql.charAt(j + 1) === "'") {
            j += 2;
            continue;
          }
          break;
        }
        j += 1;
      }
      out += sql.slice(i, j + 1);
      i = j + 1;
      continue;
    }
    let next = i + 1;
    while (next < sql.length) {
      const ch = sql.charAt(next);
      if (
        ch === "'" ||
        (ch === "-" && sql.charAt(next + 1) === "-") ||
        (ch === "/" && sql.charAt(next + 1) === "*")
      ) {
        break;
      }
      next += 1;
    }
    out += sql.slice(i, next).replace(LEGACY_ROLE_IDENT, "sumdoor_$1");
    i = next;
  }
  return out;
}

function renamePreludeRoles(sql: string): string {
  return renameRoleIdentifiersOutsideLiterals(sql).replace(
    LEGACY_ROLNAME_LITERAL,
    "rolname = 'sumdoor_$1'",
  );
}

/** The Supabase CLI refuses a config whose `content_path` names a template missing from the copy. */
export const SCRATCH_ENTRIES: readonly string[] = [
  "config.toml",
  "schemas",
  "migrations",
  "templates",
];

// ── Check 1: declarative schemas/ vs replayed migrations ───────────────────────────────────────────

// Source: formal/schema-drift-lifecycle/contract.md
export const DEFAULT_DECLARATIVE_TIMEOUT_MS = 120_000;
export const DEFAULT_DECLARATIVE_KILL_GRACE_MS = 5_000;
// Source: 32-bit signed setTimeout ceiling in Bun/Node timers.
export const MAX_DECLARATIVE_TIMER_MS = 2_147_483_647;

export interface DeclarativeOptions {
  supabaseDir?: string;
  schemas?: readonly string[];
  prelude?: readonly string[];
  /** The Supabase CLI to run; `supabase` on PATH unless a test names another. */
  cli?: string;
  /** Per-run timeout in milliseconds; defaults to DEFAULT_DECLARATIVE_TIMEOUT_MS. */
  timeoutMs?: number;
  /** Grace period in milliseconds between SIGTERM and SIGKILL on timeout or abort. */
  killGraceMs?: number;
  /** Optional signal that aborts the CLI run and terminates the child process. */
  signal?: AbortSignal;
}

export interface DeclarativeTimings {
  readonly timeoutMs: number;
  readonly killGraceMs: number;
}

export interface DeclarativeFailureInput {
  readonly reason: string;
  readonly scratch: string;
  readonly stdout: string;
  readonly stderr: string;
}

export type DeclarativeFailureMessage = string;

/** Validates per-run timeout and kill-grace bounds before spawning the CLI. */
export function validateDeclarativeTimings(
  options: Pick<DeclarativeOptions, "timeoutMs" | "killGraceMs"> = {},
): DeclarativeTimings {
  const timeoutMs = options.timeoutMs ?? DEFAULT_DECLARATIVE_TIMEOUT_MS;
  const killGraceMs = options.killGraceMs ?? DEFAULT_DECLARATIVE_KILL_GRACE_MS;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > MAX_DECLARATIVE_TIMER_MS) {
    throw new RangeError(
      `schema:drift timeoutMs must be in (0, ${MAX_DECLARATIVE_TIMER_MS}], got ${String(timeoutMs)}`,
    );
  }
  if (!Number.isFinite(killGraceMs) || killGraceMs < 0 || killGraceMs > MAX_DECLARATIVE_TIMER_MS) {
    throw new RangeError(
      `schema:drift killGraceMs must be in [0, ${MAX_DECLARATIVE_TIMER_MS}], got ${String(killGraceMs)}`,
    );
  }
  return { timeoutMs, killGraceMs };
}

/** Formats a kept-scratch error message carrying whatever stdout/stderr arrived. */
export function formatDeclarativeFailure(
  input: DeclarativeFailureInput,
): DeclarativeFailureMessage {
  const combined = `${input.stdout.trim()}\n${input.stderr.trim()}`.trim();
  const detail = combined === "" ? "(no output)" : combined;
  return `supabase db schema declarative sync ${input.reason}; the scratch copy is kept at ${input.scratch}:\n${detail}`;
}

/** The CLI's `roles.sql` for the scratch copy: the prelude migrations, after the schemas they grant on. */
export function preludeSql(supabaseDir: string, prelude: readonly string[]): string {
  const migrations = readdirSync(join(supabaseDir, "migrations"));
  const renamed = migrations.includes(ROLE_RENAME_MIGRATION);
  const bodies = prelude.map((file) => {
    const raw = readFileSync(join(supabaseDir, "migrations", file), "utf8");
    return renamed && file < ROLE_RENAME_MIGRATION ? renamePreludeRoles(raw) : raw;
  });
  const schemas = new Set<string>();
  for (const body of bodies) {
    for (const m of body.matchAll(/\b(?:on|in)\s+schema\s+"?([a-z_][a-z0-9_]*)"?/gi)) {
      schemas.add((m[1] ?? "").toLowerCase());
    }
  }
  const creates = [...schemas].sort().map((s) => `create schema if not exists ${s};`);
  return [
    "-- schema:drift prelude: the schemas the grants below name, then the prelude migrations.",
    ...creates,
    ...bodies,
  ].join("\n");
}

/** Statements in a generated migration, minus the session settings the CLI prefixes. */
export function splitStatements(sql: string): string[] {
  return sql
    .split(/;\s*\n\s*\n/)
    .map((s) => s.trim().replace(/;$/, ""))
    .filter((s) => s !== "" && !/^set\s+(local\s+)?[a-z_.]+\s*(=|to)\s/i.test(s));
}

/** SQL with `--` to the end of its line removed, then each `'…'` run emptied, for the scans below. */
const code = (sql: string) => sql.replace(/--[^\n]*/g, "").replace(/'(?:[^']|'')*'/g, "''");

/** The schemas its two patterns match in the migrations, lower-case and sorted. */
export function migrationSchemas(supabaseDir = SUPABASE_DIR): string[] {
  const dir = join(supabaseDir, "migrations");
  const target =
    /\b(?:table|on|function|view|type|sequence)\s+(?:if\s+(?:not\s+)?exists\s+)?"?([a-z_][a-z0-9_]*)"?\."?[a-z_]/gi;
  const created = /\bcreate\s+schema\s+(?:if\s+not\s+exists\s+)?"?([a-z_][a-z0-9_]*)/gi;
  const out = new Set<string>();
  for (const f of readdirSync(dir).filter((name) => name.endsWith(".sql"))) {
    const text = code(readFileSync(join(dir, f), "utf8"));
    for (const m of [...text.matchAll(target), ...text.matchAll(created)]) {
      out.add((m[1] ?? "").toLowerCase());
    }
  }
  return [...out].sort();
}

/**
 * The schemas check 1 gives the CLI: DECLARED_SCHEMAS ∪ migrationSchemas(), minus
 * MIGRATION_ONLY_SCHEMAS and UNSEEN_SCHEMAS.
 */
export function comparedSchemas(
  supabaseDir = SUPABASE_DIR,
  declared: readonly string[] = DECLARED_SCHEMAS,
): string[] {
  return [...new Set([...declared, ...migrationSchemas(supabaseDir)])].filter(
    (s) => !MIGRATION_ONLY_SCHEMAS.includes(s) && !UNSEEN_SCHEMAS.includes(s),
  );
}

/**
 * A statement creating a table, function, procedure, aggregate, view, sequence, type or domain (temp
 * tables aside).
 */
const CREATES_OBJECT =
  /\bcreate\s+(?:or\s+replace\s+)?(?:(?:unlogged|materialized|recursive)\s+)?(?:table|function|procedure|aggregate|view|sequence|type|domain)\b/i;

/**
 * Each prelude migration that sorts after a migration `CREATES_OBJECT` matches — loading it first
 * would change those objects' privileges in both shadows — and each that is not in migrations/.
 */
export function preludeOutOfOrder(supabaseDir: string, prelude: readonly string[]): string[] {
  const files = readdirSync(join(supabaseDir, "migrations"))
    .filter((f) => f.endsWith(".sql"))
    .sort();
  const out: string[] = [];
  for (const file of prelude) {
    const at = files.indexOf(file);
    if (at < 0) {
      out.push(`prelude migration ${file} is not in migrations/`);
      continue;
    }
    const creator = files
      .slice(0, at)
      .find(
        (f) =>
          !prelude.includes(f) &&
          CREATES_OBJECT.test(code(readFileSync(join(supabaseDir, "migrations", f), "utf8"))),
      );
    if (creator) {
      out.push(
        `prelude migration ${file} sorts after ${creator}, which creates objects: loading it first would hide their default-privilege drift, so it stays an ordinary migration (PRELUDE_MIGRATIONS)`,
      );
    }
  }
  return out;
}

/** Starts the CLI; a CLI that is not installed is an error that says so, never an empty result. */
function spawnCli(command: string[], cwd: string) {
  try {
    return Bun.spawn(command, {
      cwd,
      stdout: "pipe",
      stderr: "pipe",
      detached: process.platform !== "win32",
      // Disable @napi-rs/keyring so the bundled CLI keeps its virtual require root instead of
      // walking /home/runner.
      env: { ...process.env, NO_COLOR: "1", SUPABASE_NO_KEYRING: "1" },
    });
  } catch (e) {
    throw new Error(
      `schema:drift could not start the Supabase CLI (\`${command[0]}\`): ${e instanceof Error ? e.message : String(e)}. Install the version .github/workflows/check.yml pins.`,
    );
  }
}

interface StreamCapture {
  readonly text: () => string;
  readonly done: Promise<void>;
  readonly cancel: () => Promise<void>;
  readonly error: () =>
    | { readonly failed: true; readonly value: unknown }
    | { readonly failed: false };
}

function captureStream(stream: ReadableStream<Uint8Array>): StreamCapture {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  const chunks: string[] = [];
  let cancelled = false;
  let finished = false;
  let readFailure: { readonly failed: true; readonly value: unknown } | { readonly failed: false } =
    { failed: false };
  const done = (async () => {
    try {
      while (true) {
        const { done: eof, value } = await reader.read();
        if (eof) break;
        if (value !== undefined) chunks.push(decoder.decode(value, { stream: true }));
      }
    } catch (error) {
      if (!cancelled) {
        readFailure = { failed: true, value: error };
      }
    } finally {
      finished = true;
      const tail = decoder.decode();
      if (tail !== "") chunks.push(tail);
      reader.releaseLock();
    }
  })();
  return {
    text: () => chunks.join(""),
    done,
    cancel: async () => {
      cancelled = true;
      if (!finished) await Promise.allSettled([reader.cancel(), done]);
      else await done;
    },
    error: () => readFailure,
  };
}

type CliWaitResult =
  | { readonly kind: "exited"; readonly exitCode: number }
  | { readonly kind: "timed_out" }
  | { readonly kind: "aborted" };

async function waitForCli(
  run: ReturnType<typeof spawnCli>,
  streams: readonly StreamCapture[],
  timeoutMs: number,
  signal: AbortSignal | undefined,
): Promise<CliWaitResult> {
  if (signal?.aborted) return { kind: "aborted" };
  return new Promise<CliWaitResult>((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (outcome: CliWaitResult) => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      resolve(outcome);
    };
    const onAbort = () => finish({ kind: "aborted" });
    timer = setTimeout(() => finish({ kind: "timed_out" }), timeoutMs);
    signal?.addEventListener("abort", onAbort, { once: true });
    void Promise.all([run.exited, ...streams.map((s) => s.done)]).then(([exitCode]) =>
      finish({ kind: "exited", exitCode }),
    );
  });
}

// Source: formal/schema-drift-lifecycle/contract.md
const POST_TERMINATE_DRAIN_MS = 50;

async function drainStreamsBriefly(streams: readonly StreamCapture[]): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    Promise.all(streams.map((s) => s.done)),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, POST_TERMINATE_DRAIN_MS);
    }),
  ]);
  if (timer !== undefined) clearTimeout(timer);
  await Promise.all(streams.map((s) => s.cancel()));
}

function errorCode(error: unknown): string | undefined {
  if (typeof error === "object" && error !== null && "code" in error) {
    return typeof error.code === "string" ? error.code : undefined;
  }
  return undefined;
}

function signalProcessGroup(pid: number, signal: "SIGTERM" | "SIGKILL" | 0): boolean {
  if (process.platform === "win32" || !Number.isInteger(pid) || pid <= 1) return false;
  try {
    process.kill(-pid, signal);
    return true;
  } catch (error) {
    const code = errorCode(error);
    if (code === "ESRCH" || code === "EPERM") return false;
    throw error;
  }
}

async function waitForProcessGroupExit(pid: number, remainingMs: number): Promise<boolean> {
  if (!signalProcessGroup(pid, 0)) return true;
  const deadline = Date.now() + Math.max(0, remainingMs);
  while (Date.now() < deadline) {
    await Bun.sleep(10);
    if (!signalProcessGroup(pid, 0)) return true;
  }
  return !signalProcessGroup(pid, 0);
}

function signalCli(run: ReturnType<typeof spawnCli>, signal: "SIGTERM" | "SIGKILL"): void {
  if (signalProcessGroup(run.pid, signal)) return;
  if (run.exitCode === null && run.signalCode === null) {
    run.kill(signal);
  }
}

async function terminateCli(run: ReturnType<typeof spawnCli>, killGraceMs: number): Promise<void> {
  if (run.exitCode !== null || run.signalCode !== null) {
    signalProcessGroup(run.pid, "SIGKILL");
    return;
  }
  if (killGraceMs === 0) {
    signalCli(run, "SIGKILL");
    await run.exited;
    return;
  }
  const graceDeadline = Date.now() + killGraceMs;
  signalCli(run, "SIGTERM");
  const exitedInGrace = await new Promise<boolean>((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const done = (exited: boolean) => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      resolve(exited);
    };
    timer = setTimeout(() => done(false), killGraceMs);
    void run.exited.then(() => done(true));
  });
  if (!exitedInGrace) {
    signalCli(run, "SIGKILL");
    await run.exited;
    return;
  }
  const groupExited = await waitForProcessGroupExit(run.pid, graceDeadline - Date.now());
  if (!groupExited) {
    signalProcessGroup(run.pid, "SIGKILL");
  }
}

/** Check 1: every statement that would turn the replayed migrations into schemas/; [] when equal. */
export async function declarativeCheck(options: DeclarativeOptions = {}): Promise<string[]> {
  const { timeoutMs, killGraceMs } = validateDeclarativeTimings(options);
  if (options.signal?.aborted) {
    throw new Error("supabase db schema declarative sync aborted before start");
  }
  const supabaseDir = options.supabaseDir ?? SUPABASE_DIR;
  const schemas = options.schemas ?? comparedSchemas(supabaseDir);
  const prelude = options.prelude ?? PRELUDE_MIGRATIONS;
  const outOfOrder = preludeOutOfOrder(supabaseDir, prelude);
  if (outOfOrder.length > 0) {
    throw new Error(`schema:drift refused the prelude:\n${outOfOrder.join("\n")}`);
  }
  const scratch = mkdtempSync(join(tmpdir(), "sumdoor-schema-drift-"));
  let keep = false;
  try {
    const target = join(scratch, "supabase");
    for (const entry of SCRATCH_ENTRIES) {
      cpSync(join(supabaseDir, entry), join(target, entry), { recursive: true });
    }
    const targetMigrationsDir = join(target, "migrations");
    const targetMigrations = readdirSync(targetMigrationsDir);
    if (targetMigrations.includes(ROLE_RENAME_MIGRATION)) {
      for (const file of targetMigrations) {
        if (!file.endsWith(".sql") || file >= ROLE_RENAME_MIGRATION) continue;
        const full = join(targetMigrationsDir, file);
        const raw = readFileSync(full, "utf8");
        const next = prelude.includes(file)
          ? renamePreludeRoles(raw)
          : renameRoleIdentifiersOutsideLiterals(raw);
        if (next !== raw) writeFileSync(full, next);
      }
    }
    writeFileSync(join(target, "roles.sql"), preludeSql(supabaseDir, prelude));
    const before = new Set(targetMigrations);
    const cli = options.cli ?? "supabase";
    const run = spawnCli(
      [
        cli,
        "db",
        "schema",
        "declarative",
        "sync",
        "--no-apply",
        "--no-cache",
        "--strict-coverage",
        "--agent",
        "no",
        "--schema",
        schemas.join(","),
        "--workdir",
        scratch,
      ],
      scratch,
    );
    const stdoutCapture = captureStream(run.stdout);
    const stderrCapture = captureStream(run.stderr);
    let stdout = "";
    let stderr = "";
    try {
      const outcome = await waitForCli(
        run,
        [stdoutCapture, stderrCapture],
        timeoutMs,
        options.signal,
      );
      switch (outcome.kind) {
        case "timed_out":
        case "aborted": {
          keep = true;
          await terminateCli(run, killGraceMs);
          await drainStreamsBriefly([stdoutCapture, stderrCapture]);
          const reason =
            outcome.kind === "timed_out" ? `timed out after ${timeoutMs}ms` : "aborted";
          throw new Error(
            formatDeclarativeFailure({
              reason,
              scratch,
              stdout: stdoutCapture.text(),
              stderr: stderrCapture.text(),
            }),
          );
        }
        case "exited": {
          stdout = stdoutCapture.text();
          stderr = stderrCapture.text();
          const stdoutErr = stdoutCapture.error();
          const stderrErr = stderrCapture.error();
          const failedStream = stdoutErr.failed
            ? { name: "stdout", cause: stdoutErr.value }
            : stderrErr.failed
              ? { name: "stderr", cause: stderrErr.value }
              : undefined;
          if (failedStream !== undefined) {
            keep = true;
            throw new Error(
              formatDeclarativeFailure({
                reason: `stream read failed on ${failedStream.name} (exit ${outcome.exitCode}): ${errorText(failedStream.cause)}`,
                scratch,
                stdout,
                stderr,
              }),
              { cause: failedStream.cause },
            );
          }
          if (outcome.exitCode !== 0) {
            keep = true;
            throw new Error(
              formatDeclarativeFailure({
                reason: `failed (exit ${outcome.exitCode})`,
                scratch,
                stdout,
                stderr,
              }),
            );
          }
          break;
        }
        default: {
          const exhaustive: never = outcome;
          throw new Error(`unexpected CLI wait outcome: ${String(exhaustive)}`);
        }
      }
    } finally {
      await Promise.all([stdoutCapture.cancel(), stderrCapture.cancel()]);
    }
    const generated = readdirSync(join(target, "migrations")).filter((f) => !before.has(f));
    if (generated.length === 0) {
      if (!/No schema changes found/i.test(`${stdout}${stderr}`)) {
        throw new Error(
          `supabase db schema declarative sync wrote nothing and did not say why:\n${stderr}`,
        );
      }
      return [];
    }
    const statements = generated.flatMap((f) =>
      splitStatements(readFileSync(join(target, "migrations", f), "utf8")),
    );
    if (statements.length === 0) {
      keep = true;
      throw new Error(
        `supabase db schema declarative sync wrote ${generated.join(", ")}, in which schema:drift reads no statement; the scratch copy is kept at ${scratch}`,
      );
    }
    return statements;
  } finally {
    if (!keep) rmSync(scratch, { recursive: true, force: true });
  }
}

// ── Check 2: drizzle-kit pull vs packages/db/src/schema ────────────────────────────────────────────
// A stack whose applied migrations differ from migrations/ (derive-schema.ts `migrationsOutOfStep`)
// is reported before the pull and nothing else is compared.

/** The tables the committed derived files declare (every .ts file but index.ts). */
export async function committedModel(schemaDir: string): Promise<TableModel[]> {
  const tables = new Map<string, PgTable>();
  for (const f of readdirSync(schemaDir).sort()) {
    if (!f.endsWith(".ts") || f === "index.ts") continue;
    for (const [name, table] of await importTables(join(schemaDir, f))) tables.set(name, table);
  }
  return modelOf(tables);
}

const describe = (c: Pick<ColumnModel, "builder" | "sqlType">) =>
  isSumdoorType(c.builder) ? `${c.builder}() (${c.sqlType})` : c.sqlType;
const list = (values: readonly string[] | undefined) =>
  values ? `[${values.join(", ")}]` : "no vocabulary";
const nullability = (notNull: boolean) => (notNull ? "not null" : "nullable");

/** The set difference of two models: tables, columns, types, nullability, keys, defaults, vocabularies. */
export function diffModels(sqlTables: TableModel[], derivedTables: TableModel[]): string[] {
  const out: string[] = [];
  const sqlByKey = new Map(sqlTables.map((t) => [tableKey(t), t]));
  const derivedByKey = new Map(derivedTables.map((t) => [tableKey(t), t]));
  for (const key of [...sqlByKey.keys()].sort()) {
    if (!derivedByKey.has(key)) out.push(`table ${key} is in SQL but not in the derived schema`);
  }
  for (const key of [...derivedByKey.keys()].sort()) {
    if (!sqlByKey.has(key)) out.push(`table ${key} is in the derived schema but not in SQL`);
  }
  for (const [key, sqlTable] of sqlByKey) {
    const derivedTable = derivedByKey.get(key);
    if (!derivedTable) continue;
    const derivedColumns = new Map(derivedTable.columns.map((c) => [c.name, c]));
    for (const c of sqlTable.columns) {
      const at = `${key}.${c.name}`;
      const d = derivedColumns.get(c.name);
      if (!d) {
        out.push(`column ${at} (${c.sqlType}) is in SQL but not in the derived schema`);
        continue;
      }
      const expected = derivedBuilder(key, c);
      if ("refused" in expected) {
        out.push(expected.refused);
      } else if (expected.builder !== d.builder || c.sqlType !== d.sqlType) {
        out.push(
          `column ${at} is ${c.sqlType} in SQL, which derives as ${describe({ builder: expected.builder, sqlType: c.sqlType })}, but the derived schema has ${describe(d)}`,
        );
      }
      if (c.notNull !== d.notNull) {
        out.push(
          `column ${at} is ${nullability(c.notNull)} in SQL but ${nullability(d.notNull)} in the derived schema`,
        );
      }
      if (c.primary !== d.primary) {
        out.push(
          `column ${at} is ${c.primary ? "" : "not "}the primary key in SQL but ${d.primary ? "is" : "is not"} in the derived schema`,
        );
      }
      if (c.hasDefault !== d.hasDefault) {
        out.push(
          `column ${at} has ${c.hasDefault ? "a default" : "no default"} in SQL but ${d.hasDefault ? "has one" : "none"} in the derived schema`,
        );
      }
      const vocabulary = vocabularyFor(at)?.values;
      if (list(vocabulary) !== list(d.enumValues)) {
        out.push(
          `column ${at} is typed with ${list(d.enumValues)} in the derived schema, but vocabularies.ts registers ${list(vocabulary)}`,
        );
      }
    }
    const sqlNames = new Set(sqlTable.columns.map((c) => c.name));
    for (const d of derivedTable.columns) {
      if (!sqlNames.has(d.name)) {
        out.push(`column ${key}.${d.name} is in the derived schema but not in SQL`);
      }
    }
    const keys = (t: TableModel) =>
      JSON.stringify(t.primaryKeys.map((pk) => [...pk.columns].sort()).sort());
    if (keys(sqlTable) !== keys(derivedTable)) {
      out.push(`table ${key}: the composite primary key differs from the derived schema`);
    }
  }
  return out;
}

export interface PullOptions {
  url: string;
  schemaDir?: string;
  /** The Supabase directory whose migrations the stack must have applied; null skips the check. */
  supabaseDir?: string | null;
  fileFor?: FileFor;
  order?: (t: TableModel) => number;
  imports?: ImportPaths;
}

/** Check 2: every difference between a pull of the database and the committed derived files. */
export async function pullCheck(options: PullOptions): Promise<string[]> {
  const schemaDir = options.schemaDir ?? SCHEMA_DIR;
  const supabaseDir = options.supabaseDir === undefined ? SUPABASE_DIR : options.supabaseDir;
  if (supabaseDir !== null) {
    const outOfStep = await migrationsOutOfStep(options.url, supabaseDir);
    if (outOfStep.length > 0) return outOfStep;
  }
  const sqlModel = await pullModel(options.url);
  const out = diffModels(sqlModel, await committedModel(schemaDir));
  const declared = options.fileFor ? null : fileForDeclared(supabaseDir ?? SUPABASE_DIR);
  try {
    const rendered = renderDerived(sqlModel, await readColumnCatalog(options.url), {
      fileFor: options.fileFor ?? (declared as FileFor),
      order: options.order ?? declared?.order,
      imports: options.imports,
    });
    const present = readdirSync(schemaDir).filter((f) => f.endsWith(".ts"));
    for (const f of [...new Set([...present, ...rendered.keys()])].sort()) {
      const path = relative(REPO_ROOT, join(schemaDir, f));
      const want = rendered.get(f);
      if (want === undefined) {
        out.push(`${path} is not a derived file: remove it, or re-derive (bun run schema:derive)`);
      } else if (!present.includes(f)) {
        out.push(`${path} is missing: run bun run schema:derive`);
      } else if (readFileSync(join(schemaDir, f), "utf8") !== want) {
        out.push(`${path} differs from a fresh derivation: run bun run schema:derive`);
      }
    }
  } catch (e) {
    if (!(e instanceof DeriveError)) throw e;
    for (const problem of e.problems) if (!out.includes(problem)) out.push(problem);
  }
  return out;
}

// ── CLI ───────────────────────────────────────────────────────────────────────────────────────────

type Outcome = { label: string; unit: string; result: PromiseSettledResult<string[]> };

function report({ label, unit, result }: Outcome): boolean {
  if (result.status === "rejected") {
    const error: unknown = result.reason;
    const refused =
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "ECONNREFUSED";
    const hint = refused
      ? "\nThe stack is not running: cd packages/supabase && supabase start"
      : "";
    const reason = `${errorText(error)}${hint}`;
    console.log(`schema:drift ${label}: could not run\n${reason.replace(/^/gm, "    ")}`);
    return false;
  }
  console.log(`schema:drift ${label}: ${result.value.length} ${unit}`);
  for (const line of result.value) console.log(`    ${line.replace(/\n/g, "\n    ")}`);
  return result.value.length === 0;
}

if (import.meta.main) {
  let url: string;
  try {
    url = dbUrlArgument(process.argv.slice(2), "schema:drift") ?? localDbUrl();
  } catch (e) {
    console.error(errorText(e));
    process.exit(1);
  }
  type ShutdownSignal = "SIGINT" | "SIGTERM";
  const shutdown = new AbortController();
  let shutdownSignal: ShutdownSignal | undefined;
  let abortPull: ((error: Error) => void) | undefined;
  const pullAborted = new Promise<never>((_resolve, reject) => {
    abortPull = reject;
  });
  void pullAborted.catch(() => {});
  const onSigint = () => onSignal("SIGINT");
  const onSigterm = () => onSignal("SIGTERM");
  const onSignal = (signal: ShutdownSignal) => {
    shutdownSignal = signal;
    process.off("SIGINT", onSigint);
    process.off("SIGTERM", onSigterm);
    shutdown.abort();
    abortPull?.(new Error(`schema:drift aborted by ${signal}`));
  };
  process.on("SIGINT", onSigint);
  process.on("SIGTERM", onSigterm);
  let declarative: PromiseSettledResult<string[]>;
  let pull: PromiseSettledResult<string[]>;
  try {
    const pullRun = pullCheck({ url });
    void pullRun.then(
      () => {
        abortPull = undefined;
      },
      () => {
        abortPull = undefined;
      },
    );
    [declarative, pull] = await Promise.allSettled([
      declarativeCheck({ signal: shutdown.signal }),
      Promise.race([pullRun, pullAborted]),
    ]);
  } finally {
    process.off("SIGINT", onSigint);
    process.off("SIGTERM", onSigterm);
  }
  const ok = [
    report({
      label: "1/2 schemas/ vs replayed migrations",
      unit: "statements",
      result: declarative,
    }),
    report({
      label: "2/2 drizzle-kit pull vs packages/db/src/schema",
      unit: "differences",
      result: pull,
    }),
  ].every(Boolean);
  if (shutdownSignal !== undefined) {
    process.exit(shutdownSignal === "SIGINT" ? 130 : 143);
  }
  process.exit(ok ? 0 : 1);
}
