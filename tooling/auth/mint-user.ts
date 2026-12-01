import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { isIP } from "node:net";
import { join } from "node:path";
import postgres from "postgres";
import { type Lane, laneProjectId, parseLane } from "../stack/lanes";
import { repoRoot, stackDir } from "../stack/new";
import { parseEnv } from "../stack/render";

export const USAGE =
  "usage: bun tooling/auth/mint-user.ts --email <email> [--platform-admin <governance,support>] [--hosted]\n";
const NO_LANE = ".env names no lane stack this worktree rendered; run bun run stack:new <lane>";
const ALLOWED_CAPABILITIES = ["governance", "support"] as const;
const POSTGRES_SCHEMES: ReadonlySet<string> = new Set(["postgres:", "postgresql:"]);
const HTTP_TIMEOUT_MS = 15_000;

export type PlatformCapability = (typeof ALLOWED_CAPABILITIES)[number];

export type ParsedMintArgs =
  | {
      readonly ok: true;
      readonly email: string;
      readonly capabilities: readonly PlatformCapability[] | null;
      readonly hosted: boolean;
    }
  | { readonly ok: false; readonly problem: string };

export type Target =
  | {
      readonly ok: true;
      readonly api: URL;
      readonly secretKey: string;
      readonly dbUrl: string | null;
      readonly dbSsl:
        | false
        | "require"
        | { readonly ca: string; readonly rejectUnauthorized: true };
    }
  | { readonly ok: false; readonly problem: string };

export type Minted =
  | { readonly ok: true; readonly id: string; readonly email: string }
  | { readonly ok: false; readonly problem: string };

export type PlatformGrantResult =
  | {
      readonly ok: true;
      readonly capabilities: readonly PlatformCapability[];
      readonly auditId: string;
    }
  | { readonly ok: false; readonly problem: string };

interface RenderedPorts {
  readonly apiPort: number;
  readonly dbPort: number | undefined;
}

class GrantRollbackError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GrantRollbackError";
  }
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function safeDecodeURIComponent(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export function redactSecrets(message: string, secrets: readonly string[] = []): string {
  let out = message.replace(/([a-z][a-z0-9+.-]*:\/\/)([^\s/?#]+)@/gi, "$1[REDACTED]@");
  const sorted = [...new Set(secrets.filter((s) => s !== ""))].sort((a, b) => b.length - a.length);
  for (const secret of sorted) {
    out = out.replaceAll(secret, "[REDACTED]");
  }
  return out;
}

function parseIpv4Part(part: string): number | null {
  if (part === "") return null;
  if (/^0x[0-9a-f]+$/i.test(part)) return Number.parseInt(part.slice(2), 16);
  if (/^0[0-7]+$/.test(part)) return Number.parseInt(part, 8);
  if (/^\d+$/.test(part)) return Number.parseInt(part, 10);
  return null;
}

function parseIpv4Int(host: string): number | null {
  const parts = host.split(".");
  if (parts.length < 1 || parts.length > 4) return null;
  const nums: number[] = [];
  for (const part of parts) {
    const parsed = parseIpv4Part(part);
    if (parsed === null || !Number.isSafeInteger(parsed) || parsed < 0) return null;
    nums.push(parsed);
  }
  const last = nums[nums.length - 1];
  if (last === undefined) return null;
  const maxLast = 256 ** (5 - nums.length) - 1;
  if (last > maxLast) return null;
  for (let i = 0; i < nums.length - 1; i++) {
    const octet = nums[i];
    if (octet === undefined || octet > 255) return null;
  }
  let value = last;
  for (let i = 0; i < nums.length - 1; i++) {
    const octet = nums[i] ?? 0;
    value += octet * 256 ** (3 - i);
  }
  return value >>> 0;
}

function isBlockedIpv4(ip: number): boolean {
  const a = (ip >>> 24) & 0xff;
  const b = (ip >>> 16) & 0xff;
  if (a === 0 || a === 10 || a === 127 || a >= 224) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  return false;
}

function parseIpv6Groups(raw: string): number[] | null {
  const host = raw.toLowerCase();
  if (isIP(host) !== 6) return null;
  let normalized = host;
  const lastColon = host.lastIndexOf(":");
  if (lastColon >= 0 && host.slice(lastColon + 1).includes(".")) {
    const v4 = parseIpv4Int(host.slice(lastColon + 1));
    if (v4 === null) return null;
    const hi = ((v4 >>> 16) & 0xffff).toString(16);
    const lo = (v4 & 0xffff).toString(16);
    normalized = `${host.slice(0, lastColon)}:${hi}:${lo}`;
  }
  const halves = normalized.split("::");
  if (halves.length > 2) return null;
  const left = halves[0] === "" ? [] : (halves[0]?.split(":") ?? []);
  const right = halves.length === 2 && halves[1] !== "" ? (halves[1]?.split(":") ?? []) : [];
  const missing = 8 - (left.length + right.length);
  if (missing < 0 || (halves.length === 1 && missing !== 0)) return null;
  const all = [...left, ...Array<string>(missing).fill("0"), ...right];
  const groups: number[] = [];
  for (const hex of all) {
    if (!/^[0-9a-f]{1,4}$/.test(hex)) return null;
    groups.push(Number.parseInt(hex, 16));
  }
  return groups.length === 8 ? groups : null;
}

function isBlockedIpv6(raw: string): boolean {
  const g = parseIpv6Groups(raw);
  if (g === null) return true;
  const allZero = g.every((part) => part === 0);
  if (allZero) return true;
  const isLoopback = g.slice(0, 7).every((part) => part === 0) && g[7] === 1;
  if (isLoopback) return true;
  const first = g[0] ?? 0;
  if ((first & 0xfe00) === 0xfc00) return true;
  if ((first & 0xffc0) === 0xfe80) return true;
  if ((first & 0xff00) === 0xff00) return true;
  const mappedV4 = (((g[6] ?? 0) << 16) | (g[7] ?? 0)) >>> 0;
  const isV4Mapped = g.slice(0, 5).every((part) => part === 0) && g[5] === 0xffff;
  const isV4Compat = g.slice(0, 6).every((part) => part === 0);
  const isV4Translated = g.slice(0, 4).every((part) => part === 0) && g[4] === 0xffff && g[5] === 0;
  if (isV4Mapped || isV4Compat || isV4Translated) {
    return isBlockedIpv4(mappedV4);
  }
  return false;
}

export function isLocalOrPrivateHost(rawHost: string): boolean {
  const unbracketed =
    rawHost.startsWith("[") && rawHost.endsWith("]") ? rawHost.slice(1, -1) : rawHost;
  const trimmed = unbracketed.trim().toLowerCase().replace(/\.+$/, "");
  if (trimmed === "") return true;
  if (trimmed === "localhost" || trimmed.endsWith(".localhost")) return true;
  if (trimmed.includes(":")) return isBlockedIpv6(trimmed);
  const v4 = parseIpv4Int(trimmed);
  if (v4 !== null) return isBlockedIpv4(v4);
  return false;
}

function hasControlOrWhitespace(value: string): boolean {
  return /[\s\r\n]/.test(value);
}

export function parseCapabilities(
  raw: string,
):
  | { readonly ok: true; readonly capabilities: readonly PlatformCapability[] }
  | { readonly ok: false; readonly problem: string } {
  const parts = raw
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part !== "");
  if (parts.length === 0) {
    return {
      ok: false,
      problem: "mint-user: --platform-admin requires governance and/or support\n",
    };
  }
  const seen = new Set<PlatformCapability>();
  const result: PlatformCapability[] = [];
  for (const part of parts) {
    if (part !== "governance" && part !== "support") {
      return {
        ok: false,
        problem: `mint-user: unknown platform capability ${JSON.stringify(part)} (expected governance, support)\n`,
      };
    }
    if (seen.has(part)) {
      return {
        ok: false,
        problem: `mint-user: duplicate platform capability ${JSON.stringify(part)}\n`,
      };
    }
    seen.add(part);
    result.push(part);
  }
  return { ok: true, capabilities: result };
}

export function parseMintArgs(args: readonly string[]): ParsedMintArgs {
  let email: string | undefined;
  let capabilities: readonly PlatformCapability[] | null = null;
  let hosted = false;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--email") {
      if (email !== undefined) return { ok: false, problem: USAGE };
      const value = args[i + 1];
      if (value === undefined || value.trim() === "" || /\s/.test(value) || !value.includes("@")) {
        return { ok: false, problem: USAGE };
      }
      email = value;
      i++;
      continue;
    }
    if (arg === "--platform-admin") {
      if (capabilities !== null) return { ok: false, problem: USAGE };
      const value = args[i + 1];
      if (value === undefined) return { ok: false, problem: USAGE };
      const parsed = parseCapabilities(value);
      if (!parsed.ok) return parsed;
      capabilities = parsed.capabilities;
      i++;
      continue;
    }
    if (arg === "--hosted") {
      if (hosted) return { ok: false, problem: USAGE };
      hosted = true;
      continue;
    }
    return { ok: false, problem: USAGE };
  }

  if (email === undefined) return { ok: false, problem: USAGE };
  return { ok: true, email, capabilities, hosted };
}

function renderedPorts(root: string, lane: Lane): RenderedPorts | undefined {
  const path = join(stackDir(root, lane), "supabase/config.toml");
  if (!existsSync(path)) return undefined;
  let config: unknown;
  try {
    config = Bun.TOML.parse(readFileSync(path, "utf8"));
  } catch {
    return undefined;
  }
  if (!isRecord(config) || config.project_id !== laneProjectId(lane) || !isRecord(config.api)) {
    return undefined;
  }
  if (typeof config.api.port !== "number") return undefined;
  const dbPort =
    isRecord(config.db) && typeof config.db.port === "number" ? config.db.port : undefined;
  return { apiPort: config.api.port, dbPort };
}

export function laneTarget(root: string, needsDb: boolean): Target {
  const envPath = join(root, ".env");
  const env = parseEnv(existsSync(envPath) ? readFileSync(envPath, "utf8") : "");
  const lane = parseLane(env.get("SUMDOOR_STACK_LANE") ?? "");
  const ports = lane.ok ? renderedPorts(root, lane.lane) : undefined;
  if (!lane.ok || ports === undefined) return { ok: false, problem: NO_LANE };
  const expected = `http://127.0.0.1:${ports.apiPort}`;
  const raw = env.get("SUPABASE_URL");
  const api = URL.parse(raw ?? "");
  if (api === null || api.origin !== expected || api.username !== "" || api.password !== "") {
    return {
      ok: false,
      problem: `SUPABASE_URL in .env is ${raw === undefined ? "missing" : redactSecrets(raw)}, not lane ${lane.lane}'s ${expected}`,
    };
  }
  const secretKey = (env.get("SUPABASE_SECRET_KEY") ?? "").trim();
  if (secretKey === "" || hasControlOrWhitespace(secretKey)) {
    return { ok: false, problem: `.env has no SUPABASE_SECRET_KEY for lane ${lane.lane}` };
  }
  if (!needsDb) {
    return { ok: true, api, secretKey, dbUrl: null, dbSsl: false };
  }
  if (ports.dbPort === undefined) {
    return {
      ok: false,
      problem: `lane ${lane.lane}'s rendered config.toml has no [db] port for --platform-admin`,
    };
  }
  return {
    ok: true,
    api,
    secretKey,
    dbUrl: `postgresql://postgres:postgres@127.0.0.1:${ports.dbPort}/postgres`,
    dbSsl: false,
  };
}

export function hostedTarget(
  env: Readonly<Record<string, string | undefined>>,
  needsDb: boolean,
): Target {
  const rawUrl = env.HOSTED_SUPABASE_URL?.trim() ?? "";
  const api = URL.parse(rawUrl);
  if (
    api === null ||
    api.protocol !== "https:" ||
    api.username !== "" ||
    api.password !== "" ||
    isLocalOrPrivateHost(api.hostname)
  ) {
    return {
      ok: false,
      problem:
        "HOSTED_SUPABASE_URL must be a public https:// URL with no embedded credentials for --hosted",
    };
  }
  const secretKey = env.HOSTED_SUPABASE_SECRET_KEY?.trim() ?? "";
  if (secretKey === "" || hasControlOrWhitespace(secretKey)) {
    return {
      ok: false,
      problem: "HOSTED_SUPABASE_SECRET_KEY must be a non-empty key with no whitespace for --hosted",
    };
  }
  if (!needsDb) {
    return { ok: true, api, secretKey, dbUrl: null, dbSsl: "require" };
  }
  const dbUrl = env.HOSTED_SUPABASE_DB_URL?.trim() ?? "";
  const parsedDb = URL.parse(dbUrl);
  if (
    parsedDb === null ||
    !POSTGRES_SCHEMES.has(parsedDb.protocol) ||
    isLocalOrPrivateHost(parsedDb.hostname)
  ) {
    return {
      ok: false,
      problem:
        "HOSTED_SUPABASE_DB_URL must be a non-local postgres:// or postgresql:// owner URL for --hosted --platform-admin",
    };
  }
  const caFile = env.HOSTED_SUPABASE_CA_FILE?.trim() ?? "";
  if (caFile !== "") {
    const fileStat = statSync(caFile, { throwIfNoEntry: false });
    if (!fileStat?.isFile()) {
      return { ok: false, problem: `HOSTED_SUPABASE_CA_FILE is not a readable file: ${caFile}` };
    }
    try {
      return {
        ok: true,
        api,
        secretKey,
        dbUrl,
        dbSsl: { ca: readFileSync(caFile, "utf8"), rejectUnauthorized: true },
      };
    } catch {
      return { ok: false, problem: `HOSTED_SUPABASE_CA_FILE could not be read: ${caFile}` };
    }
  }
  return { ok: true, api, secretKey, dbUrl, dbSsl: "require" };
}

function readAnswer(status: number, body: unknown): Minted {
  if (!isRecord(body)) {
    return { ok: false, problem: `GoTrue answered ${status} with no JSON object` };
  }
  if (status !== 200) {
    const code = typeof body.error_code === "string" ? body.error_code : "with no error_code";
    return { ok: false, problem: `GoTrue answered ${status} ${code}` };
  }
  const { id, email } = body;
  if (typeof id !== "string" || typeof email !== "string") {
    return { ok: false, problem: `GoTrue answered ${status} with no User id and email` };
  }
  return { ok: true, id, email };
}

export async function mintUser(api: URL, secretKey: string, email: string): Promise<Minted> {
  let response: Response;
  try {
    response = await fetch(new URL("/auth/v1/admin/users", api), {
      method: "POST",
      headers: { apikey: secretKey, "content-type": "application/json" },
      body: JSON.stringify({ email, email_confirm: true }),
      signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      problem: `GoTrue request failed: ${redactSecrets(message, [secretKey])}`,
    };
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    await response.body?.cancel().catch(() => {});
    return { ok: false, problem: `GoTrue answered ${response.status} with non-JSON body` };
  }
  return readAnswer(response.status, body);
}

async function deleteMintedUser(api: URL, secretKey: string, userId: string): Promise<boolean> {
  try {
    const response = await fetch(
      new URL(`/auth/v1/admin/users/${encodeURIComponent(userId)}`, api),
      {
        method: "DELETE",
        headers: { apikey: secretKey },
        signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
      },
    );
    await response.body?.cancel().catch(() => {});
    return response.ok;
  } catch {
    return false;
  }
}

export async function grantPlatformAdmin(params: {
  readonly dbUrl: string;
  readonly ssl: false | "require" | { readonly ca: string; readonly rejectUnauthorized: true };
  readonly userId: string;
  readonly capabilities: readonly PlatformCapability[];
}): Promise<PlatformGrantResult> {
  const parsedDb = URL.parse(params.dbUrl);
  const rawPass = parsedDb?.password ?? "";
  const secrets = [params.dbUrl, rawPass, safeDecodeURIComponent(rawPass)];
  let sql: postgres.Sql | undefined;
  try {
    sql = postgres(params.dbUrl, {
      max: 1,
      ssl: params.ssl,
      connect_timeout: 15,
    });
    const activeSql = sql;
    const caps = [...params.capabilities];
    const requestId = randomUUID();
    const auditId = await activeSql.begin(async (tx) => {
      const userRows = await tx<{ id: string }[]>`
        select id from public.users where id = ${params.userId}::uuid
      `;
      if (userRows.length === 0) {
        throw new GrantRollbackError(
          `public.users row missing for minted User ${params.userId}; run migrations first`,
        );
      }
      const existingRows = await tx<{ user_id: string; capabilities: string[] }[]>`
        select user_id, capabilities
        from private.platform_admin
        where user_id = ${params.userId}::uuid
        for update
      `;
      const before =
        existingRows[0] === undefined
          ? null
          : { user_id: existingRows[0].user_id, capabilities: existingRows[0].capabilities };
      await tx`
        insert into private.platform_admin (user_id, capabilities, granted_by)
        values (${params.userId}::uuid, ${caps}::text[], null)
        on conflict (user_id) do update
          set capabilities = excluded.capabilities,
              granted_at = now(),
              granted_by = null
      `;
      const after = { user_id: params.userId, capabilities: caps };
      const beforeJson = before === null ? null : activeSql.json(before);
      const afterJson = activeSql.json(after);
      const auditRows = await tx<{ audit_id: string }[]>`
        select private.record_platform_operation(
          null::text,
          'bootstrap.mint_user'::text,
          'platform_admin'::text,
          ${params.userId}::text,
          null::uuid,
          ${beforeJson},
          ${afterJson},
          ${requestId}::text
        ) as audit_id
      `;
      const returnedAuditId = auditRows[0]?.audit_id;
      if (typeof returnedAuditId !== "string" || returnedAuditId === "") {
        throw new GrantRollbackError("private.record_platform_operation returned no id");
      }
      return returnedAuditId;
    });
    return { ok: true, capabilities: params.capabilities, auditId };
  } catch (error) {
    if (error instanceof GrantRollbackError) {
      return { ok: false, problem: error.message };
    }
    const message = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      problem: `platform_admin grant failed: ${redactSecrets(message, secrets)}`,
    };
  } finally {
    await sql?.end({ timeout: 5 }).catch(() => {});
  }
}

if (import.meta.main) {
  const parsed = parseMintArgs(process.argv.slice(2));
  if (!parsed.ok) {
    process.stderr.write(parsed.problem);
    process.exit(2);
  }
  const needsDb = parsed.capabilities !== null;
  const target = parsed.hosted
    ? hostedTarget(process.env, needsDb)
    : laneTarget(repoRoot(), needsDb);
  if (!target.ok) {
    process.stderr.write(`mint-user: ${target.problem}\n`);
    process.exit(2);
  }
  if (parsed.capabilities !== null && target.dbUrl === null) {
    process.stderr.write("mint-user: missing database target for --platform-admin\n");
    process.exit(2);
  }
  const minted = await mintUser(target.api, target.secretKey, parsed.email);
  if (!minted.ok) {
    process.stderr.write(`mint-user: ${minted.problem}\n`);
    process.exit(1);
  }
  if (parsed.capabilities === null || target.dbUrl === null) {
    process.stdout.write(`${JSON.stringify({ id: minted.id, email: minted.email })}\n`);
    process.exit(0);
  }
  const granted = await grantPlatformAdmin({
    dbUrl: target.dbUrl,
    ssl: target.dbSsl,
    userId: minted.id,
    capabilities: parsed.capabilities,
  });
  if (!granted.ok) {
    const rolledBack = await deleteMintedUser(target.api, target.secretKey, minted.id);
    const suffix = rolledBack ? " (rolled back minted Auth user)" : " (rollback delete failed)";
    process.stderr.write(`mint-user: ${granted.problem}${suffix}\n`);
    process.exit(1);
  }
  process.stdout.write(
    `${JSON.stringify({
      id: minted.id,
      email: minted.email,
      capabilities: granted.capabilities,
      auditId: granted.auditId,
    })}\n`,
  );
}
