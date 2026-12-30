import { PORTAL_ONLY } from "@sumdoor/permissions/portal-only";
import { SCOPES } from "@sumdoor/permissions/scopes";
import { z } from "zod";

import optOuts from "../../../../tooling/parity/opt-outs.snapshot.json";
import document from "../../../api/src/__snapshots__/openapi.json";
import descriptors from "../../../api/src/mcp/tools.snapshot.json";

const id = z.string().regex(/^[a-z]\w*(\.[a-z]\w*)+$/);
const scope = z.enum(SCOPES);
const text = z.string().regex(/\S/);
const object = z.record(z.string(), z.unknown());
const methods = z.enum(["get", "post", "put", "patch", "delete"]);
const operation = z.object({
  operationId: id,
  summary: text,
  "x-sumdoor-scope": scope,
  parameters: z.array(z.object({ name: text, in: text })),
  responses: z.object({
    "200": z.object({ description: text, content: z.record(text, z.object({ schema: object })) }),
    "409": object.optional(),
    "412": z.object({ $ref: z.literal("#/components/responses/ConfirmRequired") }).optional(),
  }),
});
const specification = z.object({
  openapi: z.literal("3.1.0"),
  info: z.object({ title: text, version: z.literal("v1") }),
  servers: z.array(z.object({ url: z.url() })).nonempty(),
  security: z.tuple([z.strictObject({ bearer: z.tuple([]) })]),
  components: z.object({
    securitySchemes: z.object({
      bearer: z.object({ type: z.literal("http"), scheme: z.literal("bearer") }),
    }),
    responses: object,
    schemas: object,
  }),
  paths: z.record(z.string().regex(/^\/v1\/\S+$/), z.partialRecord(methods, operation)),
});
const tool = z.strictObject({
  operationId: id,
  name: z.string().regex(/^[a-z][a-z0-9_]*$/),
  title: text,
  description: text,
  scope,
  annotations: z.strictObject({
    readOnlyHint: z.boolean(),
    destructiveHint: z.boolean(),
    idempotentHint: z.boolean(),
  }),
  confirm: z.boolean(),
  inputSchema: z.object({ type: z.literal("object"), properties: object }),
});
const exceptions = z.strictObject({
  preOnboarding: z.array(id),
  deletionGrace: z.array(id),
  planNone: z.array(id),
});

export function readInventory(openapi: unknown, tools: unknown, overrides: unknown) {
  const { paths } = specification.parse(openapi);
  const entries = z.array(tool).nonempty().parse(tools);
  const byId = new Map(entries.map((entry) => [entry.operationId, entry]));
  if (
    byId.size !== entries.length ||
    new Set(entries.map((entry) => entry.name)).size !== entries.length
  ) {
    throw new Error("Duplicate MCP name or operationId");
  }
  for (const ids of Object.values(exceptions.parse(overrides))) {
    if (new Set(ids).size !== ids.length || ids.some((key) => !byId.has(key))) {
      throw new Error("Invalid Space exception");
    }
  }
  const rows = Object.entries(paths).flatMap(([path, verbs]) => {
    if (!Object.keys(verbs).length) throw new Error(`Empty path: ${path}`);
    return Object.entries(verbs).map(([verb, op]) => {
      const { operationId } = op;
      const rule = PORTAL_ONLY.find(({ procedure }) =>
        procedure.endsWith(".*")
          ? operationId.startsWith(procedure.slice(0, -1))
          : operationId === procedure,
      );
      if (rule?.kind === "portal_only") throw new Error(`Portal-only procedure: ${operationId}`);
      const entry = byId.get(operationId);
      if (!entry) throw new Error(`Missing or repeated operation: ${operationId}`);
      byId.delete(operationId);
      const { name, title, scope, confirm, annotations, inputSchema } = entry;
      const { readOnlyHint: readOnly, destructiveHint: destructive } = annotations;
      const binary = rule?.kind === "binary_deviation";
      const expectedName = operationId
        .replaceAll(".", "_")
        .replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
      if (
        name !== expectedName ||
        scope !== op["x-sumdoor-scope"] ||
        readOnly !== !op.responses["409"] ||
        confirm !== Boolean(op.responses["412"]) ||
        confirm !==
          op.parameters.some((p) => p.in === "header" && p.name === "Sumdoor-Confirm-Token") ||
        confirm !== Object.hasOwn(inputSchema.properties, "confirmToken") ||
        (destructive && !confirm) ||
        !op.responses["200"].content[binary ? "application/octet-stream" : "application/json"]
      )
        throw new Error(`Inconsistent public operation: ${operationId}`);
      return {
        operationId,
        name,
        title,
        scope,
        readOnly,
        confirm,
        destructive,
        binary,
        rest: `${verb.toUpperCase()} ${path}`,
      };
    });
  });
  if (byId.size) throw new Error("MCP tools missing from OpenAPI");
  return rows.sort((a, b) => a.name.localeCompare(b.name));
}

export const inventory = readInventory(document, descriptors, optOuts);
export const openapi = document;
