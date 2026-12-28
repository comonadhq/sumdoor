import { expect, test } from "bun:test";
import { join } from "node:path";

import { mappingAnswerSchema } from "@sumdoor/import";

import { proposeMapping } from "../services/ledger/import-mapping";
import { createExtractionProvider, extractionEnv } from "./extraction";

test("[control:B11-BOOT] production boots and names the missing Gateway key", () => {
  const run = Bun.spawnSync({
    cwd: join(import.meta.dir, ".."),
    cmd: [
      process.execPath,
      "--no-env-file",
      "-e",
      'const { default: app } = await import("./index.ts"); const response = await app.fetch(new Request("http://localhost/health")); console.log(response.status);',
    ],
    env: { NODE_ENV: "production", DATABASE_URL: "postgresql://sumdoor_api@127.0.0.1:1/postgres" },
  });
  expect(run.exitCode).toBe(0);
  const output = run.stdout.toString();
  expect(output.trim().split("\n").at(-1)).toBe("200");
  expect(output).toContain('"event":"missing_env","variable":"AI_GATEWAY_API_KEY"');
});

test.each([undefined, "anthropic/claude-sonnet-5.5"])(
  "the Gateway uses the configured fast role (%s) and retains nothing",
  async (model) => {
    const calls: { id: string | null; body: unknown }[] = [];
    const stub = async (_: unknown, init: RequestInit = {}) => {
      calls.push({
        id: new Headers(init.headers).get("ai-language-model-id"),
        body: typeof init.body === "string" ? JSON.parse(init.body) : null,
      });
      return Response.json({
        content: [
          {
            type: "text",
            text: '{"date":"Day","description":"Memo","amount":"Total","currency":"Code"}',
          },
        ],
        finishReason: { unified: "stop" },
        usage: { inputTokens: { total: 1 }, outputTokens: { total: 1 } },
        warnings: [],
      });
    };
    const provider = createExtractionProvider(
      {
        NODE_ENV: "production",
        SUMDOOR_MODEL_FAST: model,
        AI_GATEWAY_API_KEY: crypto.randomUUID(),
      },
      Object.assign(stub, { preconnect: () => undefined }),
    );
    if (!provider) throw Error("Expected Gateway");
    const result = await provider.extract({
      role: "fast",
      schema: mappingAnswerSchema(["Day", "Memo", "Total", "Code"], new Map()),
      request: {
        instructions: "Map the columns.",
        parts: [{ type: "text", text: "Day,Memo,Total,Code" }],
      },
    });
    expect(result).toMatchObject({ ok: true, answer: { date: "Day", amount: "Total" } });
    expect(calls).toMatchObject([
      {
        id: model ?? "anthropic/claude-haiku-5.5",
        body: {
          providerOptions: {
            gateway: { zeroDataRetention: true, only: ["anthropic", "claudeaws"] },
          },
        },
      },
    ]);
  },
);

test("a stalled Gateway request aborts and returns 503 for model mapping", async () => {
  let aborted = false;
  const stalled = (_: unknown, { signal }: RequestInit = {}) =>
    new Promise<Response>((_, reject) => {
      signal?.addEventListener("abort", () => {
        aborted = true;
        reject(signal.reason);
      });
    });
  const provider = createExtractionProvider(
    { NODE_ENV: "production", AI_GATEWAY_API_KEY: crypto.randomUUID() },
    Object.assign(stalled, { preconnect: () => undefined }),
    50,
  );
  const file = new TextEncoder().encode("Day,Memo,Total,Code\n2026-01-02,Tea,-1.70,EUR");
  const result = await proposeMapping(file, {
    currencies: new Map([["EUR", 2]]),
    presets: [],
    provider,
  });
  expect(aborted).toBe(true);
  expect(result).toEqual({ kind: "refused", reason: "unavailable", status: 503 });
}, 1000);

test("[control:B11-ENV] Fly documents every extraction variable and keeps the credential out of its manifest", async () => {
  const docs = await Bun.file(join(import.meta.dir, "../../../../docs/DEPLOYMENT.md")).text();
  const fly = await Bun.file(join(import.meta.dir, "../../fly.toml")).text();
  const inventory = docs.slice(docs.indexOf("### 5.1 "), docs.indexOf("### 5.2 "));
  for (const key of extractionEnv.keyof().options) {
    expect(inventory).toContain("| `" + key + "` |");
  }
  expect(fly).toContain('SUMDOOR_MODEL_FAST = "anthropic/claude-haiku-5.5"');
  expect(fly).not.toContain("AI_GATEWAY_API_KEY");
});
