import { type BatchItem, type BatchResult, type Task, tasks } from "@trigger.dev/sdk";
import type { TaskId } from "./ids";
import { TASK_PAYLOADS, type TaskPayload } from "./payloads";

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

/** Validates payload against TASK_PAYLOADS and dispatches the task through Trigger.dev (ADR 0005 D1–D2). */
export async function triggerTask<Id extends TaskId>(
  id: Id,
  payload: TaskPayload<Id>,
  options?: TriggerOptions,
  sender: TriggerSender = defaultTriggerSender,
): Promise<TriggerReceipt<Id>> {
  const parsed = TASK_PAYLOADS[id].parse(payload);
  const receipt = await sender(id, parsed, options);
  return { ...receipt, taskId: id };
}

function errorText(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

/** Triggers child runs on Trigger.dev and returns every per-entity outcome without hiding failures (ADR 0005 D4). */
export async function triggerChildrenAndWaitOnTrigger(
  children: readonly ChildSpec[],
  waiter: TriggerBatchWaiter = defaultTriggerBatchWaiter,
): Promise<ChildWaitSummary> {
  if (children.length === 0) {
    return { outcomes: [], failedEntityIds: [] };
  }
  const byTask = new Map<string, Array<{ readonly index: number; readonly child: ChildSpec }>>();
  for (const [index, child] of children.entries()) {
    const group = byTask.get(child.id) ?? [];
    group.push({ index, child });
    byTask.set(child.id, group);
  }
  const ordered: Array<ChildOutcome | undefined> = Array.from({ length: children.length });
  for (const [taskId, entries] of byTask) {
    const items: Array<BatchItem<unknown>> = entries.map(({ child }) => ({
      payload: child.payload,
      options: sdkTriggerOptions({
        idempotencyKey: child.idempotencyKey,
        concurrencyKey: child.concurrencyKey,
        tags: child.tags,
      }),
    }));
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
            runId: run.id,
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
