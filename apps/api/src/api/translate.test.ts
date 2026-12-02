import { describe, expect, test } from "bun:test";

import { validate } from "@scalar/openapi-parser";
import { z } from "zod";

import { fixtureRouter } from "../__tests__/fixtures/router";
import { privateProcedure, router } from "../trpc/init";
import { buildRegistry, type Door } from "./registry";
import { mcpDescriptors, openApiDocument, restInput } from "./translate";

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
      "a scalar takes its first value, coerced to its type",
      { limit: ["5", "6"], archived: ["true"] },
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

describe("openApiDocument", () => {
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
