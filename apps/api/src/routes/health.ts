import { type Database, withReconnect } from "@nech/db";
import {
  dbProbe,
  type FetchLike,
  type ProbeResult,
  type ProbeStatus,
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
  NODE_ENV?: string | undefined;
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

function resolveProbeStatus(status: ProbeStatus, requiredInEnv: boolean): ProbeStatus {
  switch (status) {
    case "ok":
      return "ok";
    case "not_available":
      return "not_available";
    case "not_configured":
      return requiredInEnv ? "not_available" : "not_configured";
    default: {
      const unhandled: never = status;
      return unhandled;
    }
  }
}

function isHealthyStatus(status: ProbeStatus): boolean {
  switch (status) {
    case "ok":
    case "not_configured":
      return true;
    case "not_available":
      return false;
    default: {
      const unhandled: never = status;
      return unhandled;
    }
  }
}

function checksMap(
  results: readonly ProbeResult[],
  requiredNames: ReadonlySet<string>,
): Record<string, ProbeStatus> {
  return Object.fromEntries(
    results.map((result) => [
      result.name,
      resolveProbeStatus(result.status, requiredNames.has(result.name)),
    ]),
  );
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
  const isProduction = deps.env.NODE_ENV === "production";
  // Source: docs/DEPLOYMENT.md §5.1 (SUPABASE_URL required in production) and ADR 0005 D1 (missing TRIGGER_SECRET_KEY reports not_available in production).
  const requiredReady = new Set(isProduction ? ["db", "supabase"] : ["db"]);
  const requiredDependencies = new Set(isProduction ? ["trigger"] : []);
  return new Hono()
    .get("/health", (c) => c.json({ service: "api", status: "ok", sha }))
    .get("/health/ready", async (c) => {
      const results = await runProbes([
        dbProbe((signal) => pingDatabase(deps.database, signal)),
        supabaseProbe(deps.env.SUPABASE_URL, deps.fetchImpl, deps.env.SUPABASE_JWKS_URL),
      ]);
      const checks = checksMap(results, requiredReady);
      const ready = Object.values(checks).every(isHealthyStatus);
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
      const dependencies = checksMap(results, requiredDependencies);
      const degraded = !Object.values(dependencies).every(isHealthyStatus);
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
