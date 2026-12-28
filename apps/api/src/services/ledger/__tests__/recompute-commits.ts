import { createDatabase, type Database } from "@sumdoor/db";
import { sql } from "drizzle-orm";

import { loginAs } from "../../../__tests__/harness";
import type { Transaction } from "../../../trpc/context";
import {
  createGuardedExplicitContext,
  createRecordedTransaction,
  type ExplicitJobContext,
} from "../../jobs/context";
import {
  type ChildBody,
  childOutcome,
  type MintedAccount,
  mintSpaceWithAccount,
  summaryOf,
} from "./recompute-fixture";

export type Transact = <R>(work: (db: Transaction) => Promise<R>) => Promise<R>;

type RunOptions = {
  readonly transact?: Transact;
  readonly child?: { readonly transact?: Transact; readonly body?: ChildBody };
};

export type RecomputeStores = {
  readonly owner: Database;
  readonly jobs: Database;
  readonly jobContext: (correlationId: string, options?: RunOptions) => ExplicitJobContext;
  readonly withCommittedSpace: (
    baseCurrency: string,
    accountCurrency: string,
    run: (space: MintedAccount) => Promise<void>,
  ) => Promise<void>;
  readonly close: () => Promise<void>;
};

export function openRecomputeStores(connections: number): RecomputeStores {
  const owner = createDatabase(loginAs("postgres", "postgres"), { max: 4 });
  const jobs = createDatabase(loginAs("sumdoor_jobs", "sumdoor_jobs"), { max: connections });
  const plainTransact: Transact = (work) => jobs.transaction(work);

  function jobContext(correlationId: string, { transact, child }: RunOptions = {}) {
    const contextWith = (
      runWork: Transact,
      triggerChildrenAndWait: ExplicitJobContext["triggerChildrenAndWait"],
    ): ExplicitJobContext =>
      createGuardedExplicitContext<Transaction>({
        correlationId,
        runTransaction: createRecordedTransaction({
          correlationId,
          transact: runWork,
          triggerChildrenAndWait,
        }),
        callApi: async () => null,
        log: { info: () => {}, error: () => {} },
        signal: new AbortController().signal,
        triggerTask: async (taskId) => ({ mode: "trigger", runId: "unused", taskId }),
        triggerChildrenAndWait,
      });
    const childContext = contextWith(child?.transact ?? plainTransact, async () => {
      throw new Error("a child of the recompute starts no child");
    });
    return contextWith(transact ?? plainTransact, async (children) =>
      summaryOf(
        await Promise.all(children.map((spec) => childOutcome(spec, childContext, child?.body))),
      ),
    );
  }

  async function withCommittedSpace(
    baseCurrency: string,
    accountCurrency: string,
    run: (space: MintedAccount) => Promise<void>,
  ): Promise<void> {
    const space = await owner.transaction((tx) =>
      mintSpaceWithAccount(tx, baseCurrency, accountCurrency),
    );
    try {
      await run(space);
    } finally {
      await owner.execute(sql`delete from auth.users where id = ${space.userId}`);
    }
  }

  return {
    owner,
    jobs,
    jobContext,
    withCommittedSpace,
    close: async () => {
      for (const database of [owner, jobs]) await database.$client.end({ timeout: 1 });
    },
  };
}
