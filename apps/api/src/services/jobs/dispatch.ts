import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";

import type { Database } from "@sumdoor/db";
import {
  assertAllChildrenSucceeded,
  type BackendRunPoller,
  type ChildOutcome,
  type ChildSpec,
  type ChildWaitSummary,
  createBackendBatchWaiter,
  defaultBackendRunPoller,
  defaultTriggerSender,
  TASK_DESCRIPTORS,
  type TaskDescriptor,
  type TriggerBatchWaiter,
  triggerChildrenAndWaitOnTrigger,
  type TriggerOptions,
  type TriggerReceipt,
  type TriggerSender,
} from "@sumdoor/jobs";

import { doorError } from "../../api/errors";
import type { OnAfterCommit } from "../../trpc/init";
import {
  createInlineExplicitContext,
  defaultConsoleJobLogger,
  type InternalApiCaller,
  type JobLogger,
  runInlineAmbientBody,
} from "./context";
import { INLINE_BODIES, type InlineBodyEntry } from "./inline-bodies";

/**
 * Inline idempotency policy (T30 #301, B12 Open question 45): the inline dispatcher keeps completed
 * idempotency keys in a bounded FIFO cache per dispatcher instance, returning deduplicated receipts
 * and outputs on repeat calls and clearing keys on failure so retries run.
 */
export const INLINE_IDEMPOTENCY_POLICY = "in_memory_per_dispatcher" as const;
export const MAX_INLINE_IDEMPOTENCY_KEYS = 1000;

export type JobDispatchEnv = Readonly<{
  NODE_ENV?: string | undefined;
  TRIGGER_SECRET_KEY?: string | undefined;
}>;

export type DispatchMode = "trigger" | "inline" | "unavailable";

type QueuedCommitWork = () => Promise<TriggerReceipt>;

type AfterCommitFrame = {
  readonly queue: QueuedCommitWork[];
};

const afterCommitStorage = new AsyncLocalStorage<AfterCommitFrame>();

function enqueueCallback(frame: AfterCommitFrame): OnAfterCommit {
  return (callback) => {
    frame.queue.push(async () => {
      const value = await Promise.resolve(callback());
      return isReceipt(value) ? value : { mode: "inline", runId: randomUUID(), taskId: "void" };
    });
  };
}

/** Runs work in a commit window; queued dispatches fire only after the outermost window resolves (ADR 0005 D1). */
export async function withAfterCommitWindow(
  work: (onAfterCommit: OnAfterCommit) => Promise<void>,
): Promise<readonly TriggerReceipt[]> {
  const existing = afterCommitStorage.getStore();
  const frame: AfterCommitFrame = { queue: [] };
  const onAfterCommit = enqueueCallback(frame);
  await afterCommitStorage.run(frame, () => work(onAfterCommit));
  if (existing !== undefined) {
    existing.queue.push(...frame.queue);
    return [];
  }
  const receipts: TriggerReceipt[] = [];
  let firstError: unknown;
  let hasError = false;
  for (const runQueued of frame.queue) {
    try {
      receipts.push(await runQueued());
    } catch (error) {
      if (!hasError) {
        hasError = true;
        firstError = error;
      }
    }
  }
  if (hasError) throw firstError;
  return receipts;
}

function isReceipt(value: unknown): value is TriggerReceipt {
  return (
    typeof value === "object" &&
    value !== null &&
    "mode" in value &&
    "runId" in value &&
    "taskId" in value
  );
}

function hasSecretKey(env: JobDispatchEnv): boolean {
  return env.TRIGGER_SECRET_KEY !== undefined && env.TRIGGER_SECRET_KEY.trim() !== "";
}

/** Resolves whether a task routes to Trigger, runs inline, or refuses with 503 in production (ADR 0005 D1). */
export function resolveDispatchMode(descriptor: TaskDescriptor, env: JobDispatchEnv): DispatchMode {
  if (!descriptor.routed) return "inline";
  if (hasSecretKey(env)) return "trigger";
  if (env.NODE_ENV === "production") return "unavailable";
  return "inline";
}

function unavailableDoorError() {
  return doorError({ code: "SERVICE_UNAVAILABLE", reason: "jobs_unavailable" });
}

function defaultCallApi(): InternalApiCaller {
  return async (procedure) => {
    throw new Error(`Internal API caller is not configured for procedure "${procedure}"`);
  };
}

function sqlstateOf(error: unknown): string | null {
  for (let at: unknown = error; at instanceof Error; at = at.cause) {
    if (at.name === "PostgresError" && "code" in at && typeof at.code === "string") return at.code;
  }
  return null;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

type BodyMap<Descriptors extends Readonly<Record<string, TaskDescriptor>>> = {
  readonly [K in keyof Descriptors]: InlineBodyEntry;
};

type InlineExecutionResult = {
  readonly receipt: TriggerReceipt;
  readonly output: unknown;
};

/** Creates the ADR 0005 D1 job dispatcher supporting Trigger routing, inline fallback, explicit tx, and child waits. */
export function createJobDispatcher<
  Descriptors extends Readonly<Record<string, TaskDescriptor>> = typeof TASK_DESCRIPTORS,
>(deps: {
  readonly database: Database;
  readonly env: JobDispatchEnv;
  readonly descriptors?: Descriptors;
  readonly bodies?: BodyMap<Descriptors>;
  readonly triggerSender?: TriggerSender;
  readonly runPoller?: BackendRunPoller;
  readonly batchWaiter?: TriggerBatchWaiter;
  readonly callApi?: InternalApiCaller;
  readonly logger?: JobLogger;
  readonly maxIdempotencyKeys?: number;
}) {
  const descriptors: Readonly<Record<string, TaskDescriptor>> =
    deps.descriptors ?? TASK_DESCRIPTORS;
  const bodies: Readonly<Record<string, InlineBodyEntry>> = deps.bodies ?? INLINE_BODIES;
  const triggerSender = deps.triggerSender ?? defaultTriggerSender;
  const runPoller = deps.runPoller ?? defaultBackendRunPoller;
  const batchWaiter = deps.batchWaiter ?? createBackendBatchWaiter(triggerSender, runPoller);
  const callApi = deps.callApi ?? defaultCallApi();
  const logger = deps.logger ?? defaultConsoleJobLogger();
  const maxIdempotencyKeys = deps.maxIdempotencyKeys ?? MAX_INLINE_IDEMPOTENCY_KEYS;
  if (!Number.isInteger(maxIdempotencyKeys) || maxIdempotencyKeys < 1) {
    throw new RangeError("maxIdempotencyKeys must be a positive integer");
  }
  const completedKeys = new Map<string, InlineExecutionResult>();
  const inFlightKeys = new Map<string, Promise<InlineExecutionResult>>();

  function lookupDescriptor(id: string): TaskDescriptor {
    const descriptor = Object.hasOwn(descriptors, id) ? descriptors[id] : undefined;
    if (descriptor === undefined) {
      throw new Error(`Unknown task id: "${id}"`);
    }
    return descriptor;
  }

  function lookupBody(id: string): InlineBodyEntry {
    const body = Object.hasOwn(bodies, id) ? bodies[id] : undefined;
    if (body === undefined) {
      throw new Error(`No inline body registered for task id: "${id}"`);
    }
    return body;
  }

  async function executeInline(
    descriptor: TaskDescriptor,
    parsedPayload: unknown,
    options?: TriggerOptions,
  ): Promise<{ readonly receipt: TriggerReceipt; readonly output: unknown }> {
    const key = options?.idempotencyKey;
    if (key !== undefined) {
      const existing = completedKeys.get(key);
      if (existing !== undefined) {
        return {
          receipt: { ...existing.receipt, deduplicated: true },
          output: existing.output,
        };
      }
      const pending = inFlightKeys.get(key);
      if (pending !== undefined) {
        const result = await pending;
        return { receipt: { ...result.receipt, deduplicated: true }, output: result.output };
      }
    }
    const runWork = async (): Promise<{
      readonly receipt: TriggerReceipt;
      readonly output: unknown;
    }> => {
      const body = lookupBody(descriptor.id);
      if (body.transactionMode !== descriptor.transactionMode) {
        throw new Error(
          `Task "${descriptor.id}" transactionMode mismatch: descriptor=${descriptor.transactionMode}, body=${body.transactionMode}`,
        );
      }
      const runId = `inline_${randomUUID()}`;
      const correlationId = key === undefined ? runId : `inline:${key}`;
      const signal = new AbortController().signal;
      const followOn = (childId: string, childPayload: unknown, childOpts?: TriggerOptions) =>
        dispatchNow(childId, childPayload, childOpts);
      const childWait = (children: readonly ChildSpec[]) => triggerChildrenAndWait(children);

      let output: unknown;
      switch (body.transactionMode) {
        case "ambient":
          output = await runInlineAmbientBody(
            {
              database: deps.database,
              correlationId,
              callApi,
              log: logger,
              signal,
              triggerTask: followOn,
              triggerChildrenAndWait: childWait,
            },
            (ctx) => body.run(parsedPayload, ctx),
          );
          break;
        case "explicit": {
          const ctx = createInlineExplicitContext({
            database: deps.database,
            correlationId,
            callApi,
            log: logger,
            signal,
            triggerTask: followOn,
            triggerChildrenAndWait: childWait,
          });
          output = await body.run(parsedPayload, ctx);
          break;
        }
        default: {
          const exhaustive: never = body;
          throw new Error(`Unsupported transaction mode: ${String(exhaustive)}`);
        }
      }

      const receipt: TriggerReceipt = {
        mode: "inline",
        runId,
        taskId: descriptor.id,
        deduplicated: false,
      };
      if (key !== undefined) {
        if (completedKeys.has(key)) {
          completedKeys.delete(key);
        } else if (completedKeys.size >= maxIdempotencyKeys) {
          const oldest = completedKeys.keys().next().value;
          if (oldest !== undefined) completedKeys.delete(oldest);
        }
        completedKeys.set(key, { receipt, output });
      }
      return { receipt, output };
    };
    if (key === undefined) {
      return runWork();
    }
    const promise = runWork();
    inFlightKeys.set(key, promise);
    try {
      return await promise;
    } finally {
      inFlightKeys.delete(key);
    }
  }

  async function dispatchNow(
    id: string,
    payload: unknown,
    options?: TriggerOptions,
  ): Promise<TriggerReceipt> {
    const descriptor = lookupDescriptor(id);
    const parsed = descriptor.payload.parse(payload);
    const mode = resolveDispatchMode(descriptor, deps.env);
    switch (mode) {
      case "trigger":
        return triggerSender(id, parsed, options);
      case "unavailable":
        throw unavailableDoorError();
      case "inline":
        return (await executeInline(descriptor, parsed, options)).receipt;
      default: {
        const exhaustive: never = mode;
        return exhaustive;
      }
    }
  }

  function triggerAfterCommit(
    onAfterCommit: OnAfterCommit,
    id: string,
    payload: unknown,
    options?: TriggerOptions,
  ): void {
    const descriptor = lookupDescriptor(id);
    const parsed = descriptor.payload.parse(payload);
    const mode = resolveDispatchMode(descriptor, deps.env);
    if (mode === "unavailable") {
      throw unavailableDoorError();
    }
    const frame = afterCommitStorage.getStore();
    const run = () => dispatchNow(id, parsed, options);
    if (frame !== undefined) {
      frame.queue.push(run);
      return;
    }
    onAfterCommit(async () => {
      try {
        await run();
      } catch (error) {
        const sqlstate = sqlstateOf(error);
        logger.error({
          event: "job.after_commit_failed",
          ids: {
            taskId: id,
            errorName: error instanceof Error ? error.name : "UnknownError",
            ...(sqlstate !== null ? { sqlstate } : {}),
          },
        });
        throw unavailableDoorError();
      }
    });
  }

  async function triggerChildrenAndWait(children: readonly ChildSpec[]): Promise<ChildWaitSummary> {
    if (children.length === 0) return { outcomes: [], failedEntityIds: [] };
    const validated: Array<{
      readonly child: ChildSpec;
      readonly descriptor: TaskDescriptor;
      readonly parsed: unknown;
      readonly mode: DispatchMode;
    }> = [];
    for (const child of children) {
      const descriptor = lookupDescriptor(child.id);
      const parsed = descriptor.payload.parse(child.payload);
      const mode = resolveDispatchMode(descriptor, deps.env);
      if (mode === "unavailable") {
        throw unavailableDoorError();
      }
      validated.push({ child, descriptor, parsed, mode });
    }
    const allTrigger = validated.every((entry) => entry.mode === "trigger");
    if (allTrigger) {
      return triggerChildrenAndWaitOnTrigger(
        validated.map((entry) => ({ ...entry.child, payload: entry.parsed })),
        batchWaiter,
        descriptors,
      );
    }
    const outcomes: ChildOutcome[] = [];
    for (const entry of validated) {
      try {
        if (entry.mode === "trigger") {
          const single = await triggerChildrenAndWaitOnTrigger(
            [{ ...entry.child, payload: entry.parsed }],
            batchWaiter,
            descriptors,
          );
          const first = single.outcomes[0];
          outcomes.push(
            first ?? {
              entityId: entry.child.entityId,
              ok: false,
              error: "missing child run result",
            },
          );
        } else {
          const { receipt, output } = await executeInline(entry.descriptor, entry.parsed, {
            idempotencyKey: entry.child.idempotencyKey,
            concurrencyKey: entry.child.concurrencyKey,
            tags: entry.child.tags,
          });
          outcomes.push({
            entityId: entry.child.entityId,
            ok: true,
            output,
            runId: receipt.runId,
          });
        }
      } catch (error) {
        outcomes.push({
          entityId: entry.child.entityId,
          ok: false,
          error: errorMessage(error),
        });
      }
    }
    const failedEntityIds = outcomes
      .filter((outcome) => !outcome.ok)
      .map((outcome) => outcome.entityId);
    return { outcomes, failedEntityIds };
  }

  async function triggerChildrenOrFail(
    children: readonly ChildSpec[],
  ): Promise<readonly unknown[]> {
    const summary = await triggerChildrenAndWait(children);
    return assertAllChildrenSucceeded(summary);
  }

  return {
    idempotencyPolicy: INLINE_IDEMPOTENCY_POLICY,
    dispatchNow,
    triggerAfterCommit,
    triggerChildrenAndWait,
    triggerChildrenOrFail,
  };
}
