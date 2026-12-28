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
import { type IdResource, registerIdResource } from "./resources";

export type CreateSumdoorMcpServerParams = {
  readonly descriptors: readonly McpDescriptor[];
  readonly principal: McpPrincipal;
  readonly idResources?: readonly IdResource[];
  readonly instructions?: string;
  readonly execute: McpToolExecutor;
  readonly translateError: McpErrorTranslator;
  readonly onToolCalled?: (event: McpToolCallEvent) => void;
  readonly door?: McpDoor;
  readonly serverInfo?: { readonly name: string; readonly version: string };
};

const DEFAULT_SERVER_INFO = { name: "sumdoor", version: "0.1.0" } as const;

export function createSumdoorMcpServer(params: CreateSumdoorMcpServerParams): McpServer {
  const server = new McpServer(params.serverInfo ?? DEFAULT_SERVER_INFO, {
    ...(params.instructions === undefined ? {} : { instructions: params.instructions }),
    ...(params.idResources?.length ? { capabilities: { resources: { listChanged: false } } } : {}),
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
  for (const resource of params.idResources ?? []) registerIdResource(server, resource, params);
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
