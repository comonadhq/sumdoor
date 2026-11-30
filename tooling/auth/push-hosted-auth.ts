import { repoRoot } from "../stack/new";
import {
  buildPatchPayload,
  checkPostgrestSchemas,
  checkSiteUrl,
  diffManagedAuth,
  formatDiffReport,
  loadDesiredHostedAuth,
  MANAGED_AUTH_KEYS,
} from "./hosted-auth";

const DEFAULT_API_BASE = "https://api.supabase.com";
const PROJECT_REF_RE = /^[a-z0-9][a-z0-9-]{2,62}[a-z0-9]$/;
const HTTP_TIMEOUT_MS = 15_000;
const USAGE =
  "usage: SUPABASE_ACCESS_TOKEN=... bun tooling/auth/push-hosted-auth.ts --ref <project-ref> [--apply]\n";

export type ParsedPushArgs =
  | { readonly ok: true; readonly ref: string; readonly apply: boolean }
  | { readonly ok: false; readonly problem: string };

export interface PushHostedAuthOptions {
  readonly ref: string;
  readonly apply: boolean;
  readonly accessToken: string;
  readonly repoRootDir: string;
  readonly apiBaseUrl?: string;
}

export interface PushHostedAuthOutcome {
  readonly exitCode: 0 | 1 | 2 | 3;
  readonly stdout: string;
  readonly stderr: string;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function redactToken(text: string, token: string): string {
  return token === "" ? text : text.replaceAll(token, "[REDACTED]");
}

export function parsePushArgs(args: readonly string[]): ParsedPushArgs {
  let ref: string | undefined;
  let apply = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--ref") {
      if (ref !== undefined) return { ok: false, problem: USAGE };
      const value = args[i + 1];
      if (value === undefined || !PROJECT_REF_RE.test(value)) {
        return { ok: false, problem: USAGE };
      }
      ref = value;
      i++;
      continue;
    }
    if (arg === "--apply") {
      if (apply) return { ok: false, problem: USAGE };
      apply = true;
      continue;
    }
    return { ok: false, problem: USAGE };
  }
  if (ref === undefined) return { ok: false, problem: USAGE };
  return { ok: true, ref, apply };
}

type ApiResult =
  | { readonly ok: true; readonly body: Readonly<Record<string, unknown>> }
  | { readonly ok: false; readonly problem: string };

async function callManagementApi(params: {
  readonly baseUrl: string;
  readonly path: string;
  readonly method: "GET" | "PATCH";
  readonly token: string;
  readonly payload?: Readonly<Record<string, string | number>>;
}): Promise<ApiResult> {
  let response: Response;
  try {
    response = await fetch(new URL(params.path, params.baseUrl), {
      method: params.method,
      headers: {
        authorization: `Bearer ${params.token}`,
        ...(params.payload !== undefined ? { "content-type": "application/json" } : {}),
      },
      body: params.payload !== undefined ? JSON.stringify(params.payload) : undefined,
      signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      problem: `Management API ${params.method} ${params.path} network failure: ${redactToken(message, params.token)}`,
    };
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    return {
      ok: false,
      problem: `Management API ${params.method} ${params.path} answered HTTP ${response.status}`,
    };
  }
  let parsed: unknown;
  try {
    parsed = await response.json();
  } catch (error) {
    await response.body?.cancel().catch(() => {});
    if (error instanceof SyntaxError) {
      return {
        ok: false,
        problem: `Management API ${params.method} ${params.path} returned invalid JSON`,
      };
    }
    const message = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      problem: `Management API ${params.method} ${params.path} body read failed: ${redactToken(message, params.token)}`,
    };
  }
  if (!isRecord(parsed)) {
    return {
      ok: false,
      problem: `Management API ${params.method} ${params.path} returned no JSON object`,
    };
  }
  return { ok: true, body: parsed };
}

export async function runPushHostedAuth(
  options: PushHostedAuthOptions,
): Promise<PushHostedAuthOutcome> {
  const token = options.accessToken.trim();
  if (token === "" || /[\s\r\n]/.test(token)) {
    return {
      exitCode: 2,
      stdout: "",
      stderr:
        "push-hosted-auth: SUPABASE_ACCESS_TOKEN must be a non-empty token with no whitespace; nothing written\n",
    };
  }
  if (!PROJECT_REF_RE.test(options.ref)) {
    return {
      exitCode: 2,
      stdout: "",
      stderr: `push-hosted-auth: invalid project ref ${JSON.stringify(options.ref)}; nothing written\n`,
    };
  }
  const loaded = loadDesiredHostedAuth(options.repoRootDir);
  if (!loaded.ok) {
    return {
      exitCode: 2,
      stdout: "",
      stderr: `push-hosted-auth: ${loaded.problem}; nothing written\n`,
    };
  }

  const baseUrl = options.apiBaseUrl ?? DEFAULT_API_BASE;
  const authPath = `/v1/projects/${options.ref}/config/auth`;
  const postgrestPath = `/v1/projects/${options.ref}/postgrest`;

  const [authBefore, postgrestBefore] = await Promise.all([
    callManagementApi({ baseUrl, path: authPath, method: "GET", token }),
    callManagementApi({ baseUrl, path: postgrestPath, method: "GET", token }),
  ]);
  if (!authBefore.ok) {
    return { exitCode: 3, stdout: "", stderr: `push-hosted-auth: ${authBefore.problem}\n` };
  }
  if (!postgrestBefore.ok) {
    return { exitCode: 3, stdout: "", stderr: `push-hosted-auth: ${postgrestBefore.problem}\n` };
  }

  const siteUrl = checkSiteUrl(authBefore.body);
  const postgrest = checkPostgrestSchemas(postgrestBefore.body);
  const diffs = diffManagedAuth(loaded.desired, authBefore.body);

  if (!options.apply) {
    const report = formatDiffReport({
      ref: options.ref,
      mode: "dry-run",
      siteUrl,
      postgrest,
      diffs,
    });
    if (!postgrest.ok) {
      return {
        exitCode: 1,
        stdout: report,
        stderr: `push-hosted-auth: Data API db_schema read-back differs: expected ${postgrest.expected.join(",")}\n`,
      };
    }
    return { exitCode: 0, stdout: report, stderr: "" };
  }

  if (!siteUrl.ok) {
    return {
      exitCode: 2,
      stdout: "",
      stderr: `push-hosted-auth: refused --apply because site_url is ${JSON.stringify(siteUrl.actual)}, not ${JSON.stringify(siteUrl.expected)}; nothing written\n`,
    };
  }

  if (!postgrest.ok) {
    return {
      exitCode: 1,
      stdout: formatDiffReport({
        ref: options.ref,
        mode: "apply",
        siteUrl,
        postgrest,
        diffs,
      }),
      stderr: `push-hosted-auth: refused --apply before PATCH because postgrest.db_schema is ${JSON.stringify(postgrest.actual)}, expected ${postgrest.expected.join(",")}; nothing written\n`,
    };
  }

  const patch = buildPatchPayload(diffs);
  if (diffs.length > 0) {
    const patched = await callManagementApi({
      baseUrl,
      path: authPath,
      method: "PATCH",
      token,
      payload: patch,
    });
    if (!patched.ok) {
      return { exitCode: 3, stdout: "", stderr: `push-hosted-auth: ${patched.problem}\n` };
    }
  }

  const [authAfter, postgrestAfter] = await Promise.all([
    callManagementApi({ baseUrl, path: authPath, method: "GET", token }),
    callManagementApi({ baseUrl, path: postgrestPath, method: "GET", token }),
  ]);
  if (!authAfter.ok) {
    return { exitCode: 3, stdout: "", stderr: `push-hosted-auth: ${authAfter.problem}\n` };
  }
  if (!postgrestAfter.ok) {
    return { exitCode: 3, stdout: "", stderr: `push-hosted-auth: ${postgrestAfter.problem}\n` };
  }

  const remainingDiffs = diffManagedAuth(loaded.desired, authAfter.body);
  const afterPostgrest = checkPostgrestSchemas(postgrestAfter.body);
  const afterSiteUrl = checkSiteUrl(authAfter.body);

  const report = formatDiffReport({
    ref: options.ref,
    mode: "apply",
    siteUrl: afterSiteUrl,
    postgrest: afterPostgrest,
    diffs: remainingDiffs,
  });

  if (remainingDiffs.length > 0 || !afterPostgrest.ok || !afterSiteUrl.ok) {
    const reasons: string[] = [];
    if (!afterSiteUrl.ok) {
      reasons.push(`site_url differs: ${JSON.stringify(afterSiteUrl.actual)}`);
    }
    if (remainingDiffs.length > 0) {
      reasons.push(`managed keys differ: ${remainingDiffs.map((d) => d.key).join(", ")}`);
    }
    if (!afterPostgrest.ok) {
      reasons.push(`postgrest.db_schema differs: ${JSON.stringify(afterPostgrest.actual)}`);
    }
    return {
      exitCode: 1,
      stdout: report,
      stderr: `push-hosted-auth: read-back mismatch (${reasons.join("; ")})\n`,
    };
  }

  return {
    exitCode: 0,
    stdout: `${report}applied ${diffs.length} managed key(s); verified ${MANAGED_AUTH_KEYS.length}/${MANAGED_AUTH_KEYS.length} keys byte-for-byte\n`,
    stderr: "",
  };
}

if (import.meta.main) {
  const parsed = parsePushArgs(process.argv.slice(2));
  if (!parsed.ok) {
    process.stderr.write(parsed.problem);
    process.exit(2);
  }
  const outcome = await runPushHostedAuth({
    ref: parsed.ref,
    apply: parsed.apply,
    accessToken: process.env.SUPABASE_ACCESS_TOKEN ?? "",
    repoRootDir: repoRoot(),
  });
  if (outcome.stdout !== "") process.stdout.write(outcome.stdout);
  if (outcome.stderr !== "") process.stderr.write(outcome.stderr);
  process.exit(outcome.exitCode);
}
