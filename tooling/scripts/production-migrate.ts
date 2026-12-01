import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { loadBundledSupabaseCa, REPO_SUPABASE_CA_PATH } from "@sumdoor/db/supabase-ca";
import postgres from "postgres";

const MIGRATION_FILE_RE = /^(\d{14})_.*\.sql$/;
const VERSION_RE = /^\d{14}$/;
const POSTGRES_SCHEMES: ReadonlySet<string> = new Set(["postgres:", "postgresql:"]);

function stripAnsi(input: string): string {
  let out = "";
  let i = 0;
  while (i < input.length) {
    if (input.charCodeAt(i) === 27 && input[i + 1] === "[") {
      let j = i + 2;
      while (j < input.length) {
        const ch = input[j] ?? "";
        if (ch !== ";" && (ch < "0" || ch > "9")) break;
        j += 1;
      }
      if (j < input.length && /[A-Za-z]/.test(input[j] ?? "")) {
        i = j + 1;
        continue;
      }
    }
    out += input[i];
    i += 1;
  }
  return out;
}

export interface ParsedMigrationList {
  readonly ok: true;
  readonly local: readonly string[];
  readonly remote: readonly string[];
}

export type ParseMigrationListResult =
  | ParsedMigrationList
  | { readonly ok: false; readonly problem: string };

export type MigrationComparison =
  | { readonly ok: true; readonly count: number }
  | {
      readonly ok: false;
      readonly missingRemote: readonly string[];
      readonly remoteOnly: readonly string[];
      readonly localMismatch: readonly string[];
    };

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export function collectSecrets(
  urls: readonly string[],
  extraSecrets: readonly string[],
): readonly string[] {
  const out: string[] = [];
  for (const raw of urls) {
    if (raw === "") continue;
    out.push(raw);
    const parsed = URL.parse(raw);
    if (parsed !== null && parsed.password !== "") {
      out.push(parsed.password);
      out.push(safeDecode(parsed.password));
    }
  }
  for (const secret of extraSecrets) {
    if (secret !== "") out.push(secret);
  }
  return [...new Set(out)];
}

export function redactDbSecrets(text: string, secrets: readonly string[]): string {
  let out = text.replace(/([a-z][a-z0-9+.-]*:\/\/)([^\s/?#]+)@/gi, "$1[REDACTED]@");
  const sorted = [...new Set(secrets.filter((s) => s !== ""))].sort((a, b) => b.length - a.length);
  for (const secret of sorted) {
    out = out.replaceAll(secret, "[REDACTED]");
  }
  return out;
}

export function readRepoMigrationVersions(migrationsDir: string): readonly string[] {
  const dirStat = lstatSync(migrationsDir);
  if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
    throw new Error("migrations directory must be a real directory");
  }
  const versions: string[] = [];
  const seen = new Set<string>();
  for (const name of readdirSync(migrationsDir).sort()) {
    const fullPath = join(migrationsDir, name);
    const stat = lstatSync(fullPath);
    if (!stat.isFile() || stat.isSymbolicLink()) {
      throw new Error(`migration entry ${name} must be a regular file`);
    }
    const match = MIGRATION_FILE_RE.exec(name);
    if (match?.[1] === undefined) {
      throw new Error(`unexpected file in migrations directory: ${name}`);
    }
    if (seen.has(match[1])) {
      throw new Error(`duplicate migration version in repository: ${match[1]}`);
    }
    seen.add(match[1]);
    versions.push(match[1]);
  }
  return versions;
}

function unwrapTableCell(raw: string): string {
  const trimmed = raw.trim();
  return trimmed.length >= 2 && trimmed.startsWith("`") && trimmed.endsWith("`")
    ? trimmed.slice(1, -1).trim()
    : trimmed;
}

function recordVersion(
  value: string,
  kind: "local" | "remote",
  seen: Set<string>,
  target: string[],
): string | null {
  if (value === "") return null;
  if (!VERSION_RE.test(value)) {
    return `unexpected ${kind} migration version ${JSON.stringify(value)}`;
  }
  if (seen.has(value)) {
    return `duplicate ${kind} migration version ${value}`;
  }
  seen.add(value);
  target.push(value);
  return null;
}

function parseMigrationListJson(trimmed: string): ParseMigrationListResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { ok: false, problem: "supabase migration list output was invalid JSON" };
  }
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    !("migrations" in parsed) ||
    !Array.isArray(parsed.migrations)
  ) {
    return {
      ok: false,
      problem: "supabase migration list JSON contained no migrations array",
    };
  }
  const local: string[] = [];
  const remote: string[] = [];
  const seenLocal = new Set<string>();
  const seenRemote = new Set<string>();
  for (const row of parsed.migrations) {
    if (typeof row !== "object" || row === null || Array.isArray(row)) {
      return { ok: false, problem: "supabase migration list JSON contained a non-object entry" };
    }
    const rawLocal = "local" in row ? (row.local ?? "") : "";
    const rawRemote = "remote" in row ? (row.remote ?? "") : "";
    if (typeof rawLocal !== "string") {
      return {
        ok: false,
        problem: `unexpected local migration version ${JSON.stringify(rawLocal)}`,
      };
    }
    if (typeof rawRemote !== "string") {
      return {
        ok: false,
        problem: `unexpected remote migration version ${JSON.stringify(rawRemote)}`,
      };
    }
    const localErr = recordVersion(rawLocal.trim(), "local", seenLocal, local);
    if (localErr !== null) return { ok: false, problem: localErr };
    const remoteErr = recordVersion(rawRemote.trim(), "remote", seenRemote, remote);
    if (remoteErr !== null) return { ok: false, problem: remoteErr };
  }
  return { ok: true, local: [...local].sort(), remote: [...remote].sort() };
}

export function parseMigrationList(output: string): ParseMigrationListResult {
  const cleaned = stripAnsi(output);
  const trimmedAll = cleaned.trim();
  if (trimmedAll.startsWith("{")) {
    return parseMigrationListJson(trimmedAll);
  }
  const lines = cleaned.split(/\r?\n/);
  const headerIdx = lines.findIndex((line) => /^\s*\|?\s*Local\s*\|\s*Remote\s*\|/i.test(line));
  if (headerIdx < 0) {
    return {
      ok: false,
      problem: "supabase migration list output contained no Local | Remote table",
    };
  }
  const hasOuterPipes = (lines[headerIdx] ?? "").trimStart().startsWith("|");
  const local: string[] = [];
  const remote: string[] = [];
  const seenLocal = new Set<string>();
  const seenRemote = new Set<string>();
  for (const line of lines.slice(headerIdx + 1)) {
    const trimmed = line.trim();
    if (trimmed === "" || /^[-+|: ]+$/.test(trimmed)) continue;
    if (!line.includes("|")) break;
    const rawRow = hasOuterPipes ? trimmed.replace(/^\|/, "").replace(/\|$/, "") : line;
    const cols = rawRow.split("|").map((c) => unwrapTableCell(c));
    const localErr = recordVersion(cols[0] ?? "", "local", seenLocal, local);
    if (localErr !== null) return { ok: false, problem: localErr };
    const remoteErr = recordVersion(cols[1] ?? "", "remote", seenRemote, remote);
    if (remoteErr !== null) return { ok: false, problem: remoteErr };
  }
  return { ok: true, local: [...local].sort(), remote: [...remote].sort() };
}

export function compareMigrationVersions(
  repoVersions: readonly string[],
  list: { readonly local: readonly string[]; readonly remote: readonly string[] },
): MigrationComparison {
  const repoSet = new Set(repoVersions);
  const localSet = new Set(list.local);
  const remoteSet = new Set(list.remote);

  const missingRemote = repoVersions.filter((v) => !remoteSet.has(v));
  const remoteOnly = list.remote.filter((v) => !repoSet.has(v));
  const localMismatch = [
    ...repoVersions.filter((v) => !localSet.has(v)),
    ...list.local.filter((v) => !repoSet.has(v)),
  ];

  if (
    repoVersions.length === 0 ||
    missingRemote.length > 0 ||
    remoteOnly.length > 0 ||
    localMismatch.length > 0
  ) {
    return { ok: false, missingRemote, remoteOnly, localMismatch };
  }
  return { ok: true, count: repoVersions.length };
}

export function buildVerifyFullDbUrl(rawUrl: string, caFilePath?: string): string {
  const trimmed = rawUrl.trim();
  const parsed = URL.parse(trimmed);
  if (parsed === null || !POSTGRES_SCHEMES.has(parsed.protocol) || parsed.hostname === "") {
    throw new Error("Hosted DB URL must be a valid postgres:// or postgresql:// URL");
  }
  parsed.searchParams.delete("ssl");
  parsed.searchParams.set("sslmode", "verify-full");
  if (caFilePath !== undefined && caFilePath !== "") {
    parsed.searchParams.set("sslrootcert", caFilePath);
  } else {
    parsed.searchParams.delete("sslrootcert");
  }
  return parsed.toString();
}

export function targetIdentity(rawUrl: string): string {
  const parsed = URL.parse(rawUrl.trim());
  if (parsed === null || !POSTGRES_SCHEMES.has(parsed.protocol) || parsed.hostname === "") {
    throw new Error("Hosted DB URL must be a valid postgres:// or postgresql:// URL");
  }
  const port = parsed.port === "" ? "5432" : parsed.port;
  return `${parsed.username.toLowerCase()}@${parsed.hostname.toLowerCase()}:${port}${parsed.pathname}`;
}

export function assertDistinctTargets(stagingUrl: string, prodUrl: string): void {
  if (targetIdentity(stagingUrl) === targetIdentity(prodUrl)) {
    throw new Error("SUPABASE_STAGING_DB_URL and SUPABASE_DB_URL must target distinct databases");
  }
}

async function runSupabase(
  args: readonly string[],
  cwd: string,
  secrets: readonly string[],
): Promise<{ readonly stdout: string; readonly stderr: string }> {
  const child = Bun.spawn(["supabase", ...args], {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) {
    throw new Error(
      `supabase ${args[0] ?? ""} ${args[1] ?? ""} failed (exit ${code}): ${redactDbSecrets(stderr || stdout, secrets).trim()}`,
    );
  }
  return { stdout, stderr };
}

export async function syncRuntimeRolePasswords(params: {
  readonly dbUrl: string;
  readonly sumdoorApiPassword: string;
  readonly sumdoorJobsPassword: string;
  readonly sslCa?: string;
}): Promise<void> {
  if (params.sumdoorApiPassword === "" || params.sumdoorJobsPassword === "") {
    throw new Error("SUMDOOR_API_DB_PASSWORD and SUMDOOR_JOBS_DB_PASSWORD must both be non-empty");
  }
  const clientUrl = buildVerifyFullDbUrl(params.dbUrl);
  const secrets = collectSecrets(
    [params.dbUrl, clientUrl],
    [params.sumdoorApiPassword, params.sumdoorJobsPassword],
  );
  const ca = params.sslCa ?? loadBundledSupabaseCa();
  let sql: postgres.Sql | undefined;
  try {
    sql = postgres(clientUrl, {
      max: 1,
      prepare: false,
      ssl: { ca, rejectUnauthorized: true },
      connect_timeout: 15,
    });
    await sql.begin(async (tx) => {
      await tx`select set_config('app.pw_api', ${params.sumdoorApiPassword}, true)`;
      await tx`select set_config('app.pw_jobs', ${params.sumdoorJobsPassword}, true)`;
      await tx`
        do $$
        begin
          execute format('alter role sumdoor_api with password %L', current_setting('app.pw_api'));
          execute format('alter role sumdoor_jobs with password %L', current_setting('app.pw_jobs'));
        end
        $$
      `;
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`runtime role password sync failed: ${redactDbSecrets(message, secrets)}`);
  } finally {
    await sql?.end({ timeout: 5 }).catch(() => {});
  }
}

async function migrateOneTarget(params: {
  readonly label: "staging" | "production";
  readonly dbUrl: string;
  readonly supabaseWorkdir: string;
  readonly repoVersions: readonly string[];
  readonly sumdoorApiPassword: string;
  readonly sumdoorJobsPassword: string;
}): Promise<void> {
  const cliDbUrl = buildVerifyFullDbUrl(params.dbUrl, REPO_SUPABASE_CA_PATH);
  const secrets = collectSecrets(
    [params.dbUrl, cliDbUrl],
    [params.sumdoorApiPassword, params.sumdoorJobsPassword],
  );
  const caPem = readFileSync(REPO_SUPABASE_CA_PATH, "utf8");

  process.stdout.write(
    `migrate[${params.label}]: dry-run push (${params.repoVersions.length} repo migrations)\n`,
  );
  await runSupabase(
    ["db", "push", "--db-url", cliDbUrl, "--include-all", "--dry-run"],
    params.supabaseWorkdir,
    secrets,
  );

  process.stdout.write(`migrate[${params.label}]: applying migrations\n`);
  await runSupabase(
    ["db", "push", "--db-url", cliDbUrl, "--include-all"],
    params.supabaseWorkdir,
    secrets,
  );

  process.stdout.write(`migrate[${params.label}]: reading back supabase migration list\n`);
  const listed = await runSupabase(
    ["migration", "list", "--db-url", cliDbUrl],
    params.supabaseWorkdir,
    secrets,
  );
  const parsedList = parseMigrationList(listed.stdout);
  if (!parsedList.ok) {
    throw new Error(`migrate[${params.label}]: ${parsedList.problem}`);
  }
  const comparison = compareMigrationVersions(params.repoVersions, parsedList);
  if (!comparison.ok) {
    throw new Error(
      `migrate[${params.label}]: migration list read-back mismatch (missingRemote=${JSON.stringify(comparison.missingRemote)}, remoteOnly=${JSON.stringify(comparison.remoteOnly)}, localMismatch=${JSON.stringify(comparison.localMismatch)})`,
    );
  }
  process.stdout.write(
    `migrate[${params.label}]: read-back ok (${comparison.count}/${comparison.count} versions matched, 0 remote-only)\n`,
  );

  process.stdout.write(
    `migrate[${params.label}]: syncing sumdoor_api and sumdoor_jobs passwords\n`,
  );
  await syncRuntimeRolePasswords({
    dbUrl: params.dbUrl,
    sumdoorApiPassword: params.sumdoorApiPassword,
    sumdoorJobsPassword: params.sumdoorJobsPassword,
    sslCa: caPem,
  });
  process.stdout.write(`migrate[${params.label}]: done\n`);
}

if (import.meta.main) {
  const repoRootDir = resolve(import.meta.dir, "../..");
  const supabaseWorkdir = join(repoRootDir, "packages/supabase");
  const migrationsDir = join(supabaseWorkdir, "supabase/migrations");
  const stagingUrl = process.env.SUPABASE_STAGING_DB_URL?.trim() ?? "";
  const prodUrl = process.env.SUPABASE_DB_URL?.trim() ?? "";
  const apiPw = process.env.SUMDOOR_API_DB_PASSWORD?.trim() ?? "";
  const jobsPw = process.env.SUMDOOR_JOBS_DB_PASSWORD?.trim() ?? "";
  if (stagingUrl === "" || prodUrl === "" || apiPw === "" || jobsPw === "") {
    process.stderr.write(
      "production-migrate: SUPABASE_STAGING_DB_URL, SUPABASE_DB_URL, SUMDOOR_API_DB_PASSWORD and SUMDOOR_JOBS_DB_PASSWORD are required\n",
    );
    process.exit(2);
  }
  const allSecrets = collectSecrets([stagingUrl, prodUrl], [apiPw, jobsPw]);
  try {
    assertDistinctTargets(stagingUrl, prodUrl);
    const repoVersions = readRepoMigrationVersions(migrationsDir);
    if (repoVersions.length === 0) {
      throw new Error("production-migrate: no migration files found");
    }
    await migrateOneTarget({
      label: "staging",
      dbUrl: stagingUrl,
      supabaseWorkdir,
      repoVersions,
      sumdoorApiPassword: apiPw,
      sumdoorJobsPassword: jobsPw,
    });
    await migrateOneTarget({
      label: "production",
      dbUrl: prodUrl,
      supabaseWorkdir,
      repoVersions,
      sumdoorApiPassword: apiPw,
      sumdoorJobsPassword: jobsPw,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`${redactDbSecrets(message, allSecrets)}\n`);
    process.exit(1);
  }
}
