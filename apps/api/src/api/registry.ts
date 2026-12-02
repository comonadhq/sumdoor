import type { Scope } from "@sumdoor/permissions/scopes";
import type { AnyProcedure, AnyRouter } from "@trpc/server";
import { z } from "zod";

import { DOOR_META, type McpMeta, PATH_PARAM, pathParamsOf, type RestMeta } from "./meta";
import { objectShapeOf } from "./translate";

export type Door = {
  readonly path: string;
  readonly type: "query" | "mutation";
  readonly scope: Scope;
  readonly rest: RestMeta;
  readonly mcp: McpMeta | null;
  readonly input: z.ZodObject | null;
  readonly output: z.ZodType | null;
};

// Source: ADR 0006 D3.
export function toolNameOf(path: string): string {
  return path
    .split(".")
    .map((segment) => segment.replace(/[A-Z]/g, (hump) => `_${hump.toLowerCase()}`))
    .join("_");
}

const templateOf = (path: string) => path.replace(PATH_PARAM, "{}");

export function routeOf(rest: Pick<RestMeta, "method" | "path">): string {
  return `${rest.method} ${templateOf(rest.path)}`;
}

const SCOPE_SUFFIX = { query: ".read", mutation: ".write" } as const;

function metaOf(path: string, procedure: AnyProcedure) {
  const parsed = DOOR_META.safeParse(procedure._def.meta ?? {});
  if (parsed.success) return parsed.data;
  const [issue] = parsed.error.issues;
  const at = issue === undefined ? "" : [".meta", ...issue.path.map(String)].join(".");
  throw new Error(`${path}: ${at}: ${issue?.message ?? "malformed"}`);
}

function outputOf(procedure: AnyProcedure): z.ZodType | null {
  const def = procedure._def;
  return "output" in def && def.output instanceof z.ZodType ? def.output : null;
}

function doorOf(path: string, procedure: AnyProcedure): Door | null {
  const { rest, mcp, scope } = metaOf(path, procedure);
  if (rest === undefined && mcp === undefined) return null;
  const refuse = (reason: string) => new Error(`${path}: ${reason}`);
  if (scope === undefined) throw refuse("a door on REST or MCP declares its scope");
  const { type } = procedure._def;
  if (type === "subscription") throw refuse("a subscription is never exposed on REST or MCP");
  const other = type === "query" ? "mutation" : "query";
  if (scope.endsWith(SCOPE_SUFFIX[other])) {
    throw refuse(`a ${type} declares ${scope}; ADR 0006 D5 gives it a ${SCOPE_SUFFIX[type]} scope`);
  }
  if (rest === undefined) throw refuse("every MCP tool has a REST twin");
  if (mcp !== undefined && mcp.destructiveHint !== (mcp.confirm === true)) {
    throw refuse("destructiveHint and confirm differ");
  }
  if (mcp !== undefined && mcp.tool !== toolNameOf(path)) {
    throw refuse(`the MCP tool of ${path} is ${toolNameOf(path)}`);
  }
  let input: z.ZodObject | null;
  try {
    input = objectShapeOf(procedure._def.inputs);
  } catch (error) {
    throw refuse(error instanceof Error ? error.message : String(error));
  }
  const params = pathParamsOf(rest.path);
  for (const [at, param] of params.entries()) {
    if (params.indexOf(param) !== at) throw refuse(`the path names {${param}} twice`);
    if (input === null || !Object.hasOwn(input.shape, param)) {
      throw refuse(`the path parameter {${param}} is no field of its input`);
    }
  }
  return { path, type, scope, rest, mcp: mcp ?? null, input, output: outputOf(procedure) };
}

function isProcedure(value: unknown): value is AnyProcedure {
  if (typeof value !== "function" || !("_def" in value)) return false;
  const def: unknown = value._def;
  return typeof def === "object" && def !== null && "procedure" in def;
}

// Source: B05 Contracts › Registry; ADR 0006 D1. Walked once, at boot.
export function buildRegistry(router: AnyRouter): readonly Door[] {
  const doors: Door[] = [];
  const routes = new Map<string, string>();
  const templates = new Map<string, Door>();
  for (const [path, procedure] of Object.entries(router._def.procedures)) {
    const door = isProcedure(procedure) ? doorOf(path, procedure) : null;
    if (door === null) continue;
    const route = routeOf(door.rest);
    const holder = routes.get(route);
    if (holder !== undefined) {
      throw new Error(`${path}: ${door.rest.method} ${door.rest.path} is the route of ${holder}`);
    }
    routes.set(route, path);
    const twin = templates.get(templateOf(door.rest.path));
    if (twin !== undefined && twin.rest.path !== door.rest.path) {
      throw new Error(
        `${path}: ${door.rest.path} and ${twin.rest.path} of ${twin.path} differ only in parameter names`,
      );
    }
    templates.set(templateOf(door.rest.path), door);
    doors.push(door);
  }
  return doors;
}
