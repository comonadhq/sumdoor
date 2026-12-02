import { describe, expect, test } from "bun:test";

import { initTRPC } from "@trpc/server";
import { z } from "zod";

import { buildRegistry } from "./registry";

const t = initTRPC.meta<Record<string, unknown>>().create();

const LIST = { method: "GET", path: "/things", summary: "List things" };
const tool = (name: string, hints = { readOnlyHint: true, destructiveHint: false }) => ({
  tool: name,
  title: "Things",
  description: "Lists the things.",
  idempotentHint: true,
  ...hints,
});
const BY_ID = z.object({ id: z.guid() });

describe("buildRegistry at boot", () => {
  test("admits a door that declares a known scope [control:R-admit]", () => {
    const fixture = t.router({
      list: t.procedure
        .meta({ rest: LIST, mcp: tool("list"), scope: "profile.read" })
        .query(() => []),
      portal: t.procedure.query(() => "not exposed"),
    });

    expect(buildRegistry(fixture).map((door) => door.path)).toEqual(["list"]);
  });

  test("admits an admin scope on a query and on a mutation", () => {
    const fixture = t.router({
      queue: t.procedure.meta({ rest: LIST, scope: "merchants.admin" }).query(() => []),
      approve: t.procedure
        .meta({
          rest: { method: "POST", path: "/things/{id}/approve", summary: "Approve a thing" },
          scope: "merchants.admin",
        })
        .input(BY_ID)
        .mutation(() => null),
    });

    expect(buildRegistry(fixture).map((door) => [door.path, door.type])).toEqual([
      ["queue", "query"],
      ["approve", "mutation"],
    ]);
  });

  test.each([
    [
      "a door without a scope [control:R-missing]",
      t.router({ list: t.procedure.meta({ rest: LIST }).query(() => []) }),
      "list: a door on REST or MCP declares its scope",
    ],
    [
      "an unknown scope [control:R-unknown]",
      t.router({ list: t.procedure.meta({ rest: LIST, scope: "things.read" }).query(() => []) }),
      "list: .meta.scope: unknown scope things.read",
    ],
    [
      "an unknown scope on a procedure that no door exposes",
      t.router({ portal: t.procedure.meta({ scope: "things.read" }).query(() => null) }),
      "portal: .meta.scope: unknown scope things.read",
    ],
    [
      "a mutation that declares a read scope",
      t.router({
        remove: t.procedure
          .meta({
            rest: { method: "POST", path: "/things/{id}/remove", summary: "Remove a thing" },
            scope: "profile.read",
          })
          .input(BY_ID)
          .mutation(() => null),
      }),
      "remove: a mutation declares profile.read; ADR 0006 D5 gives it a .write scope",
    ],
    [
      "a query that declares a write scope",
      t.router({ list: t.procedure.meta({ rest: LIST, scope: "profile.write" }).query(() => []) }),
      "list: a query declares profile.write; ADR 0006 D5 gives it a .read scope",
    ],
    [
      "a subscription marked for exposure [control:R-stream]",
      t.router({
        list: t.procedure
          .meta({ rest: LIST, scope: "profile.read" })
          .subscription(async function* () {}),
      }),
      "list: a subscription is never exposed on REST or MCP",
    ],
    [
      "an MCP tool with no REST twin",
      t.router({
        list: t.procedure.meta({ mcp: tool("list"), scope: "profile.read" }).query(() => []),
      }),
      "list: every MCP tool has a REST twin",
    ],
    [
      "a destructive tool without confirm",
      t.router({
        remove: t.procedure
          .meta({
            rest: { method: "DELETE", path: "/things/{id}", summary: "Delete a thing" },
            mcp: tool("remove", { readOnlyHint: false, destructiveHint: true }),
            scope: "profile.write",
          })
          .input(BY_ID)
          .mutation(() => null),
      }),
      "remove: destructiveHint and confirm differ",
    ],
    [
      "a confirm tool that is not destructive",
      t.router({
        rename: t.procedure
          .meta({
            rest: { method: "PATCH", path: "/things/{id}", summary: "Rename a thing" },
            mcp: {
              ...tool("rename", { readOnlyHint: false, destructiveHint: false }),
              confirm: true,
            },
            scope: "profile.write",
          })
          .input(BY_ID)
          .mutation(() => null),
      }),
      "rename: destructiveHint and confirm differ",
    ],
    [
      "a tool name its path does not derive",
      t.router({
        listThings: t.procedure
          .meta({ rest: LIST, mcp: tool("list_things_now"), scope: "profile.read" })
          .query(() => []),
      }),
      "listThings: the MCP tool of listThings is list_things",
    ],
    [
      "a path parameter its input lacks",
      t.router({
        get: t.procedure
          .meta({
            rest: { method: "GET", path: "/things/{id}", summary: "Get a thing" },
            scope: "profile.read",
          })
          .query(() => null),
      }),
      "get: the path parameter {id} is no field of its input",
    ],
    [
      "a path parameter that only the object prototype holds",
      t.router({
        get: t.procedure
          .meta({
            rest: { method: "GET", path: "/things/{toString}", summary: "Get a thing" },
            scope: "profile.read",
          })
          .input(BY_ID)
          .query(() => null),
      }),
      "get: the path parameter {toString} is no field of its input",
    ],
    [
      "a path that names one parameter twice",
      t.router({
        part: t.procedure
          .meta({
            rest: { method: "GET", path: "/things/{id}/parts/{id}", summary: "Get a part" },
            scope: "profile.read",
          })
          .input(BY_ID)
          .query(() => null),
      }),
      "part: the path names {id} twice",
    ],
    [
      "an input that is not an object",
      t.router({
        get: t.procedure
          .meta({ rest: LIST, scope: "profile.read" })
          .input(z.string())
          .query(() => null),
      }),
      "get: its input is not a zod object",
    ],
    [
      "a second door on one route",
      t.router({
        one: t.procedure
          .meta({
            rest: { method: "GET", path: "/things/{id}", summary: "One" },
            scope: "profile.read",
          })
          .input(BY_ID)
          .query(() => null),
        two: t.procedure
          .meta({
            rest: { method: "GET", path: "/things/{key}", summary: "Two" },
            scope: "profile.read",
          })
          .input(z.object({ key: z.string() }))
          .query(() => null),
      }),
      "two: GET /things/{key} is the route of one",
    ],
    [
      "two doors whose paths differ only in parameter names",
      t.router({
        get: t.procedure
          .meta({
            rest: { method: "GET", path: "/things/{id}", summary: "Get a thing" },
            scope: "profile.read",
          })
          .input(BY_ID)
          .query(() => null),
        rename: t.procedure
          .meta({
            rest: { method: "PATCH", path: "/things/{thingId}", summary: "Rename a thing" },
            scope: "profile.write",
          })
          .input(z.object({ thingId: z.string(), name: z.string() }))
          .mutation(() => null),
      }),
      "rename: /things/{thingId} and /things/{id} of get differ only in parameter names",
    ],
  ])("refuses %s", (_case, fixture, message) => {
    expect(() => buildRegistry(fixture)).toThrow(message);
  });
});
