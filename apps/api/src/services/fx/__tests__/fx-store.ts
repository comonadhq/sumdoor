import { createDatabase, type Database } from "@sumdoor/db";
import { type SQL, sql } from "drizzle-orm";

import { loginAs } from "../../../__tests__/harness";
import type { Transaction } from "../../../trpc/context";
import type { ExplicitJobContext, JobLogEntry, RecordEvents } from "../../jobs/context";

export type FxStore = {
  readonly ctx: ExplicitJobContext;
  readonly logs: JobLogEntry[];
  readonly triggered: unknown[][];
  readonly tx: Transaction;
  readonly rows: () => Promise<readonly string[]>;
  readonly asOwner: (statement: SQL) => Promise<void>;
};

export type FxStores = {
  readonly withRolledBack: (run: (tx: Transaction) => Promise<void>) => Promise<void>;
  readonly withStore: (
    role: "sumdoor_jobs" | "sumdoor_service",
    run: (store: FxStore) => Promise<void>,
  ) => Promise<void>;
  readonly close: () => Promise<void>;
};

class RolledBack extends Error {}

export function jobContextIn(
  tx: Transaction,
  role: "sumdoor_jobs" | "sumdoor_service",
  deps: Omit<ExplicitJobContext, "withTransaction" | "withSessionLock" | "callApi" | "signal"> & {
    readonly recordEvents: RecordEvents;
  },
): ExplicitJobContext {
  const { recordEvents, ...ctx } = deps;
  const withTransaction: ExplicitJobContext["withTransaction"] = (work) =>
    tx.transaction(async (nested) => {
      await nested.execute(sql`select set_config('role', ${role}, true)`);
      const result = await work(nested, recordEvents);
      await nested.execute(sql`reset role`);
      return result;
    });
  return {
    ...ctx,
    withTransaction,
    withSessionLock: async (key, work) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`job:${key}`}, 0))`);
      return work(withTransaction);
    },
    callApi: async (procedure) => {
      throw new Error(`the body calls no internal procedure, and it called ${procedure}`);
    },
    signal: new AbortController().signal,
  };
}

export function openFxStores(): FxStores {
  const database: Database = createDatabase(loginAs("postgres", "postgres"), { max: 1 });

  async function withRolledBack(run: (tx: Transaction) => Promise<void>): Promise<void> {
    const outcome = database.transaction(async (tx) => {
      await tx.execute(
        sql`grant sumdoor_jobs, sumdoor_service to postgres with set true, inherit false`,
      );
      await run(tx);
      throw new RolledBack();
    });
    await outcome.catch((error: unknown) => {
      if (!(error instanceof RolledBack)) throw error;
    });
  }

  return {
    withRolledBack,
    withStore: (role, run) =>
      withRolledBack(async (tx) => {
        const logs: JobLogEntry[] = [];
        const triggered: unknown[][] = [];
        await run({
          logs,
          triggered,
          ctx: jobContextIn(tx, role, {
            correlationId: "run_fx_daily",
            recordEvents: () => {
              throw new Error("fx.daily belongs to no Space and records no event (DS-100)");
            },
            triggerTask: async (taskId, payload, options) => {
              triggered.push([taskId, payload, options?.idempotencyKey]);
              return { mode: "trigger", runId: "run_retry", taskId };
            },
            triggerChildrenAndWait: async () => {
              throw new Error("fx.daily waits for no child");
            },
            log: { info: (entry) => logs.push(entry), error: (entry) => logs.push(entry) },
          }),
          tx,
          rows: async () => {
            const rows = await tx.execute(
              sql`select concat_ws(' ', date, base, quote, trim_scale(rate), provider) as line
                from public.fx_rates order by date, quote`,
            );
            return rows.map((row) => String(row.line));
          },
          asOwner: async (statement) => {
            await tx.execute(statement);
          },
        });
      }),
    close: () => database.$client.end({ timeout: 1 }),
  };
}
