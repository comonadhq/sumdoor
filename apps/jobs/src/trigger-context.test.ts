import { describe, expect, test } from "bun:test";
import {
  ExplicitTransactionCallApiError,
  ExplicitTransactionChildWaitError,
} from "@nech/api/jobs/context";
import { createTriggerExplicitContext, type FetchLike } from "./trigger-context";

describe("apps/jobs Trigger explicit-transaction adapter (ADR 0005 D1, T30)", () => {
  test("provides no ambient db, calls internal API over HTTP with x-internal-key, and rejects planted callApi inside withTransaction before fetch starts", async () => {
    const requests: Array<{ url: string; key: string | null; body: unknown }> = [];
    const mockFetch: FetchLike = async (input, init) => {
      const headers = new Headers(init?.headers);
      requests.push({
        url: String(input),
        key: headers.get("x-internal-key"),
        body: init?.body ? JSON.parse(String(init.body)) : null,
      });
      return new Response(JSON.stringify({ result: { data: { json: { ok: true } } } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    };

    type StubTx = { readonly kind: "stub" };
    const stubTx: StubTx = { kind: "stub" };
    let txStarts = 0;
    let txReleased = 0;
    const ctx = createTriggerExplicitContext<StubTx>({
      runTransaction: async (work) => {
        txStarts += 1;
        try {
          return await work(stubTx);
        } finally {
          txReleased += 1;
        }
      },
      apiInternalUrl: "https://api.nech.ai",
      internalApiKey: "secret-internal-key",
      fetch: mockFetch,
      signal: new AbortController().signal,
    });

    expect("db" in ctx).toBe(false);
    expect(txStarts).toBe(0);

    const out = await ctx.callApi("imports.readFile", { id: "batch-1" });
    expect(out).toEqual({ ok: true });
    expect(requests).toHaveLength(1);
    expect(requests[0]?.url).toBe("https://api.nech.ai/trpc/imports.readFile");
    expect(requests[0]?.key).toBe("secret-internal-key");

    await expect(
      ctx.withTransaction(async () => {
        await ctx.callApi("imports.readFile", { id: "batch-1" });
      }),
    ).rejects.toThrow(ExplicitTransactionCallApiError);
    expect(requests).toHaveLength(1);
    expect(txStarts).toBe(1);
    expect(txReleased).toBe(1);

    await expect(
      ctx.withTransaction(async () => {
        await ctx.triggerChildrenAndWait([]);
      }),
    ).rejects.toThrow(ExplicitTransactionChildWaitError);
    expect(txStarts).toBe(2);
    expect(txReleased).toBe(2);
  });
});
