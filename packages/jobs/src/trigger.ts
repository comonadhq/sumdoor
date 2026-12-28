import { createHash } from "node:crypto";

import { type BatchItem, type BatchResult, runs, type Task, tasks } from "@trigger.dev/sdk";

import type { TaskId } from "./ids";
import { type EnrichmentRun, TASK_PAYLOADS, type TaskPayload } from "./payloads";
import { TASK_DESCRIPTORS, type TaskDescriptor } from "./tasks";

export type TriggerOptions = {
  readonly afterCommit?: boolean;
  readonly idempotencyKey?: string;
  readonly concurrencyKey?: string;
  readonly tags?: readonly string[];
};

export type TriggerReceipt<Id extends string = string> = {
  readonly mode: "trigger" | "inline";
  readonly runId: string;
  readonly taskId: Id;
  readonly deduplicated?: boolean;
};

export type ChildSpec<Id extends string = string, Payload = unknown> = {
  readonly entityId: string;
  readonly id: Id;
  readonly payload: Payload;
  readonly idempotencyKey?: string;
  readonly concurrencyKey?: string;
  readonly tags?: readonly string[];
};

export type ChildOutcome<Output = unknown> =
  | {
      readonly entityId: string;
      readonly ok: true;
      readonly output: Output;
      readonly runId: string;
    }
  | {
      readonly entityId: string;
      readonly ok: false;
      readonly error: string;
      readonly runId?: string;
    };

export type ChildWaitSummary<Output = unknown> = {
  readonly outcomes: readonly ChildOutcome<Output>[];
  readonly failedEntityIds: readonly string[];
};

export type TriggerSender = (
  id: string,
  payload: unknown,
  options?: TriggerOptions,
) => Promise<TriggerReceipt>;

export type TriggerBatchWaiter = (
  id: string,
  items: Array<BatchItem<unknown>>,
) => Promise<BatchResult<string, unknown>>;

export type BackendPolledRun = {
  readonly id: string;
  readonly taskIdentifier: string;
  readonly isSuccess: boolean;
  readonly status: string;
  readonly output?: unknown;
  readonly error?: { readonly message: string } | undefined;
};

export type BackendRunPoller = (runId: string) => Promise<BackendPolledRun>;

/** Error thrown when one or more child runs fail in a fan-out wait, naming every failed entity id (ADR 0005 D4). */
export class ChildWaitFailureError extends Error {
  override readonly name = "ChildWaitFailureError";

  constructor(
    readonly failedEntityIds: readonly string[],
    readonly outcomes: readonly ChildOutcome[],
  ) {
    super(`Child runs failed for entities: ${failedEntityIds.join(", ")}`);
  }
}

type DynamicTriggerTask = Task<string, unknown, unknown>;

function digest(input: string) {
  return createHash("sha256").update(input).digest("hex");
}

export function enrichmentScope(spaceId: string, source: Omit<EnrichmentRun, "scope">) {
  return digest(
    JSON.stringify([spaceId, source.transactionId, source.importBatchId, source.syncRunId]),
  );
}

function runData(id: string, payload: unknown, options?: TriggerOptions) {
  if (id !== "ledger.enrich") return { payload, options };
  const { spaceId, ...source } = TASK_PAYLOADS["ledger.enrich"].parse(payload);
  const scope = enrichmentScope(spaceId, source);
  return {
    payload: { ...source, scope },
    options: options?.idempotencyKey
      ? { idempotencyKey: digest(options.idempotencyKey) }
      : undefined,
  };
}

function sdkTriggerOptions(options?: TriggerOptions) {
  return {
    ...(options?.idempotencyKey !== undefined ? { idempotencyKey: options.idempotencyKey } : {}),
    ...(options?.concurrencyKey !== undefined ? { concurrencyKey: options.concurrencyKey } : {}),
    ...(options?.tags !== undefined ? { tags: [...options.tags] } : {}),
  };
}

export const defaultTriggerSender: TriggerSender = async (id, payload, options) => {
  const handle = await tasks.trigger<DynamicTriggerTask>(id, payload, sdkTriggerOptions(options));
  return { mode: "trigger", runId: handle.id, taskId: id };
};

export const defaultTriggerBatchWaiter: TriggerBatchWaiter = async (id, items) =>
  tasks.batchTriggerAndWait<DynamicTriggerTask>(id, items);

export const defaultBackendRunPoller: BackendRunPoller = async (runId) => {
  const run = await runs.poll(runId);
  return {
    id: run.id,
    taskIdentifier: run.taskIdentifier,
    isSuccess: run.isSuccess,
    status: run.status,
    output: run.output,
    error: run.error,
  };
};

/**
 * Triggers each child with tasks.trigger and awaits completion via runs.poll for callers outside
 * task.run() (where @trigger.dev/sdk forbids tasks.batchTriggerAndWait).
 */
export function createBackendBatchWaiter(
  sender: TriggerSender = defaultTriggerSender,
  poller: BackendRunPoller = defaultBackendRunPoller,
): TriggerBatchWaiter {
  return async (id, items) => {
    const settled = await Promise.all(
      items.map(async (item) => {
        try {
          const itemOpts = item.options;
          const tags = Array.isArray(itemOpts?.tags)
            ? itemOpts.tags
            : typeof itemOpts?.tags === "string"
              ? [itemOpts.tags]
              : undefined;
          const idempotencyKey =
            typeof itemOpts?.idempotencyKey === "string" ? itemOpts.idempotencyKey : undefined;
          const concurrencyKey =
            typeof itemOpts?.concurrencyKey === "string" ? itemOpts.concurrencyKey : undefined;
          const receipt = await sender(id, item.payload, {
            ...(idempotencyKey !== undefined ? { idempotencyKey } : {}),
            ...(concurrencyKey !== undefined ? { concurrencyKey } : {}),
            ...(tags !== undefined ? { tags } : {}),
          });
          const polled = await poller(receipt.runId);
          if (polled.isSuccess) {
            return {
              ok: true as const,
              id: polled.id,
              taskIdentifier: polled.taskIdentifier,
              output: polled.output,
            };
          }
          return {
            ok: false as const,
            id: polled.id,
            taskIdentifier: polled.taskIdentifier,
            error: polled.error?.message ?? `Run ended with status ${polled.status}`,
          };
        } catch (error) {
          return {
            ok: false as const,
            id: "",
            taskIdentifier: id,
            error: errorText(error),
          };
        }
      }),
    );
    return { id: `backend_${id}`, runs: settled };
  };
}

export const defaultBackendBatchWaiter: TriggerBatchWaiter = createBackendBatchWaiter();

/** Looks up id in descriptors and parses payload against its registered closed-primitive schema (ADR 0005 D1–D2). */
export function parseRegisteredTaskPayload(
  id: string,
  payload: unknown,
  descriptors: Readonly<Record<string, TaskDescriptor>> = TASK_DESCRIPTORS,
): unknown {
  const descriptor = Object.hasOwn(descriptors, id) ? descriptors[id] : undefined;
  if (descriptor === undefined) {
    throw new Error(`Unknown task id: "${id}"`);
  }
  return descriptor.payload.parse(payload);
}

/** Validates an arbitrary runtime task id and payload against registered descriptors before Trigger dispatch. */
export async function triggerRegisteredTask(
  id: string,
  payload: unknown,
  options?: TriggerOptions,
  sender: TriggerSender = defaultTriggerSender,
  descriptors: Readonly<Record<string, TaskDescriptor>> = TASK_DESCRIPTORS,
): Promise<TriggerReceipt> {
  const parsed = parseRegisteredTaskPayload(id, payload, descriptors);
  const data = runData(id, parsed, options);
  const receipt = await sender(id, data.payload, data.options);
  return { ...receipt, taskId: id };
}

/** Validates payload against TASK_PAYLOADS and dispatches the task through Trigger.dev (ADR 0005 D1–D2). */
export async function triggerTask<Id extends TaskId>(
  id: Id,
  payload: TaskPayload<Id>,
  options?: TriggerOptions,
  sender: TriggerSender = defaultTriggerSender,
): Promise<TriggerReceipt<Id>> {
  const parsed = TASK_PAYLOADS[id].parse(payload);
  const data = runData(id, parsed, options);
  const receipt = await sender(id, data.payload, data.options);
  return { ...receipt, taskId: id };
}

function errorText(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

/** Triggers child runs on Trigger.dev after descriptor/payload validation and returns every per-entity outcome (ADR 0005 D2, D4). */
export async function triggerChildrenAndWaitOnTrigger(
  children: readonly ChildSpec[],
  waiter: TriggerBatchWaiter = defaultTriggerBatchWaiter,
  descriptors: Readonly<Record<string, TaskDescriptor>> | null = TASK_DESCRIPTORS,
): Promise<ChildWaitSummary> {
  if (children.length === 0) {
    return { outcomes: [], failedEntityIds: [] };
  }
  const byTask = new Map<
    string,
    Array<{ readonly index: number; readonly child: ChildSpec; readonly parsedPayload: unknown }>
  >();
  for (const [index, child] of children.entries()) {
    const parsedPayload =
      descriptors === null
        ? child.payload
        : parseRegisteredTaskPayload(child.id, child.payload, descriptors);
    const group = byTask.get(child.id) ?? [];
    group.push({ index, child, parsedPayload });
    byTask.set(child.id, group);
  }
  const ordered: Array<ChildOutcome | undefined> = Array.from({ length: children.length });
  for (const [taskId, entries] of byTask) {
    const items: Array<BatchItem<unknown>> = entries.map(({ child, parsedPayload }) => {
      const data = runData(taskId, parsedPayload, child);
      return { payload: data.payload, options: sdkTriggerOptions(data.options) };
    });
    try {
      const batch = await waiter(taskId, items);
      for (const [offset, entry] of entries.entries()) {
        const run = batch.runs[offset];
        if (run === undefined) {
          ordered[entry.index] = {
            entityId: entry.child.entityId,
            ok: false,
            error: "missing child run result",
          };
        } else if (run.ok) {
          ordered[entry.index] = {
            entityId: entry.child.entityId,
            ok: true,
            output: run.output,
            runId: run.id,
          };
        } else {
          ordered[entry.index] = {
            entityId: entry.child.entityId,
            ok: false,
            error: errorText(run.error),
            ...(run.id !== "" ? { runId: run.id } : {}),
          };
        }
      }
    } catch (error) {
      const reason = errorText(error);
      for (const entry of entries) {
        ordered[entry.index] = {
          entityId: entry.child.entityId,
          ok: false,
          error: reason,
        };
      }
    }
  }
  const outcomes: ChildOutcome[] = ordered.map(
    (item, idx) =>
      item ?? {
        entityId: children[idx]?.entityId ?? String(idx),
        ok: false,
        error: "missing child run result",
      },
  );
  const failedEntityIds = outcomes
    .filter((outcome) => !outcome.ok)
    .map((outcome) => outcome.entityId);
  return { outcomes, failedEntityIds };
}

/** Throws ChildWaitFailureError naming every failed entity id when any child run failed (ADR 0005 D4). */
export function assertAllChildrenSucceeded<Output>(
  summary: ChildWaitSummary<Output>,
): readonly Output[] {
  if (summary.failedEntityIds.length > 0) {
    throw new ChildWaitFailureError(summary.failedEntityIds, summary.outcomes);
  }
  const outputs: Output[] = [];
  for (const outcome of summary.outcomes) {
    if (outcome.ok) outputs.push(outcome.output);
  }
  return outputs;
}
