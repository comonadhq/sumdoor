import { createDatabase, type Database } from "@sumdoor/db";
import { type SQL, sql } from "drizzle-orm";

import { loginAs } from "../../../__tests__/harness";
import type { Transaction } from "../../../trpc/context";
import type { ExplicitJobContext, JobLogEntry } from "../../jobs/context";

export type FxStore = {
  readonly ctx: ExplicitJobContext;
  readonly logs: JobLogEntry[];
  readonly triggered: unknown[][];
  readonly rows: () => Promise<readonly string[]>;
  readonly asOwner: (statement: SQL) => Promise<void>;
};

export type FxStores = {
  readonly withRolledBack: (run: (tx: Transaction) => Promise<void>) => Promise<void>;
  readonly withEmptyStore: (
    role: "sumdoor_jobs" | "sumdoor_service",
    run: (store: FxStore) => Promise<void>,
  ) => Promise<void>;
  readonly close: () => Promise<void>;
};

class RolledBack extends Error {}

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
    withEmptyStore: (role, run) =>
      withRolledBack(async (tx) => {
        await tx.execute(sql`delete from public.fx_rates`);
        const logs: JobLogEntry[] = [];
        const triggered: unknown[][] = [];
        const refuse = async () => {
          throw new Error("fx.daily calls no internal procedure and waits for no child");
        };
        const refuseEvents = () => {
          throw new Error("fx.daily belongs to no Space and records no event (DS-100)");
        };
        await run({
          logs,
          triggered,
          ctx: {
            correlationId: "run_fx_daily",
            withTransaction: (work) =>
              tx.transaction(async (nested) => {
                await nested.execute(sql`select set_config('role', ${role}, true)`);
                const result = await work(nested, refuseEvents);
                await nested.execute(sql`reset role`);
                return result;
              }),
            callApi: refuse,
            triggerTask: async (taskId, payload, options) => {
              triggered.push([taskId, payload, options?.idempotencyKey]);
              return { mode: "trigger", runId: "run_retry", taskId };
            },
            triggerChildrenAndWait: refuse,
            log: { info: (entry) => logs.push(entry), error: (entry) => logs.push(entry) },
            signal: new AbortController().signal,
          },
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
