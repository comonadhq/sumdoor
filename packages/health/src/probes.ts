export type ProbeStatus = "ok" | "not_available" | "not_configured";

export type ProbeResult = {
  readonly name: string;
  readonly status: ProbeStatus;
  readonly latencyMs: number;
};

export type HealthProbe = {
  readonly name: string;
  readonly check: (signal: AbortSignal) => Promise<ProbeStatus>;
};

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

// Source: B04/S1 Gate (< 3 s wake budget) and fly.toml 5 s health check timeout.
const DEFAULT_TIMEOUT_MS = 3_000;

async function withTimeout<T>(
  work: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number,
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work(controller.signal),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          controller.abort(new Error("probe_timeout"));
          reject(new Error("probe_timeout"));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export async function runProbes(
  probes: readonly HealthProbe[],
  timeoutMs: number = DEFAULT_TIMEOUT_MS,
): Promise<readonly ProbeResult[]> {
  return Promise.all(
    probes.map(async (probe): Promise<ProbeResult> => {
      const started = performance.now();
      try {
        const status = await withTimeout((signal) => probe.check(signal), timeoutMs);
        return {
          name: probe.name,
          status,
          latencyMs: Math.max(0, Math.round(performance.now() - started)),
        };
      } catch {
        return {
          name: probe.name,
          status: "not_available",
          latencyMs: Math.max(0, Math.round(performance.now() - started)),
        };
      }
    }),
  );
}

export function dbProbe(ping: (signal: AbortSignal) => Promise<unknown>): HealthProbe {
  return {
    name: "db",
    check: async (signal) => {
      await ping(signal);
      return "ok";
    },
  };
}

function supabaseJwksTarget(
  supabaseUrl: string | undefined,
  supabaseJwksUrl?: string | undefined,
): string | null {
  const explicit = supabaseJwksUrl?.trim() ?? "";
  if (explicit !== "") return explicit;
  const base = supabaseUrl?.trim().replace(/\/+$/, "") ?? "";
  if (base === "") return null;
  return `${base}/auth/v1/.well-known/jwks.json`;
}

async function drainResponse(res: Response): Promise<void> {
  try {
    await res.body?.cancel();
  } catch {
    return;
  }
}

export function supabaseProbe(
  supabaseUrl: string | undefined,
  fetchImpl: FetchLike = fetch,
  supabaseJwksUrl?: string | undefined,
): HealthProbe {
  return {
    name: "supabase",
    check: async (signal) => {
      const target = supabaseJwksTarget(supabaseUrl, supabaseJwksUrl);
      if (target === null) return "not_configured";
      const res = await fetchImpl(target, { method: "GET", signal });
      await drainResponse(res);
      return res.ok ? "ok" : "not_available";
    },
  };
}

async function isRestrictedSendingKey(res: Response): Promise<boolean> {
  if (res.status !== 401) {
    await drainResponse(res);
    return false;
  }
  try {
    const body: unknown = await res.json();
    return (
      typeof body === "object" &&
      body !== null &&
      "name" in body &&
      body.name === "restricted_api_key"
    );
  } catch {
    return false;
  }
}

export function resendProbe(apiKey: string | undefined, fetchImpl: FetchLike = fetch): HealthProbe {
  return {
    name: "resend",
    check: async (signal) => {
      const key = apiKey?.trim() ?? "";
      if (key === "") return "not_configured";
      const res = await fetchImpl("https://api.resend.com/domains", {
        method: "GET",
        headers: { authorization: `Bearer ${key}` },
        signal,
      });
      if (res.ok) {
        await drainResponse(res);
        return "ok";
      }
      // Source: docs/DEPLOYMENT.md §5.1 (RESEND_API_KEY is a sending_access key restricted to mail.sumdoor.com).
      if (await isRestrictedSendingKey(res)) return "ok";
      return "not_available";
    },
  };
}

export function triggerProbe(
  secretKey: string | undefined,
  fetchImpl: FetchLike = fetch,
): HealthProbe {
  return {
    name: "trigger",
    check: async (signal) => {
      const key = secretKey?.trim() ?? "";
      if (key === "") return "not_configured";
      const res = await fetchImpl("https://api.trigger.dev/api/v1/runs?limit=1", {
        method: "GET",
        headers: { authorization: `Bearer ${key}` },
        signal,
      });
      await drainResponse(res);
      return res.ok ? "ok" : "not_available";
    },
  };
}
