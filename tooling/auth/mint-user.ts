import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import postgres from "postgres";
import { type Lane, laneProjectId, parseLane } from "../stack/lanes";
import { repoRoot, stackDir } from "../stack/new";
import { parseEnv } from "../stack/render";

export const USAGE =
  "usage: bun tooling/auth/mint-user.ts --email <email> [--platform-admin <governance,support>] [--hosted]\n";
const NO_LANE = ".env names no lane stack this worktree rendered; run bun run stack:new <lane>";
const ALLOWED_CAPABILITIES = ["governance", "support"] as const;
const LOCAL_HOSTS: ReadonlySet<string> = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);
const POSTGRES_SCHEMES: ReadonlySet<string> = new Set(["postgres:", "postgresql:"]);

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

type Minted =
  | { readonly ok: true; readonly id: string; readonly email: string }
  | { readonly ok: false; readonly problem: string };

type PlatformGrantResult =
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

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isLocalHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return LOCAL_HOSTS.has(lower) || lower.endsWith(".localhost");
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
  const config: unknown = Bun.TOML.parse(readFileSync(path, "utf8"));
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
  const lane = parseLane(env.get("NECH_STACK_LANE") ?? "");
  const ports = lane.ok ? renderedPorts(root, lane.lane) : undefined;
  if (!lane.ok || ports === undefined) return { ok: false, problem: NO_LANE };
  const expected = `http://127.0.0.1:${ports.apiPort}`;
  const raw = env.get("SUPABASE_URL");
  const api = URL.parse(raw ?? "");
  if (api === null || api.origin !== expected) {
    return {
      ok: false,
      problem: `SUPABASE_URL in .env is ${raw ?? "missing"}, not lane ${lane.lane}'s ${expected}`,
    };
  }
  const secretKey = env.get("SUPABASE_SECRET_KEY") ?? "";
  if (secretKey === "") {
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
  if (api === null || api.protocol !== "https:" || isLocalHostname(api.hostname)) {
    return {
      ok: false,
      problem: `HOSTED_SUPABASE_URL must be a non-local https:// URL for --hosted (got ${rawUrl === "" ? "missing" : rawUrl})`,
    };
  }
  const secretKey = env.HOSTED_SUPABASE_SECRET_KEY?.trim() ?? "";
  if (secretKey === "") {
    return { ok: false, problem: "HOSTED_SUPABASE_SECRET_KEY is not set for --hosted" };
  }
  if (!needsDb) {
    return { ok: true, api, secretKey, dbUrl: null, dbSsl: "require" };
  }
  const dbUrl = env.HOSTED_SUPABASE_DB_URL?.trim() ?? "";
  const parsedDb = URL.parse(dbUrl);
  if (
    parsedDb === null ||
    !POSTGRES_SCHEMES.has(parsedDb.protocol) ||
    isLocalHostname(parsedDb.hostname)
  ) {
    return {
      ok: false,
      problem:
        "HOSTED_SUPABASE_DB_URL must be a non-local postgres:// or postgresql:// owner URL for --hosted --platform-admin",
    };
  }
  const caFile = env.HOSTED_SUPABASE_CA_FILE?.trim() ?? "";
  if (caFile !== "") {
    if (!existsSync(caFile)) {
      return { ok: false, problem: `HOSTED_SUPABASE_CA_FILE does not exist: ${caFile}` };
    }
    return {
      ok: true,
      api,
      secretKey,
      dbUrl,
      dbSsl: { ca: readFileSync(caFile, "utf8"), rejectUnauthorized: true },
    };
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

async function mintUser(api: URL, secretKey: string, email: string): Promise<Minted> {
  const response = await fetch(new URL("/auth/v1/admin/users", api), {
    method: "POST",
    headers: { apikey: secretKey, "content-type": "application/json" },
    body: JSON.stringify({ email, email_confirm: true }),
  });
  const body: unknown = await response.json();
  return readAnswer(response.status, body);
}

export async function grantPlatformAdmin(params: {
  readonly dbUrl: string;
  readonly ssl: false | "require" | { readonly ca: string; readonly rejectUnauthorized: true };
  readonly userId: string;
  readonly capabilities: readonly PlatformCapability[];
}): Promise<PlatformGrantResult> {
  const sql = postgres(params.dbUrl, {
    max: 1,
    ssl: params.ssl,
    connect_timeout: 15,
  });
  try {
    const caps = [...params.capabilities];
    const requestId = randomUUID();
    const result = await sql.begin(async (tx) => {
      const userRows = await tx<{ id: string }[]>`
        select id from public.users where id = ${params.userId}::uuid
      `;
      if (userRows.length === 0) {
        return {
          ok: false as const,
          problem: `public.users row missing for minted User ${params.userId}; run migrations first`,
        };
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
      const beforeJson = before === null ? null : sql.json(before);
      const afterJson = sql.json(after);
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
      const auditId = auditRows[0]?.audit_id;
      if (typeof auditId !== "string" || auditId === "") {
        return { ok: false as const, problem: "private.record_platform_operation returned no id" };
      }
      return { ok: true as const, capabilities: params.capabilities, auditId };
    });
    return result;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, problem: `platform_admin grant failed: ${message}` };
  } finally {
    await sql.end({ timeout: 5 });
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
  const minted = await mintUser(target.api, target.secretKey, parsed.email);
  if (!minted.ok) {
    process.stderr.write(`mint-user: ${minted.problem}\n`);
    process.exit(1);
  }
  if (parsed.capabilities === null) {
    process.stdout.write(`${JSON.stringify({ id: minted.id, email: minted.email })}\n`);
    process.exit(0);
  }
  if (target.dbUrl === null) {
    process.stderr.write("mint-user: missing database target for --platform-admin\n");
    process.exit(2);
  }
  const granted = await grantPlatformAdmin({
    dbUrl: target.dbUrl,
    ssl: target.dbSsl,
    userId: minted.id,
    capabilities: parsed.capabilities,
  });
  if (!granted.ok) {
    process.stderr.write(`mint-user: ${granted.problem}\n`);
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
