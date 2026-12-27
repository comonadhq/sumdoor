import { AsyncLocalStorage } from "node:async_hooks";

import type { Database } from "@sumdoor/db";
import type { Db } from "@sumdoor/db/queries/db";
import type { ChildSpec, ChildWaitSummary, TriggerOptions, TriggerReceipt } from "@sumdoor/jobs";

import { asService } from "../../api/roles";
import type { Transaction } from "../../trpc/context";
import {
  type ActivityEnvelope,
  assertEmittable,
  type DomainEvent,
  emit,
  type EnvelopedEvents,
} from "../emission";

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
    super("Nested ctx.withTransaction is forbidden to avoid pool deadlock (ADR 0005 D1)");
  }
}

/** Thrown when a transactionMode: 'explicit' body triggers a task inside withTransaction (ADR 0005 D1). */
export class ExplicitTransactionTriggerError extends Error {
  override readonly name = "ExplicitTransactionTriggerError";

  constructor(readonly taskId: string) {
    super(`ctx.triggerTask("${taskId}") is forbidden inside ctx.withTransaction (ADR 0005 D1)`);
  }
}

const explicitTransactionDepth = new AsyncLocalStorage<number>();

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

/** Commits a job body's transaction, then emits the events it recorded in a second one (ADR 0006 D6). */
export function createRecordedTransaction<Tx extends Db>(run: {
  readonly correlationId: string;
  readonly transact: <R>(work: (db: Tx) => Promise<R>) => Promise<R>;
}): RecordedTransaction<Tx> {
  return async (work) => {
    const recorded: EnvelopedEvents[] = [];
    const output = await run.transact((db) =>
      work(db, (spaceId, events) => {
        const envelope: ActivityEnvelope = {
          actorKind: "system",
          spaceId,
          door: "job",
          correlationId: run.correlationId,
        };
        const earlier = recorded.filter((emission) => emission.envelope.spaceId === spaceId);
        assertEmittable(envelope, [...earlier.flatMap((emission) => emission.events), ...events]);
        recorded.push({ envelope, events });
      }),
    );
    if (recorded.length > 0) {
      await run.transact(async (db) => {
        for (const { envelope, events } of recorded) await emit(db, envelope, events);
      });
    }
    return output;
  };
}

/** Builds a transactionMode: 'explicit' context rejecting ctx.callApi and child waits inside callbacks (ADR 0005 D1). */
export function createGuardedExplicitContext<Tx>(deps: {
  readonly correlationId: string;
  readonly runTransaction: RecordedTransaction<Tx>;
  readonly callApi: InternalApiCaller;
  readonly log: JobLogger;
  readonly signal: AbortSignal;
  readonly triggerTask: JobFollowOnTrigger;
  readonly triggerChildrenAndWait: JobChildWaiter;
}): ExplicitJobContext<Tx> {
  return {
    correlationId: deps.correlationId,
    withTransaction: async (work) => {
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
      if ((explicitTransactionDepth.getStore() ?? 0) > 0) {
        throw new ExplicitTransactionTriggerError(id);
      }
      return deps.triggerTask(id, payload, options);
    },
    triggerChildrenAndWait: async (children) => {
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
}): RecordedTransaction<Transaction> {
  return createRecordedTransaction({
    correlationId: deps.correlationId,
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
    callApi: deps.callApi,
    log: deps.log,
    signal: deps.signal,
    triggerTask: deps.triggerTask,
    triggerChildrenAndWait: deps.triggerChildrenAndWait,
  });
}
