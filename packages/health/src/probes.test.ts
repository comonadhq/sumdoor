import { describe, expect, test } from "bun:test";
import { dbProbe, resendProbe, runProbes, supabaseProbe, triggerProbe } from "./index";

describe("packages/health probes [control:H-probes]", () => {
  test("reports ok, not_available on failure/401/404/timeout, and not_configured when credentials are unset", async () => {
    const seenUrls: string[] = [];
    const okFetch = async (url: string) => {
      seenUrls.push(url);
      return new Response("ok", { status: 200 });
    };
    const unauthorizedFetch = async (url: string) => {
      seenUrls.push(url);
      return new Response(JSON.stringify({ name: "validation_error" }), { status: 401 });
    };
    const restrictedSendingKeyFetch = async (url: string) => {
      seenUrls.push(url);
      return new Response(JSON.stringify({ name: "restricted_api_key" }), { status: 401 });
    };

    const results = await runProbes(
      [
        dbProbe(async () => 1),
        supabaseProbe("https://project.supabase.co", okFetch),
        resendProbe("re_sending_only", restrictedSendingKeyFetch),
        triggerProbe("tr_bad_key", unauthorizedFetch),
        {
          name: "slow",
          check: () =>
            new Promise((resolve) => {
              setTimeout(() => resolve("ok"), 500);
            }),
        },
      ],
      20,
    );

    expect(results.map(({ name, status }) => ({ name, status }))).toEqual([
      { name: "db", status: "ok" },
      { name: "supabase", status: "ok" },
      { name: "resend", status: "ok" },
      { name: "trigger", status: "not_available" },
      { name: "slow", status: "not_available" },
    ]);
    expect(seenUrls).toEqual([
      "https://project.supabase.co/auth/v1/.well-known/jwks.json",
      "https://api.resend.com/domains",
      "https://api.trigger.dev/api/v1/runs?limit=1",
    ]);
  });

  test("supabaseProbe falls back to explicit SUPABASE_JWKS_URL and reports not_configured when both are unset", async () => {
    const requested: string[] = [];
    const [explicitResult, missingResult] = await runProbes([
      supabaseProbe(
        undefined,
        async (url) => {
          requested.push(url);
          return new Response("{}", { status: 200 });
        },
        "https://auth.nech.ai/auth/v1/.well-known/jwks.json",
      ),
      supabaseProbe(undefined, async () => new Response("ok", { status: 200 })),
    ]);

    expect(explicitResult?.status).toBe("ok");
    expect(missingResult?.status).toBe("not_configured");
    expect(requested).toEqual(["https://auth.nech.ai/auth/v1/.well-known/jwks.json"]);
  });

  test("resendProbe rejects invalid 401/404 keys and dbProbe propagates abort signals without leaking errors", async () => {
    let aborted = false;
    const [badResend, dbErr, dbSlow] = await runProbes(
      [
        resendProbe("re_invalid", async () => new Response("{}", { status: 401 })),
        dbProbe(async () => {
          throw new Error("password authentication failed for nech_api");
        }),
        dbProbe(
          (signal) =>
            new Promise((_resolve, reject) => {
              signal.addEventListener("abort", () => {
                aborted = true;
                reject(new Error("aborted"));
              });
            }),
        ),
      ],
      20,
    );

    expect(badResend?.status).toBe("not_available");
    expect(dbErr?.status).toBe("not_available");
    expect(JSON.stringify(dbErr)).not.toContain("password");
    expect(dbSlow?.status).toBe("not_available");
    expect(aborted).toBe(true);
  });
});
