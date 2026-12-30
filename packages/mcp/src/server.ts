import {
  createMcpHandler,
  type CreateMcpHandlerOptions,
  type McpHandlerRequestOptions,
  type McpRequestContext,
  McpServer,
} from "@modelcontextprotocol/server";

import type { McpDescriptor } from "./descriptors";
import {
  guardToolRegistration,
  type McpDoor,
  type McpErrorTranslator,
  type McpPrincipal,
  type McpToolCallEvent,
  type McpToolExecutor,
} from "./guard";
import { moneyFlowPrompt, registerCatalogue, resourceBody, visibleCatalogue } from "./resources";

export type CreateSumdoorMcpServerParams = {
  readonly descriptors: readonly McpDescriptor[];
  readonly principal: McpPrincipal;
  readonly reports?: ReadonlyMap<string, McpDescriptor>;
  readonly instructions?: string;
  readonly execute: McpToolExecutor;
  readonly translateError: McpErrorTranslator;
  readonly onToolCalled?: (event: McpToolCallEvent) => void;
  readonly door?: McpDoor;
  readonly serverInfo?: { readonly name: string; readonly version: string };
};

const DEFAULT_SERVER_INFO = { name: "sumdoor", version: "0.1.0" } as const;
const SANKEY_URI = "sumdoor://reports/sankey";

export function* sankeyResponseBodies(text: string, id: string | number) {
  const tool = { content: [{ type: "text", text }] };
  const prompt = moneyFlowPrompt(text);
  const resource = resourceBody(SANKEY_URI, text);
  const rpc = (result: object) => JSON.stringify({ jsonrpc: "2.0", id, result });
  const complete = (result: object) =>
    rpc({
      ...result,
      resultType: "complete",
      _meta: { "io.modelcontextprotocol/serverInfo": DEFAULT_SERVER_INFO },
    });

  // Source: @modelcontextprotocol/server 2.4.0 adds cache fields to resources/read on 2026-07-28.
  yield complete(prompt);
  yield complete({ ...resource, ttlMs: 0, cacheScope: "private" });
  yield complete(tool);
  for (const result of [prompt, resource, tool]) yield `event: message\ndata: ${rpc(result)}\n\n`;
}

export function createSumdoorMcpServer(params: CreateSumdoorMcpServerParams): McpServer {
  const catalogue = visibleCatalogue(params);
  const server = new McpServer(params.serverInfo ?? DEFAULT_SERVER_INFO, {
    capabilities: catalogue.capabilities,
    ...(params.instructions === undefined ? {} : { instructions: params.instructions }),
  });
  for (const descriptor of params.descriptors) {
    guardToolRegistration({
      server,
      descriptor,
      principal: params.principal,
      execute: params.execute,
      translateError: params.translateError,
      onToolCalled: params.onToolCalled,
      door: params.door,
    });
  }
  registerCatalogue(server, params, catalogue);
  return server;
}

export type SumdoorMcpHttpHandler = {
  readonly fetch: (request: Request, options?: McpHandlerRequestOptions) => Promise<Response>;
  readonly close: () => Promise<void>;
};

export type SumdoorMcpFactory = (ctx: McpRequestContext) => McpServer | Promise<McpServer>;

// Source: ADR 0011 D2 (stateless per-request handler serving 2026-07-28 and 2025-11-25 via legacy: "stateless").
export function createMcpHttpHandler(
  factory: SumdoorMcpFactory,
  options?: Omit<CreateMcpHandlerOptions, "legacy">,
): SumdoorMcpHttpHandler {
  const handler = createMcpHandler(factory, {
    ...options,
    legacy: "stateless",
  });
  return {
    fetch: handler.fetch,
    close: handler.close,
  };
}

export type HostOriginPolicy = {
  readonly allowedHosts: ReadonlySet<string>;
  readonly allowedOrigins: ReadonlySet<string>;
  readonly requireHostHeader?: boolean;
};

export type HostOriginCheck =
  { readonly ok: true } | { readonly ok: false; readonly reason: "host" | "origin" };

export function isJsonMediaType(contentType: string | null): boolean {
  if (contentType === null) return false;
  const essence = contentType.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  return essence === "application/json";
}

export function validateMcpHostAndOrigin(
  request: Request,
  policy: HostOriginPolicy,
): HostOriginCheck {
  const rawHost = request.headers.get("host")?.trim().toLowerCase() ?? "";
  const urlHost = URL.parse(request.url)?.host.toLowerCase() ?? "";
  if (rawHost === "") {
    if (policy.requireHostHeader === true || urlHost === "" || !policy.allowedHosts.has(urlHost)) {
      return { ok: false, reason: "host" };
    }
  } else {
    if (!policy.allowedHosts.has(rawHost)) {
      return { ok: false, reason: "host" };
    }
    if (urlHost !== "" && urlHost !== rawHost) {
      return { ok: false, reason: "host" };
    }
  }
  const origin = request.headers.get("origin");
  if (origin !== null) {
    const trimmed = origin.trim();
    if (trimmed === "" || !policy.allowedOrigins.has(trimmed)) {
      return { ok: false, reason: "origin" };
    }
  }
  return { ok: true };
}
