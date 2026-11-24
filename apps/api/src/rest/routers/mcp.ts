import type { Database } from "@nech/db";
import {
  isToolDisabled,
  type McpToolCallEvent,
  principalHoldsDescriptorScope,
  validateMcpHostAndOrigin,
} from "@nech/mcp";
import { Hono } from "hono";
import { type DoorError, refusal } from "../../api/errors";
import type { Door } from "../../api/registry";
import type { PrincipalResolver, SpacePrincipal } from "../../api/resolve-principal";
import { createApiMcpRuntime } from "../../mcp/server";
import { allowedOAuthOrigins } from "../../services/access/oauth";
import type { LadderRouter } from "../../trpc/init";
import { type AuthVariables, bearerAuth } from "../middleware/auth";
import { bearerChallenge } from "./well-known";

type McpEnv = Readonly<{
  NECH_CORS_ORIGINS?: string | undefined;
  NECH_ENCRYPTION_KEY?: string | undefined;
  NODE_ENV?: string | undefined;
  PORT?: string | undefined;
}>;

const MAX_BODY_BYTES = 4 * 1024 * 1024;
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

function calledToolNames(parsedBody: unknown): string[] {
  const messages = Array.isArray(parsedBody) ? parsedBody : [parsedBody];
  const names: string[] = [];
  for (const message of messages) {
    if (!isRecord(message)) continue;
    if (message.method !== "tools/call") continue;
    const params = message.params;
    if (isRecord(params) && typeof params.name === "string") {
      names.push(params.name);
    }
  }
  return names;
}

function hiddenToolRefusal(
  runtime: ReturnType<typeof createApiMcpRuntime>,
  principal: SpacePrincipal,
  parsedBody: unknown,
): DoorError | null {
  for (const name of calledToolNames(parsedBody)) {
    const descriptor = runtime.descriptorsByName.get(name);
    if (descriptor === undefined) {
      return { code: "FORBIDDEN" };
    }
    if (isToolDisabled(descriptor, principal)) {
      return { code: "FORBIDDEN" };
    }
    if (!principalHoldsDescriptorScope(descriptor, principal)) {
      return { code: "SCOPE_REQUIRED", requiredScope: descriptor.scope };
    }
  }
  return null;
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
    encryptionKey: deps.env.NECH_ENCRYPTION_KEY,
    onToolCalled: deps.onToolCalled,
    now: deps.now,
  });
  const hostOriginPolicy = {
    allowedHosts: allowedMcpHosts(deps.serverUrl, deps.env),
    allowedOrigins: allowedOAuthOrigins(deps.serverUrl, deps.appUrl, deps.env),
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
      if (c.req.method === "POST") {
        const contentType = c.req.header("content-type") ?? "";
        if (contentType.toLowerCase().includes("application/json")) {
          const text = await c.req.raw.clone().text();
          if (Buffer.byteLength(text, "utf8") > MAX_BODY_BYTES) {
            return c.json({ error: "Payload too large", code: "BAD_REQUEST", requestId }, 413);
          }
          if (text !== "") {
            try {
              parsedBody = JSON.parse(text);
            } catch {
              parsedBody = undefined;
            }
          }
        }
      }

      if (parsedBody !== undefined) {
        const denied = hiddenToolRefusal(runtime, principal, parsedBody);
        if (denied !== null) {
          const { status, body } = refusal(denied, requestId);
          return c.json(body, status);
        }
      }

      runtime.bindRequest(c.req.raw, { principal, requestId, door: "mcp" });
      return runtime.handler.fetch(
        c.req.raw,
        parsedBody === undefined ? undefined : { parsedBody },
      );
    });
}
