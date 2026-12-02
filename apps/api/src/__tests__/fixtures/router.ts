import { z } from "zod";

import { privateProcedure, router } from "../../trpc/init";

const THINGS_INPUT = z
  .object({
    status: z.array(z.enum(["pending", "posted"])).optional(),
    limit: z.number().int().optional(),
    archived: z.boolean().optional(),
    filter: z.record(z.string(), z.number()).optional(),
  })
  .optional();

const THING_ID = z.object({ id: z.string() });

export const fixtureRouter = router({
  things: router({
    list: privateProcedure
      .meta({
        rest: { method: "GET", path: "/things", summary: "List things" },
        mcp: {
          tool: "things_list",
          title: "List things",
          description: "Lists the things, filtered by status.",
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
        },
        scope: "profile.read",
      })
      .input(THINGS_INPUT)
      .query(({ input }) => input ?? {}),
    get: privateProcedure
      .meta({
        rest: { method: "GET", path: "/things/{id}", summary: "Get a thing" },
        scope: "profile.read",
      })
      .input(THING_ID)
      .output(THING_ID)
      .query(({ input }) => input),
    export: privateProcedure
      .meta({
        rest: { method: "GET", path: "/things/export", summary: "Export things" },
        scope: "profile.read",
      })
      .query(() => "export"),
    rename: privateProcedure
      .meta({
        rest: { method: "PATCH", path: "/things/{id}", summary: "Rename a thing" },
        scope: "profile.write",
      })
      .input(THING_ID.extend({ name: z.string() }))
      .mutation(({ input }) => input),
  }),
});
