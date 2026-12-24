import type { Database } from "@sumdoor/db";
import {
  createMcpHttpHandler,
  createSumdoorMcpServer,
  type McpDescriptor,
  type McpDoor,
  type McpToolCallEvent,
  type SumdoorMcpHttpHandler,
} from "@sumdoor/mcp";
import { callTRPCProcedure } from "@trpc/server";

import { joinConfirmToken, splitConfirmToken } from "../api/confirm";
import { confirmRequiredOf } from "../api/errors";
import type { Door } from "../api/registry";
import type { SpacePrincipal } from "../api/resolve-principal";
import { mcpDescriptors } from "../api/translate";
import {
  type McpInstructionProfile,
  readMcpInstructionContext,
} from "../services/access/read-contracts";
import { createContext } from "../trpc/context";
import type { LadderRouter } from "../trpc/init";
import { translateMcpError } from "./error-translation";
import { sanitizeOutput, truncateListResponse } from "./limits";

export type McpInstructionsContext = {
  readonly today: string;
  readonly locale: string;
  readonly timezone: string;
  readonly baseCurrency: string | null;
};

export function formatDateInTimezone(date: Date, timezone: string): string {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(date);
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

// Source: ADR 0011 D5 (instructions embed today's date, locale, timezone, and base currency).
export function buildMcpInstructions(context: McpInstructionsContext): string {
  const currency = context.baseCurrency ?? "unset (onboarding incomplete)";
  return [
    "Sumdoor personal finance MCP server.",
    `Today is ${context.today}.`,
    `User locale: ${context.locale}.`,
    `User timezone: ${context.timezone}.`,
    `Space base currency: ${currency}.`,
    "Use the Space base currency rather than guessing a currency.",
  ].join(" ");
}

export function resolveMcpInstructions(profile: McpInstructionProfile | null, date: Date): string {
  const locale = profile?.locale?.trim() || "en-GB";
  const timezone = profile?.timezone?.trim() || "UTC";
  return buildMcpInstructions({
    today: formatDateInTimezone(date, timezone),
    locale,
    timezone,
    baseCurrency: profile?.baseCurrency ?? null,
  });
}

async function loadInstructions(
  database: Database,
  principal: SpacePrincipal,
  now: () => Date,
): Promise<string> {
  const current = now();
  try {
    const profile = await readMcpInstructionContext(database, principal);
    return resolveMcpInstructions(profile, current);
  } catch {
    return resolveMcpInstructions(null, current);
  }
}

export type McpRequestBinding = {
  readonly principal: SpacePrincipal;
  readonly requestId: string;
  readonly door?: McpDoor;
};

export type ApiMcpRuntime = {
  readonly descriptors: readonly McpDescriptor[];
  readonly descriptorsByName: ReadonlyMap<string, McpDescriptor>;
  readonly handleRequest: (
    request: Request,
    binding: McpRequestBinding,
    parsedBody?: unknown,
  ) => Promise<Response>;
  readonly handler: SumdoorMcpHttpHandler;
  readonly createServerFor: (
    binding: McpRequestBinding,
    request?: Request,
  ) => Promise<ReturnType<typeof createSumdoorMcpServer>>;
};

function rawInputOf(door: Door, args: unknown): unknown {
  if (door.input !== null) return args;
  return door.mcp?.confirm === true
    ? joinConfirmToken(undefined, splitConfirmToken(args).token)
    : undefined;
}

export function createApiMcpRuntime(deps: {
  readonly database: Database;
  readonly router: LadderRouter;
  readonly doors: readonly Door[];
  readonly encryptionKey?: string | undefined;
  readonly onToolCalled?: (event: McpToolCallEvent) => void;
  readonly now?: () => Date;
}): ApiMcpRuntime {
  const now = deps.now ?? (() => new Date());
  const descriptors = mcpDescriptors(deps.doors);
  const descriptorsByName = new Map<string, McpDescriptor>(
    descriptors.map((descriptor) => [descriptor.name, descriptor]),
  );
  const doorsByPath = new Map<string, Door>(deps.doors.map((door) => [door.path, door]));
  const bindings = new Map<string, McpRequestBinding>();

  async function createServerFor(binding: McpRequestBinding, request?: Request) {
    const instructions = await loadInstructions(deps.database, binding.principal, now);
    return createSumdoorMcpServer({
      descriptors,
      principal: binding.principal,
      instructions,
      door: binding.door ?? "mcp",
      onToolCalled: deps.onToolCalled,
      translateError: (error, descriptor) =>
        translateMcpError(error, {
          requestId: binding.requestId,
          path: descriptor.operationId,
          type: "mcp",
          principalKind: binding.principal.kind,
        }),
      execute: async (descriptor, args) => {
        const door = doorsByPath.get(descriptor.operationId);
        if (door === undefined) {
          throw new Error(`missing door ${descriptor.operationId}`);
        }
        const call = callTRPCProcedure({
          router: deps.router,
          path: door.path,
          type: door.type,
          ctx: createContext({
            database: deps.database,
            requestId: binding.requestId,
            entryDoor: binding.door ?? "mcp",
            principal: binding.principal,
            request: request ?? new Request("https://api.sumdoor.com/mcp", { method: "POST" }),
            internalApiKey: undefined,
            encryptionKey: deps.encryptionKey,
          }),
          getRawInput: async () => rawInputOf(door, args),
          signal: request?.signal,
          batchIndex: 0,
        });
        let output: unknown;
        try {
          output = await call;
        } catch (error) {
          const required = confirmRequiredOf(error);
          if (required === null) throw error;
          const { reason: effect, ...token } = required;
          return {
            content: [
              {
                type: "text",
                text: JSON.stringify({ confirmationRequired: true, effect, ...token }),
              },
            ],
          };
        }
        const sanitized = sanitizeOutput(output ?? null, door.output);
        const bounded = truncateListResponse(sanitized);
        return {
          content: [{ type: "text", text: JSON.stringify(bounded) }],
        };
      },
    });
  }

  const handler = createMcpHttpHandler(async (ctx) => {
    const bindingId = ctx.authInfo?.token;
    const binding = bindingId === undefined ? undefined : bindings.get(bindingId);
    if (binding === undefined) {
      throw new Error("MCP request reached handler without an authenticated principal binding");
    }
    return createServerFor(binding, ctx.requestInfo);
  });

  async function handleRequest(
    request: Request,
    binding: McpRequestBinding,
    parsedBody?: unknown,
  ): Promise<Response> {
    const bindingId = crypto.randomUUID();
    bindings.set(bindingId, binding);
    const clientId =
      binding.principal.kind === "oauth"
        ? binding.principal.clientId
        : binding.principal.kind === "api_key"
          ? binding.principal.keyId
          : binding.principal.userId;
    const scopes = binding.principal.kind === "user" ? [] : [...binding.principal.scopes];
    try {
      return await handler.fetch(request, {
        authInfo: { token: bindingId, clientId, scopes },
        ...(parsedBody === undefined ? {} : { parsedBody }),
      });
    } finally {
      bindings.delete(bindingId);
    }
  }

  return {
    descriptors,
    descriptorsByName,
    handleRequest,
    handler,
    createServerFor,
  };
}
