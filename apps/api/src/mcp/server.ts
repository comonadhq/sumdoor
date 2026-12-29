import type { Database } from "@sumdoor/db";
import { SOURCE_LOCALE } from "@sumdoor/i18n/locales";
import {
  createMcpHttpHandler,
  createSumdoorMcpServer,
  type McpDescriptor,
  type McpDoor,
  type McpToolCallEvent,
  SANKEY_TOOL,
  type SumdoorMcpHttpHandler,
} from "@sumdoor/mcp";
import { callTRPCProcedure } from "@trpc/server";
import { z } from "zod";

import { joinConfirmToken, splitConfirmToken } from "../api/confirm";
import { canConfirm } from "../api/meta";
import type { Door } from "../api/registry";
import type { SpacePrincipal } from "../api/resolve-principal";
import { type Today, today } from "../api/today";
import { mcpDescriptors } from "../api/translate";
import {
  type McpInstructionProfile,
  readMcpInstructionContext,
} from "../services/access/read-contracts";
import { createContext } from "../trpc/context";
import type { LadderRouter } from "../trpc/init";
import { translateMcpConfirmation, translateMcpError } from "./error-translation";
import { boundSankey, sanitizeOutput, truncateListResponse } from "./limits";
import { withResolvedAccount } from "./resolvers";

const merchantList = z.array(z.object({ id: z.guid(), canonicalName: z.string() }));
const merchantResults = z.union([
  merchantList,
  z.object({ items: merchantList }).transform((page) => page.items),
]);

export type McpInstructionsContext = {
  readonly today: string;
  readonly locale: string;
  readonly timezone: string;
  readonly baseCurrency: string | null;
};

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

function dayInStoredZone(
  timezone: string | null,
  dayIn: Today,
): Pick<McpInstructionsContext, "today" | "timezone"> {
  try {
    return { today: dayIn(timezone), timezone: timezone ?? "UTC" };
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    return { today: dayIn(null), timezone: "UTC" };
  }
}

export function resolveMcpInstructions(
  profile: McpInstructionProfile | null,
  dayIn: Today = today,
): string {
  const locale = profile?.locale?.trim() || SOURCE_LOCALE;
  const timezone = profile?.timezone?.trim() || null;
  return buildMcpInstructions({
    ...dayInStoredZone(timezone, dayIn),
    locale,
    baseCurrency: profile?.baseCurrency ?? null,
  });
}

async function loadInstructions(database: Database, principal: SpacePrincipal): Promise<string> {
  try {
    const profile = await readMcpInstructionContext(database, principal);
    return resolveMcpInstructions(profile);
  } catch {
    return resolveMcpInstructions(null);
  }
}

export type McpRequestBinding = {
  readonly principal: SpacePrincipal;
  readonly requestId: string;
  readonly door?: McpDoor;
};

export type ApiMcpRuntime = {
  readonly descriptors: readonly McpDescriptor[];
  readonly reports: ReadonlyMap<string, McpDescriptor>;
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
  return canConfirm(door.mcp)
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
  const descriptors = mcpDescriptors(deps.doors);
  const descriptorsByName = new Map<string, McpDescriptor>(
    descriptors.map((descriptor) => [descriptor.name, descriptor]),
  );
  const doorsByPath = new Map<string, Door>(deps.doors.map((door) => [door.path, door]));
  const reports = new Map<string, McpDescriptor>();
  for (const descriptor of descriptors) {
    const door = doorsByPath.get(descriptor.operationId);
    if (
      door?.type === "query" &&
      door.scope === "reports.read" &&
      door.rest.path.startsWith("/reports/") &&
      door.input?.shape.period &&
      descriptor.annotations.readOnlyHint
    )
      reports.set("sumdoor:/" + door.rest.path, descriptor);
  }
  const bindings = new Map<string, McpRequestBinding>();

  async function createServerFor(binding: McpRequestBinding, request?: Request) {
    const instructions = await loadInstructions(deps.database, binding.principal);
    return createSumdoorMcpServer({
      descriptors,
      reports,
      idResources: [
        {
          uriTemplate: "sumdoor://merchants/{id}",
          readTool: "merchants_get",
          listTool: "merchants_search",
          entries: (result) =>
            merchantResults
              .parse(result)
              .map(({ id, canonicalName }) => ({ id, name: canonicalName })),
        },
      ],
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
      execute: async (descriptor, args, rpcId) => {
        const door = doorsByPath.get(descriptor.operationId);
        if (door === undefined) {
          throw new Error(`missing door ${descriptor.operationId}`);
        }
        const resolved = await withResolvedAccount(
          { database: deps.database, principal: binding.principal, tool: descriptor.name },
          args,
        );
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
          getRawInput: async () => rawInputOf(door, resolved),
          signal: request?.signal,
          batchIndex: 0,
        });
        let output: unknown;
        try {
          output = await call;
        } catch (error) {
          return translateMcpConfirmation(error);
        }
        const sanitized = sanitizeOutput(output ?? null, door.output);
        const bounded =
          descriptor.name === SANKEY_TOOL
            ? boundSankey(sanitized, rpcId)
            : truncateListResponse(sanitized);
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
    reports,
    handleRequest,
    handler,
    createServerFor,
  };
}
