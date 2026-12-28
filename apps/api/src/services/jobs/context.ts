import { AsyncLocalStorage } from "node:async_hooks";

import type { Database } from "@sumdoor/db";
import type { Db } from "@sumdoor/db/queries/db";
import type { ChildSpec, ChildWaitSummary, TriggerOptions, TriggerReceipt } from "@sumdoor/jobs";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";

import { asService, serviceContextStatement } from "../../api/roles";
import type { Transaction } from "../../trpc/context";
import {
  type ActivityActor,
  ActivityConsumerFailureError,
  type ActivityEnvelope,
  assertEmittable,
  type ConsumerFailure,
  dispatchConsumers,
  type DomainEvent,
  emit,
  emitNotice,
  type EmitNoticeInput,
  type EnvelopedEvents,
} from "../emission";
import { inSessionQueue, waitForSessionLock } from "./session-lock-queue";

export type JobLogValue = string | number | boolean | readonly string[];

export type JobLogEntry = {
  readonly event: string;
  readonly ids?: Readonly<Record<string, JobLogValue>>;
};

export type JobLogger = {
  readonly info: (entry: JobLogEntry) => void;
  readonly error: (entry: JobLogEntry) => void;
};

export type InternalApiCaller = (procedure: string, input: unknown) => Promise<unknown>;

export type JobFollowOnTrigger = (
  id: string,
  payload: unknown,
  options?: TriggerOptions,
) => Promise<TriggerReceipt>;

export type JobChildWaiter = (children: readonly ChildSpec[]) => Promise<ChildWaitSummary>;

export type RecordEvents = (spaceId: string, events: readonly DomainEvent[]) => void;

export type RecordedTransaction<Tx> = <R>(
  work: (db: Tx, recordEvents: RecordEvents) => Promise<R>,
) => Promise<R>;

export type LockedDb = Pick<Db, "select" | "insert" | "execute">;
export type LockedTransaction = <R>(work: (db: LockedDb) => Promise<R>) => Promise<R>;
export type WithSessionLock = <R>(
  key: string,
  work: (transact: LockedTransaction) => Promise<R>,
) => Promise<R>;

export type AmbientJobContext<Tx = Transaction> = {
  readonly db: Tx;
  readonly recordEvents: RecordEvents;
  readonly callApi: InternalApiCaller;
  readonly log: JobLogger;
  readonly signal: AbortSignal;
  readonly triggerTask: JobFollowOnTrigger;
  readonly triggerChildrenAndWait: JobChildWaiter;
};

export type ExplicitJobContext<Tx = Transaction> = {
  readonly correlationId: string;
  readonly withTransaction: RecordedTransaction<Tx>;
  readonly withSessionLock: WithSessionLock;
  readonly callApi: InternalApiCaller;
  readonly log: JobLogger;
  readonly signal: AbortSignal;
  readonly triggerTask: JobFollowOnTrigger;
  readonly triggerChildrenAndWait: JobChildWaiter;
};

/** Thrown when a transactionMode: 'explicit' body calls ctx.callApi inside withTransaction (ADR 0005 D1). */
export class ExplicitTransactionCallApiError extends Error {
  override readonly name = "ExplicitTransactionCallApiError";

  constructor(readonly procedure: string) {
    super(`ctx.callApi("${procedure}") is forbidden inside ctx.withTransaction (ADR 0005 D1)`);
  }
}

/** Thrown when a transactionMode: 'explicit' body waits on child tasks inside withTransaction (ADR 0005 D1). */
export class ExplicitTransactionChildWaitError extends Error {
  override readonly name = "ExplicitTransactionChildWaitError";

  constructor() {
    super("ctx.triggerChildrenAndWait is forbidden inside ctx.withTransaction (ADR 0005 D1)");
  }
}

/** Thrown when a transactionMode: 'explicit' body nests ctx.withTransaction (ADR 0005 D1). */
export class ExplicitTransactionNestedError extends Error {
  override readonly name = "ExplicitTransactionNestedError";

  constructor() {
    super("Nested or concurrent transactions on one job session are forbidden (ADR 0005 D1)");
  }
}

/** Thrown when a transactionMode: 'explicit' body triggers a task inside withTransaction (ADR 0005 D1). */
export class ExplicitTransactionTriggerError extends Error {
  override readonly name = "ExplicitTransactionTriggerError";

  constructor(readonly taskId: string) {
    super(`ctx.triggerTask("${taskId}") is forbidden inside ctx.withTransaction (ADR 0005 D1)`);
  }
}

export class ExplicitSessionLockError extends Error {
  override readonly name = "ExplicitSessionLockError";

  constructor(method: string) {
    super(`ctx.${method} is forbidden inside ctx.withSessionLock (ADR 0005 D1)`);
  }
}

const explicitTransactionDepth = new AsyncLocalStorage<number>();
const sessionLockScope = new AsyncLocalStorage<boolean>();

function assertOutsideSession(method: string) {
  if (sessionLockScope.getStore()) throw new ExplicitSessionLockError(method);
}

type JobRole = "sumdoor_jobs" | "sumdoor_service";

export class JobSessionLockLostError extends Error {
  override readonly name = "JobSessionLockLostError";

  constructor() {
    super("The job no longer holds its session lock");
  }
}

async function withCleanup<R>(work: () => Promise<R>, cleanup: () => Promise<void>): Promise<R> {
  let completed = false;
  try {
    const result = await work();
    completed = true;
    return result;
  } finally {
    if (completed) await cleanup();
    else
      await cleanup().catch(() => {
        defaultConsoleJobLogger().error({ event: "job.session_cleanup_failed" });
      });
  }
}

function lockedTransaction(
  db: LockedDb,
  role: JobRole,
  key: string,
  assertOpen: () => void,
  discard: () => void,
) {
  let inTransaction = false;
  const assertIdle = () => {
    if (inTransaction || explicitTransactionDepth.getStore())
      throw new ExplicitTransactionNestedError();
  };
  const transact: LockedTransaction = async (step) => {
    assertOpen();
    assertIdle();
    inTransaction = true;
    try {
      await db.execute(sql`begin`);
      const [held] = await db.execute(sql`select 1 from pg_locks
        where pid = pg_backend_pid() and locktype = 'advisory' and granted
          and mode = 'ExclusiveLock' and objsubid = 1
          and (classid::bigint << 32 | objid::bigint) = hashtextextended(${key}, 0)`);
      if (!held) throw new JobSessionLockLostError();
      if (role === "sumdoor_service") await db.execute(serviceContextStatement(null));
      const result = await explicitTransactionDepth.run(1, () => step(db));
      assertOpen();
      await db.execute(sql`commit`);
      return result;
    } catch (error) {
      try {
        assertOpen();
        await db.execute(sql`rollback`);
      } catch {
        discard();
      }
      throw error;
    } finally {
      inTransaction = false;
    }
  };
  return { transact, assertIdle };
}

export function jobSessionLock(
  database: Database,
  role: JobRole,
  signal: AbortSignal,
): WithSessionLock {
  return (key, work) =>
    inSessionQueue(key, signal, async () => {
      const lockKey = `job:${key}`;
      let closed = false;
      const session = database.openSession(discard);
      function discard() {
        if (closed) return;
        closed = true;
        void session.end({ timeout: 0 }).catch(() => {
          defaultConsoleJobLogger().error({ event: "job.session_end_failed" });
        });
      }
      const assertOpen = () => {
        if (closed) throw new JobSessionLockLostError();
      };
      return withCleanup(
        async () => {
          const db = drizzle(session);
          signal.addEventListener("abort", discard, { once: true });
          try {
            await waitForSessionLock(signal, async () => {
              assertOpen();
              const [row] =
                await session`select pg_try_advisory_lock(hashtextextended(${lockKey}, 0)) as acquired`;
              return row?.acquired === true;
            });
            signal.throwIfAborted();
            assertOpen();
          } catch (error) {
            signal.throwIfAborted();
            throw error;
          } finally {
            signal.removeEventListener("abort", discard);
          }
          const { transact, assertIdle } = lockedTransaction(
            db,
            role,
            lockKey,
            assertOpen,
            discard,
          );
          return withCleanup(
            () => work(transact),
            async () => {
              assertOpen();
              assertIdle();
              const [row] =
                await session`select pg_advisory_unlock(hashtextextended(${lockKey}, 0)) as released`;
              if (row?.released !== true) throw new JobSessionLockLostError();
            },
          );
        },
        async () => {
          closed = true;
          await session.end({ timeout: 0 });
        },
      );
    });
}

export function defaultConsoleJobLogger(): JobLogger {
  return {
    info: (entry) => {
      console.info(JSON.stringify({ level: "info", ...entry }));
    },
    error: (entry) => {
      console.error(JSON.stringify({ level: "error", ...entry }));
    },
  };
}

/** Commits audit rows with the job's changes so a retry that finds no work cannot lose them (T27). */
export function createRecordedTransaction<Tx extends Db>(run: {
  readonly correlationId: string;
  readonly actor?: ActivityActor & Pick<ActivityEnvelope, "door">;
  readonly transact: <R>(work: (db: Tx) => Promise<R>) => Promise<R>;
  readonly log?: JobLogger;
  readonly triggerChildrenAndWait?: JobChildWaiter;
}): RecordedTransaction<Tx> {
  const runtime = {
    transact: run.transact,
    log: run.log ?? defaultConsoleJobLogger(),
    triggerChildrenAndWait:
      run.triggerChildrenAndWait ??
      (async () => {
        throw new Error("Child tasks unavailable");
      }),
  };
  return async (work) => {
    const { output, notices, recorded } = await run.transact(async (db) => {
      const recorded: EnvelopedEvents[] = [];
      const output = await work(db, (spaceId, events) => {
        const envelope: ActivityEnvelope = {
          ...(run.actor ?? { actorKind: "system", door: "job" }),
          spaceId,
          correlationId: run.correlationId,
        };
        const earlier = recorded.filter((emission) => emission.envelope.spaceId === spaceId);
        assertEmittable(envelope, [...earlier.flatMap((emission) => emission.events), ...events]);
        recorded.push({ envelope, events });
      });
      const notices: EmitNoticeInput[] = [];
      for (const { envelope, events } of recorded) {
        await emit(db, envelope, events, (notice) => notices.push(notice));
      }
      return { output, notices, recorded };
    });
    if (notices.length > 0) {
      await run.transact(async (db) => {
        for (const notice of notices) await emitNotice(db, notice);
      });
    }
    const failures: ConsumerFailure[] = [];
    for (const { envelope, events } of recorded) {
      failures.push(...(await dispatchConsumers(envelope, events, runtime)));
    }
    if (failures.length > 0) throw new ActivityConsumerFailureError(failures);
    return output;
  };
}

/** Builds a transactionMode: 'explicit' context rejecting ctx.callApi and child waits inside callbacks (ADR 0005 D1). */
export function createGuardedExplicitContext<Tx>(deps: {
  readonly correlationId: string;
  readonly runTransaction: RecordedTransaction<Tx>;
  readonly withSessionLock?: WithSessionLock | undefined;
  readonly callApi: InternalApiCaller;
  readonly log: JobLogger;
  readonly signal: AbortSignal;
  readonly triggerTask: JobFollowOnTrigger;
  readonly triggerChildrenAndWait: JobChildWaiter;
}): ExplicitJobContext<Tx> {
  return {
    correlationId: deps.correlationId,
    withSessionLock: async (key, work) => {
      assertOutsideSession("withSessionLock");
      if (explicitTransactionDepth.getStore()) throw new ExplicitTransactionNestedError();
      if (!deps.withSessionLock) throw new Error("Job session lock unavailable");
      return deps.withSessionLock(key, (transact) =>
        sessionLockScope.run(true, () => work(transact)),
      );
    },
    withTransaction: async (work) => {
      assertOutsideSession("withTransaction");
      const depth = explicitTransactionDepth.getStore() ?? 0;
      if (depth > 0) {
        throw new ExplicitTransactionNestedError();
      }
      return deps.runTransaction((tx, recordEvents) =>
        explicitTransactionDepth.run(depth + 1, () => work(tx, recordEvents)),
      );
    },
    callApi: async (procedure, input) => {
      if ((explicitTransactionDepth.getStore() ?? 0) > 0) {
        throw new ExplicitTransactionCallApiError(procedure);
      }
      return deps.callApi(procedure, input);
    },
    log: deps.log,
    signal: deps.signal,
    triggerTask: async (id, payload, options) => {
      assertOutsideSession("triggerTask");
      if ((explicitTransactionDepth.getStore() ?? 0) > 0) {
        throw new ExplicitTransactionTriggerError(id);
      }
      return deps.triggerTask(id, payload, options);
    },
    triggerChildrenAndWait: async (children) => {
      assertOutsideSession("triggerChildrenAndWait");
      if ((explicitTransactionDepth.getStore() ?? 0) > 0) {
        throw new ExplicitTransactionChildWaitError();
      }
      return deps.triggerChildrenAndWait(children);
    },
  };
}

function inlineTransaction(deps: {
  readonly database: Database;
  readonly correlationId: string;
  readonly log: JobLogger;
  readonly triggerChildrenAndWait: JobChildWaiter;
}): RecordedTransaction<Transaction> {
  return createRecordedTransaction({
    correlationId: deps.correlationId,
    log: deps.log,
    triggerChildrenAndWait: deps.triggerChildrenAndWait,
    transact: (work) => asService(deps.database, "read write", work),
  });
}

/** Runs an ambient job body inside one sumdoor_service transaction on the API pool (ADR 0005 D1). */
export function runInlineAmbientBody<Output>(
  deps: {
    readonly database: Database;
    readonly correlationId: string;
    readonly callApi: InternalApiCaller;
    readonly log: JobLogger;
    readonly signal: AbortSignal;
    readonly triggerTask: JobFollowOnTrigger;
    readonly triggerChildrenAndWait: JobChildWaiter;
  },
  body: (ctx: AmbientJobContext) => Promise<Output>,
): Promise<Output> {
  return inlineTransaction(deps)((db, recordEvents) =>
    body({
      db,
      recordEvents,
      callApi: deps.callApi,
      log: deps.log,
      signal: deps.signal,
      triggerTask: deps.triggerTask,
      triggerChildrenAndWait: deps.triggerChildrenAndWait,
    }),
  );
}

/** Creates an inline explicit-transaction context backed by the API pool under sumdoor_service (ADR 0005 D1). */
export function createInlineExplicitContext(deps: {
  readonly database: Database;
  readonly correlationId: string;
  readonly callApi: InternalApiCaller;
  readonly log: JobLogger;
  readonly signal: AbortSignal;
  readonly triggerTask: JobFollowOnTrigger;
  readonly triggerChildrenAndWait: JobChildWaiter;
}): ExplicitJobContext {
  return createGuardedExplicitContext<Transaction>({
    correlationId: deps.correlationId,
    runTransaction: inlineTransaction(deps),
    withSessionLock: jobSessionLock(deps.database, "sumdoor_service", deps.signal),
    callApi: deps.callApi,
    log: deps.log,
    signal: deps.signal,
    triggerTask: deps.triggerTask,
    triggerChildrenAndWait: deps.triggerChildrenAndWait,
  });
}
