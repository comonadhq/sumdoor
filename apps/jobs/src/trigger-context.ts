import {
  type AmbientJobContext,
  createGuardedExplicitContext,
  createRecordedTransaction,
  type ExplicitJobContext,
  type InternalApiCaller,
  type JobLogger,
  jobSessionLock,
  type RecordedTransaction,
  type WithSessionLock,
} from "@sumdoor/api/jobs/context";
import { createDatabase, type Database } from "@sumdoor/db";
import {
  defaultTriggerBatchWaiter,
  defaultTriggerSender,
  type TriggerBatchWaiter,
  triggerChildrenAndWaitOnTrigger,
  triggerRegisteredTask,
  type TriggerSender,
} from "@sumdoor/jobs";
import { logger } from "@trigger.dev/sdk";

import { toRunDataError } from "./run-error";

export type TriggerDatabase = Database;
export type TriggerTransaction = Parameters<Parameters<Database["transaction"]>[0]>[0];
export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

/** Builds a Trigger per-run Postgres pool capped at max 1 connection as sumdoor_jobs (ADR 0005 D1, D3). */
export function createTriggerJobDatabase(databaseUrl: string | undefined): TriggerDatabase {
  return createDatabase(databaseUrl, { max: 1 });
}

export function createTriggerJobLogger(): JobLogger {
  return {
    info: (entry) => {
      logger.info(entry.event, entry.ids ? { ...entry.ids } : undefined);
    },
    error: (entry) => {
      if (entry.ids?.consumerId === "ledger.enrich") {
        const { consumerId, correlationId } = entry.ids;
        logger.error(entry.event, { consumerId, correlationId });
        return;
      }
      logger.error(entry.event, entry.ids ? { ...entry.ids } : undefined);
    },
  };
}

function unwrapTrpcResponse(body: unknown): unknown {
  if (typeof body !== "object" || body === null) return body;
  if (!("result" in body) || typeof body.result !== "object" || body.result === null) return body;
  const result = body.result;
  if (!("data" in result)) return body;
  const data = result.data;
  if (typeof data === "object" && data !== null && "json" in data) {
    return data.json;
  }
  return data;
}

/** Creates an internalProcedure HTTPS caller authenticated with x-internal-key (ADR 0005 D7). */
export function createTriggerInternalApiCaller(deps: {
  readonly apiInternalUrl: string;
  readonly internalApiKey: string;
  readonly fetch?: FetchLike;
  readonly signal: AbortSignal;
}): InternalApiCaller {
  const baseUrl = deps.apiInternalUrl.replace(/\/+$/, "");
  const fetchFn = deps.fetch ?? fetch;
  return async (procedure, input) => {
    const response = await fetchFn(`${baseUrl}/trpc/${procedure}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-internal-key": deps.internalApiKey,
      },
      body: JSON.stringify({ json: input }),
      signal: deps.signal,
    });
    if (!response.ok) {
      throw new Error(`internalProcedure "${procedure}" failed with status ${response.status}`);
    }
    const json: unknown = await response.json();
    return unwrapTrpcResponse(json);
  };
}

function jobTransaction(
  database: TriggerDatabase,
  correlationId: string,
  waiter: TriggerBatchWaiter,
  log: JobLogger,
): RecordedTransaction<TriggerTransaction> {
  return createRecordedTransaction({
    correlationId,
    log,
    triggerChildrenAndWait: (children) => triggerChildrenAndWaitOnTrigger(children, waiter),
    transact: (work) => database.transaction(work),
  });
}

/** Executes an ambient job body on Trigger under a per-run sumdoor_jobs pool (max 1) (ADR 0005 D1, D3). */
export async function runTriggerAmbientBody<Output>(
  deps: {
    readonly databaseUrl: string | undefined;
    readonly correlationId: string;
    readonly apiInternalUrl: string;
    readonly internalApiKey: string;
    readonly signal: AbortSignal;
    readonly fetch?: FetchLike;
    readonly triggerSender?: TriggerSender;
    readonly batchWaiter?: TriggerBatchWaiter;
  },
  body: (ctx: AmbientJobContext<TriggerTransaction>) => Promise<Output>,
): Promise<Output> {
  const database = createTriggerJobDatabase(deps.databaseUrl);
  const callApi = createTriggerInternalApiCaller({
    apiInternalUrl: deps.apiInternalUrl,
    internalApiKey: deps.internalApiKey,
    fetch: deps.fetch,
    signal: deps.signal,
  });
  const log = createTriggerJobLogger();
  const sender = deps.triggerSender ?? defaultTriggerSender;
  const waiter = deps.batchWaiter ?? defaultTriggerBatchWaiter;
  try {
    return await jobTransaction(
      database,
      deps.correlationId,
      waiter,
      log,
    )((db, recordEvents) =>
      body({
        db,
        recordEvents,
        callApi,
        log,
        signal: deps.signal,
        triggerTask: (id, payload, options) => triggerRegisteredTask(id, payload, options, sender),
        triggerChildrenAndWait: (children) => triggerChildrenAndWaitOnTrigger(children, waiter),
      }),
    );
  } catch (error) {
    throw toRunDataError(error);
  } finally {
    await database.$client.end({ timeout: 1 });
  }
}

/** Creates a Trigger transactionMode: 'explicit' context over a per-run sumdoor_jobs pool (ADR 0005 D1, T30). */
export function createTriggerExplicitContext<Tx = TriggerTransaction>(deps: {
  readonly correlationId: string;
  readonly log?: JobLogger;
  readonly runTransaction: RecordedTransaction<Tx>;
  readonly withSessionLock?: WithSessionLock;
  readonly apiInternalUrl: string;
  readonly internalApiKey: string;
  readonly signal: AbortSignal;
  readonly fetch?: FetchLike;
  readonly triggerSender?: TriggerSender;
  readonly batchWaiter?: TriggerBatchWaiter;
}): ExplicitJobContext<Tx> {
  const callApi = createTriggerInternalApiCaller({
    apiInternalUrl: deps.apiInternalUrl,
    internalApiKey: deps.internalApiKey,
    fetch: deps.fetch,
    signal: deps.signal,
  });
  const sender = deps.triggerSender ?? defaultTriggerSender;
  const waiter = deps.batchWaiter ?? defaultTriggerBatchWaiter;
  return createGuardedExplicitContext<Tx>({
    correlationId: deps.correlationId,
    runTransaction: deps.runTransaction,
    withSessionLock: deps.withSessionLock,
    callApi,
    log: deps.log ?? createTriggerJobLogger(),
    signal: deps.signal,
    triggerTask: (id, payload, options) => triggerRegisteredTask(id, payload, options, sender),
    triggerChildrenAndWait: (children) => triggerChildrenAndWaitOnTrigger(children, waiter),
  });
}

/** Executes a transactionMode: 'explicit' job body on Trigger with a managed max: 1 sumdoor_jobs pool (ADR 0005 D1). */
export async function runTriggerExplicitBody<Output>(
  deps: {
    readonly databaseUrl: string | undefined;
    readonly correlationId: string;
    readonly apiInternalUrl: string;
    readonly internalApiKey: string;
    readonly signal: AbortSignal;
    readonly fetch?: FetchLike;
    readonly batchWaiter?: TriggerBatchWaiter;
  },
  body: (ctx: ExplicitJobContext<TriggerTransaction>) => Promise<Output>,
): Promise<Output> {
  const database = createTriggerJobDatabase(deps.databaseUrl);
  const waiter = deps.batchWaiter ?? defaultTriggerBatchWaiter;
  const log = createTriggerJobLogger();
  const ctx = createTriggerExplicitContext<TriggerTransaction>({
    correlationId: deps.correlationId,
    log,
    runTransaction: jobTransaction(database, deps.correlationId, waiter, log),
    batchWaiter: waiter,
    withSessionLock: jobSessionLock(database, "sumdoor_jobs", deps.signal),
    apiInternalUrl: deps.apiInternalUrl,
    internalApiKey: deps.internalApiKey,
    signal: deps.signal,
    fetch: deps.fetch,
  });
  try {
    return await body(ctx);
  } catch (error) {
    throw toRunDataError(error);
  } finally {
    await database.$client.end({ timeout: 1 });
  }
}
