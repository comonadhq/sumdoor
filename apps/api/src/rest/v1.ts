import type { Database } from "@sumdoor/db";
import { callTRPCProcedure } from "@trpc/server";
import { Hono } from "hono";

import { CONFIRM_TOKEN_HEADER } from "../api/confirm";
import { refusal } from "../api/errors";
import { PATH_PARAM } from "../api/meta";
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

const confirmedBy = (door: Door, input: unknown, confirmToken: string | undefined): unknown =>
  door.mcp?.confirm === true && typeof input === "object" ? { ...input, confirmToken } : input;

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
        const input = confirmedBy(door, parsed.input, c.req.header(CONFIRM_TOKEN_HEADER));
        const output = await callTRPCProcedure({
          router: deps.router,
          path: door.path,
          type: door.type,
          ctx: createContext({
            database: deps.database,
            requestId,
            entryDoor: entryDoorOf(c.req.header("sumdoor-door")),
            principal: c.get("principal"),
            request: c.req.raw,
            internalApiKey: undefined,
            encryptionKey: deps.encryptionKey,
          }),
          getRawInput: async () => input,
          signal: c.req.raw.signal,
          batchIndex: 0,
        });
        return c.json(output ?? null);
      },
    );
  }
  return v1;
}
