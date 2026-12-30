import { describe, expect, test } from "bun:test";

import { z } from "zod";

import {
  catalogueDependencies,
  createMcpHttpHandler,
  createSumdoorMcpServer,
  loadDescriptors,
  type McpPrincipal,
  validateMcpHostAndOrigin,
} from "./src/index";

const DESCRIPTORS = loadDescriptors([
  {
    name: "profile_get",
    title: "Read the profile",
    description: "Reads the User profile and Space currency.",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    confirm: false,
    scope: "profile.read",
    operationId: "profile.get",
  },
]);

const PRINCIPAL: McpPrincipal = {
  kind: "oauth",
  userId: "00000000-0000-4000-8000-000000000001",
  spaceId: "00000000-0000-4000-8000-000000000011",
  clientId: "sumdoor_client_conformance",
  scopes: ["profile.read"],
};

const POLICY = {
  allowedHosts: new Set(["api.sumdoor.com", "localhost:3502"]),
  allowedOrigins: new Set(["https://api.sumdoor.com", "https://claude.ai", "https://chatgpt.com"]),
};

const JSONRPC_TOOLS_LIST = z.object({
  result: z.object({
    tools: z.array(z.object({ name: z.string() })),
  }),
});

const MODERN_META = {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientCapabilities": {},
};

const JSONRPC_DISCOVER = z.object({
  result: z.object({
    supportedVersions: z.array(z.string()).min(1),
    instructions: z.string().optional(),
    _meta: z.object({
      "io.modelcontextprotocol/serverInfo": z.object({ name: z.string() }),
    }),
  }),
});

const JSONRPC_INIT = z.object({
  result: z.object({
    protocolVersion: z.string(),
    serverInfo: z.object({ name: z.string() }),
  }),
});

async function parseJsonOrSse(response: Response): Promise<unknown> {
  const contentType = response.headers.get("content-type") ?? "";
  const text = await response.text();
  if (contentType.includes("text/event-stream")) {
    const dataLine = text
      .split("\n")
      .map((line) => line.trim())
      .find((line) => line.startsWith("data:"));
    if (dataLine === undefined) throw new Error(`No SSE data frame in response: ${text}`);
    return JSON.parse(dataLine.slice("data:".length).trim());
  }
  return JSON.parse(text);
}

describe("packages/mcp Bun conformance suite (ADR 0011 D2) [control:MCP-conformance]", () => {
  const handler = createMcpHttpHandler(() =>
    createSumdoorMcpServer({
      descriptors: DESCRIPTORS,
      principal: PRINCIPAL,
      instructions: "Today is 2026-11-24. Base currency: GBP.",
      execute: async () => ({
        content: [{ type: "text", text: JSON.stringify({ ok: true }) }],
      }),
      translateError: () => ({
        error: "Internal error",
        code: "INTERNAL",
        requestId: "req_conformance",
      }),
    }),
  );

  test("2026-07-28 client completes server/discover and tools/list on Bun", async () => {
    const discoverRes = await handler.fetch(
      new Request("https://api.sumdoor.com/mcp", {
        method: "POST",
        headers: {
          host: "api.sumdoor.com",
          origin: "https://claude.ai",
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          "mcp-protocol-version": "2026-07-28",
          "mcp-method": "server/discover",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "server/discover",
          params: { _meta: MODERN_META },
        }),
      }),
    );
    expect(discoverRes.status).toBe(200);
    const discover = JSONRPC_DISCOVER.parse(await parseJsonOrSse(discoverRes));
    expect(discover.result._meta["io.modelcontextprotocol/serverInfo"].name).toBe("sumdoor");
    expect(discover.result.supportedVersions).toContain("2026-07-28");

    const listRes = await handler.fetch(
      new Request("https://api.sumdoor.com/mcp", {
        method: "POST",
        headers: {
          host: "api.sumdoor.com",
          origin: "https://claude.ai",
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          "mcp-protocol-version": "2026-07-28",
          "mcp-method": "tools/list",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "tools/list",
          params: { _meta: MODERN_META },
        }),
      }),
    );
    expect(listRes.status).toBe(200);
    const list = JSONRPC_TOOLS_LIST.parse(await parseJsonOrSse(listRes));
    expect(list.result.tools.map((tool) => tool.name)).toEqual(["profile_get"]);
  });

  for (const [name, origin] of [
    ["claude-connector", "https://claude.ai"],
    ["ChatGPT", "https://chatgpt.com"],
  ] as const) {
    test(`[control:S8-WIRE] ${name} completes 2025-11-25 initialize and tools/list without a session`, async () => {
      const headers = {
        host: "api.sumdoor.com",
        origin,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      };
      const initialize = new Request("https://api.sumdoor.com/mcp", {
        method: "POST",
        headers,
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2025-11-25",
            capabilities: {},
            clientInfo: { name, version: "1.0.0" },
          },
        }),
      });
      expect(validateMcpHostAndOrigin(initialize, POLICY)).toEqual({ ok: true });
      const initRes = await handler.fetch(initialize);
      expect(initRes.status).toBe(200);
      expect(initRes.headers.get("mcp-session-id")).toBeNull();
      const init = JSONRPC_INIT.parse(await parseJsonOrSse(initRes));
      expect(init.result.protocolVersion).toBe("2025-11-25");
      expect(init.result.serverInfo.name).toBe("sumdoor");

      const listRes = await handler.fetch(
        new Request("https://api.sumdoor.com/mcp", {
          method: "POST",
          headers: { ...headers, "mcp-protocol-version": init.result.protocolVersion },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 2,
            method: "tools/list",
            params: {},
          }),
        }),
      );
      expect(listRes.status).toBe(200);
      expect(listRes.headers.get("mcp-session-id")).toBeNull();
      const list = JSONRPC_TOOLS_LIST.parse(await parseJsonOrSse(listRes));
      expect(list.result.tools.map((tool) => tool.name)).toEqual(["profile_get"]);
    });
  }

  test("modern POST without Mcp-Method header is refused with HTTP 400", async () => {
    const res = await handler.fetch(
      new Request("https://api.sumdoor.com/mcp", {
        method: "POST",
        headers: {
          host: "api.sumdoor.com",
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          "mcp-protocol-version": "2026-07-28",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 3,
          method: "tools/list",
          params: { _meta: MODERN_META },
        }),
      }),
    );
    expect(res.status).toBe(400);
  });

  test("foreign Host or Origin is refused by Host/Origin policy", () => {
    const good = new Request("https://api.sumdoor.com/mcp", {
      method: "POST",
      headers: { host: "api.sumdoor.com", origin: "https://claude.ai" },
    });
    expect(validateMcpHostAndOrigin(good, POLICY)).toEqual({ ok: true });

    const foreignHost = new Request("https://api.sumdoor.com/mcp", {
      method: "POST",
      headers: { host: "evil.example", origin: "https://claude.ai" },
    });
    expect(validateMcpHostAndOrigin(foreignHost, POLICY)).toEqual({ ok: false, reason: "host" });

    const foreignOrigin = new Request("https://api.sumdoor.com/mcp", {
      method: "POST",
      headers: { host: "api.sumdoor.com", origin: "https://evil.example" },
    });
    expect(validateMcpHostAndOrigin(foreignOrigin, POLICY)).toEqual({
      ok: false,
      reason: "origin",
    });

    const nullOrigin = new Request("https://api.sumdoor.com/mcp", {
      method: "POST",
      headers: { host: "api.sumdoor.com", origin: "null" },
    });
    expect(validateMcpHostAndOrigin(nullOrigin, POLICY)).toEqual({
      ok: false,
      reason: "origin",
    });

    const missingHostStrict = new Request("https://api.sumdoor.com/mcp", { method: "POST" });
    expect(
      validateMcpHostAndOrigin(missingHostStrict, { ...POLICY, requireHostHeader: true }),
    ).toEqual({ ok: false, reason: "host" });

    const mismatchedHost = new Request("https://evil.example/mcp", {
      method: "POST",
      headers: { host: "api.sumdoor.com" },
    });
    expect(validateMcpHostAndOrigin(mismatchedHost, POLICY)).toEqual({
      ok: false,
      reason: "host",
    });
  });

  test("door: chat suppresses MCP Tool Called telemetry events (ADR 0011 D5)", async () => {
    const events: unknown[] = [];
    const chatHandler = createMcpHttpHandler(() =>
      createSumdoorMcpServer({
        descriptors: DESCRIPTORS,
        principal: PRINCIPAL,
        door: "chat",
        onToolCalled: (event) => events.push(event),
        execute: async () => ({
          content: [{ type: "text", text: JSON.stringify({ ok: true }) }],
        }),
        translateError: () => ({
          error: "Internal error",
          code: "INTERNAL",
          requestId: "req_chat",
        }),
      }),
    );

    const res = await chatHandler.fetch(
      new Request("https://api.sumdoor.com/mcp", {
        method: "POST",
        headers: {
          host: "api.sumdoor.com",
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          "mcp-protocol-version": "2026-07-28",
          "mcp-method": "tools/call",
          "mcp-name": "profile_get",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 10,
          method: "tools/call",
          params: { name: "profile_get", arguments: {}, _meta: MODERN_META },
        }),
      }),
    );
    expect(res.status).toBe(200);
    expect(events).toHaveLength(0);
    await chatHandler.close();
  });
});

const readFixture = (name: string, scope: string) => ({
  name,
  scope,
  operationId: name,
  title: name,
  description: "Read synthetic data.",
  inputSchema: { type: "object" },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
  confirm: false,
});

function catalogueFixture(
  descriptors: readonly ReturnType<typeof readFixture>[],
  disabledTools: string[] = [],
) {
  const calls: unknown[] = [];
  const handler = createMcpHttpHandler(() =>
    createSumdoorMcpServer({
      descriptors,
      principal: {
        kind: "api_key",
        keyId: "fixture",
        userId: "owner",
        spaceId: "own",
        scopes: descriptors.map(({ scope }) => scope),
        disabledTools,
      },
      execute: async (descriptor, args) => {
        calls.push([descriptor.name, args]);
        return {
          content: [
            { type: "text", text: JSON.stringify({ state: "ready", data: { id: args.id } }) },
          ],
        };
      },
      translateError: () => ({ error: "Internal error", code: "INTERNAL", requestId: "fixture" }),
    }),
  );
  async function rpc(
    method: string,
    params: Record<string, string | object> = {},
    version = "2026-07-28",
  ) {
    const modern = version === "2026-07-28";
    const name = params.name ?? params.uri;
    const response = await handler.fetch(
      new Request("https://api.sumdoor.com/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          "mcp-protocol-version": version,
          ...(modern ? { "mcp-method": method } : {}),
          ...(modern && typeof name === "string" ? { "mcp-name": name } : {}),
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method,
          params: modern ? { ...params, _meta: MODERN_META } : params,
        }),
      }),
    );
    return parseJsonOrSse(response);
  }
  return { rpc, calls, close: handler.close };
}

test("[control:S7-UPSTREAM] a missing or disabled series read hides dependants until both Doors are visible", async () => {
  const id = "00000000-0000-4000-8000-000000000081";
  const uri = "sumdoor://recurring/" + id;
  expect(catalogueDependencies("prompts/get", { name: "subscription_audit" }, new Map())).toEqual([
    "recurring_list",
    "recurring_get",
  ]);
  expect(catalogueDependencies("resources/read", { uri }, new Map())).toEqual(["recurring_get"]);
  for (const state of ["absent", "disabled", "present"]) {
    const { rpc, calls, close } = catalogueFixture(
      [
        readFixture("recurring_list", "recurring.read"),
        ...(state === "absent" ? [] : [readFixture("recurring_get", "recurring.read")]),
      ],
      state === "disabled" ? ["recurring_get"] : [],
    );
    try {
      const discover = await rpc("server/discover");
      const get = { name: "subscription_audit", arguments: {} };
      if (state !== "present") {
        expect(discover).not.toHaveProperty("result.capabilities.resources");
        expect(discover).not.toHaveProperty("result.capabilities.prompts");
        expect(await rpc("resources/read", { uri })).toHaveProperty("error");
        expect(await rpc("prompts/get", get)).toHaveProperty("error");
        expect(calls).toEqual([]);
        continue;
      }
      expect(discover).toHaveProperty("result.capabilities.resources");
      expect(discover).toHaveProperty("result.capabilities.prompts");
      for (const version of ["2026-07-28", "2025-11-25"]) {
        expect(await rpc("resources/templates/list", {}, version)).toMatchObject({
          result: { resourceTemplates: [{ uriTemplate: "sumdoor://recurring/{id}" }] },
        });
        expect(await rpc("prompts/list", {}, version)).toMatchObject({
          result: { prompts: [{ name: get.name }] },
        });
        expect(await rpc("resources/read", { uri }, version)).toMatchObject({
          result: { contents: [{ uri }] },
        });
        expect(await rpc("prompts/get", get, version)).toMatchObject({
          result: { messages: [{ role: "user" }] },
        });
        expect(calls.splice(0)).toEqual([
          ["recurring_get", { id }],
          ["recurring_list", {}],
        ]);
      }
    } finally {
      await close();
    }
  }
});

test("[control:S7-FUTURE] each new read enables one matching workflow and no write can substitute", async () => {
  const id = "00000000-0000-4000-8000-000000000088";
  const uri = "sumdoor://debts/" + id;
  const cases = [
    ["debt_payoff_plan", "debts_payoff_plan", "debts", {}],
    ["trip_recap", "trips_get", "trips", { id }],
    ["duplicate_cleanup", "duplicates_find", "transactions", {}],
    ["reconcile_statement", "reconcile_status", "transactions", { id }],
  ] as const;
  for (const mode of ["absent", "write", "present"]) {
    const tool = (name: string, scope: string) =>
      readFixture(name, scope + (mode === "write" ? ".write" : ".read"));
    const { rpc, calls, close } = catalogueFixture([
      readFixture("profile_get", "profile.read"),
      readFixture("reports_net_worth", "reports.read"),
      ...(mode === "absent"
        ? []
        : [tool("debts_get", "debts"), ...cases.map(([, name, scope]) => tool(name, scope))]),
    ]);
    try {
      const present = mode === "present";
      const expected = present
        ? [...cases.map(([name]) => name), "net_worth_check"]
        : ["net_worth_check"];
      const listing = z
        .object({ result: z.object({ prompts: z.array(z.object({ name: z.string() })) }) })
        .parse(await rpc("prompts/list"));
      expect(listing.result.prompts.map((p) => p.name).sort()).toEqual(expected.sort());
      expect(await rpc("resources/templates/list")).toMatchObject({
        result: { resourceTemplates: present ? [{ uriTemplate: "sumdoor://debts/{id}" }] : [] },
      });
      const debt = await rpc("resources/read", { uri });
      if (present) expect(debt).toMatchObject({ result: { contents: [{ uri }] } });
      else expect(debt).toHaveProperty("error");
      for (const [name, , , args] of cases) {
        const reply = await rpc("prompts/get", { name, arguments: args });
        if (present) expect(reply).toMatchObject({ result: { messages: [{ role: "user" }] } });
        else expect(reply).toHaveProperty("error");
      }
      expect(
        await rpc("prompts/get", { name: "trip_recap", arguments: { id: "bad-id" } }),
      ).toMatchObject({ error: { code: -32602 } });
      expect(calls).toEqual(
        present ? [["debts_get", { id }], ...cases.map(([, name, , args]) => [name, args])] : [],
      );
    } finally {
      await close();
    }
  }
});
