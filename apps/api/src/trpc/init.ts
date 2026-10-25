import { createHash, timingSafeEqual } from "node:crypto";
import { initTRPC } from "@trpc/server";
import type { SQL } from "drizzle-orm";
import superjson from "superjson";
import { doorError, errorShape, logAndRedactUnhandled } from "../api/errors";
import type { InternalPrincipal } from "../api/resolve-principal";
import { rlsContextStatement, serviceContextStatement } from "../api/roles";
import type { Context, Transaction } from "./context";

const NO_CONTEXT_REQUEST_ID = "unknown";

const t = initTRPC.context<Context>().create({
  transformer: superjson,
  errorFormatter: ({ error, ctx, path, type }) => {
    const requestId = ctx?.requestId ?? NO_CONTEXT_REQUEST_ID;
    const principalKind = ctx?.principal?.kind ?? null;
    const redacted = logAndRedactUnhandled(error, { requestId, path, type, principalKind });
    return errorShape(redacted, requestId);
  },
});

export const router = t.router;
export const createCallerFactory = t.createCallerFactory;
export type LadderRouter = ReturnType<typeof router>;

// ADR 0009 D2: createCaller skips the errorFormatter, so every rung redacts its own failed result.
const redactUnhandled = t.middleware(async ({ ctx, path, type, next }) => {
  const result = await next();
  if (result.ok) return result;
  const principalKind = ctx.principal?.kind ?? null;
  const error = logAndRedactUnhandled(result.error, {
    requestId: ctx.requestId,
    path,
    type,
    principalKind,
  });
  return { ...result, error };
});

// ADR 0009 D2: tRPC's next() answers { ok: false } instead of throwing, so the rung rolls back.
async function inTransaction<R extends { readonly ok: boolean }>(
  database: Context["database"],
  setup: SQL,
  run: (db: Transaction) => Promise<R>,
): Promise<R> {
  const failed: { result?: R } = {};
  try {
    return await database.transaction(async (db) => {
      await db.execute(setup);
      const result = await run(db);
      if (!result.ok) {
        failed.result = result;
        db.rollback();
      }
      return result;
    });
  } catch (error) {
    if (failed.result !== undefined) return failed.result;
    throw error;
  }
}

export const publicProcedure = t.procedure.use(redactUnhandled);

export const privateProcedure = publicProcedure.use(({ ctx, next }) => {
  if (ctx.principal === null) throw doorError({ code: "UNAUTHORIZED" });
  return next({ ctx: { principal: ctx.principal } });
});

export const spaceProcedure = privateProcedure.use(({ ctx, next }) =>
  inTransaction(ctx.database, rlsContextStatement(ctx.principal), (db) => next({ ctx: { db } })),
);

export type RowSpace = (service: Transaction, rawInput: unknown) => Promise<string | undefined>;

export function rowScoped(spaceOf: RowSpace) {
  return privateProcedure.use(async ({ ctx, getRawInput, next }) => {
    const rawInput = await getRawInput();
    const rowSpace = await ctx.database.transaction(
      async (service) => {
        await service.execute(serviceContextStatement(null));
        return spaceOf(service, rawInput);
      },
      { accessMode: "read only" },
    );
    if (rowSpace !== ctx.principal.spaceId) throw doorError({ code: "FORBIDDEN" });
    return inTransaction(ctx.database, rlsContextStatement(ctx.principal), (db) =>
      next({ ctx: { db } }),
    );
  });
}

// TODO(B05/S2b): afterMutation audits each write here, and the activities table adds the refusal.
export const privilegedProcedure = privateProcedure.use(({ ctx, next }) =>
  inTransaction(ctx.database, serviceContextStatement(ctx.principal), (db) =>
    next({ ctx: { db } }),
  ),
);

const INTERNAL: InternalPrincipal = { kind: "internal" };

function isInternalKey(presented: string | undefined, configured: string | undefined): boolean {
  if (presented === undefined || configured === undefined || configured === "") return false;
  const digest = (key: string) => createHash("sha256").update(key).digest();
  return timingSafeEqual(digest(presented), digest(configured));
}

export const internalProcedure = publicProcedure.use(({ ctx, next }) => {
  if (!isInternalKey(ctx.internalKeyPresented, ctx.internalApiKey)) {
    throw doorError({ code: "UNAUTHORIZED" });
  }
  return inTransaction(ctx.database, serviceContextStatement(null), (db) =>
    next({ ctx: { db, principal: INTERNAL } }),
  );
});
