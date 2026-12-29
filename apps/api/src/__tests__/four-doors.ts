import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { CLI_COMMANDS, EXIT_CODES, runCli, writeCliConfig } from "@sumdoor/cli";
import type { Database } from "@sumdoor/db";
import { sql } from "drizzle-orm";
import superjson from "superjson";
import { z } from "zod";

import { CONFIRM_TOKEN_HEADER } from "../api/confirm";
import { PATH_PARAM } from "../api/meta";
import { buildRegistry, type Door, toolNameOf } from "../api/registry";
import { createApp } from "../app";
import type { LadderRouter } from "../trpc/init";
import { appRouter } from "../trpc/routers/_app";
import {
  asServiceRole,
  type MintedUser,
  mintUser,
  serveJwks,
  spaceIdOf,
  type TestJwks,
} from "./harness";

const API_URL = "https://api.sumdoor.com";
const REQUEST_ID = "four-doors";
const ENCRYPTION_KEY = "four-doors-encryption-key-0123456789abcdef";

export const DOORS = ["trpc", "rest", "mcp", "cli"] as const;
export type DoorName = (typeof DOORS)[number];

const REFUSAL = z.object({
  code: z.string(),
  reason: z.string().optional(),
  requiredScope: z.string().optional(),
});

export type Refusal = z.output<typeof REFUSAL>;

export type Answer =
  | { readonly ok: true; readonly data: unknown; readonly headers?: Headers }
  | {
      readonly ok: false;
      readonly refusal: Refusal;
      readonly text: string;
      readonly status?: number;
      readonly retryAfter?: string | null;
      readonly confirmToken?: string | undefined;
    };

type Input = Readonly<Record<string, unknown>>;

type Call = {
  readonly bearer: string;
  readonly procedure: string;
  readonly input?: Input | undefined;
  readonly emptyBody?: boolean;
  readonly requestId?: string | undefined;
  readonly confirmToken?: string | undefined;
};

export type Person = {
  readonly user: MintedUser;
  readonly spaceId: string;
  readonly jwt: string;
};

export type Home = { readonly homeCountry: string; readonly baseCurrency: string };

type Rpc = { method: string; params?: Input };
type SingleRpc = Rpc & { id?: string | number; version?: "2026-07-28" | "2025-11-25" };

export type FourDoors = {
  readonly rpc: (bearer: string, first: SingleRpc, ...rest: Rpc[]) => Promise<Response>;
  readonly call: (door: DoorName, call: Call) => Promise<Answer>;
  readonly confirmed: (door: DoorName, call: Call) => Promise<Answer>;
  readonly cli: (
    bearer: string,
    argv: readonly string[],
  ) => Promise<{ readonly exitCode: number; readonly stdout: string; readonly stderr: string }>;
  readonly resource: (
    bearer: string,
    method: "resources/list" | "resources/templates/list" | "resources/read",
    uri?: string,
  ) => Promise<unknown>;
  readonly mintPerson: (label: string, home: Home | null) => Promise<Person>;
  readonly mintKey: (
    person: Person,
    scopes: readonly string[],
    disabledTools?: readonly string[],
  ) => Promise<string>;
  readonly close: () => Promise<void>;
};

const TRPC_OK = z.object({ result: z.object({ data: z.object({ json: z.unknown() }) }) });
const TRPC_REFUSED = z.object({
  error: z.object({
    json: z.object({ data: REFUSAL.extend({ confirmToken: z.string().optional() }) }),
  }),
});
const CONFIRMATION = z.object({
  confirmationRequired: z.literal(true),
  code: z.string(),
  effect: z.string(),
  confirmToken: z.string(),
  expiresAt: z.iso.datetime(),
});
const MINTED_KEY = z.object({ secret: z.string() });
const TOOL_ANSWER = z.object({
  result: z.object({
    isError: z.boolean().optional(),
    content: z.tuple([z.object({ text: z.string() })]),
  }),
});

const MCP_META = {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientInfo": { name: "four-doors", version: "1.0.0" },
  "io.modelcontextprotocol/clientCapabilities": {},
};

const refusedWith = (text: string) => ({
  ok: false as const,
  refusal: REFUSAL.parse(JSON.parse(text)),
  text,
});

export function dataOf(answer: Answer): unknown {
  if (!answer.ok) throw new Error(`the Door refused: ${answer.text}`);
  return answer.data;
}

export function refusalOf(answer: Answer): Refusal {
  if (answer.ok) throw new Error(`the Door answered: ${JSON.stringify(answer.data)}`);
  return answer.refusal;
}

export async function readResource(
  doors: FourDoors,
  bearer: string,
  uri: string,
): Promise<unknown> {
  const response = await doors.resource(bearer, "resources/read", uri);
  const content = z.object({
    uri: z.literal(uri),
    mimeType: z.literal("application/json"),
    text: z.string(),
  });
  const { result } = z
    .object({ result: z.object({ contents: z.tuple([content]) }) })
    .parse(response);
  return JSON.parse(result.contents[0].text);
}

export async function openFourDoors(
  database: Database,
  router: LadderRouter = appRouter,
  {
    server,
    ...telemetry
  }: Pick<Parameters<typeof createApp>[0], "logger" | "onToolCalled"> & {
    server?: URL;
  } = {},
  localAuth?: string,
): Promise<FourDoors> {
  const jwks: TestJwks = await serveJwks();
  const app = server
    ? { request: (path: string, init: RequestInit) => fetch(new URL(path, server), init) }
    : createApp({
        database,
        env: {
          SUPABASE_URL: localAuth ?? jwks.supabaseUrl,
          SUMDOOR_API_URL: API_URL,
          SUMDOOR_ENCRYPTION_KEY: ENCRYPTION_KEY,
        },
        router,
        onToolCalled: () => {},
        ...telemetry,
      });
  const doors = new Map(buildRegistry(router).map((door) => [door.path, door]));
  const configDir = mkdtempSync(join(tmpdir(), "sumdoor-four-doors-"));

  function doorOf(procedure: string): Door {
    const door = doors.get(procedure);
    if (door === undefined) throw new Error(`${procedure} is no Door`);
    return door;
  }

  const headersOf = ({ bearer, requestId = REQUEST_ID }: Pick<Call, "bearer" | "requestId">) => ({
    authorization: `Bearer ${bearer}`,
    "content-type": "application/json",
    "x-request-id": requestId,
  });

  async function onTrpc(call: Call): Promise<Answer> {
    const { confirmToken } = call;
    const input = confirmToken === undefined ? call.input : { ...call.input, confirmToken };
    const json = JSON.stringify(superjson.serialize(input));
    const isQuery = doors.get(call.procedure)?.rest.method === "GET";
    const res = await app.request(
      `/trpc/${call.procedure}${isQuery ? `?input=${encodeURIComponent(json)}` : ""}`,
      { method: isQuery ? "GET" : "POST", headers: headersOf(call), body: isQuery ? null : json },
    );
    const text = await res.text();
    if (res.ok) return { ok: true, data: TRPC_OK.parse(JSON.parse(text)).result.data.json };
    const { confirmToken: minted, ...refusal } = TRPC_REFUSED.parse(JSON.parse(text)).error.json
      .data;
    return {
      ok: false,
      refusal,
      text,
      status: res.status,
      retryAfter: res.headers.get("Retry-After"),
      confirmToken: minted,
    };
  }

  async function onRest(call: Call): Promise<Answer> {
    const { rest } = doorOf(call.procedure);
    const body: Record<string, unknown> = { ...call.input };
    const path = rest.path.replace(PATH_PARAM, (_match, field: string) => {
      const value = String(body[field]);
      delete body[field];
      return encodeURIComponent(value);
    });
    const query =
      rest.method === "GET"
        ? new URLSearchParams(
            Object.entries(body).flatMap(([field, value]) =>
              (Array.isArray(value) ? value : [value]).map((item): [string, string] => [
                field,
                String(item),
              ]),
            ),
          ).toString()
        : "";
    const res = await app.request(`/v1${path}${query === "" ? "" : `?${query}`}`, {
      method: rest.method,
      headers: {
        ...headersOf(call),
        ...(call.confirmToken === undefined ? {} : { [CONFIRM_TOKEN_HEADER]: call.confirmToken }),
      },
      body: rest.method === "GET" || call.emptyBody ? null : JSON.stringify(body),
    });
    if (res.ok && rest.binary)
      return { ok: true, data: new Uint8Array(await res.arrayBuffer()), headers: res.headers };
    const text = await res.text();
    if (res.ok) return { ok: true, data: JSON.parse(text) };
    const confirmToken = res.headers.get(CONFIRM_TOKEN_HEADER) ?? undefined;
    return {
      ...refusedWith(text),
      status: res.status,
      retryAfter: res.headers.get("Retry-After"),
      confirmToken,
    };
  }

  function mcpRequest(
    bearer: string,
    method: string,
    params: Input,
    requestId = REQUEST_ID,
    id: string | number = 1,
  ) {
    const name = params.name ?? params.uri;
    return app.request("/mcp", {
      method: "POST",
      headers: {
        ...headersOf({ bearer, requestId }),
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2026-07-28",
        "mcp-method": method,
        ...(typeof name === "string" ? { "mcp-name": name } : {}),
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id,
        method,
        params: { ...params, _meta: MCP_META },
      }),
    });
  }

  async function onMcp(call: Call): Promise<Answer> {
    const res = await mcpRequest(
      call.bearer,
      "tools/call",
      {
        name: toolNameOf(call.procedure),
        arguments: { ...call.input, confirmToken: call.confirmToken },
      },
      call.requestId,
    );
    const text = await res.text();
    if (!res.ok) return refusedWith(text);
    const { result } = TOOL_ANSWER.parse(JSON.parse(text));
    const [content] = result.content;
    if (result.isError === true) return refusedWith(content.text);
    const data: unknown = JSON.parse(content.text);
    const asked = CONFIRMATION.safeParse(data);
    if (!asked.success) return { ok: true, data };
    const { code, effect: reason, confirmToken } = asked.data;
    return { ok: false, refusal: { code, reason }, text: content.text, confirmToken };
  }

  async function runCommand(
    bearer: string,
    argv: readonly string[],
    stdin = "",
    requestId?: string,
    replayToken?: string,
  ) {
    const configPath = join(configDir, `${crypto.randomUUID()}.json`);
    writeCliConfig(configPath, {
      activeProfile: "default",
      profiles: {
        default: { apiUrl: server?.origin ?? API_URL, authKind: "api_key", apiKey: bearer },
      },
    });
    const refused: { text: string; confirmToken: string | undefined }[] = [];
    const stdout: string[] = [];
    const stderr: string[] = [];
    const exitCode = await runCli(["node", "sumdoor", ...argv], {
      env: { SUMDOOR_CONFIG_PATH: configPath },
      isTTY: false,
      readStdin: async () => stdin,
      stdout: (text) => stdout.push(text),
      stderr: (text) => stderr.push(text),
      fetch: async (input, init) => {
        const headers = new Headers(init?.headers);
        if (requestId !== undefined) headers.set("x-request-id", requestId);
        const res = await app.request(String(input), { ...init, headers });
        if (!res.ok) {
          const confirmToken = res.headers.get(CONFIRM_TOKEN_HEADER) ?? undefined;
          refused.push({ text: await res.clone().text(), confirmToken });
          // Exercise the CLI retry with a stale challenge without exposing tokens in CLI output.
          if (confirmToken && replayToken) res.headers.set(CONFIRM_TOKEN_HEADER, replayToken);
        }
        return res;
      },
    });
    return { exitCode, stdout: stdout.join(""), stderr: stderr.join(""), refused };
  }

  async function onCli(call: Call, flags: readonly string[] = []): Promise<Answer> {
    const entry = CLI_COMMANDS.find(({ operationId }) => operationId === call.procedure);
    if (entry === undefined) throw new Error(`${call.procedure} has no CLI command`);
    const stdin = call.input === undefined ? [] : ["--stdin"];
    const ran = await runCommand(
      call.bearer,
      [
        "--json",
        ...flags,
        ...(call.confirmToken ? ["--yes"] : []),
        ...stdin,
        ...entry.command.split(" "),
      ],
      JSON.stringify(call.input),
      call.requestId,
      call.confirmToken,
    );
    if (ran.exitCode === EXIT_CODES.OK) return { ok: true, data: JSON.parse(ran.stdout) };
    const last = ran.refused.at(-1);
    if (!last) throw new Error(`the CLI sent no request: ${ran.stderr}`);
    return { ...refusedWith(last.text), confirmToken: last.confirmToken };
  }

  const callOn = {
    trpc: onTrpc,
    rest: onRest,
    mcp: onMcp,
    cli: (call: Call) => onCli(call),
  } as const satisfies Record<DoorName, (call: Call) => Promise<Answer>>;

  async function confirmed(door: DoorName, call: Call): Promise<Answer> {
    if (door === "cli") return onCli(call, ["--yes"]);
    const first = await callOn[door](call);
    if (first.ok || first.confirmToken === undefined) return first;
    return callOn[door]({ ...call, confirmToken: first.confirmToken });
  }

  return {
    call: (door, call) => callOn[door](call),
    confirmed,
    cli: (bearer, argv) => runCommand(bearer, argv),
    mintPerson: async (label, home) => {
      const user = await mintUser(`${label}-${crypto.randomUUID()}@sumdoor.localhost`);
      const person = {
        user,
        spaceId: await spaceIdOf(database, user.id),
        jwt: await jwks.sign(user.id, "aal2"),
      };
      if (home !== null) {
        dataOf(
          await onTrpc({
            bearer: person.jwt,
            procedure: "profile.update",
            input: home,
          }),
        );
      }
      return person;
    },
    rpc: async (bearer, { version, id = 1, ...first }, ...rest) => {
      if (!rest.length && version !== "2025-11-25")
        return mcpRequest(bearer, first.method, first.params ?? {}, REQUEST_ID, id);
      return app.request("/mcp", {
        method: "POST",
        headers: {
          ...headersOf({ bearer }),
          accept: "application/json, text/event-stream",
          "mcp-protocol-version": "2025-11-25",
        },
        body: JSON.stringify(
          rest.length
            ? [first, ...rest].map((request, index) => ({ jsonrpc: "2.0", id: index, ...request }))
            : { jsonrpc: "2.0", id, ...first },
        ),
      });
    },
    resource: async (bearer, method, uri) => {
      const res = await mcpRequest(bearer, method, { uri });
      return res.json();
    },
    mintKey: async ({ jwt }, scopes, disabledTools) =>
      MINTED_KEY.parse(
        dataOf(
          await onTrpc({
            bearer: jwt,
            procedure: "developer.apiKeys.create",
            input: { name: "four-doors", scopes, disabledTools },
          }),
        ),
      ).secret,
    close: async () => {
      rmSync(configDir, { recursive: true, force: true });
      await jwks.stop();
    },
  };
}

export async function categoryRowsOf(database: Database, spaceId: string) {
  const rows = await asServiceRole(
    database,
    sql`select to_jsonb(c) as row from public.categories c where space_id = ${spaceId} order by id`,
  );
  return rows.map(({ row }) => row);
}

export async function accountRowsOf(database: Database, spaceId: string) {
  const rows = await asServiceRole(
    database,
    sql`select to_jsonb(a) as row from public.accounts a where space_id = ${spaceId} order by id`,
  );
  return rows.map(({ row }) => row);
}
