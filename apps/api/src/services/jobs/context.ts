import { AsyncLocalStorage } from "node:async_hooks";

import type { Database } from "@sumdoor/db";
import type { ChildSpec, ChildWaitSummary, TriggerOptions, TriggerReceipt } from "@sumdoor/jobs";

import { asService } from "../../api/roles";
import type { Transaction } from "../../trpc/context";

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

export type AmbientJobContext<Tx = Transaction> = {
  readonly db: Tx;
  readonly callApi: InternalApiCaller;
  readonly log: JobLogger;
  readonly signal: AbortSignal;
  readonly triggerTask: JobFollowOnTrigger;
  readonly triggerChildrenAndWait: JobChildWaiter;
};

export type ExplicitJobContext<Tx = Transaction> = {
  readonly withTransaction: <R>(work: (db: Tx) => Promise<R>) => Promise<R>;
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

/** Builds a transactionMode: 'explicit' context rejecting ctx.callApi and child waits inside callbacks (ADR 0005 D1). */
export function createGuardedExplicitContext<Tx>(deps: {
  readonly runTransaction: <R>(work: (db: Tx) => Promise<R>) => Promise<R>;
  readonly callApi: InternalApiCaller;
  readonly log: JobLogger;
  readonly signal: AbortSignal;
  readonly triggerTask: JobFollowOnTrigger;
  readonly triggerChildrenAndWait: JobChildWaiter;
}): ExplicitJobContext<Tx> {
  return {
    withTransaction: async <R>(work: (db: Tx) => Promise<R>): Promise<R> => {
      const depth = explicitTransactionDepth.getStore() ?? 0;
      if (depth > 0) {
        throw new ExplicitTransactionNestedError();
      }
      return deps.runTransaction((tx) => explicitTransactionDepth.run(depth + 1, () => work(tx)));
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

/** Runs an ambient job body inside one sumdoor_service transaction on the API pool (ADR 0005 D1). */
export function runInlineAmbientBody<Output>(
  deps: {
    readonly database: Database;
    readonly callApi: InternalApiCaller;
    readonly log: JobLogger;
    readonly signal: AbortSignal;
    readonly triggerTask: JobFollowOnTrigger;
    readonly triggerChildrenAndWait: JobChildWaiter;
  },
  body: (ctx: AmbientJobContext) => Promise<Output>,
): Promise<Output> {
  return asService(deps.database, "read write", (db) =>
    body({
      db,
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
  readonly callApi: InternalApiCaller;
  readonly log: JobLogger;
  readonly signal: AbortSignal;
  readonly triggerTask: JobFollowOnTrigger;
  readonly triggerChildrenAndWait: JobChildWaiter;
}): ExplicitJobContext {
  return createGuardedExplicitContext<Transaction>({
    runTransaction: (work) => asService(deps.database, "read write", work),
    callApi: deps.callApi,
    log: deps.log,
    signal: deps.signal,
    triggerTask: deps.triggerTask,
    triggerChildrenAndWait: deps.triggerChildrenAndWait,
  });
}
