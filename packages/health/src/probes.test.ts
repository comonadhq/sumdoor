import { describe, expect, test } from "bun:test";
import { dbProbe, resendProbe, runProbes, supabaseProbe, triggerProbe } from "./index";

describe("packages/health probes [control:H-probes]", () => {
  test("reports ok, not_available on failure or timeout, and not_configured when credentials are unset", async () => {
    const okFetch = async () => new Response("ok", { status: 200 });
    const failingFetch = async () => new Response("boom", { status: 503 });

    const results = await runProbes(
      [
        dbProbe(async () => 1),
        supabaseProbe("https://project.supabase.co", okFetch),
        resendProbe(undefined, okFetch),
        triggerProbe("tr_secret", failingFetch),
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
      { name: "resend", status: "not_configured" },
      { name: "trigger", status: "not_available" },
      { name: "slow", status: "not_available" },
    ]);
  });

  test("dbProbe turns thrown database errors into not_available without leaking credentials", async () => {
    const [result] = await runProbes([
      dbProbe(async () => {
        throw new Error("password authentication failed for nech_api");
      }),
    ]);
    expect(result?.status).toBe("not_available");
    expect(JSON.stringify(result)).not.toContain("password");
  });
});
