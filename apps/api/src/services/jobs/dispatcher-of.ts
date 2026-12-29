import type { Database } from "@sumdoor/db";
import { TASK_PAYLOADS } from "@sumdoor/jobs";

import { RULE_PROCEDURE } from "../enrichment/jobs/apply";
import {
  CANDIDATE_PROCEDURE,
  candidateInput,
  DECISION_PROCEDURE,
  MERGE_PROCEDURE,
} from "../enrichment/read-contracts";
import type { Receiving } from "../inbox/ingest";
import { INGEST_PROCEDURE } from "../inbox/jobs/ingest";
import { EXPORT_PROCEDURE } from "../ledger/export-contract";
import { RANGE_INPUT, READ_FILE } from "../ledger/import-contract";
import { SEND_PROCEDURE } from "../notifications/jobs";
import { createJobDispatcher } from "./dispatch";

type JobDispatcher = ReturnType<typeof createJobDispatcher>;

const dispatchers = new WeakMap<Database, JobDispatcher>();

/** The one job dispatcher of an API pool, so that every Door shares its inline idempotency keys. */
export function jobDispatcherOf(database: Database): JobDispatcher {
  const existing = dispatchers.get(database);
  if (existing !== undefined) return existing;
  const created = createJobDispatcher({
    database,
    env: process.env,
    callApi: (procedure, input) => callInline(database, procedure, input),
  });
  dispatchers.set(database, created);
  return created;
}

export async function callInline(
  database: Database,
  procedure: string,
  input: unknown,
  receiving?: Receiving,
) {
  const key = crypto.randomUUID();
  const context = {
    database,
    requestId: crypto.randomUUID(),
    entryDoor: "trpc" as const,
    principal: null,
    internalKeyPresented: key,
    internalApiKey: key,
    encryptionKey: undefined,
    evictCredential: () => {},
  };
  switch (procedure) {
    case SEND_PROCEDURE: {
      const { notificationsRouter } = await import("../../trpc/routers/notifications");
      return notificationsRouter
        .createCaller(context)
        .send(TASK_PAYLOADS["notifications.deliver"].parse(input));
    }
    case RULE_PROCEDURE: {
      const { rulesRouter } = await import("../../trpc/routers/rules");
      return rulesRouter.createCaller(context).run(TASK_PAYLOADS["rules.apply"].parse(input));
    }
    case INGEST_PROCEDURE: {
      const { inboxRouter } = await import("../../trpc/routers/inbox");
      return inboxRouter
        .createCaller({ ...context, receiving })
        .ingestEmail(TASK_PAYLOADS["inbox.ingest"].parse(input));
    }
    case EXPORT_PROCEDURE: {
      const { exportRouter, BUILD } = await import("../../trpc/routers/export");
      return exportRouter.createCaller(context).build(BUILD.parse(input));
    }
    case READ_FILE: {
      const { importsRouter } = await import("../../trpc/routers/imports");
      return importsRouter.createCaller(context).readFile(RANGE_INPUT.parse(input));
    }
    case MERGE_PROCEDURE: {
      const { merchantsRouter } = await import("../../trpc/routers/merchants");
      return merchantsRouter
        .createCaller(context)
        .mergeSource(TASK_PAYLOADS["merchants.apply_merge"].parse(input));
    }
    case DECISION_PROCEDURE: {
      const { merchantsRouter } = await import("../../trpc/routers/merchants");
      return merchantsRouter
        .createCaller(context)
        .resolutionSource(TASK_PAYLOADS["merchants.re_resolve"].parse(input));
    }
    case CANDIDATE_PROCEDURE: {
      const { merchantsRouter } = await import("../../trpc/routers/merchants");
      return merchantsRouter.createCaller(context).candidates(candidateInput.parse(input));
    }
    default:
      throw new Error("Unknown job procedure");
  }
}
