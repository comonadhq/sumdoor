import { afterEach, describe, expect, test } from "bun:test";

import { registerTelemetry } from "ai";
import { z } from "zod";

import { gatewayModel, gatewayProvider, type GatewaySettings } from "./gateway";
import type { ExtractionRequest } from "./index";

const SCHEMA = z.strictObject({ date: z.string() });
const REQUEST: ExtractionRequest = {
  instructions: "Name the date column.",
  parts: [
    { type: "text", text: "Booked,Total" },
    { type: "document", mediaType: "application/pdf", data: "aGVhZGVy" },
  ],
};
const MODEL_ID = "anthropic/claude-haiku-5.5";
const NO_RETRY_WAIT = { "retry-after-ms": "1" };

type Sent = { readonly headers: Headers; readonly body: unknown };

function stubFetch(respond: (init: RequestInit) => Response | Promise<Response>) {
  const sent: Sent[] = [];
  const stub = async (_: unknown, init: RequestInit = {}) => {
    const body: unknown = typeof init.body === "string" ? JSON.parse(init.body) : init.body;
    sent.push({ headers: new Headers(init.headers), body });
    return respond(init);
  };
  return { sent, fetch: Object.assign(stub, { preconnect: () => undefined }) };
}

const reply = (text: string) => ({
  content: [{ type: "text", text }],
  finishReason: { unified: "stop", raw: "stop" },
  usage: { inputTokens: { total: 1 }, outputTokens: { total: 1 } },
  warnings: [],
});
const ANSWER_PART = { type: "text", text: '{"date":"Booked"}' };

const answered = (text: string) => Response.json(reply(text));

const failed = (status: number, type: string) =>
  Response.json({ error: { message: "refused", type } }, { status, headers: NO_RETRY_WAIT });

const extract = (settings: Partial<GatewaySettings>) =>
  gatewayProvider({ apiKey: "key", models: { fast: MODEL_ID }, ...settings }).extract({
    role: "fast",
    schema: SCHEMA,
    request: REQUEST,
  });

const savedEnv = {
  NODE_ENV: process.env.NODE_ENV,
  AI_GATEWAY_API_KEY: process.env.AI_GATEWAY_API_KEY,
  VERCEL: process.env.VERCEL,
  VERCEL_OIDC_TOKEN: process.env.VERCEL_OIDC_TOKEN,
};
afterEach(() => {
  globalThis.AI_SDK_TELEMETRY_INTEGRATIONS = undefined;
  for (const [name, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

describe("gatewayProvider", () => {
  test("[control:T33-GATEWAY-CALL] sends the request inline with zero data retention and gives the parsed answer", async () => {
    const { sent, fetch } = stubFetch(() => answered('{"date":"Booked"}'));
    expect(await extract({ fetch })).toEqual({ ok: true, answer: { date: "Booked" } });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.headers.get("authorization")).toBe("Bearer key");
    expect(sent[0]?.headers.get("ai-language-model-id")).toBe(MODEL_ID);
    expect(sent[0]?.body).toMatchObject({
      prompt: [
        { role: "system", content: "Name the date column." },
        {
          role: "user",
          content: [
            { type: "text", text: "Booked,Total" },
            {
              type: "file",
              mediaType: "application/pdf",
              data: { type: "data", data: "aGVhZGVy" },
            },
          ],
        },
      ],
      providerOptions: {
        gateway: { zeroDataRetention: true, only: ["anthropic", "claudeaws"] },
      },
    });
  });

  test("[control:T33-NO-VERCEL-TOKEN] sends no Vercel token beside the key on Vercel", async () => {
    Object.assign(process.env, { VERCEL: "1", VERCEL_OIDC_TOKEN: "env-token" });
    const { sent, fetch } = stubFetch(() => answered('{"date":"Booked"}'));
    await extract({ fetch });
    expect(sent[0]?.headers.get("authorization")).toBe("Bearer key");
    expect(sent[0]?.headers.get("x-vercel-oidc-token")).toBe("");
  });

  test.each([
    ["another shape", '{"date":1}'],
    ["prose", "I cannot do that."],
    ["nothing", ""],
  ])("[control:T33-INVALID-ANSWER] refuses %s with invalid_answer", async (_, text) => {
    const { fetch } = stubFetch(() => answered(text));
    expect(await extract({ fetch })).toEqual({ ok: false, refusal: "invalid_answer" });
  });

  test.each([
    ["a spent budget", () => failed(402, "insufficient_funds")],
    ["a Gateway error on each retry", () => failed(503, "internal_server_error")],
    ["a body that is not JSON", () => new Response("<html>", { headers: NO_RETRY_WAIT })],
  ])("[control:T33-UNAVAILABLE] refuses %s with unavailable", async (_, respond) => {
    const { fetch } = stubFetch(respond);
    expect(await extract({ fetch })).toEqual({ ok: false, refusal: "unavailable" });
  });

  test.each(["test", "production"])(
    "refuses a rejected key with unavailable when NODE_ENV is %s",
    async (nodeEnv) => {
      Object.assign(process.env, { NODE_ENV: nodeEnv });
      const { fetch } = stubFetch(() => failed(401, "authentication_error"));
      expect(await extract({ fetch })).toEqual({ ok: false, refusal: "unavailable" });
    },
  );

  test("gives no event of a call to a registered telemetry integration", async () => {
    const events: string[] = [];
    registerTelemetry({
      onStart: () => void events.push("start"),
      onEnd: () => void events.push("end"),
    });
    const { sent, fetch } = stubFetch(() => answered('{"date":"Booked"}'));
    await extract({ fetch });
    expect({ calls: sent.length, events }).toEqual({ calls: 1, events: [] });
  });

  test("prints nothing when the reply carries warnings", () => {
    const body = {
      ...reply('{"date":"Booked"}'),
      warnings: [
        { type: "other", message: "the reply names its model" },
        { type: "deprecated", setting: "topK", message: "use topP" },
      ],
    };
    const script = `
      import { z } from "zod";
      import { gatewayProvider } from "./gateway";
      const fetch = async () => Response.json(${JSON.stringify(body)});
      const provider = gatewayProvider({ apiKey: "key", models: { fast: "${MODEL_ID}" }, fetch });
      const request = ${JSON.stringify(REQUEST)};
      const schema = z.strictObject({ date: z.string() });
      const result = await provider.extract({ role: "fast", schema, request });
      process.stdout.write(JSON.stringify(result));
    `;
    const run = Bun.spawnSync([process.execPath, "-e", script], { cwd: import.meta.dir });
    expect({ stdout: run.stdout.toString(), stderr: run.stderr.toString() }).toEqual({
      stdout: '{"ok":true,"answer":{"date":"Booked"}}',
      stderr: "",
    });
  });

  test("refuses a call that passes its time limit with unavailable", async () => {
    const { fetch } = stubFetch(
      ({ signal }) =>
        new Promise((_, reject) => {
          signal?.addEventListener("abort", () => reject(signal.reason));
        }),
    );
    expect(await extract({ fetch, timeoutMs: 20 })).toEqual({ ok: false, refusal: "unavailable" });
  });

  test("refuses a call whose time limit ends while the SDK waits to retry", async () => {
    const { fetch } = stubFetch(() =>
      Response.json({ error: { message: "down", type: "internal_server_error" } }, { status: 503 }),
    );
    expect(await extract({ fetch, timeoutMs: 50 })).toEqual({ ok: false, refusal: "unavailable" });
  });

  test.each([
    ["an empty body", { content: undefined, finishReason: undefined, usage: undefined }],
    ["no usage", { usage: undefined }],
    ["no content", { content: undefined }],
    ["no finish reason", { finishReason: undefined }],
    ["a finish reason with no unified value", { finishReason: { raw: "stop" } }],
    ["a text part with no text", { content: [{ type: "text" }] }],
    ["a text part whose text is no string", { content: [{ type: "text", text: 5 }] }],
    ["a file part", { content: [ANSWER_PART, { type: "file", mediaType: "image/png" }] }],
    ["a reasoning file part", { content: [ANSWER_PART, { type: "reasoning-file" }] }],
    ["a tool result", { content: [ANSWER_PART, { type: "tool-result", toolCallId: "t1" }] }],
    ["a tool approval request", { content: [ANSWER_PART, { type: "tool-approval-request" }] }],
  ])(
    "[control:T33-MALFORMED-REPLY] refuses a 200 reply with %s with unavailable",
    async (_, part) => {
      const body = { ...reply('{"date":"Booked"}'), ...part };
      const { fetch } = stubFetch(() => Response.json(body));
      expect(await extract({ fetch })).toEqual({ ok: false, refusal: "unavailable" });
    },
  );

  test.each([
    ["a date", z.date()],
    ["a coerced date", z.coerce.date()],
  ])("throws on a schema with %s, which JSON Schema cannot express", async (_, date) => {
    const { sent, fetch } = stubFetch(() => answered("{}"));
    const call = gatewayProvider({ apiKey: "key", models: { fast: MODEL_ID }, fetch }).extract({
      role: "fast",
      schema: z.strictObject({ date }),
      request: REQUEST,
    });
    await expect(call).rejects.toThrow("Date cannot be represented in JSON Schema");
    expect(sent).toEqual([]);
  });

  test.each<[string, Partial<GatewaySettings>]>([
    ["no key", { apiKey: undefined }],
    ["a blank key", { apiKey: " " }],
    ["no model id for the role", { models: { smart: MODEL_ID } }],
    ["a blank model id for the role", { models: { fast: "" } }],
  ])(
    "[control:T33-NO-SEND] %s sends nothing, also with a key in the environment",
    async (_, settings) => {
      Object.assign(process.env, { AI_GATEWAY_API_KEY: "env-key", VERCEL_OIDC_TOKEN: "env-token" });
      const { sent, fetch } = stubFetch(() => answered('{"date":"Booked"}'));
      expect(await extract({ fetch, ...settings })).toEqual({ ok: false, refusal: "unavailable" });
      expect(sent).toEqual([]);
    },
  );
});

describe("gatewayModel", () => {
  test("gives the model handle of each role", () => {
    const settings = {
      apiKey: "key",
      models: { fast: MODEL_ID, smart: "anthropic/claude-sonnet-5.5" },
    };
    const ids = (["fast", "smart"] as const).map((role) => {
      const handle = gatewayModel(settings, role);
      return handle.ok ? handle.model.modelId : handle.refusal;
    });
    expect(ids).toEqual([MODEL_ID, "anthropic/claude-sonnet-5.5"]);
  });
});
