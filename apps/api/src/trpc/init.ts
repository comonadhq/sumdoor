import { timingSafeEqual } from "node:crypto";

import type { PlatformCapability } from "@sumdoor/db";
import type { TaskId, TaskPayload, TriggerOptions } from "@sumdoor/jobs";
import { initTRPC, type TRPCError } from "@trpc/server";
import { type SQL, sql } from "drizzle-orm";
import superjson from "superjson";
import type { z } from "zod";

import {
  type Confirmation,
  noConfirmation,
  openConfirmation,
  splitConfirmToken,
} from "../api/confirm";
import { type EmitAfterCommit, emitCommitted } from "../api/emit-committed";
import { doorError, errorShape, logAndRedactUnhandled, type UnhandledAt } from "../api/errors";
import { canConfirm, type DoorMeta } from "../api/meta";
import type { InternalPrincipal, SpacePrincipal } from "../api/resolve-principal";
import { asService, rlsContextStatement, serviceContextStatement } from "../api/roles";
import { requireScope } from "../api/scope";
import { assertEmittable, type EnvelopedEvents } from "../services/emission";
import { jobDispatcherOf } from "../services/jobs/dispatcher-of";
import { hasUnauditedWrite, openAuditCount } from "../services/platform/audit";
import type { Context, Transaction } from "./context";

// Source: DS-6.
const NO_CONTEXT_REQUEST_ID = "unknown";

const t = initTRPC
  .context<Context>()
  .meta<DoorMeta>()
  .create({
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

type Settled = { readonly ok: true } | { readonly ok: false; readonly error: TRPCError };

function redactFailed<R extends Settled>(result: R, at: UnhandledAt): R {
  if (result.ok) return result;
  return { ...result, error: logAndRedactUnhandled(result.error, at) };
}

// ADR 0006 D7: createCaller skips the errorFormatter, so this root middleware redacts each failed result.
const redactUnhandled = t.middleware(async ({ ctx, path, type, next }) =>
  redactFailed(await next(), {
    requestId: ctx.requestId,
    path,
    type,
    principalKind: ctx.principal?.kind ?? null,
  }),
);

export type AfterCommitCallback = () => unknown;
export type OnAfterCommit = (callback: AfterCommitCallback) => void;

export type DispatchHooks = {
  readonly emission: EnvelopedEvents;
  readonly onSuccess: () => void;
  readonly onFailure: () => void;
};

export type TriggerAfterCommit = <Id extends TaskId>(
  id: Id,
  payload: TaskPayload<Id>,
  options?: TriggerOptions,
  hooks?: DispatchHooks,
) => void;

type CommitHooks = {
  readonly onRollback: OnAfterCommit;
  readonly onRollbackInTransaction: (work: (db: Transaction) => Promise<void>) => void;
  readonly onAfterCommit: OnAfterCommit;
  readonly emitAfterCommit: EmitAfterCommit;
  readonly triggerAfterCommit: TriggerAfterCommit;
};

// ADR 0009 D2: tRPC's next() answers { ok: false } instead of throwing, so the rung rolls back.
async function inTransaction<R extends { readonly ok: boolean }>(
  database: Context["database"],
  setup: SQL,
  run: (db: Transaction, hooks: CommitHooks) => Promise<R>,
  config?: Parameters<Context["database"]["transaction"]>[1],
): Promise<R> {
  const failed: { result?: R } = {};
  const rollbackCallbacks: AfterCommitCallback[] = [];
  const afterCommitCallbacks: AfterCommitCallback[] = [];
  const jobTriggers: AfterCommitCallback[] = [];
  const onAfterCommit: OnAfterCommit = (callback) => {
    afterCommitCallbacks.push(callback);
  };
  const prepareEmission = (emission: EnvelopedEvents) => {
    assertEmittable(emission.envelope, emission.events);
    return () => emitCommitted(database, setup, emission);
  };
  const emitAfterCommit: EmitAfterCommit = (envelope, events) =>
    onAfterCommit(prepareEmission({ envelope, events }));
  const enqueueJob: OnAfterCommit = (dispatch) => jobTriggers.push(dispatch);
  const enqueueWithEmission = (hooks: DispatchHooks): OnAfterCommit => {
    const emit = prepareEmission(hooks.emission);
    return (dispatch) =>
      enqueueJob(async () => {
        try {
          await dispatch();
        } catch (error) {
          hooks.onFailure();
          throw error;
        }
        await emit();
        hooks.onSuccess();
      });
  };
  const triggerAfterCommit: TriggerAfterCommit = (id, payload, options, hooks) => {
    const enqueue = hooks ? enqueueWithEmission(hooks) : enqueueJob;
    jobDispatcherOf(database).triggerAfterCommit(enqueue, id, payload, options);
  };
  let committed: R;
  try {
    committed = await database.transaction(async (db) => {
      await db.execute(setup);
      const result = await run(db, {
        onRollback: (callback) => rollbackCallbacks.push(callback),
        onRollbackInTransaction: (work) =>
          rollbackCallbacks.push(() =>
            database.transaction(async (fresh) => {
              await fresh.execute(setup);
              await work(fresh);
            }),
          ),
        onAfterCommit,
        emitAfterCommit,
        triggerAfterCommit,
      });
      if (!result.ok) {
        failed.result = result;
        db.rollback();
      }
      return result;
    }, config);
  } catch (error) {
    for (const undo of rollbackCallbacks.reverse()) {
      try {
        await undo();
      } catch {
        console.error(JSON.stringify({ level: "error", event: "rollback_callback_failed" }));
      }
    }
    if (failed.result !== undefined) return failed.result;
    throw error;
  }
  if (committed.ok) {
    let firstError: unknown;
    let hasError = false;
    for (const callback of [...afterCommitCallbacks, ...jobTriggers]) {
      try {
        await callback();
      } catch (error) {
        if (!hasError) {
          hasError = true;
          firstError = error;
        }
      }
    }
    if (hasError) throw firstError;
  }
  return committed;
}

export const publicProcedure = t.procedure.use(redactUnhandled);

const asksToConfirm = (meta: DoorMeta | undefined) => canConfirm(meta?.mcp);

// Source: ADR 0006 D6. The token travels beside the input, and no input schema of a Door sees it.
export const privateProcedure = publicProcedure
  .use(async ({ ctx, meta, path, getRawInput, next }) => {
    if (ctx.principal === null) throw doorError({ code: "UNAUTHORIZED" });
    requireScope(ctx.principal, meta?.scope);
    const { principal, encryptionKey } = ctx;
    const confirmation = asksToConfirm(meta)
      ? openConfirmation({
          procedure: path,
          conditional: meta?.mcp?.confirm === "conditional",
          principal,
          encryptionKey,
          ...splitConfirmToken(await getRawInput()),
        })
      : noConfirmation(path);
    return next({ ctx: { principal, confirmation } });
  })
  .use(({ meta, getRawInput, next }) =>
    asksToConfirm(meta)
      ? next({ getRawInput: async () => splitConfirmToken(await getRawInput()).input })
      : next(),
  );

const NO_POOL = { database: undefined };

// Source: DZ-77; ADR 0006 D7, gate 2.
const ONBOARDING_INCOMPLETE = "onboarding_incomplete";

const gatesOnboarding = (type: string, meta: DoorMeta | undefined) =>
  type === "mutation" && meta?.preOnboarding !== true;

async function requireOnboarded(db: Transaction, principal: SpacePrincipal): Promise<void> {
  const [row] = await db.execute(sql`select onboarded_at is not null as onboarded
    from public.users where id = ${principal.userId}`);
  if (row?.onboarded !== true) {
    throw doorError({ code: "CONFLICT", reason: ONBOARDING_INCOMPLETE });
  }
}

type Rung = { readonly principal: SpacePrincipal; readonly type: string; readonly meta?: DoorMeta };

function onboardedFirst<R>(rung: Rung, run: (db: Transaction, hooks: CommitHooks) => Promise<R>) {
  return async (db: Transaction, hooks: CommitHooks): Promise<R> => {
    if (gatesOnboarding(rung.type, rung.meta)) await requireOnboarded(db, rung.principal);
    return run(db, hooks);
  };
}

function settledLast<R extends { readonly ok: boolean }>(
  confirmation: Confirmation,
  run: (db: Transaction, hooks: CommitHooks) => Promise<R>,
) {
  return async (db: Transaction, hooks: CommitHooks): Promise<R> => {
    const result = await run(db, hooks);
    if (result.ok) confirmation.requireSettled();
    return result;
  };
}

const transactionalRungGates = new WeakSet<object>();

function markTransactional<
  P extends { readonly _def: { readonly middlewares: readonly unknown[] } },
>(procedure: P): P {
  const gate = procedure._def.middlewares.at(-1);
  if (typeof gate === "function") transactionalRungGates.add(gate);
  return procedure;
}

export const spaceProcedure = markTransactional(
  privateProcedure.use(({ ctx, meta, path, type, next }) =>
    inTransaction(
      ctx.database,
      rlsContextStatement(ctx.principal),
      settledLast(
        ctx.confirmation,
        onboardedFirst({ principal: ctx.principal, type, meta }, (db, hooks) =>
          next({ ctx: { db, door: path, ...hooks, ...NO_POOL } }),
        ),
      ),
    ),
  ),
);

export function rowScoped<Row extends object, WireRow extends object>(
  rowInput: z.ZodType<Row, WireRow>,
  spaceOf: (service: Transaction, row: Row) => Promise<string | undefined>,
) {
  return markTransactional(
    privateProcedure.input(rowInput).use(async ({ ctx, input, meta, path, type, next }) => {
      const rowSpace = await asService(ctx.database, "read only", (service) =>
        spaceOf(service, input),
      );
      if (rowSpace !== ctx.principal.spaceId) throw doorError({ code: "FORBIDDEN" });
      return inTransaction(
        ctx.database,
        rlsContextStatement(ctx.principal),
        settledLast(
          ctx.confirmation,
          onboardedFirst({ principal: ctx.principal, type, meta }, (db, hooks) =>
            next({ ctx: { db, door: path, ...hooks, ...NO_POOL } }),
          ),
        ),
      );
    }),
  );
}

const accessModeOf = (type: string) => (type === "query" ? "read only" : "read write");

const isAal2Session = (principal: SpacePrincipal) =>
  principal.kind === "user" && principal.aal === "aal2";

export const privilegedProcedure = markTransactional(
  privateProcedure.use(({ ctx, meta, path, type, next }) => {
    if (type === "mutation" && !isAal2Session(ctx.principal)) {
      throw doorError({ code: "CAPABILITY_REQUIRED" });
    }
    const accessMode = accessModeOf(type);
    const runAndVerifyAudit = async (db: Transaction, hooks: CommitHooks) => {
      if (accessMode === "read write") {
        await openAuditCount(db);
      }
      const result = await next({ ctx: { db, door: path, ...hooks, ...NO_POOL } });
      if (result.ok && accessMode === "read write" && (await hasUnauditedWrite(db))) {
        throw new Error(`privilegedProcedure ${path}: a write left no audit row`);
      }
      return result;
    };
    return inTransaction(
      ctx.database,
      serviceContextStatement(ctx.principal),
      settledLast(
        ctx.confirmation,
        onboardedFirst({ principal: ctx.principal, type, meta }, runAndVerifyAudit),
      ),
      { accessMode },
    );
  }),
);

const INTERNAL: InternalPrincipal = { kind: "internal" };

function isInternalKey(presented: string | undefined, configured: string | undefined): boolean {
  if (presented === undefined || configured === undefined || configured === "") return false;
  const providedBuf = Buffer.from(presented, "utf8");
  const expectedBuf = Buffer.from(configured, "utf8");
  if (providedBuf.length !== expectedBuf.length) {
    timingSafeEqual(expectedBuf, expectedBuf);
    return false;
  }
  return timingSafeEqual(providedBuf, expectedBuf);
}

const internalCaller = publicProcedure.use(async ({ ctx, path, type, next }) => {
  if (!isInternalKey(ctx.internalKeyPresented, ctx.internalApiKey)) {
    throw doorError({ code: "UNAUTHORIZED" });
  }
  const result = await next({ ctx: { principal: INTERNAL } });
  return redactFailed(result, {
    requestId: ctx.requestId,
    path,
    type,
    principalKind: INTERNAL.kind,
  });
});

export type WithServiceTransaction = <R>(run: (db: Transaction) => Promise<R>) => Promise<R>;

export const explicitInternalProcedure = markTransactional(
  internalCaller.use(({ ctx, next }) => {
    const withServiceTransaction: WithServiceTransaction = (run) =>
      asService(ctx.database, "read write", run);
    return next({ ctx: { withServiceTransaction, ...NO_POOL } });
  }),
);

export const internalProcedure = markTransactional(
  internalCaller.use(({ ctx, next }) =>
    inTransaction(ctx.database, serviceContextStatement(null), (db, { onAfterCommit }) =>
      next({ ctx: { db, onAfterCommit, ...NO_POOL } }),
    ),
  ),
);

async function holdsCapability(db: Transaction, capability: PlatformCapability) {
  const [row] = await db.execute(
    sql`select private.has_platform_capability(${capability}) and private.is_aal2() as admitted`,
  );
  return row?.admitted === true;
}

const capabilityOfGate = new WeakMap<object, PlatformCapability>();

export function superAdminProcedure(capability: PlatformCapability) {
  const procedure = privateProcedure.use(({ ctx, path, type, next }) => {
    const accessMode = accessModeOf(type);
    const admitThenAudit = async (db: Transaction, hooks: CommitHooks) => {
      if (!(await holdsCapability(db, capability))) {
        throw doorError({ code: "CAPABILITY_REQUIRED" });
      }
      await openAuditCount(db);
      const result = await next({
        ctx: {
          db,
          ...hooks,
          capability,
          door: path,
          ...NO_POOL,
          afterServiceCommit: (work: (db: Transaction) => Promise<void>) =>
            hooks.onAfterCommit(() => asService(ctx.database, "read write", work)),
        },
      });
      const mayHaveWritten = result.ok && accessMode === "read write";
      if (mayHaveWritten && (await hasUnauditedWrite(db))) {
        throw new Error(`superAdminProcedure ${path}: a write left no audit row`);
      }
      return result;
    };
    return inTransaction(
      ctx.database,
      serviceContextStatement(ctx.principal),
      settledLast(ctx.confirmation, admitThenAudit),
      { accessMode },
    );
  });
  const gate = procedure._def.middlewares.at(-1);
  if (gate !== undefined) {
    capabilityOfGate.set(gate, capability);
    transactionalRungGates.add(gate);
  }
  return procedure;
}

/** Returns true when a procedure is built on a transactional ladder rung (ADR 0006 D9, I13). */
export function isTransactionalProcedure(procedure: unknown): boolean {
  if (typeof procedure !== "function" || !("_def" in procedure)) return false;
  const def: unknown = procedure._def;
  if (typeof def !== "object" || def === null || !("middlewares" in def)) return false;
  const middlewares: unknown = def.middlewares;
  if (!Array.isArray(middlewares)) return false;
  return middlewares.some(
    (middleware) => typeof middleware === "function" && transactionalRungGates.has(middleware),
  );
}

function capabilityOf(procedure: unknown): PlatformCapability | undefined {
  if (typeof procedure !== "function" || !("_def" in procedure)) return undefined;
  const def: unknown = procedure._def;
  if (typeof def !== "object" || def === null || !("middlewares" in def)) return undefined;
  const middlewares: unknown = def.middlewares;
  if (!Array.isArray(middlewares)) return undefined;
  for (const middleware of middlewares) {
    const capability =
      typeof middleware === "function" ? capabilityOfGate.get(middleware) : undefined;
    if (capability !== undefined) return capability;
  }
  return undefined;
}

export function superAdminCapabilities(
  ladder: LadderRouter,
): Readonly<Record<string, PlatformCapability>> {
  const table: Record<string, PlatformCapability> = {};
  for (const [path, procedure] of Object.entries(ladder._def.procedures)) {
    const capability = capabilityOf(procedure);
    if (capability !== undefined) table[path] = capability;
  }
  return table;
}
