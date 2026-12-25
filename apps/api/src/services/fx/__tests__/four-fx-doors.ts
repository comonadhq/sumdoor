import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { CLI_COMMANDS, EXIT_CODES, runCli, writeCliConfig } from "@sumdoor/cli";
import type { Database } from "@sumdoor/db";
import { z } from "zod";

import { buildRegistry, toolNameOf } from "../../../api/registry";
import { createApp } from "../../../app";
import { appRouter } from "../../../trpc/routers/_app";

const API_URL = "https://api.sumdoor.com";

export const DOORS = ["trpc", "rest", "mcp", "cli"] as const;
export type DoorName = (typeof DOORS)[number];
export type FxProcedure = "fx.ratesGet" | "fx.ratesConvert";

const REFUSAL = z.object({
  code: z.string(),
  reason: z.string().optional(),
  requiredScope: z.string().optional(),
});

export type Answer =
  | { readonly data: unknown }
  | { readonly status: number; readonly refusal: z.output<typeof REFUSAL> };

export type Call = {
  readonly bearer: string | null;
  readonly procedure: FxProcedure;
  readonly input: Readonly<Record<string, string | number>>;
};

type CliRun = {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly refused: Answer | null;
};

export type FourFxDoors = {
  readonly call: (door: DoorName, call: Call) => Promise<Answer>;
  readonly cli: (bearer: string | null, argv: readonly string[]) => Promise<CliRun>;
  readonly tools: (bearer: string) => Promise<readonly string[]>;
  readonly close: () => void;
};

const TRPC_DATA = z.object({ result: z.object({ data: z.object({ json: z.unknown() }) }) });
const TRPC_REFUSED = z.object({ error: z.object({ json: z.object({ data: REFUSAL }) }) });
const TOOL_ANSWER = z.object({
  result: z.object({
    isError: z.boolean().optional(),
    content: z.tuple([z.object({ text: z.string() })]),
  }),
});
const TOOL_LIST = z.object({
  result: z.object({ tools: z.array(z.object({ name: z.string() })) }),
});
const MCP_META = {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientCapabilities": {},
};

const flagOf = (field: string) =>
  `--${field.replace(/[A-Z]/g, (hump) => `-${hump.toLowerCase()}`)}`;

export function openFourFxDoors(database: Database, supabaseUrl: string): FourFxDoors {
  const app = createApp({
    database,
    env: { SUPABASE_URL: supabaseUrl, SUMDOOR_API_URL: API_URL },
    router: appRouter,
    onToolCalled: () => {},
  });
  const doors = new Map(buildRegistry(appRouter).map((door) => [door.path, door]));
  const configDir = mkdtempSync(join(tmpdir(), "sumdoor-fx-doors-"));

  const authorization = (bearer: string | null): Record<string, string> =>
    bearer === null ? {} : { authorization: `Bearer ${bearer}` };

  const queryOf = (input: Call["input"]) =>
    new URLSearchParams(
      Object.fromEntries(Object.entries(input).map(([field, value]) => [field, String(value)])),
    );

  const refusedBy = async (res: Pick<Response, "status" | "json">): Promise<Answer> => ({
    status: res.status,
    refusal: REFUSAL.parse(await res.json()),
  });

  async function onTrpc({ bearer, procedure, input }: Call): Promise<Answer> {
    const query = new URLSearchParams({ input: JSON.stringify({ json: input }) });
    const res = await app.request(`/trpc/${procedure}?${query}`, {
      headers: authorization(bearer),
    });
    const body: unknown = await res.json();
    return res.ok
      ? { data: TRPC_DATA.parse(body).result.data.json }
      : { status: res.status, refusal: TRPC_REFUSED.parse(body).error.json.data };
  }

  async function onRest({ bearer, procedure, input }: Call): Promise<Answer> {
    const path = doors.get(procedure)?.rest.path;
    const res = await app.request(`/v1${path}?${queryOf(input)}`, {
      headers: authorization(bearer),
    });
    return res.ok ? { data: await res.json() } : refusedBy(res);
  }

  const mcp = (bearer: string | null, method: string, params: Record<string, unknown>) =>
    app.request("/mcp", {
      method: "POST",
      headers: {
        ...authorization(bearer),
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2026-07-28",
        "mcp-method": method,
        ...(typeof params.name === "string" ? { "mcp-name": params.name } : {}),
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method,
        params: { ...params, _meta: MCP_META },
      }),
    });

  async function onMcp({ bearer, procedure, input }: Call): Promise<Answer> {
    const res = await mcp(bearer, "tools/call", { name: toolNameOf(procedure), arguments: input });
    if (!res.ok) return refusedBy(res);
    const { isError, content } = TOOL_ANSWER.parse(await res.json()).result;
    const body: unknown = JSON.parse(content[0].text);
    return isError === true ? { status: res.status, refusal: REFUSAL.parse(body) } : { data: body };
  }

  async function cli(bearer: string | null, argv: readonly string[]): Promise<CliRun> {
    const configPath = join(configDir, `${crypto.randomUUID()}.json`);
    if (bearer !== null) {
      writeCliConfig(configPath, {
        activeProfile: "default",
        profiles: { default: { apiUrl: API_URL, authKind: "api_key", apiKey: bearer } },
      });
    }
    const stdout: string[] = [];
    const stderr: string[] = [];
    let refused: Answer | null = null;
    const exitCode = await runCli(["node", "sumdoor", ...argv], {
      env: { SUMDOOR_CONFIG_PATH: configPath },
      isTTY: false,
      stdout: (text) => stdout.push(text),
      stderr: (text) => stderr.push(text),
      fetch: async (url, init) => {
        const res = await app.request(String(url), init);
        if (!res.ok) refused = await refusedBy(res.clone());
        return res;
      },
    });
    return { exitCode, stdout: stdout.join(""), stderr: stderr.join(""), refused };
  }

  async function onCli({ bearer, procedure, input }: Call): Promise<Answer> {
    const command = CLI_COMMANDS.find(({ operationId }) => operationId === procedure)?.command;
    if (command === undefined) throw new Error(`${procedure} has no CLI command`);
    const flags = Object.entries(input).flatMap(([field, value]) => [flagOf(field), String(value)]);
    const ran = await cli(bearer, ["--json", ...command.split(" "), ...flags]);
    if (ran.exitCode === EXIT_CODES.OK) return { data: JSON.parse(ran.stdout) };
    if (ran.refused === null) throw new Error(`the CLI sent no request: ${ran.stderr}`);
    return ran.refused;
  }

  const callOn = { trpc: onTrpc, rest: onRest, mcp: onMcp, cli: onCli } as const;

  return {
    call: (door, call) => callOn[door](call),
    cli,
    tools: async (bearer) => {
      const res = await mcp(bearer, "tools/list", {});
      return TOOL_LIST.parse(await res.json()).result.tools.map(({ name }) => name);
    },
    close: () => rmSync(configDir, { recursive: true, force: true }),
  };
}
