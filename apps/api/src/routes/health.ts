import { type Database, withReconnect } from "@nech/db";
import {
  dbProbe,
  type FetchLike,
  type ProbeResult,
  resendProbe,
  runProbes,
  supabaseProbe,
  triggerProbe,
} from "@nech/health";
import { Hono } from "hono";

type CancelableQuery = PromiseLike<unknown> & { cancel(): unknown };

export type PingDatabase = {
  readonly $client: (strings: TemplateStringsArray) => CancelableQuery;
};

type HealthEnv = Readonly<{
  NECH_BUILD_SHA?: string | undefined;
  SUPABASE_URL?: string | undefined;
  SUPABASE_JWKS_URL?: string | undefined;
  RESEND_API_KEY?: string | undefined;
  TRIGGER_SECRET_KEY?: string | undefined;
}>;

function shaFrom(env: HealthEnv): string {
  const raw = env.NECH_BUILD_SHA?.trim() ?? "";
  return raw === "" ? "dev" : raw;
}

function checksMap(results: readonly ProbeResult[]): Record<string, ProbeResult["status"]> {
  return Object.fromEntries(results.map((result) => [result.name, result.status]));
}

function cancelSafely(query: CancelableQuery): void {
  try {
    void Promise.resolve(query.cancel()).catch(() => undefined);
  } catch {
    return;
  }
}

async function pingOnce(database: PingDatabase, signal: AbortSignal): Promise<void> {
  if (signal.aborted) {
    throw new Error("probe_timeout");
  }
  const query = database.$client`select 1`;
  const onAbort = () => {
    cancelSafely(query);
  };
  signal.addEventListener("abort", onAbort, { once: true });
  try {
    await query;
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

export async function pingDatabase(database: PingDatabase, signal: AbortSignal): Promise<void> {
  await withReconnect(() => pingOnce(database, signal));
}

export function createHealthRouter(deps: {
  readonly database: Database;
  readonly env: HealthEnv;
  readonly fetchImpl?: FetchLike;
}) {
  const sha = shaFrom(deps.env);
  return new Hono()
    .get("/health", (c) => c.json({ service: "api", status: "ok", sha }))
    .get("/health/ready", async (c) => {
      const results = await runProbes([
        dbProbe((signal) => pingDatabase(deps.database, signal)),
        supabaseProbe(deps.env.SUPABASE_URL, deps.fetchImpl, deps.env.SUPABASE_JWKS_URL),
      ]);
      const checks = checksMap(results);
      const dbOk = checks.db === "ok";
      const supabaseOk = checks.supabase === "ok" || checks.supabase === "not_configured";
      const ready = dbOk && supabaseOk;
      return c.json(
        {
          service: "api",
          status: ready ? "ok" : "not_available",
          sha,
          checks,
        },
        ready ? 200 : 503,
      );
    })
    .get("/health/dependencies", async (c) => {
      const results = await runProbes([
        resendProbe(deps.env.RESEND_API_KEY, deps.fetchImpl),
        triggerProbe(deps.env.TRIGGER_SECRET_KEY, deps.fetchImpl),
      ]);
      const dependencies = checksMap(results);
      const degraded = Object.values(dependencies).some((status) => status === "not_available");
      return c.json({
        service: "api",
        status: degraded ? "degraded" : "ok",
        sha,
        dependencies,
      });
    });
}

export const health = new Hono().get("/health", (c) =>
  c.json({
    service: "api",
    status: "ok",
    sha: shaFrom({ NECH_BUILD_SHA: process.env.NECH_BUILD_SHA }),
  }),
);
