import { PORTAL_ONLY } from "@sumdoor/permissions/portal-only";
import type { Scope } from "@sumdoor/permissions/scopes";
import { z } from "zod";

import { CONFIRM_TOKEN_HEADER } from "./confirm";
import { canConfirm, pathParamsOf } from "./meta";
import type { Door } from "./registry";

type JsonSchema = { readonly [keyword: string]: unknown };

function withoutWrappers(
  schema: unknown,
  seen?: ReadonlySet<unknown>,
  integerOutput?: z.ZodNumber,
): unknown {
  if (schema instanceof z.ZodLazy) {
    if (seen?.has(schema)) return schema;
    return withoutWrappers(schema.unwrap(), new Set(seen).add(schema), integerOutput);
  }
  if (schema instanceof z.ZodPipe) {
    if (schema.in instanceof z.ZodTransform) return withoutWrappers(schema.out, seen);
    if (schema.out instanceof z.ZodTransform) return withoutWrappers(schema.in, seen);
    const output = withoutWrappers(schema.out, seen, integerOutput);
    return withoutWrappers(
      schema.in,
      seen,
      output instanceof z.ZodNumber && output.isInt ? output : undefined,
    );
  }
  if (schema instanceof z.ZodUnion) {
    const branches = schema.options
      .map((branch) => withoutWrappers(branch, seen, integerOutput))
      .filter((branch) => !(branch instanceof z.ZodNull || branch instanceof z.ZodUndefined));
    return branches.length === 1 ? branches[0] : schema;
  }
  if (
    schema instanceof z.ZodOptional ||
    schema instanceof z.ZodDefault ||
    schema instanceof z.ZodNullable ||
    schema instanceof z.ZodPrefault ||
    schema instanceof z.ZodCatch ||
    schema instanceof z.ZodReadonly ||
    schema instanceof z.ZodNonOptional ||
    schema instanceof z.ZodExactOptional
  ) {
    return withoutWrappers(schema.unwrap(), seen, integerOutput);
  }
  if (schema instanceof z.ZodNumber && !schema.isInt && integerOutput) return integerOutput;
  return schema;
}

// Source: B05 Contracts › Registry. REST and MCP read an input through this one reader.
export function objectShapeOf(inputs: readonly unknown[]): z.ZodObject | null {
  const objects = inputs.map((input) => {
    const schema = withoutWrappers(input);
    if (!(schema instanceof z.ZodObject)) throw new Error("its input is not a zod object");
    return schema;
  });
  const [first, ...rest] = objects;
  if (first === undefined) return null;
  return rest.reduce<z.ZodObject>((merged, next) => merged.extend(next.shape), first);
}

const isJsonDocument = (field: unknown) =>
  field instanceof z.ZodObject || field instanceof z.ZodRecord;

export type RestParts = {
  readonly params: Readonly<Record<string, string>>;
  readonly query: Readonly<Record<string, readonly string[]>>;
  readonly body: unknown;
};

type Refused = { readonly ok: false; readonly reason: string };

export type RestInput = { readonly ok: true; readonly input: unknown } | Refused;

type Decoded = { readonly ok: true; readonly value: unknown } | Refused;

const BASE_10_INTEGER = /^-?\d+$/;
const DECIMAL = /^-?\d+(\.\d+)?$/;

function decodeNumber(field: z.ZodNumber, key: string, raw: string): Decoded {
  const parsed = Number(raw);
  const value = parsed === 0 ? 0 : parsed;
  if (field.isInt) {
    return BASE_10_INTEGER.test(raw) && Number.isSafeInteger(value)
      ? { ok: true, value }
      : {
          ok: false,
          reason: `${key}: the value is not a base-10 integer from ${Number.MIN_SAFE_INTEGER} to ${Number.MAX_SAFE_INTEGER}`,
        };
  }
  return DECIMAL.test(raw) && Number.isFinite(value)
    ? { ok: true, value }
    : { ok: false, reason: `${key}: the value is not a decimal number` };
}

function decode(field: unknown, key: string, raw: string): Decoded {
  if (isJsonDocument(field)) {
    try {
      return { ok: true, value: JSON.parse(raw) };
    } catch {
      return { ok: false, reason: `${key}: the value is not valid JSON` };
    }
  }
  if (field instanceof z.ZodNumber) return decodeNumber(field, key, raw);
  if (field instanceof z.ZodBoolean) {
    return { ok: true, value: raw === "true" ? true : raw === "false" ? false : raw };
  }
  return { ok: true, value: raw };
}

function decodeQuery(schema: unknown, key: string, values: readonly string[]): Decoded {
  const field = withoutWrappers(schema);
  if (!(field instanceof z.ZodArray)) {
    const [raw = "", ...repeats] = values;
    return repeats.length === 0
      ? decode(field, key, raw)
      : { ok: false, reason: `${key}: the parameter is given more than once` };
  }
  const element = withoutWrappers(field.element);
  const items: unknown[] = [];
  for (const raw of values) {
    const item = decode(element, key, raw);
    if (!item.ok) return item;
    items.push(item.value);
  }
  return { ok: true, value: items };
}

const isJsonObject = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

// Source: B05 Contracts › Registry: path params › body › query.
export function restInput(door: Door, parts: RestParts): RestInput {
  const body = parts.body ?? {};
  if (!isJsonObject(body)) return { ok: false, reason: "the body is not a JSON object" };
  if (door.input === null) return { ok: true, input: undefined };
  const { shape } = door.input;
  const query: Record<string, unknown> = {};
  for (const [key, values] of Object.entries(parts.query)) {
    const decoded = decodeQuery(shape[key], key, values);
    if (!decoded.ok) return decoded;
    query[key] = decoded.value;
  }
  const params: Record<string, unknown> = {};
  for (const [key, raw] of Object.entries(parts.params)) {
    const decoded = decode(withoutWrappers(shape[key]), key, raw);
    if (!decoded.ok) return decoded;
    params[key] = decoded.value;
  }
  return { ok: true, input: { ...query, ...body, ...params } };
}

const LOCAL_DEFS = "#/$defs/";

function jsonSchemaOf(schema: z.ZodType, io: "input" | "output"): JsonSchema {
  const { $schema: _dialect, ...body } = z.toJSONSchema(schema, {
    target: "draft-2020-12",
    io,
    unrepresentable: ({ zodSchema, path }) =>
      io === "input" && zodSchema instanceof z.ZodUndefined && path.at(-2) === "anyOf"
        ? { not: {} }
        : "throw",
  });
  const { $ref, $defs, ...rest } = body;
  const root = $ref?.startsWith(LOCAL_DEFS) ? $defs?.[$ref.slice(LOCAL_DEFS.length)] : undefined;
  return isJsonObject(root) && Object.keys(rest).length === 0 ? { ...root, $defs } : body;
}

type Retarget = (ref: string) => string;

function retargetIn(schema: JsonSchema, retarget: Retarget): JsonSchema {
  return Object.fromEntries(
    Object.entries(schema).map(([keyword, value]) => [
      keyword,
      keyword === "$ref" && typeof value === "string"
        ? retarget(value)
        : retargetAny(value, retarget),
    ]),
  );
}

function retargetAny(value: unknown, retarget: Retarget): unknown {
  if (Array.isArray(value)) return value.map((item) => retargetAny(item, retarget));
  return isJsonObject(value) ? retargetIn(value, retarget) : value;
}

const COMPONENT_SCHEMAS = "#/components/schemas/";

type Placed = { readonly schema: JsonSchema; readonly schemas: Readonly<Record<string, unknown>> };

// Source: OpenAPI 3.1 resolves a $ref against the whole document, which holds no $defs.
function placedSchemaOf(schema: z.ZodType, io: "input" | "output", owner: string): Placed {
  const { $defs, ...body } = jsonSchemaOf(schema, io);
  const name = `${owner}.${io}`;
  let recursiveRoot = false;
  const retarget = (ref: string) => {
    if (ref === "#") {
      recursiveRoot = true;
      return `${COMPONENT_SCHEMAS}${name}`;
    }
    return ref.startsWith(LOCAL_DEFS)
      ? `${COMPONENT_SCHEMAS}${name}.${ref.slice(LOCAL_DEFS.length)}`
      : ref;
  };
  const placed = retargetIn(body, retarget);
  const defs = Object.entries(isJsonObject($defs) ? $defs : {}).map(
    ([def, value]): [string, unknown] => [`${name}.${def}`, retargetAny(value, retarget)],
  );
  const root: [string, unknown][] = recursiveRoot ? [[name, placed]] : [];
  return { schema: placed, schemas: Object.fromEntries([...defs, ...root]) };
}

type Parameter = {
  readonly name: string;
  readonly in: "path" | "query" | "header";
  readonly description?: string;
  readonly required: boolean;
  readonly style?: "form";
  readonly explode?: boolean;
  readonly schema?: unknown;
  readonly content?: { readonly "application/json": { readonly schema: unknown } };
};

type Operation = {
  readonly operationId: string;
  readonly summary: string;
  readonly "x-sumdoor-scope": Scope;
  readonly parameters: readonly Parameter[];
  readonly requestBody?: unknown;
  readonly responses: Readonly<Record<string, unknown>>;
};

type Method = "get" | "post" | "patch" | "put" | "delete";

export type OpenApiDocument = {
  readonly openapi: "3.1.0";
  readonly info: { readonly title: string; readonly version: string };
  readonly servers: readonly { readonly url: string }[];
  readonly security: readonly Readonly<Record<string, readonly string[]>>[];
  readonly paths: Readonly<Record<string, Partial<Record<Method, Operation>>>>;
  readonly components: {
    readonly securitySchemes: Readonly<Record<string, unknown>>;
    readonly schemas: Readonly<Record<string, unknown>>;
    readonly responses: Readonly<Record<string, unknown>>;
  };
};

const ERROR_RESPONSE = { $ref: "#/components/responses/Error" };

// Source: ADR 0006 D7, the rows that this API answers today. Only a mutation answers 409.
const errorResponsesOf = ({ type, mcp }: Door) => ({
  "400": ERROR_RESPONSE,
  "401": ERROR_RESPONSE,
  "403": ERROR_RESPONSE,
  "404": ERROR_RESPONSE,
  ...(type === "mutation" ? { "409": ERROR_RESPONSE } : {}),
  ...(canConfirm(mcp) ? { "412": { $ref: "#/components/responses/ConfirmRequired" } } : {}),
  "429": { $ref: "#/components/responses/RateLimited" },
  "500": ERROR_RESPONSE,
  ...(canConfirm(mcp) ? { "503": ERROR_RESPONSE } : {}),
});

const ERROR_BODY = {
  "application/json": { schema: { $ref: "#/components/schemas/Error" } },
};

const COMPONENTS = {
  securitySchemes: {
    bearer: {
      type: "http",
      scheme: "bearer",
      description:
        "A Supabase session JWT, an OAuth token (sumdoor_at_) or an API key (sumdoor_pat_).",
    },
  },
  schemas: {
    Error: {
      type: "object",
      required: ["error", "code", "requestId"],
      properties: {
        error: { type: "string" },
        code: { type: "string" },
        reason: { type: "string" },
        retryAfterSeconds: {
          type: "integer",
          minimum: 1,
          description: "Seconds before retrying, also returned in Retry-After.",
        },
        requiredScope: { type: "string" },
        requestId: { type: "string" },
      },
    },
  },
  responses: {
    Error: { description: "The error body of every Door.", content: ERROR_BODY },
    ConfirmRequired: {
      description:
        "Nothing happened. The reason states the effect. Send the same request again with the token to do it.",
      headers: {
        [CONFIRM_TOKEN_HEADER]: {
          description: "The Confirm token of this request. It expires after 10 minutes.",
          schema: { type: "string" },
        },
      },
      content: ERROR_BODY,
    },
    RateLimited: {
      description: "The caller sent more requests than the window admits.",
      headers: {
        "Retry-After": {
          description: "Seconds until the next window opens.",
          schema: { type: "integer" },
        },
      },
      content: ERROR_BODY,
    },
  },
};

const CONFIRM_TOKEN_PARAMETER = {
  name: CONFIRM_TOKEN_HEADER,
  in: "header",
  required: false,
  description: "The Confirm token that the first call answered with status 412.",
  schema: { type: "string" },
} as const satisfies Parameter;

function queryParameter(door: Door, name: string, schema: unknown, required: boolean): Parameter {
  const field = withoutWrappers(door.input?.shape[name]);
  if (field instanceof z.ZodArray) {
    return { name, in: "query", required, style: "form", explode: true, schema };
  }
  if (isJsonDocument(field)) {
    return { name, in: "query", required, content: { "application/json": { schema } } };
  }
  return { name, in: "query", required, schema };
}

function operationOf(door: Door): {
  readonly operation: Operation;
  readonly schemas: Placed["schemas"];
} {
  const placedInput = door.input === null ? null : placedSchemaOf(door.input, "input", door.path);
  const output = door.output === null ? null : placedSchemaOf(door.output, "output", door.path);
  const input = placedInput?.schema;
  const properties = isJsonObject(input?.properties) ? input.properties : {};
  const required = new Set(Array.isArray(input?.required) ? input.required : []);
  const inPath = pathParamsOf(door.rest.path);
  const fields = Object.keys(properties).filter((name) => !inPath.includes(name));
  const inQuery = door.rest.method === "GET" || door.rest.method === "DELETE";
  const parameters: Parameter[] = [
    ...inPath.map((name) => ({
      name,
      in: "path" as const,
      required: true,
      schema: properties[name],
    })),
    ...(inQuery
      ? fields.map((name) => queryParameter(door, name, properties[name], required.has(name)))
      : []),
    ...(canConfirm(door.mcp) ? [CONFIRM_TOKEN_PARAMETER] : []),
  ];
  const bodyRequired = fields.filter((name) => required.has(name));
  const oneOf = input?.oneOf;
  const bodySchema = {
    type: "object",
    properties: Object.fromEntries(fields.map((name) => [name, properties[name]])),
    ...(bodyRequired.length > 0 ? { required: bodyRequired } : {}),
    ...(oneOf === undefined ? {} : { oneOf }),
  };
  const operation = {
    operationId: door.path,
    summary: door.rest.summary,
    "x-sumdoor-scope": door.scope,
    parameters,
    ...(!inQuery && fields.length > 0
      ? {
          requestBody: {
            required: bodyRequired.length > 0 || oneOf !== undefined,
            content: { "application/json": { schema: bodySchema } },
          },
        }
      : {}),
    responses: {
      "200": {
        description: door.rest.binary
          ? (PORTAL_ONLY.find(
              (row) => row.kind === "binary_deviation" && row.procedure === door.path,
            )?.reason ?? door.rest.summary)
          : door.rest.summary,
        content: door.rest.binary
          ? { "application/octet-stream": { schema: { type: "string", format: "binary" } } }
          : { "application/json": { schema: output?.schema ?? {} } },
      },
      ...errorResponsesOf(door),
    },
  };
  return { operation, schemas: { ...placedInput?.schemas, ...output?.schemas } };
}

const METHOD = {
  GET: "get",
  POST: "post",
  PATCH: "patch",
  PUT: "put",
  DELETE: "delete",
} as const satisfies Record<Door["rest"]["method"], Method>;

// Source: B05 Contracts › Registry; ADR 0006 D2. The only OpenAPI generator.
export function openApiDocument(doors: readonly Door[], serverUrl: string): OpenApiDocument {
  const paths: Record<string, Partial<Record<Method, Operation>>> = {};
  let schemas: Placed["schemas"] = COMPONENTS.schemas;
  for (const door of doors) {
    const path = `/v1${door.rest.path}`;
    const { operation, schemas: placed } = operationOf(door);
    paths[path] = { ...paths[path], [METHOD[door.rest.method]]: operation };
    schemas = { ...schemas, ...placed };
  }
  return {
    openapi: "3.1.0",
    info: { title: "Sumdoor API", version: "v1" },
    servers: [{ url: serverUrl }],
    security: [{ bearer: [] }],
    paths,
    components: { ...COMPONENTS, schemas },
  };
}

export type McpDescriptor = {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly inputSchema: JsonSchema;
  readonly annotations: {
    readonly readOnlyHint: boolean;
    readonly destructiveHint: boolean;
    readonly idempotentHint: boolean;
  };
  readonly confirm: boolean;
  readonly scope: Scope;
  readonly operationId: string;
};

const NO_INPUT = { type: "object", properties: {} };

const CONFIRM_TOKEN_PROPERTY = {
  type: "string",
  description: "Signed confirmation token returned by a prior call to this tool.",
} as const;

function mcpInputSchema(input: z.ZodObject | null, confirm: boolean): JsonSchema {
  const schema: JsonSchema = input === null ? NO_INPUT : jsonSchemaOf(input, "input");
  const { oneOf: _oneOf, anyOf: _anyOf, allOf: _allOf, ...base } = schema;
  if (!confirm) return base;
  const existingProps = isJsonObject(base.properties) ? base.properties : {};
  return {
    ...base,
    properties: {
      ...existingProps,
      confirmToken: CONFIRM_TOKEN_PROPERTY,
    },
  };
}

// Source: ADR 0011 D1.
export function mcpDescriptors(doors: readonly Door[]): McpDescriptor[] {
  return doors.flatMap(({ mcp, input, scope, path }) =>
    mcp === null
      ? []
      : [
          {
            name: mcp.tool,
            title: mcp.title,
            description: mcp.description,
            inputSchema: mcpInputSchema(input, canConfirm(mcp)),
            annotations: {
              readOnlyHint: mcp.readOnlyHint,
              destructiveHint: mcp.destructiveHint,
              idempotentHint: mcp.idempotentHint,
            },
            confirm: canConfirm(mcp),
            scope,
            operationId: path,
          },
        ],
  );
}
