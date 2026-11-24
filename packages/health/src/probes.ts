export type ProbeStatus = "ok" | "not_available" | "not_configured";

export type ProbeResult = {
  readonly name: string;
  readonly status: ProbeStatus;
  readonly latencyMs?: number;
};

export type HealthProbe = {
  readonly name: string;
  readonly check: (signal: AbortSignal) => Promise<ProbeStatus>;
};

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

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

export function dbProbe(ping: () => Promise<unknown>): HealthProbe {
  return {
    name: "db",
    check: async () => {
      await ping();
      return "ok";
    },
  };
}

export function supabaseProbe(
  supabaseUrl: string | undefined,
  fetchImpl: FetchLike = fetch,
): HealthProbe {
  return {
    name: "supabase",
    check: async (signal) => {
      const base = supabaseUrl?.trim().replace(/\/+$/, "") ?? "";
      if (base === "") return "not_configured";
      const res = await fetchImpl(`${base}/auth/v1/health`, { method: "GET", signal });
      return res.ok ? "ok" : "not_available";
    },
  };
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
      return res.status < 500 ? "ok" : "not_available";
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
      const res = await fetchImpl("https://api.trigger.dev/healthcheck", {
        method: "GET",
        headers: { authorization: `Bearer ${key}` },
        signal,
      });
      return res.status < 500 ? "ok" : "not_available";
    },
  };
}
