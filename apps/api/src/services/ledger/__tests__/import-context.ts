import type { Database } from "@sumdoor/db";

import type { Transaction } from "../../../trpc/context";
import {
  createGuardedExplicitContext,
  createInlineExplicitContext,
  createRecordedTransaction,
  type InternalApiCaller,
} from "../../jobs/context";
import { jobDispatcherOf } from "../../jobs/dispatcher-of";

export function importJobContext(
  api: Database,
  jobDb: Database,
  callApi: InternalApiCaller,
  inline = false,
  signal = new AbortController().signal,
) {
  const correlationId = crypto.randomUUID();
  const deps = {
    database: api,
    correlationId,
    callApi,
    signal,
    log: { info: () => {}, error: () => {} },
    triggerTask: async (taskId: string) => ({ mode: "trigger" as const, runId: "test", taskId }),
    triggerChildrenAndWait: jobDispatcherOf(api).triggerChildrenAndWait,
  };
  if (inline) return createInlineExplicitContext(deps);
  return createGuardedExplicitContext({
    ...deps,
    runTransaction: createRecordedTransaction<Transaction>({
      correlationId,
      triggerChildrenAndWait: deps.triggerChildrenAndWait,
      transact: (work) => jobDb.transaction(work),
    }),
  });
}
