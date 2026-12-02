import { describe, expect, test } from "bun:test";

import { z } from "zod";

import {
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

  test("2025-11-25 client completes initialize and tools/list on the same stateless handler", async () => {
    const initRes = await handler.fetch(
      new Request("https://api.sumdoor.com/mcp", {
        method: "POST",
        headers: {
          host: "api.sumdoor.com",
          origin: "https://claude.ai",
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2025-11-25",
            capabilities: {},
            clientInfo: { name: "claude-connector", version: "1.0.0" },
          },
        }),
      }),
    );
    expect(initRes.status).toBe(200);
    expect(initRes.headers.get("mcp-session-id")).toBeNull();
    const init = JSONRPC_INIT.parse(await parseJsonOrSse(initRes));
    expect(init.result.protocolVersion).toBe("2025-11-25");
    expect(init.result.serverInfo.name).toBe("sumdoor");

    const listRes = await handler.fetch(
      new Request("https://api.sumdoor.com/mcp", {
        method: "POST",
        headers: {
          host: "api.sumdoor.com",
          origin: "https://claude.ai",
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          "mcp-protocol-version": "2025-11-25",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "tools/list",
          params: {},
        }),
      }),
    );
    expect(listRes.status).toBe(200);
    const list = JSONRPC_TOOLS_LIST.parse(await parseJsonOrSse(listRes));
    expect(list.result.tools.map((tool) => tool.name)).toEqual(["profile_get"]);
  });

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
