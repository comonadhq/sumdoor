import type { Database } from "@sumdoor/db";

import { createJobDispatcher } from "./dispatch";

type JobDispatcher = ReturnType<typeof createJobDispatcher>;

const dispatchers = new WeakMap<Database, JobDispatcher>();

/** The one job dispatcher of an API pool, so that every Door shares its inline idempotency keys. */
export function jobDispatcherOf(database: Database): JobDispatcher {
  const existing = dispatchers.get(database);
  if (existing !== undefined) return existing;
  const created = createJobDispatcher({
    database,
    env: process.env,
    callApi: async (procedure, input) => {
      if (procedure === "imports.readFile") {
        const { readInline } = await import("../../trpc/routers/imports");
        return readInline(database, input);
      }
      const { callInline } = await import("../../trpc/routers/export");
      return callInline(database, procedure, input);
    },
  });
  dispatchers.set(database, created);
  return created;
}
