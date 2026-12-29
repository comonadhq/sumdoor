import { describe, expect, test } from "bun:test";

import { validate } from "@scalar/openapi-parser";
import { z } from "zod";

import { fixtureRouter } from "../__tests__/fixtures/router";
import { privateProcedure, router } from "../trpc/init";
import { documentsRouter } from "../trpc/routers/documents";
import { buildRegistry, type Door } from "./registry";
import { mcpDescriptors, objectShapeOf, openApiDocument, restInput } from "./translate";

const doors = buildRegistry(fixtureRouter);

function doorAt(path: string): Door {
  const door = doors.find((candidate) => candidate.path === path);
  if (door === undefined) throw new Error(`no fixture door ${path}`);
  return door;
}

const NO_PARTS = { params: {}, query: {}, body: undefined };

describe("restInput", () => {
  test.each([
    [
      "repeated keys reach an array field as an array [control:Q-array]",
      { status: ["pending", "posted"] },
      { status: ["pending", "posted"] },
    ],
    [
      "one value of an array field is a one-item array",
      { status: ["posted"] },
      { status: ["posted"] },
    ],
    [
      "a scalar takes its one value, coerced to its type",
      { limit: ["5"], archived: ["true"] },
      { limit: 5, archived: true },
    ],
    ["an object field is one JSON document", { filter: ['{"a":1}'] }, { filter: { a: 1 } }],
  ])("%s", (_case, query, input) => {
    expect(restInput(doorAt("things.list"), { ...NO_PARTS, query })).toEqual({ ok: true, input });
  });

  test("a malformed JSON value is refused, naming its field [control:Q-json]", () => {
    expect(restInput(doorAt("things.list"), { ...NO_PARTS, query: { filter: ["{a:1"] } })).toEqual({
      ok: false,
      reason: "filter: the value is not valid JSON",
    });
  });

  test("a path parameter wins over the body, and the body over the query", () => {
    const parts = {
      params: { id: "from-path" },
      query: { id: ["from-query"], name: ["from-query"] },
      body: { id: "from-body", name: "from-body" },
    };
    expect(restInput(doorAt("things.rename"), parts)).toEqual({
      ok: true,
      input: { id: "from-path", name: "from-body" },
    });
  });

  test("a body that is not a JSON object is refused", () => {
    expect(restInput(doorAt("things.rename"), { ...NO_PARTS, body: ["a"] })).toEqual({
      ok: false,
      reason: "the body is not a JSON object",
    });
  });

  test("reads through .default() and .nullable(), and an object field as one JSON document", () => {
    const [page] = buildRegistry(
      router({
        page: privateProcedure
          .meta({ rest: { method: "GET", path: "/pages", summary: "Page" }, scope: "profile.read" })
          .input(
            z
              .object({
                limit: z.number().default(10),
                count: z.number().nullable(),
                where: z.object({ a: z.number() }),
              })
              .default({ limit: 10, count: null, where: { a: 0 } }),
          )
          .query(() => null),
      }),
    );
    if (page === undefined) throw new Error("the page door is not in the registry");
    const query = { limit: ["5"], count: ["7"], where: ['{"a":1}'] };

    expect(restInput(page, { ...NO_PARTS, query })).toEqual({
      ok: true,
      input: { limit: 5, count: 7, where: { a: 1 } },
    });
  });
});

describe("wrapped REST inputs", () => {
  const tags = z.array(z.string());
  const arrays = {
    readonly: tags.readonly(),
    prefault: tags.prefault([]),
    catch: tags.catch([]),
  };
  for (const [name, array] of Object.entries(arrays)) {
    for (const tag of [array, array.transform((values) => values)]) {
      const door = { ...doorAt("things.list"), input: z.object({ tag }) };
      const kind = tag instanceof z.ZodPipe ? "transformed" : "plain";
      test(`${name} keeps one or more values of a ${kind} array and documents them`, () => {
        for (const values of [["a"], ["a", "b"]]) {
          const result = restInput(door, { ...NO_PARTS, query: { tag: values } });
          expect(result).toEqual({ ok: true, input: { tag: values } });
        }
        const document = openApiDocument([door], "https://api.example.test");
        expect(document.paths["/v1/things"]?.get?.parameters).toMatchObject([
          { name: "tag", style: "form", explode: true },
        ]);
      });
    }
  }

  test("an undefined union branch matches no JSON values", () => {
    const tag = z.union([z.undefined(), tags, z.null()]);
    const door = { ...doorAt("things.list"), input: z.object({ tag }) };
    const document = openApiDocument([door], "https://api.example.test");
    expect(document.paths["/v1/things"]?.get?.parameters).toMatchObject([
      {
        name: "tag",
        required: true,
        style: "form",
        explode: true,
        schema: { anyOf: [{ not: {} }, { type: "array" }, { type: "null" }] },
      },
    ]);
  });

  const scaled = z.number().transform((n) => Math.round(n * 100));
  test.each(
    Object.entries({
      plain: scaled.pipe(z.int()),
      wrapped: scaled.readonly().pipe(z.int()),
    }),
  )("%s transform accepts decimal input before an integer pipe", (_, amount) => {
    const input = z.object({ amount });
    const door = { ...doorAt("things.list"), input };
    const result = restInput(door, { ...NO_PARTS, query: { amount: ["1.25"] } });
    expect(result).toEqual({ ok: true, input: { amount: 1.25 } });
    if (result.ok) expect(input.parse(result.input)).toEqual({ amount: 125 });
  });

  test.each(
    Object.entries({
      optional: z.null().optional(),
      readonly: z.null().readonly(),
      undefined: z.undefined().readonly(),
    }),
  )("a wrapped %s union branch keeps integer checks before coercion", (_, nullish) => {
    const value = z.union([nullish, z.coerce.number().int()]);
    const door = { ...doorAt("things.list"), input: z.object({ value }) };
    expect(restInput(door, { ...NO_PARTS, query: { value: ["0x10"] } })).toMatchObject({
      ok: false,
      reason: expect.stringContaining("value:"),
    });
    expect(restInput(door, { ...NO_PARTS, query: { value: ["16"] } })).toEqual({
      ok: true,
      input: { value: 16 },
    });
  });

  test("a union with two possible types keeps the original text", () => {
    const value = z.union([z.int(), z.string()]);
    const door = { ...doorAt("things.list"), input: z.object({ value }) };
    expect(restInput(door, { ...NO_PARTS, query: { value: ["0x10"] } })).toEqual({
      ok: true,
      input: { value: "0x10" },
    });
  });

  const filter = z.object({ a: z.number() });
  test.each(
    Object.entries({
      readonly: filter.readonly(),
      prefault: filter.prefault({ a: 0 }),
      catch: filter.catch({ a: 0 }),
    }),
  )("%s preserves the input object and JSON query documents", (_, wrapped) => {
    expect(objectShapeOf([wrapped])).toBe(filter);
    const door = { ...doorAt("things.list"), input: z.object({ filter: wrapped }) };
    expect(restInput(door, { ...NO_PARTS, query: { filter: ['{"a":1}'] } })).toEqual({
      ok: true,
      input: { filter: { a: 1 } },
    });
    const document = openApiDocument([door], "https://api.example.test");
    expect(document.paths["/v1/things"]?.get?.parameters).toMatchObject([
      { name: "filter", content: { "application/json": { schema: { type: "object" } } } },
    ]);
  });

  test("a lazy cycle without an object stops at the registry error", () => {
    const cycle: z.ZodType = z.lazy(() => cycle);
    expect(() => objectShapeOf([cycle])).toThrow("its input is not a zod object");
  });

  test("a transform on the input object keeps the original field schemas", () => {
    const amount = z.number().pipe(z.int());
    const input = z.object({ amounts: z.array(amount).transform((values) => values) });
    const shape = objectShapeOf([input.transform((value) => value)]);
    expect(shape === input).toBe(true);
    const door = { ...doorAt("things.list"), input: shape };
    expect(restInput(door, { ...NO_PARTS, query: { amounts: ["1", "10.0"] } })).toMatchObject({
      ok: false,
    });
  });
});

describe("restInput with numbers and repeated parameters", () => {
  const [figures] = buildRegistry(
    router({
      figures: privateProcedure
        .meta({
          rest: { method: "GET", path: "/figures/{position}", summary: "Figures" },
          scope: "profile.read",
        })
        .input(
          z.object({
            position: z.int().optional(),
            amountMinor: z.number().int().optional(),
            coerced: z.coerce.number().int().optional(),
            ratio: z.number().optional(),
            years: z.array(z.int()).optional(),
            tag: z.array(z.string()).optional(),
            name: z.string().optional(),
            archived: z.boolean().optional(),
            filter: z.record(z.string(), z.number()).optional(),
          }),
        )
        .query(() => null),
    }),
  );
  if (figures === undefined) throw new Error("the figures door is not in the registry");

  const NOT_AN_INTEGER = [
    "0x10",
    "0b11",
    "0o10",
    "1e3",
    "9007199254740990.6",
    "1.5",
    "1.0",
    "",
    " 10 ",
    "+5",
    "NaN",
    "Infinity",
    "9007199254740992",
    "9007199254740993",
    "-9007199254740992",
  ];
  const INTEGER_REASON =
    "the value is not a base-10 integer from -9007199254740991 to 9007199254740991";

  test.each(NOT_AN_INTEGER)("an integer field refuses %p, naming the parameter", (raw) => {
    expect([
      restInput(figures, { ...NO_PARTS, query: { amountMinor: [raw] } }),
      restInput(figures, { ...NO_PARTS, query: { coerced: [raw] } }),
      restInput(figures, { ...NO_PARTS, query: { years: ["2026", raw] } }),
      restInput(figures, { ...NO_PARTS, params: { position: raw } }),
    ]).toEqual(
      ["amountMinor", "coerced", "years", "position"].map((name) => ({
        ok: false,
        reason: `${name}: ${INTEGER_REASON}`,
      })),
    );
  });

  test.each([
    ["0", 0],
    ["-1", -1],
    ["42", 42],
    ["9007199254740991", 9007199254740991],
    ["-9007199254740991", -9007199254740991],
  ])("an integer field reads %p as %p", (raw, value) => {
    const parts = {
      params: { position: raw },
      query: { amountMinor: [raw], years: [raw, raw] },
      body: undefined,
    };
    expect(restInput(figures, parts)).toEqual({
      ok: true,
      input: { position: value, amountMinor: value, years: [value, value] },
    });
  });

  test.each([
    ["1.5", 1.5],
    ["-0.25", -0.25],
    ["42", 42],
  ])("a decimal field reads %p as %p", (raw, value) => {
    expect(restInput(figures, { ...NO_PARTS, query: { ratio: [raw] } })).toEqual({
      ok: true,
      input: { ratio: value },
    });
  });

  test.each([
    ...["0x10", "0b11", "0o10", "1e3", "", " 1.5 ", ".5", "1.", "NaN"].map((raw) => [raw, raw]),
    ["400 digits, which overflow a number", "9".repeat(400)],
  ])("a decimal field refuses %p, naming the parameter", (_case, raw) => {
    expect(restInput(figures, { ...NO_PARTS, query: { ratio: [raw] } })).toEqual({
      ok: false,
      reason: "ratio: the value is not a decimal number",
    });
  });

  test.each([
    ["amountMinor", ["100", "200"]],
    ["amountMinor", ["100", "100"]],
    ["name", ["a", "b"]],
    ["archived", ["true", "false"]],
    ["filter", ['{"a":1}', '{"a":2}']],
  ])("a repeated %s, which is not an array, is refused by name", (name, values) => {
    expect(restInput(figures, { ...NO_PARTS, query: { [name]: values } })).toEqual({
      ok: false,
      reason: `${name}: the parameter is given more than once`,
    });
  });

  test("a repeated parameter that the schema does not declare is refused by name", () => {
    expect(restInput(figures, { ...NO_PARTS, query: { zzz: ["1", "2"] } })).toEqual({
      ok: false,
      reason: "zzz: the parameter is given more than once",
    });
  });

  test("a repeated array field keeps every value in order", () => {
    expect(
      restInput(figures, { ...NO_PARTS, query: { tag: ["a", "b"], years: ["2026", "2025"] } }),
    ).toEqual({ ok: true, input: { tag: ["a", "b"], years: [2026, 2025] } });
  });
});

describe("openApiDocument", () => {
  test("[control:DOCUMENT-OPENAPI] the binary response explains the signed URL deviation", () => {
    const registry = buildRegistry(router({ documents: documentsRouter }));
    const spec = openApiDocument(registry, "https://api.example.test");
    expect(spec.paths["/v1/documents/{id}/download"]?.get?.responses["200"]).toEqual({
      description: expect.stringContaining("signed URL"),
      content: { "application/octet-stream": { schema: { type: "string", format: "binary" } } },
    });
  });

  const document = openApiDocument(doors, "https://api.example.test");

  test("validates as OpenAPI 3.1, and the validator refuses it without info [control:O-valid]", async () => {
    const { info: _info, ...withoutInfo } = document;

    expect(await validate(document)).toMatchObject({ valid: true, errors: [] });
    expect((await validate(withoutInfo)).valid).toBe(false);
  });

  test("a recursive schema and a named schema resolve inside the document", async () => {
    const NODE = z.object({
      name: z.string(),
      get children() {
        return z.array(NODE);
      },
    });
    const PRICE = z
      .object({ minor: z.string(), currency: z.string() })
      .meta({ id: "TranslateTestPrice" });
    const plant = router({
      plant: privateProcedure
        .meta({
          rest: { method: "POST", path: "/trees", summary: "Plant" },
          scope: "profile.write",
        })
        .input(z.object({ tree: NODE, price: PRICE }))
        .output(NODE)
        .mutation(({ input }) => input.tree),
    });
    const trees = openApiDocument(buildRegistry(plant), "https://api.example.test");
    const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });

    expect(await validate(trees)).toMatchObject({ valid: true, errors: [] });
    expect([
      Object.keys(trees.components.schemas),
      trees.paths["/v1/trees"]?.post?.requestBody,
    ]).toEqual([
      ["Error", "plant.input.__schema0", "plant.input.TranslateTestPrice", "plant.output"],
      {
        required: true,
        content: {
          "application/json": {
            schema: {
              type: "object",
              properties: {
                tree: ref("plant.input.__schema0"),
                price: ref("plant.input.TranslateTestPrice"),
              },
              required: ["tree", "price"],
            },
          },
        },
      },
    ]);
  });

  test("each operation carries its tRPC path, its scope, its schemas and the D7 error rows, with 409 on a mutation only", () => {
    const error = { $ref: "#/components/responses/Error" };
    const rateLimited = { $ref: "#/components/responses/RateLimited" };
    const queryErrors = { "400": error, "401": error, "403": error, "404": error };
    const errors = { ...queryErrors, "429": rateLimited, "500": error };
    const mutationErrors = { ...queryErrors, "409": error, "429": rateLimited, "500": error };
    const byId = [{ name: "id", in: "path" as const, required: true, schema: { type: "string" } }];

    expect([document.servers, document.paths["/v1/things/{id}"]]).toEqual([
      [{ url: "https://api.example.test" }],
      {
        get: {
          operationId: "things.get",
          summary: "Get a thing",
          "x-sumdoor-scope": "profile.read",
          parameters: byId,
          responses: {
            "200": {
              description: "Get a thing",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    properties: { id: { type: "string" } },
                    required: ["id"],
                    additionalProperties: false,
                  },
                },
              },
            },
            ...errors,
          },
        },
        patch: {
          operationId: "things.rename",
          summary: "Rename a thing",
          "x-sumdoor-scope": "profile.write",
          parameters: byId,
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: { name: { type: "string" } },
                  required: ["name"],
                },
              },
            },
          },
          responses: {
            "200": {
              description: "Rename a thing",
              content: { "application/json": { schema: {} } },
            },
            ...mutationErrors,
          },
        },
      },
    ]);
  });

  test("advertises an array as repeated keys and an object as one JSON document [control:Q-advertised]", () => {
    expect(document.paths["/v1/things"]?.get?.parameters).toEqual([
      {
        name: "status",
        in: "query",
        required: false,
        style: "form",
        explode: true,
        schema: { type: "array", items: { type: "string", enum: ["pending", "posted"] } },
      },
      {
        name: "limit",
        in: "query",
        required: false,
        schema: { type: "integer", minimum: -9007199254740991, maximum: 9007199254740991 },
      },
      { name: "archived", in: "query", required: false, schema: { type: "boolean" } },
      {
        name: "filter",
        in: "query",
        required: false,
        content: {
          "application/json": {
            schema: {
              type: "object",
              propertyNames: { type: "string" },
              additionalProperties: { type: "number" },
            },
          },
        },
      },
    ]);
  });
});

describe("a door with chained inputs", () => {
  const [rename] = buildRegistry(
    router({
      rename: privateProcedure
        .meta({
          rest: { method: "PATCH", path: "/things/{id}", summary: "Rename" },
          mcp: {
            tool: "rename",
            title: "Rename",
            description: "Renames a thing.",
            readOnlyHint: false,
            destructiveHint: false,
            idempotentHint: true,
          },
          scope: "profile.write",
        })
        .input(z.object({ id: z.string() }))
        .input(z.object({ name: z.string() }))
        .mutation(() => null),
    }),
  );
  if (rename === undefined) throw new Error("the rename door is not in the registry");

  test("gives REST, OpenAPI and MCP the fields of every input", () => {
    const operation = openApiDocument([rename], "https://api.example.test").paths["/v1/things/{id}"]
      ?.patch;

    expect([
      restInput(rename, { params: { id: "one" }, query: {}, body: { name: "renamed" } }),
      operation?.requestBody,
      mcpDescriptors([rename]).map(({ inputSchema }) => inputSchema),
    ]).toEqual([
      { ok: true, input: { id: "one", name: "renamed" } },
      {
        required: true,
        content: {
          "application/json": {
            schema: {
              type: "object",
              properties: { name: { type: "string" } },
              required: ["name"],
            },
          },
        },
      },
      [
        {
          type: "object",
          properties: { id: { type: "string" }, name: { type: "string" } },
          required: ["id", "name"],
        },
      ],
    ]);
  });
});

describe("an input whose root schema has an id", () => {
  const RENAME = z.object({ id: z.string(), name: z.string() }).meta({ id: "TranslateTestRename" });
  const named = buildRegistry(
    router({
      rename: privateProcedure
        .meta({
          rest: { method: "PATCH", path: "/things/{id}", summary: "Rename" },
          mcp: {
            tool: "rename",
            title: "Rename",
            description: "Renames a thing.",
            readOnlyHint: false,
            destructiveHint: false,
            idempotentHint: true,
          },
          scope: "profile.write",
        })
        .input(RENAME)
        .mutation(() => null),
    }),
  );

  test("keeps its path parameter and its body in the document", async () => {
    const document = openApiDocument(named, "https://api.example.test");

    expect(await validate(document)).toMatchObject({ valid: true, errors: [] });
    expect([
      document.paths["/v1/things/{id}"]?.patch?.parameters,
      document.paths["/v1/things/{id}"]?.patch?.requestBody,
    ]).toEqual([
      [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
      {
        required: true,
        content: {
          "application/json": {
            schema: {
              type: "object",
              properties: { name: { type: "string" } },
              required: ["name"],
            },
          },
        },
      },
    ]);
  });

  test("gives its MCP tool an object schema at the root", () => {
    expect(mcpDescriptors(named).map(({ inputSchema }) => inputSchema)).toEqual([
      {
        type: "object",
        properties: { id: { type: "string" }, name: { type: "string" } },
        required: ["id", "name"],
        $defs: {
          TranslateTestRename: {
            type: "object",
            properties: { id: { type: "string" }, name: { type: "string" } },
            required: ["id", "name"],
          },
        },
      },
    ]);
  });
});

describe("mcpDescriptors", () => {
  test.each(["oneOf", "anyOf", "allOf"])("omits %s only at the schema root", (keyword) => {
    const choice = { [keyword]: [{ type: "string" }] };
    const input = z.object({ value: z.string().meta(choice) }).meta(choice);
    const [tool] = mcpDescriptors([{ ...doorAt("things.list"), input }]);
    expect(tool?.inputSchema).toMatchObject({ properties: { value: choice } });
    expect(tool?.inputSchema).not.toHaveProperty(keyword);
  });

  test("describe a tool by the object its optional input wraps", () => {
    expect(mcpDescriptors(doors)).toEqual([
      {
        name: "things_list",
        title: "List things",
        description: "Lists the things, filtered by status.",
        inputSchema: {
          type: "object",
          properties: {
            status: { type: "array", items: { type: "string", enum: ["pending", "posted"] } },
            limit: { type: "integer", minimum: -9007199254740991, maximum: 9007199254740991 },
            archived: { type: "boolean" },
            filter: {
              type: "object",
              propertyNames: { type: "string" },
              additionalProperties: { type: "number" },
            },
          },
        },
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
        confirm: false,
        scope: "profile.read",
        operationId: "things.list",
      },
    ]);
  });
});
