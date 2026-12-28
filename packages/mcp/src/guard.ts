import type { McpServer } from "@modelcontextprotocol/server";

import { descriptorInputSchema, type McpDescriptor } from "./descriptors";

export type McpPrincipal =
  | { readonly kind: "user"; readonly userId: string; readonly spaceId: string }
  | {
      readonly kind: "oauth";
      readonly userId: string;
      readonly spaceId: string;
      readonly clientId: string;
      readonly scopes: readonly string[];
    }
  | {
      readonly kind: "api_key";
      readonly userId: string;
      readonly spaceId: string;
      readonly keyId: string;
      readonly scopes: readonly string[];
      readonly disabledTools: readonly string[];
    };

export type McpErrorBody = {
  readonly error: string;
  readonly code: string;
  readonly reason?: string;
  readonly retryAfterSeconds?: number;
  readonly requiredScope?: string;
  readonly requestId: string;
};

export type McpToolCallEvent = {
  readonly event: "MCP Tool Called";
  readonly tool: string;
  readonly authKind: McpPrincipal["kind"];
  readonly errored: boolean;
  readonly durationMs: number;
};

export type McpToolResult = {
  readonly content: { readonly type: "text"; readonly text: string }[];
  readonly isError?: boolean;
};

export type McpToolExecutor = (
  descriptor: McpDescriptor,
  args: Record<string, unknown>,
) => Promise<McpToolResult>;

export type McpErrorTranslator = (error: unknown, descriptor: McpDescriptor) => McpErrorBody;

export type McpDoor = "mcp" | "chat";

export function isToolDisabled(descriptor: McpDescriptor, principal: McpPrincipal): boolean {
  return principal.kind === "api_key" && principal.disabledTools.includes(descriptor.name);
}

export function principalHoldsDescriptorScope(
  descriptor: McpDescriptor,
  principal: McpPrincipal,
): boolean {
  switch (principal.kind) {
    case "user":
      return true;
    case "oauth":
    case "api_key":
      return principal.scopes.includes(descriptor.scope);
    default: {
      const unhandled: never = principal;
      return unhandled;
    }
  }
}

export function isToolVisible(descriptor: McpDescriptor, principal: McpPrincipal): boolean {
  return (
    !isToolDisabled(descriptor, principal) && principalHoldsDescriptorScope(descriptor, principal)
  );
}

export function filterDescriptors(
  descriptors: readonly McpDescriptor[],
  principal: McpPrincipal,
): readonly McpDescriptor[] {
  return descriptors.filter((descriptor) => isToolVisible(descriptor, principal));
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function guardToolRegistration(params: {
  readonly server: McpServer;
  readonly descriptor: McpDescriptor;
  readonly principal: McpPrincipal;
  readonly execute: McpToolExecutor;
  readonly translateError: McpErrorTranslator;
  readonly onToolCalled?: (event: McpToolCallEvent) => void;
  readonly door?: McpDoor;
}): boolean {
  const { server, descriptor, principal, execute, translateError, onToolCalled } = params;
  const door = params.door ?? "mcp";
  if (!isToolVisible(descriptor, principal)) return false;

  server.registerTool(
    descriptor.name,
    {
      title: descriptor.title,
      description: descriptor.description,
      inputSchema: descriptorInputSchema(descriptor.inputSchema),
      annotations: {
        readOnlyHint: descriptor.annotations.readOnlyHint,
        destructiveHint: descriptor.annotations.destructiveHint,
        idempotentHint: descriptor.annotations.idempotentHint,
      },
    },
    async (args) => {
      const started = performance.now();
      let errored = false;
      try {
        const result = await execute(descriptor, isPlainObject(args) ? args : {});
        errored = result.isError === true;
        return result;
      } catch (error) {
        errored = true;
        const body = translateError(error, descriptor);
        return {
          isError: true,
          content: [{ type: "text", text: JSON.stringify(body) }],
        };
      } finally {
        if (door !== "chat" && onToolCalled !== undefined) {
          onToolCalled({
            event: "MCP Tool Called",
            tool: descriptor.name,
            authKind: principal.kind,
            errored,
            durationMs: Math.max(0, Math.round(performance.now() - started)),
          });
        }
      }
    },
  );
  return true;
}
