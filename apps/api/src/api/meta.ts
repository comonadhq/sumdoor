import { SCOPES } from "@sumdoor/permissions/scopes";
import { z } from "zod";

// Source: B05 Contracts › Registry; ADR 0006 D1 and D2.
const REST_PATH = /^(?:\/(?:[a-z][a-z0-9-]*|\{[a-z][a-zA-Z0-9]*\}))+$/;

const REST = z.strictObject({
  method: z.enum(["GET", "POST", "PATCH", "PUT", "DELETE"]),
  path: z.string().regex(REST_PATH, { error: "a path is lowercase segments and {param}s" }),
  summary: z.string().min(1),
  binary: z.boolean().optional(),
});

const MCP = z.strictObject({
  tool: z.string().min(1),
  title: z.string().min(1),
  description: z.string().min(1),
  readOnlyHint: z.boolean(),
  destructiveHint: z.boolean(),
  idempotentHint: z.boolean(),
  confirm: z.union([z.boolean(), z.literal("conditional")]).optional(),
});

export const DOOR_META = z.strictObject({
  rest: REST.optional(),
  mcp: MCP.optional(),
  scope: z.enum(SCOPES, { error: (issue) => `unknown scope ${String(issue.input)}` }).optional(),
  plan: z.literal("none").optional(),
  preOnboarding: z.boolean().optional(),
});

export type DoorMeta = z.input<typeof DOOR_META>;

export const PATH_PARAM = /\{([^}]+)\}/g;

export const pathParamsOf = (path: string) =>
  Array.from(path.matchAll(PATH_PARAM), ([, name]) => name ?? "");

export type RestMeta = z.output<typeof REST>;

export type McpMeta = z.output<typeof MCP>;

export const canConfirm = (mcp: McpMeta | null | undefined) =>
  mcp?.confirm === true || mcp?.confirm === "conditional";
