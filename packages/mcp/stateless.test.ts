import { describe, expect, test } from "bun:test";

import { z } from "zod";

import {
  createMcpHttpHandler,
  createSumdoorMcpServer,
  type McpDescriptor,
  type McpPrincipal,
} from "./src/index";

const DESCRIPTORS: readonly McpDescriptor[] = [
  {
    name: "profile_get",
    title: "Read the profile",
    description: "Reads the profile.",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    confirm: false,
    scope: "profile.read",
    operationId: "profile.get",
  },
  {
    name: "profile_update",
    title: "Update the profile",
    description: "Updates the profile.",
    inputSchema: {
      type: "object",
      properties: { fullName: { type: "string" } },
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    confirm: false,
    scope: "profile.write",
    operationId: "profile.update",
  },
];

const TOOLS_LIST_RESPONSE = z.object({
  result: z.object({
    tools: z.array(z.object({ name: z.string() })),
  }),
});

describe("packages/mcp stateless per-request isolation [control:MCP-stateless]", () => {
  test("two requests invoke the factory twice and construct two distinct server instances with no shared state", async () => {
    const instances: unknown[] = [];
    const principalsByHeader = new Map<string, McpPrincipal>([
      [
        "read-only",
        {
          kind: "oauth",
          userId: "00000000-0000-4000-8000-000000000001",
          spaceId: "00000000-0000-4000-8000-000000000011",
          clientId: "sumdoor_client_1",
          scopes: ["profile.read"],
        },
      ],
      [
        "full",
        {
          kind: "oauth",
          userId: "00000000-0000-4000-8000-000000000002",
          spaceId: "00000000-0000-4000-8000-000000000022",
          clientId: "sumdoor_client_2",
          scopes: ["profile.read", "profile.write"],
        },
      ],
    ]);

    const handler = createMcpHttpHandler((ctx) => {
      const key = ctx.requestInfo?.headers.get("x-test-principal") ?? "read-only";
      const principal = principalsByHeader.get(key);
      if (principal === undefined) throw new Error("missing test principal");
      const server = createSumdoorMcpServer({
        descriptors: DESCRIPTORS,
        principal,
        execute: async (descriptor) => ({
          content: [
            {
              type: "text",
              text: JSON.stringify({ tool: descriptor.name, userId: principal.userId }),
            },
          ],
        }),
        translateError: () => ({
          error: "Internal error",
          code: "INTERNAL",
          requestId: "req_test",
        }),
      });
      instances.push(server);
      return server;
    });

    const makeListRequest = (principalKey: string) =>
      new Request("https://api.sumdoor.com/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          "mcp-protocol-version": "2026-07-28",
          "mcp-method": "tools/list",
          "x-test-principal": principalKey,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/list",
          params: {
            _meta: {
              "io.modelcontextprotocol/protocolVersion": "2026-07-28",
              "io.modelcontextprotocol/clientCapabilities": {},
            },
          },
        }),
      });

    const [firstRes, secondRes] = await Promise.all([
      handler.fetch(makeListRequest("read-only")),
      handler.fetch(makeListRequest("full")),
    ]);

    expect(firstRes.status).toBe(200);
    expect(secondRes.status).toBe(200);
    expect(instances).toHaveLength(2);
    expect(instances[0]).not.toBe(instances[1]);

    const firstBody = TOOLS_LIST_RESPONSE.parse(await firstRes.json());
    const secondBody = TOOLS_LIST_RESPONSE.parse(await secondRes.json());
    expect(firstBody.result.tools.map((tool) => tool.name)).toEqual(["profile_get"]);
    expect(secondBody.result.tools.map((tool) => tool.name)).toEqual([
      "profile_get",
      "profile_update",
    ]);

    await handler.close();
  });
});

test("[control:S6-SDK] the prompt runs the visible Sankey descriptor once with the caller's period and basis", async () => {
  const descriptor: McpDescriptor = {
    name: "reports_sankey",
    operationId: "reports.sankey",
    scope: "reports.read",
    title: "Money flow",
    description: "Read the allocations.",
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    confirm: false,
    inputSchema: { type: "object" },
  };
  const args = { period: "custom", from: "2026-03-10", to: "2026-03-25", basis: "cash" };
  const calls: unknown[] = [];
  const handler = createMcpHttpHandler(() =>
    createSumdoorMcpServer({
      descriptors: [descriptor],
      reports: new Map([["sumdoor://reports/sankey", descriptor]]),
      principal: {
        kind: "oauth",
        userId: "reader",
        spaceId: "own",
        clientId: "connector",
        scopes: ["reports.read"],
      },
      execute: async (tool, input) => {
        calls.push({ tool: tool.name, input });
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify({
                state: "partial",
                data: { amountMinor: 532 },
                reason: "history_shallow",
              }),
            },
          ],
        };
      },
      translateError: () => ({ error: "Internal error", code: "INTERNAL", requestId: "test" }),
    }),
  );
  try {
    const name = "where_did_my_money_go";
    const method = "prompts/get";
    const response = await handler.fetch(
      new Request("https://api.sumdoor.com/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          "mcp-protocol-version": "2026-07-28",
          "mcp-method": method,
          "mcp-name": name,
        },
        body: JSON.stringify({
          id: 1,
          jsonrpc: "2.0",
          method,
          params: {
            name,
            arguments: args,
            _meta: {
              "io.modelcontextprotocol/protocolVersion": "2026-07-28",
              "io.modelcontextprotocol/clientCapabilities": {},
            },
          },
        }),
      }),
    );
    expect(response.status).toBe(200);
    expect(calls).toEqual([{ tool: "reports_sankey", input: args }]);
    expect(await response.text()).toMatch(/history_shallow.*532/);
  } finally {
    await handler.close();
  }
});
