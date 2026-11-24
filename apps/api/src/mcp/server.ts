import type { Database } from "@nech/db";
import {
  createMcpHttpHandler,
  createNechMcpServer,
  type McpDescriptor,
  type McpDoor,
  type McpToolCallEvent,
  type NechMcpHttpHandler,
} from "@nech/mcp";
import { callTRPCProcedure } from "@trpc/server";
import { sql } from "drizzle-orm";
import { z } from "zod";
import type { Door } from "../api/registry";
import type { SpacePrincipal } from "../api/resolve-principal";
import { asService } from "../api/roles";
import { mcpDescriptors } from "../api/translate";
import { createContext } from "../trpc/context";
import type { LadderRouter } from "../trpc/init";
import { translateMcpError } from "./error-translation";
import { checkDestructiveConfirmation } from "./guard";
import { sanitizeOutput, truncateListResponse } from "./limits";

export type McpInstructionsContext = {
  readonly today: string;
  readonly locale: string;
  readonly timezone: string;
  readonly baseCurrency: string | null;
};

const PROFILE_CONTEXT_ROW = z.object({
  locale: z.string(),
  timezone: z.string(),
  base_currency: z.string().nullable(),
});

// Source: ADR 0011 D5 (instructions embed today's date, locale, timezone, and base currency).
export function buildMcpInstructions(context: McpInstructionsContext): string {
  const currency = context.baseCurrency ?? "unset (onboarding incomplete)";
  return [
    "Nech personal finance MCP server.",
    `Today is ${context.today}.`,
    `User locale: ${context.locale}.`,
    `User timezone: ${context.timezone}.`,
    `Space base currency: ${currency}.`,
    "Use the Space base currency rather than guessing a currency.",
  ].join(" ");
}

async function loadInstructions(
  database: Database,
  principal: SpacePrincipal,
  now: () => Date,
): Promise<string> {
  const today = now().toISOString().slice(0, 10);
  try {
    const [row] = await asService(database, "read only", (service) =>
      service.execute(sql`select u.locale, u.timezone, s.base_currency
        from public.users u
        join public.spaces s on s.owner_id = u.id
        where u.id = ${principal.userId} and s.id = ${principal.spaceId}`),
    );
    const parsed = PROFILE_CONTEXT_ROW.safeParse(row);
    if (parsed.success) {
      return buildMcpInstructions({
        today,
        locale: parsed.data.locale,
        timezone: parsed.data.timezone,
        baseCurrency: parsed.data.base_currency,
      });
    }
  } catch {
    return buildMcpInstructions({
      today,
      locale: "en-GB",
      timezone: "UTC",
      baseCurrency: null,
    });
  }
  return buildMcpInstructions({
    today,
    locale: "en-GB",
    timezone: "UTC",
    baseCurrency: null,
  });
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
  readonly handler: NechMcpHttpHandler;
  readonly createServerFor: (
    binding: McpRequestBinding,
    request?: Request,
  ) => Promise<ReturnType<typeof createNechMcpServer>>;
};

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
    return createNechMcpServer({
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
        const confirmed = checkDestructiveConfirmation({
          descriptor,
          principal: binding.principal,
          args,
          encryptionKey: deps.encryptionKey,
          now: now().getTime(),
        });
        if (!confirmed.proceed) return confirmed.result;

        const rawInput = door.input === null ? undefined : confirmed.args;
        const output = await callTRPCProcedure({
          router: deps.router,
          path: door.path,
          type: door.type,
          ctx: createContext({
            database: deps.database,
            requestId: binding.requestId,
            principal: binding.principal,
            request: request ?? new Request("https://api.nech.ai/mcp", { method: "POST" }),
            internalApiKey: undefined,
          }),
          getRawInput: async () => rawInput,
          signal: request?.signal,
          batchIndex: 0,
        });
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
