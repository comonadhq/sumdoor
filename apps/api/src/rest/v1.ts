import type { Database } from "@sumdoor/db";
import { callTRPCProcedure } from "@trpc/server";
import { Hono } from "hono";
import { z } from "zod";

import { CONFIRM_TOKEN_HEADER, joinConfirmToken } from "../api/confirm";
import { refusal } from "../api/errors";
import { canConfirm, PATH_PARAM } from "../api/meta";
import type { Door } from "../api/registry";
import { type RestInput, restInput, type RestParts } from "../api/translate";
import { createContext, type EntryDoor } from "../trpc/context";
import type { LadderRouter } from "../trpc/init";
import type { AuthVariables } from "./middleware/auth";
import { scopeRequired } from "./middleware/scope";

const CLI_DOOR = "cli";

const entryDoorOf = (header: string | undefined): EntryDoor =>
  header === CLI_DOOR ? CLI_DOOR : "rest";

const honoPathOf = (path: string) => path.replace(PATH_PARAM, ":$1");

// Source: ADR 0006 D2. A static segment sorts before a {param} in the same place.
const routeOrderOf = (door: Door) =>
  door.rest.path
    .split("/")
    .map((segment) => (segment.startsWith("{") ? "￿" : segment))
    .join("/");

function staticFirst(doors: readonly Door[]): Door[] {
  return doors
    .map((door) => ({ door, order: routeOrderOf(door) }))
    .sort((a, b) => (a.order < b.order ? -1 : a.order > b.order ? 1 : 0))
    .map(({ door }) => door);
}

function inputOf(door: Door, text: string, parts: Omit<RestParts, "body">): RestInput {
  let body: unknown;
  try {
    body = text === "" ? undefined : JSON.parse(text);
  } catch {
    return { ok: false, reason: "the body is not valid JSON" };
  }
  return restInput(door, { ...parts, body });
}

const documentMediaType = z.enum([
  "application/pdf",
  "image/png",
  "image/jpeg",
  "image/webp",
  "text/plain",
]);

async function streamFile(output: unknown, signal: AbortSignal) {
  const file = z.object({ signedUrl: z.url() }).safeParse(output);
  if (!file.success) return null;
  try {
    const url = new URL(file.data.signedUrl);
    if (
      url.origin !== new URL(process.env.SUPABASE_URL ?? "").origin ||
      !url.pathname.startsWith("/storage/v1/object/sign/vault/")
    )
      return null;
    const response = await fetch(url, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(60_000)]),
      redirect: "error",
    });
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      return null;
    }
    const mediaType = response.headers.get("Content-Type")?.split(";", 1)[0]?.trim().toLowerCase();
    return new Response(response.body, {
      headers: {
        "Content-Type": documentMediaType.safeParse(mediaType).data ?? "application/octet-stream",
        "Content-Disposition": "attachment",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch {
    return null;
  }
}

export function v1Routes(deps: {
  readonly database: Database;
  readonly router: LadderRouter;
  readonly doors: readonly Door[];
  readonly encryptionKey?: string | undefined;
  readonly serverUrl?: string;
}) {
  const v1 = new Hono<{ Variables: AuthVariables }>();
  for (const door of staticFirst(deps.doors)) {
    v1.on(
      door.rest.method,
      honoPathOf(door.rest.path),
      scopeRequired(door.scope, deps.serverUrl),
      async (c) => {
        const requestId = c.get("requestId");
        const parsed = inputOf(door, await c.req.text(), {
          params: c.req.param(),
          query: c.req.queries(),
        });
        if (!parsed.ok) {
          const { status, body } = refusal(
            { code: "BAD_REQUEST", reason: parsed.reason },
            requestId,
          );
          return c.json(body, status);
        }
        const input = canConfirm(door.mcp)
          ? joinConfirmToken(parsed.input, c.req.header(CONFIRM_TOKEN_HEADER))
          : parsed.input;
        const entryDoor = entryDoorOf(c.req.header("sumdoor-door"));
        const output = await callTRPCProcedure({
          router: deps.router,
          path: door.path,
          type: door.type,
          ctx: createContext({
            database: deps.database,
            requestId,
            entryDoor,
            principal: c.get("principal"),
            request: c.req.raw,
            internalApiKey: undefined,
            encryptionKey: deps.encryptionKey,
          }),
          getRawInput: async () => input,
          signal: c.req.raw.signal,
          batchIndex: 0,
        });
        if (door.rest.binary) {
          c.header("Cache-Control", "no-store");
          if (entryDoor !== CLI_DOOR) {
            const file = await streamFile(output, c.req.raw.signal);
            if (file) return file;
            const { status, body } = refusal({ code: "SERVICE_UNAVAILABLE" }, requestId);
            return c.json(body, status);
          }
        }
        return c.json(output ?? null);
      },
    );
  }
  return v1;
}
