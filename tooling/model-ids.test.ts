import { describe, expect, test } from "bun:test";
import { join } from "node:path";

import {
  checkModelIds,
  GATEWAY_MODEL_IDS,
  isChecked,
  MODEL_CALLS,
  REFUSED_SDK_NAMES,
  repositorySources,
  SEAM_ONLY_SDK_NAMES,
} from "./model-ids";
import { REPO_ROOT } from "./never-name";

const PLANTED = "apps/api/src/services/planted.ts";
const SEAM = 'import { gatewayOptions } from "@sumdoor/llm";\n';
const GENERATE = 'import { generateText } from "ai";\n';

const CALLS_NO_MODEL: ReadonlySet<string> = new Set([
  "AbstractChat",
  "DefaultChatTransport",
  "DefaultGeneratedFile",
  "DirectChatTransport",
  "HttpChatTransport",
  "JsonToSseTransformStream",
  "SerialJobExecutor",
  "TextStreamChatTransport",
  "WebSocketChatTransport",
  "addToolInputExamplesMiddleware",
  "asSchema",
  "callCompletionApi",
  "consumeStream",
  "convertDataContentToBase64String",
  "convertFileListToFileUIParts",
  "convertToModelMessages",
  "cosineSimilarity",
  "createAgentUIStream",
  "createAgentUIStreamResponse",
  "createDownload",
  "createIdGenerator",
  "createSummaryMessage",
  "createTextStreamResponse",
  "createUIMessageStream",
  "createUIMessageStreamResponse",
  "customProvider",
  "defaultEmbeddingSettingsMiddleware",
  "defaultInstructionsMiddleware",
  "defaultSettingsMiddleware",
  "detectToolDrift",
  "dynamicTool",
  "experimental_createSteering",
  "experimental_decodeRealtimeAudio",
  "experimental_encodeRealtimeAudio",
  "experimental_filterActiveTools",
  "experimental_getRealtimeToolDefinitions",
  "experimental_getVideoStatus",
  "experimental_resampleAudio",
  "experimental_toolCaller",
  "extractJsonMiddleware",
  "extractReasoningMiddleware",
  "filterActiveTools",
  "fingerprintTools",
  "generateId",
  "getChunkTimeoutMs",
  "getFirstChunkTimeoutMs",
  "getStaticToolName",
  "getStepTimeoutMs",
  "getTextFromDataUrl",
  "getToolName",
  "getToolOrDynamicToolName",
  "getToolTimeoutMs",
  "getTotalTimeoutMs",
  "groupMessageExchanges",
  "hasToolCall",
  "isCustomContentUIPart",
  "isDataUIPart",
  "isDeepEqualData",
  "isDynamicToolUIPart",
  "isFileUIPart",
  "isLoopFinished",
  "isReasoningFileUIPart",
  "isReasoningUIPart",
  "isStaticToolUIPart",
  "isStepCount",
  "isSummaryMessage",
  "isTextUIPart",
  "isToolOutputErrorUIPart",
  "isToolUIPart",
  "jsonSchema",
  "lastAssistantMessageIsCompleteWithApprovalResponses",
  "lastAssistantMessageIsCompleteWithToolCalls",
  "mapToolResults",
  "markSummaryMessage",
  "parseJsonEventStream",
  "parsePartialJson",
  "pipeAgentUIStreamToResponse",
  "pipeTextStreamToResponse",
  "pipeUIMessageStreamToResponse",
  "pruneMessages",
  "readUIMessageStream",
  "registerTelemetry",
  "safeValidateUIMessages",
  "safeValidateWebSocketChatTransportRequest",
  "simulateReadableStream",
  "simulateStreamingMiddleware",
  "smoothStream",
  "splitMessages",
  "stepCountIs",
  "toTextStream",
  "toUIMessageChunk",
  "toUIMessageStream",
  "tokenUsage",
  "tool",
  "toolSearch",
  "uiMessageChunkSchema",
  "validateModelMessages",
  "validateUIMessages",
  "verifyGatewayWebhook",
  "zodSchema",
]);

const problemsOf = (text: string, path = PLANTED) =>
  checkModelIds([{ path, text }]).problems.map((problem) => problem.replace(`${path}:`, ""));

describe("model-ids on the repository", () => {
  const sources = repositorySources();
  const report = checkModelIds(sources);

  test("[control:T33-GATE-CLEAN] the clean tree passes, and the seam's own model call is among the calls read", () => {
    expect(report.problems).toEqual([]);
    expect(
      report.calls.filter((call) => call.startsWith("packages/llm/src/gateway.ts:")),
    ).toHaveLength(1);
  });

  test("the same tree turns red with one planted file", () => {
    const planted = { path: PLANTED, text: 'export const model = "claude-3-haiku-20240307";\n' };
    expect(checkModelIds([...sources, planted]).problems).toEqual([
      `${PLANTED}:1: claude-3-haiku-20240307 has a date suffix (D36)`,
    ]);
  });

  test("the seam turns red when its call drops gatewayOptions()", () => {
    const seam = sources.find(({ path }) => path === "packages/llm/src/gateway.ts");
    const text = seam?.text.replace("providerOptions: gatewayOptions(),", "") ?? "";
    expect(problemsOf(text, "packages/llm/src/gateway.ts")).toEqual([
      expect.stringMatching(
        /^\d+: generateText takes no gateway key from gatewayOptions\(\) \(DS-179\)$/,
      ),
    ]);
  });

  test("reads code, workflows and environment files, and leaves out prose, the lockfile and this gate", () => {
    expect(
      [
        "apps/api/fly.toml",
        "apps/api/src/env.ts",
        ".env.example",
        ".github/workflows/check.yml",
        "packages/llm/goldens/a.json",
        "docs/DEPLOYMENT.md",
        "apps/docs/content/docs/index.mdx",
        "bun.lock",
        "tooling/model-ids.ts",
        "tooling/model-ids.test.ts",
      ].filter(isChecked),
    ).toEqual([
      "apps/api/fly.toml",
      "apps/api/src/env.ts",
      ".env.example",
      ".github/workflows/check.yml",
      "packages/llm/goldens/a.json",
    ]);
  });
});

describe("model ids (D36, DZ-81)", () => {
  test("accepts the two Gateway ids and names that are no model id", () => {
    const ids = [...GATEWAY_MODEL_IDS].join('", "');
    expect(
      problemsOf(`export const names = ["${ids}", "claude-connector", "claude-code"];\n`),
    ).toEqual([]);
  });

  test.each([
    ["claude-3-haiku-20240307", "has a date suffix (D36)"],
    ["anthropic/claude-haiku-5.5-20260901", "has a date suffix (D36)"],
    ["claude-fable-5-2", "is a Covered Model (DZ-81)"],
    ["anthropic/claude-mythos-5", "is a Covered Model (DZ-81)"],
    ["claude-2.1", "is retired or is not a Gateway id of D36"],
    ["claude-v2", "is retired or is not a Gateway id of D36"],
    ["claude-nova-20270101", "has a date suffix (D36)"],
    ["models/claude-haiku-5.5", "is retired or is not a Gateway id of D36"],
    ["anthropic/claude-nova-1", "is retired or is not a Gateway id of D36"],
    ["anthropic/claude-next", "is retired or is not a Gateway id of D36"],
    ["claude-instant-1", "is retired or is not a Gateway id of D36"],
    ["anthropic/claude-haiku-5-5", "is retired or is not a Gateway id of D36"],
    ["claude-haiku-5.5", "is retired or is not a Gateway id of D36"],
  ])("[control:T33-GATE-IDS] refuses %s", (id, reason) => {
    expect(problemsOf(`export const model = "${id}";\n`)).toEqual([`1: ${id} ${reason}`]);
  });

  test("reads the id alone from a shell default, a prefixed key and a URL", () => {
    const text = `FAST="\${FAST:-anthropic/claude-haiku-5.5}"
KEY="model:anthropic/claude-haiku-5.5"
URL="https://models.example/anthropic/claude-haiku-5.5"
`;
    expect(problemsOf(text, "tooling/scripts/planted.sh")).toEqual([]);
  });

  test("refuses an id in a file that is not TypeScript, and names its line", () => {
    const toml = '[env]\nSUMDOOR_MODEL_FAST = "anthropic/claude-3-5-haiku-20241022"\n';
    expect(problemsOf(toml, "apps/api/fly.toml")).toEqual([
      "2: anthropic/claude-3-5-haiku-20241022 has a date suffix (D36)",
    ]);
  });
});

describe("Files API, Batches and code execution (DZ-81)", () => {
  test.each([
    ['fetch("https://gw.example/v1/messages/batches")', "messages/batches uses Batches (DZ-81)"],
    ['fetch("https://www.anthropic.com/v1/files")', "v1/files uses the Files API (DZ-81)"],
    ["fetch(`${ANTHROPIC_BASE_URL}/v1/files`)", "v1/files uses the Files API (DZ-81)"],
    ['new URL("v1/files", anthropicOrigin)', "v1/files uses the Files API (DZ-81)"],
    ['fetch("https://gw.example/anthropic/v1/files")', "v1/files uses the Files API (DZ-81)"],
    ['const beta = "files-api-2025-04-14"', "files-api-2025 uses the Files API (DZ-81)"],
    ['const beta = "message-batches-2024-09-24"', "message-batches-2024 uses Batches (DZ-81)"],
    [
      'const tool = { type: "code_execution_20250825" }',
      "code_execution_20250825 uses code execution (DZ-81)",
    ],
    [
      "const tool = anthropic.tools.codeExecution_20250825()",
      "codeExecution_20250825 uses code execution (DZ-81)",
    ],
  ])("[control:T33-GATE-APIS] refuses %s", (code, problem) => {
    expect(problemsOf(`${code};\n`)).toEqual([`1: ${problem}`]);
  });

  test("accepts a Door at /v1/files, also beside the tools of the Anthropic provider", () => {
    expect(
      problemsOf(
        'import { anthropic } from "@ai-sdk/anthropic";\napp.get("/v1/files", list);\nconst tools = anthropic.tools;\n',
      ),
    ).toEqual([]);
  });

  test("refuses the SDK's own file upload and batch functions, and the direct Anthropic SDK", () => {
    expect(
      problemsOf(
        [
          'import { experimental_startBatch, uploadFile } from "ai";',
          'import Anthropic from "@anthropic-ai/sdk";',
          "await uploadFile({ data });",
          "await experimental_startBatch({ requests });",
        ].join("\n"),
      ),
    ).toEqual([
      "2: imports @anthropic-ai/sdk, which skips the Gateway (D36)",
      "3: uploadFile uses the Files API (DZ-81)",
      "4: experimental_startBatch uses Batches (DZ-81)",
    ]);
  });
});

describe("gateway literals (DZ-81)", () => {
  const LITERAL = "writes a gateway literal: use gatewayOptions() (DZ-81)";

  test.each([
    ["a property", 'send({ providerOptions: { gateway: { only: ["anthropic"] } } });'],
    ["a variable", 'const providerOptions = { gateway: { only: ["anthropic"] } };'],
    ["a quoted key with a cast", 'send({ "providerOptions": { "gateway": {} } as const });'],
    ["an assignment", 'settings.providerOptions.gateway = { only: ["anthropic"] };'],
    [
      "an assignment of all options",
      'settings.providerOptions = { gateway: { only: ["anthropic"] } };',
    ],
    ["a class field", "class A { providerOptions = { gateway: {} }; }"],
    ["a default parameter", "function f(providerOptions = { gateway: {} }) {}"],
    ["a conditional value", "send({ providerOptions: wide ? { gateway: {} } : undefined });"],
    ["a nested spread", "send({ providerOptions: { ...(wide && { gateway: {} }) } });"],
    ["a retention switch under another name", "const options = { zeroDataRetention: false };"],
  ])("[control:T33-GATE-LITERAL] refuses %s", (_, code) => {
    expect(problemsOf(`${code}\n`)).toEqual([`1: ${LITERAL}`]);
  });

  test("accepts the key that gatewayOptions() made, and options of another provider", () => {
    expect(
      problemsOf(
        `${SEAM}const providerOptions = { gateway: gatewayOptions().gateway };
settings.providerOptions.gateway = gatewayOptions(["anthropic"]).gateway;
send({ providerOptions: { anthropic: { deferLoading: true } } });
`,
      ),
    ).toEqual([]);
  });

  test("lets a test file assert the literal", () => {
    const text =
      "expect(sent).toEqual({ providerOptions: { gateway: { zeroDataRetention: true } } });\n";
    expect(problemsOf(text, "apps/api/src/services/planted.test.ts")).toEqual([]);
  });
});

describe("generate, stream and agent calls (DS-179)", () => {
  const refused = (line: number, name: string) =>
    `${line}: ${name} takes no gateway key from gatewayOptions() (DS-179)`;

  test.each([
    ["the call itself", "generateText({ model, prompt, providerOptions: gatewayOptions() });"],
    [
      "a spread beside another provider's options",
      "generateText({ model, providerOptions: { ...gatewayOptions(), anthropic: {} } });",
    ],
    [
      "the gateway key alone",
      'generateText({ providerOptions: { gateway: gatewayOptions(["anthropic"]).gateway } });',
    ],
  ])("accepts gatewayOptions() in %s", (_, code) => {
    expect(problemsOf(`${GENERATE}${SEAM}${code}\n`)).toEqual([]);
  });

  test.each([
    ["no providerOptions", "generateText({ model, prompt });"],
    ["no options object", "generateText(options);"],
    ["options of another provider only", "generateText({ providerOptions: { anthropic: {} } });"],
    ["a variable for providerOptions", "generateText({ providerOptions });"],
    [
      "a later spread that can replace the key",
      "generateText({ providerOptions: gatewayOptions(), ...overrides });",
    ],
    [
      "an earlier spread that can carry a hook",
      "generateText({ ...base, providerOptions: gatewayOptions() });",
    ],
    [
      "an earlier computed key that can name a hook",
      "generateText({ [name]: hook, providerOptions: gatewayOptions() });",
    ],
    [
      "a later spread inside providerOptions",
      "generateText({ providerOptions: { ...gatewayOptions(), ...overrides } });",
    ],
    [
      "a computed key inside providerOptions",
      "generateText({ providerOptions: { ...gatewayOptions(), [name]: {} } });",
    ],
    [
      "a second providerOptions",
      "generateText({ providerOptions: gatewayOptions(), providerOptions: {} });",
    ],
    [
      "a computed key that can replace the key",
      "generateText({ providerOptions: gatewayOptions(), [name]: {} });",
    ],
  ])("[control:T33-GATE-CALLS] refuses a generate call with %s", (_, code) => {
    expect(problemsOf(`${GENERATE}${SEAM}${code}\n`)).toEqual([refused(3, "generateText")]);
  });

  test("accepts a model handle under each name", () => {
    const models = [
      "model",
      "model: handle.model",
      "model: wide ? smart : fast",
      "model: pick(role)",
    ];
    const calls = models.map(
      (model) => `generateText({ ${model}, providerOptions: gatewayOptions() });`,
    );
    expect(problemsOf(`${GENERATE}${SEAM}${calls.join("\n")}\n`)).toEqual([]);
  });

  test.each([
    ["a string", 'model: "anthropic/claude-haiku-5.5"'],
    ["a template string", "model: `anthropic/${name}`"],
    ["a joined string", 'model: "anthropic/" + name'],
    ["an environment value", "model: process.env.SUMDOOR_MODEL_FAST"],
    ["a value of an env module", "model: env.SUMDOOR_MODEL_FAST"],
    ["a fallback to a string", 'model: chosen ?? "anthropic/claude-haiku-5.5"'],
    [
      "a string from prepareStep",
      'model, prepareStep: () => ({ model: "anthropic/claude-haiku-5.5" })',
    ],
  ])("[control:T33-GATE-STRING-MODEL] refuses a call whose model is %s", (_, model) => {
    expect(
      problemsOf(
        `${GENERATE}${SEAM}generateText({ ${model}, providerOptions: gatewayOptions() });\n`,
      ),
    ).toEqual([
      "3: generateText takes a model id as text: use the handle of gatewayModel() (DS-179)",
    ]);
  });

  const AGENT = `import { ToolLoopAgent } from "ai";\n${SEAM}`;

  test.each([
    [
      "prepareCall that writes the key again",
      "prepareCall: (base) => ({ ...base, providerOptions: gatewayOptions() })",
    ],
    [
      "prepareCall that spreads the rest of its input",
      "prepareCall: ({ options, ...base }) => ({ ...base, providerOptions: gatewayOptions() })",
    ],
    ["prepareStep that changes no provider option", "prepareStep: () => ({ activeTools: [] })"],
    [
      "prepareStep with a block, a branch and no result",
      "prepareStep: ({ stepNumber }) => { if (stepNumber > 1) return; return stepNumber ? { toolChoice } : undefined; }",
    ],
    [
      "prepareStep that adds options of another provider",
      "prepareStep: () => ({ providerOptions: { ...gatewayOptions(), anthropic: {} } })",
    ],
    [
      "a function nested in prepareStep",
      "prepareStep: () => ({ messages: list.map((item) => { return item; }) })",
    ],
  ])("accepts an agent with %s", (_, hook) => {
    const agent = `new ToolLoopAgent({ model, providerOptions: gatewayOptions(), ${hook} });\n`;
    expect(problemsOf(`${AGENT}${agent}`)).toEqual([]);
  });

  test.each([
    [
      "prepareCall that replaces the options",
      "prepareCall: ({ options, ...base }) => ({ ...base, providerOptions: { anthropic: {} } })",
    ],
    [
      "prepareCall that adds an unsafe prepareStep",
      "prepareCall: (base) => ({ ...base, prepareStep, providerOptions: gatewayOptions() })",
    ],
    [
      "prepareCall that spreads more than its own input",
      "prepareCall: (base) => ({ ...base, ...overrides, providerOptions: gatewayOptions() })",
    ],
    ["prepareCall that drops the options", "prepareCall: () => ({ model })"],
    ["prepareCall that this gate cannot read", "prepareCall: chooseCall"],
    ["prepareCall that returns a variable", "prepareCall(base) { return base; }"],
    ["prepareStep with a variable", "prepareStep: () => ({ providerOptions: fastRoute })"],
    ["prepareStep with a spread", "prepareStep: () => ({ ...overrides })"],
    [
      "prepareStep with one unsafe branch",
      "prepareStep: () => { if (wide) return { providerOptions: {} }; return {}; }",
    ],
  ])("[control:T33-GATE-HOOKS] refuses an agent with %s", (_, hook) => {
    const agent = `new ToolLoopAgent({ model, providerOptions: gatewayOptions(), ${hook} });\n`;
    expect(problemsOf(`${AGENT}${agent}`)).toEqual([refused(3, "ToolLoopAgent")]);
  });

  const agentCallRefused = (line: number, name: string) =>
    `${line}: ${name} takes options that can drop the gateway key of its agent (DS-179)`;

  test.each([
    ["a prompt alone", "agent.generate({ prompt });"],
    ["messages and a signal", "agent.stream({ messages, abortSignal: signal });"],
    ["the seam's options", "agent.stream({ prompt, providerOptions: gatewayOptions() });"],
    ["no argument", "file.stream();"],
  ])("accepts an agent call with %s", (_, code) => {
    expect(problemsOf(`${AGENT}${code}\n`)).toEqual([]);
  });

  test.each([
    ["generate", "a variable for providerOptions", "agent.generate({ prompt, providerOptions });"],
    [
      "stream",
      "options of another provider only",
      "agent.stream({ prompt, providerOptions: { anthropic: {} } });",
    ],
    ["generate", "a variable for all options", "agent.generate(options);"],
    ["stream", "a spread", "agent.stream({ prompt, ...overrides });"],
    ["stream", "a computed key", "agent.stream({ prompt, [name]: {} });"],
    ["generate", "a quoted method name", 'agent["generate"]({ prompt, providerOptions });'],
    ["generate", "an optional call", "this.agent?.generate({ prompt, providerOptions });"],
    [
      "generate",
      "a call on the new agent itself",
      "new ToolLoopAgent({ model, providerOptions: gatewayOptions() }).generate(options);",
    ],
  ])("[control:T33-GATE-AGENT-CALLS] refuses %s with %s", (name, _, code) => {
    expect(problemsOf(`${AGENT}${code}\n`)).toEqual([agentCallRefused(3, name)]);
  });

  test.each([
    [
      "an agent that another file builds",
      'import { agent } from "./agent";\nagent.stream({ prompt, providerOptions });\n',
    ],
    [
      "an agent that comes in as a parameter",
      'import type { Agent } from "ai";\nexport const run = (agent: Agent) => agent.stream(options);\n',
    ],
    ["an agent of the namespace", 'import * as sdk from "ai";\nagent.stream(options);\n'],
  ])("refuses the same call on %s", (_, code) => {
    expect(problemsOf(code)).toEqual([agentCallRefused(2, "stream")]);
  });

  test("leaves alone a stream method in a file that holds no agent", () => {
    expect(problemsOf('import { generateId } from "ai";\narchive.stream(options);\n')).toEqual([]);
  });

  test("refuses a gatewayOptions() that is not the seam's", () => {
    const local = 'import { gatewayOptions } from "./options";\n';
    expect(
      problemsOf(`${GENERATE}${local}generateText({ providerOptions: gatewayOptions() });\n`),
    ).toEqual([refused(3, "generateText")]);
  });

  test("refuses stream and agent calls, an aliased import and a namespace import", () => {
    expect(
      problemsOf(
        [
          'import { generateObject as ask, streamText, ToolLoopAgent } from "ai";',
          'import * as sdk from "ai";',
          "streamText({ model });",
          "new ToolLoopAgent({ model });",
          "ask({ model });",
          "sdk.streamObject({ model });",
          'sdk["generateText"]({ model });',
        ].join("\n"),
      ),
    ).toEqual([
      refused(3, "streamText"),
      refused(4, "ToolLoopAgent"),
      refused(5, "generateObject"),
      refused(6, "streamObject"),
      refused(7, "generateText"),
    ]);
  });

  test("refuses each form that hides a call from this gate", () => {
    expect(
      problemsOf(
        [
          'import { generateText } from "ai";',
          'import * as sdk from "ai";',
          "run(generateText);",
          "run(sdk);",
          "sdk[name]({ model });",
          "class Helper extends sdk.ToolLoopAgent {}",
          "model.doGenerate({ prompt });",
          'await import("ai");',
          'require("ai");',
          'export { streamText } from "ai";',
          'export * from "ai";',
        ].join("\n"),
      ),
    ).toEqual([
      "3: generateText is passed as a value: call it directly (DS-179)",
      '4: passes the "ai" namespace as a value (DS-179)',
      '5: reads "ai" by a computed name (DS-179)',
      "6: ToolLoopAgent is passed as a value: call it directly (DS-179)",
      "7: doGenerate skips gatewayOptions() (DS-179)",
      '8: hides the calls of "ai": use a static import (DS-179)',
      '9: hides the calls of "ai": use a static import (DS-179)',
      '10: hides the calls of "ai": use a static import (DS-179)',
      '11: hides the calls of "ai": use a static import (DS-179)',
    ]);
  });

  test("accepts types and helpers of the SDK that call no model", () => {
    expect(
      problemsOf(`import { generateId, type ToolLoopAgent, streamText } from "ai";
export type Result = ReturnType<typeof streamText>;
export type { ModelMessage } from "ai";
export { type UIMessage } from "ai";
export class Reader {
  streamText = 1;
  async generateId() {}
}
export const id = generateId();
`),
    ).toEqual([]);
  });

  test("refuses a file that does not parse", () => {
    expect(problemsOf(`${GENERATE}generateText({`)).toEqual([
      "1: does not parse, so no call is checked",
    ]);
  });

  test("[control:T33-GATE-SDK-NAMES] each function that the pinned SDK exports is on a list", async () => {
    const sdk: Record<string, unknown> = await import(
      Bun.resolveSync("ai", join(REPO_ROOT, "packages/llm/src"))
    );
    const unlisted = Object.entries(sdk)
      .filter(([name, value]) => typeof value === "function" && !name.endsWith("Error"))
      .map(([name]) => name)
      .filter(
        (name) =>
          !MODEL_CALLS.has(name) &&
          !REFUSED_SDK_NAMES.has(name) &&
          !SEAM_ONLY_SDK_NAMES.has(name) &&
          !CALLS_NO_MODEL.has(name),
      );
    const missing = [...MODEL_CALLS, ...REFUSED_SDK_NAMES.keys()].filter((name) => !(name in sdk));
    expect({ unlisted, missing }).toEqual({ unlisted: [], missing: [] });
  });
});

describe("other routes to a model (D36, DS-179)", () => {
  test.each([
    'import { anthropic } from "@ai-sdk/anthropic";\nconst model = anthropic("fast");',
    'import { anthropic } from "@ai-sdk/anthropic";\nrun(anthropic);',
    'import { createAnthropic } from "@ai-sdk/anthropic";\ncreateAnthropic({ apiKey });',
    'import * as sdk from "@ai-sdk/anthropic";\nsdk.createAnthropic({ apiKey });',
  ])(
    "[control:T33-GATE-PROVIDERS] refuses a model from the direct Anthropic provider: %s",
    (code) => {
      expect(problemsOf(`${code}\n`)).toEqual([
        "2: @ai-sdk/anthropic gives tools only: its models skip the Gateway (D36)",
      ]);
    },
  );

  test.each([
    'import { bedrock } from "@ai-sdk/amazon-bedrock";',
    'import { vertexAnthropic } from "@ai-sdk/google-vertex/anthropic";',
    'const sdk = await import("@ai-sdk/anthropic");',
    'export { anthropic } from "@ai-sdk/anthropic";',
  ])("[control:T33-GATE-PROVIDER-IMPORTS] refuses %s", (code) => {
    expect(problemsOf(`${code}\n`)).toEqual([
      expect.stringMatching(/^1: imports @ai-sdk\/[a-z-]+, which skips the Gateway \(D36\)$/),
    ]);
  });

  test.each([
    ["@anthropic-ai/bedrock-sdk", 'import AnthropicBedrock from "@anthropic-ai/bedrock-sdk";'],
    ["@anthropic-ai/vertex-sdk", 'const sdk = await import("@anthropic-ai/vertex-sdk/client");'],
    [
      "@openrouter/ai-sdk-provider",
      'import { createOpenRouter } from "@openrouter/ai-sdk-provider";',
    ],
    ["@openrouter/sdk", 'export { OpenRouter } from "@openrouter/sdk";'],
    ["workers-ai-sdk-provider", 'import { createWorkersAI } from "workers-ai-sdk-provider/v2";'],
    ["@acme/ai-sdk-provider", 'require("@acme/ai-sdk-provider");'],
    ["ai-sdk-provider-claude-code", 'import { claudeCode } from "ai-sdk-provider-claude-code";'],
  ])("[control:T33-GATE-PROVIDER-PACKAGES] refuses the provider package %s", (name, code) => {
    expect(problemsOf(`${code}\n`)).toEqual([`1: imports ${name}, which skips the Gateway (D36)`]);
  });

  test("accepts the tools of the Anthropic provider and the packages that hold no model", () => {
    expect(
      problemsOf(`import { anthropic } from "@ai-sdk/anthropic";
import { createMCPClient } from "@ai-sdk/mcp";
import type { LanguageModelV4 } from "@ai-sdk/provider";
import { useChat } from "@ai-sdk/react";
export const search = anthropic.tools.toolSearchBm25_20251119();
`),
    ).toEqual([]);
  });

  test.each([
    ["ai-gateway.vercel.sh", 'fetch("https://ai-gateway.vercel.sh/v1/messages", init);'],
    ["api.anthropic.com", 'const base = "https://api.anthropic.com";'],
  ])("[control:T33-GATE-HOSTS] refuses the host %s outside the seam's package", (host, code) => {
    expect(problemsOf(`${code}\n`)).toEqual([
      `1: ${host} is a model host: call it through @sumdoor/llm/gateway (DS-179)`,
    ]);
    expect(problemsOf(`${code}\n`, "packages/llm/src/gateway.ts")).toEqual([]);
  });

  test("[control:T33-GATE-MIDDLEWARE] refuses middleware outside the seam, since it can drop the key", () => {
    const text = `import { createProviderRegistry, wrapLanguageModel } from "ai";
wrapLanguageModel({ model, middleware });
createProviderRegistry({ anthropic }, { languageModelMiddleware });
`;
    const reason = "can change the options of a call outside @sumdoor/llm/gateway (DS-179)";
    expect(problemsOf(text)).toEqual([
      `2: wrapLanguageModel ${reason}`,
      `3: createProviderRegistry ${reason}`,
    ]);
    expect(
      problemsOf(
        'import { wrapLanguageModel } from "ai";\nwrapLanguageModel({ model, middleware });\n',
        "packages/llm/src/gateway.ts",
      ),
    ).toEqual([]);
  });
});

describe("the Gateway provider (DS-179)", () => {
  test.each([
    'import { createGateway } from "@ai-sdk/gateway";',
    'import type { GatewayProvider } from "@ai-sdk/gateway";',
    'export * from "@ai-sdk/gateway/internal";',
    'const sdk = await import("@ai-sdk/gateway");',
    'const sdk = require("@ai-sdk/gateway");',
    'type Provider = import("@ai-sdk/gateway").GatewayProvider;',
  ])("[control:T33-GATE-IMPORT] refuses %s outside the seam", (code) => {
    const problem = "1: imports @ai-sdk/gateway outside @sumdoor/llm/gateway (DS-179)";
    expect(problemsOf(`${code}\n`)).toEqual([problem]);
    expect(problemsOf(`${code}\n`, "packages/llm/src/index.ts")).toEqual([problem]);
    expect(problemsOf(`${code}\n`, "packages/llm/src/gateway.ts")).toEqual([]);
  });

  test("refuses the same provider through the ai package", () => {
    expect(problemsOf('import { gateway } from "ai";\nconst model = gateway("fast");\n')).toEqual([
      "2: gateway reaches the Gateway provider outside @sumdoor/llm/gateway (DS-179)",
    ]);
  });
});
