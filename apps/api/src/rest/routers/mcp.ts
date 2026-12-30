import type { Database } from "@sumdoor/db";
import {
  catalogueDependencies,
  isJsonMediaType,
  isReadTool,
  isToolDisabled,
  isToolVisible,
  type McpToolCallEvent,
  principalHoldsDescriptorScope,
  validateMcpHostAndOrigin,
} from "@sumdoor/mcp";
import { LOGO_BASE64_MAX } from "@sumdoor/merchants";
import { Hono } from "hono";

import { refusal } from "../../api/errors";
import type { Door } from "../../api/registry";
import type { PrincipalResolver, SpacePrincipal } from "../../api/resolve-principal";
import { createApiMcpRuntime } from "../../mcp/server";
import { allowedOAuthOrigins } from "../../services/access/oauth";
import { MAX_ATTACHMENT_BASE64_LENGTH } from "../../services/ledger/attachment-file";
import { MAX_CSV_BASE64_LENGTH } from "../../services/ledger/import-contract";
import type { LadderRouter } from "../../trpc/init";
import { type AuthVariables, bearerAuth } from "../middleware/auth";
import { bearerChallenge } from "./well-known";

type McpEnv = Readonly<{
  SUMDOOR_CORS_ORIGINS?: string | undefined;
  SUMDOOR_ENCRYPTION_KEY?: string | undefined;
  NODE_ENV?: string | undefined;
  PORT?: string | undefined;
}>;

const MAX_BODY_BYTES = 4 * 1024 * 1024;
const INLINE_FILES = new Map([
  ["transactions_attach", MAX_ATTACHMENT_BASE64_LENGTH],
  ["inbox_upload", MAX_ATTACHMENT_BASE64_LENGTH],
  ["imports_propose_mapping", MAX_CSV_BASE64_LENGTH],
  ["imports_create", MAX_CSV_BASE64_LENGTH],
  ["merchants_override", LOGO_BASE64_MAX],
  ["merchants_update", LOGO_BASE64_MAX],
]);
const LOCAL_HOSTS = [
  "localhost",
  "127.0.0.1",
  "localhost:3502",
  "127.0.0.1:3502",
  "localhost:3512",
  "127.0.0.1:3512",
  "localhost:3522",
  "127.0.0.1:3522",
  "localhost:3532",
  "127.0.0.1:3532",
  "localhost:3542",
  "127.0.0.1:3542",
] as const;

export function allowedMcpHosts(serverUrl: string, env: McpEnv): ReadonlySet<string> {
  const hosts = new Set<string>();
  const serverHost = URL.parse(serverUrl)?.host.toLowerCase();
  if (serverHost !== undefined && serverHost !== "") hosts.add(serverHost);
  if (env.NODE_ENV !== "production") {
    for (const host of LOCAL_HOSTS) hosts.add(host);
    const port = env.PORT?.trim();
    if (port !== undefined && /^\d+$/.test(port)) {
      hosts.add(`localhost:${port}`);
      hosts.add(`127.0.0.1:${port}`);
    }
  }
  return hosts;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function inlineFileLength(body: unknown, budgets: ReadonlyMap<string, number>): number {
  if (!isRecord(body) || body.method !== "tools/call" || !isRecord(body.params)) return 0;
  const { name, arguments: args } = body.params;
  return typeof name === "string" && isRecord(args) && typeof args.file === "string"
    ? Math.min(args.file.length, budgets.get(name) ?? 0)
    : 0;
}

type HiddenTool =
  { code: "FORBIDDEN"; requiredScope?: string } | { code: "SCOPE_REQUIRED"; requiredScope: string };

function hiddenToolRefusal(
  runtime: ReturnType<typeof createApiMcpRuntime>,
  principal: SpacePrincipal,
  parsedBody: unknown,
): HiddenTool | null {
  let missingScope: HiddenTool | null = null;
  for (const message of Array.isArray(parsedBody) ? parsedBody : [parsedBody]) {
    if (!isRecord(message) || !isRecord(message.params)) continue;
    const { method, params } = message;
    const toolCall = method === "tools/call";
    const names =
      toolCall && typeof params.name === "string"
        ? [params.name]
        : catalogueDependencies(method, params, runtime.reports);
    for (const name of names) {
      const descriptor = runtime.descriptorsByName.get(name);
      if (!descriptor || (!toolCall && !isReadTool(descriptor))) return { code: "FORBIDDEN" };
      if (isToolDisabled(descriptor, principal))
        return toolCall
          ? { code: "FORBIDDEN" }
          : { code: "FORBIDDEN", requiredScope: descriptor.scope };
      if (!principalHoldsDescriptorScope(descriptor, principal))
        missingScope ??= { code: "SCOPE_REQUIRED", requiredScope: descriptor.scope };
    }
  }
  return missingScope;
}

async function readBoundedText(
  request: Request,
  maxBytes: number,
): Promise<
  | { readonly ok: true; readonly text: string; readonly size: number }
  | { readonly ok: false; readonly tooLarge: true }
> {
  const headerLength = request.headers.get("content-length");
  if (headerLength !== null) {
    const declared = Number(headerLength);
    if (Number.isFinite(declared) && declared > maxBytes) {
      return { ok: false, tooLarge: true };
    }
  }
  const stream = request.body;
  if (stream === null) return { ok: true, text: "", size: 0 };
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value === undefined) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        return { ok: false, tooLarge: true };
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, text: new TextDecoder().decode(merged), size: total };
}

export function mcpRouter(deps: {
  readonly database: Database;
  readonly router: LadderRouter;
  readonly doors: readonly Door[];
  readonly resolve: PrincipalResolver;
  readonly serverUrl: string;
  readonly appUrl: string;
  readonly env: McpEnv;
  readonly onToolCalled?: (event: McpToolCallEvent) => void;
  readonly now?: () => Date;
}) {
  const runtime = createApiMcpRuntime({
    database: deps.database,
    router: deps.router,
    doors: deps.doors,
    encryptionKey: deps.env.SUMDOOR_ENCRYPTION_KEY,
    onToolCalled: deps.onToolCalled,
    now: deps.now,
  });
  const hostOriginPolicy = {
    allowedHosts: allowedMcpHosts(deps.serverUrl, deps.env),
    allowedOrigins: allowedOAuthOrigins(deps.serverUrl, deps.appUrl, deps.env),
    requireHostHeader: deps.env.NODE_ENV === "production",
  };

  return new Hono<{ Variables: AuthVariables }>()
    .use("/mcp", async (c, next) => {
      const checked = validateMcpHostAndOrigin(c.req.raw, hostOriginPolicy);
      if (!checked.ok) {
        const { status, body } = refusal({ code: "FORBIDDEN" }, c.get("requestId"));
        return c.json(body, status);
      }
      await next();
    })
    .use("/mcp", bearerAuth(deps.resolve, { serverUrl: deps.serverUrl }))
    .all("/mcp", async (c) => {
      const requestId = c.get("requestId");
      const principal = c.get("principal");
      if (principal === null) {
        const { status, body } = refusal({ code: "UNAUTHORIZED" }, requestId);
        c.header("WWW-Authenticate", bearerChallenge(deps.serverUrl, "read"));
        return c.json(body, status);
      }

      let parsedBody: unknown;
      if (c.req.method === "POST" && isJsonMediaType(c.req.header("content-type") ?? null)) {
        const modern = c.req.header("mcp-protocol-version") === "2026-07-28";
        const budgets = new Map<string, number>();
        for (const [name, limit] of INLINE_FILES) {
          if (
            modern &&
            (c.req.header("mcp-method") !== "tools/call" || c.req.header("mcp-name") !== name)
          )
            continue;
          const descriptor = runtime.descriptorsByName.get(name);
          if (descriptor && isToolVisible(descriptor, principal)) budgets.set(name, limit);
        }
        const bounded = await readBoundedText(
          c.req.raw,
          MAX_BODY_BYTES + Math.max(0, ...budgets.values()),
        );
        const tooLarge = () =>
          c.json({ error: "Payload too large", code: "BAD_REQUEST", requestId }, 413);
        if (!bounded.ok) return tooLarge();
        if (bounded.text.trim() === "") {
          const { status, body } = refusal(
            { code: "BAD_REQUEST", reason: "the body is empty" },
            requestId,
          );
          return c.json(body, status);
        }
        try {
          parsedBody = JSON.parse(bounded.text);
        } catch {
          const { status, body } = refusal(
            { code: "BAD_REQUEST", reason: "the body is not valid JSON" },
            requestId,
          );
          return c.json(body, status);
        }
        if (bounded.size - inlineFileLength(parsedBody, budgets) > MAX_BODY_BYTES)
          return tooLarge();
      }

      if (parsedBody !== undefined) {
        const denied = hiddenToolRefusal(runtime, principal, parsedBody);
        if (denied !== null) {
          const { status, body } = refusal(denied, requestId);
          return c.json(
            denied.code === "FORBIDDEN" && denied.requiredScope
              ? { ...body, requiredScope: denied.requiredScope }
              : body,
            status,
          );
        }
      }

      return runtime.handleRequest(c.req.raw, { principal, requestId, door: "mcp" }, parsedBody);
    });
}
