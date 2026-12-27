import { sql } from "drizzle-orm";

import { openDatabase } from "../../../__tests__/harness";
import { createInlineExplicitContext, type ExplicitJobContext } from "../../jobs/context";
import { FxDailyError, runFxDaily } from "../jobs/daily";
import { fakeEcb } from "./fake-ecb";

export const monday = { "1998-06-01": { TZS: "610" } };
export const week = { ...monday, "1998-06-02": { TZS: "611" }, "1998-06-03": { TZS: "612" } };

export function observeWrites(
  ctx: ExplicitJobContext,
  onWrite: (role: string) => Promise<void>,
): ExplicitJobContext {
  return {
    ...ctx,
    withSessionLock: (key, work) =>
      ctx.withSessionLock(key, (transact) =>
        work((step) =>
          transact(async (db) => {
            const result = await step(db);
            const [row] = await db.execute(sql`select current_user as role
            where pg_current_xact_id_if_assigned() is not null`);
            if (row) await onWrite(String(row.role));
            return result;
          }),
        ),
      ),
  };
}

async function runInline() {
  const database = openDatabase();
  const source = fakeEcb({ history: {}, frankfurter: week });
  const ctx = createInlineExplicitContext({
    database,
    correlationId: crypto.randomUUID(),
    signal: new AbortController().signal,
    log: { info: () => {}, error: () => {} },
    triggerTask: async (taskId) => ({ mode: "inline", runId: "retry", taskId }),
    callApi: async () => null,
    triggerChildrenAndWait: async () => ({ outcomes: [], failedEntityIds: [] }),
  });
  const roles: string[] = [];
  try {
    await runFxDaily(
      { date: "1998-06-03" },
      observeWrites(ctx, async (role) => {
        roles.push(role);
      }),
      {
        fetch: async (input, init) =>
          String(input).endsWith(".zip")
            ? new Response("gone", { status: 503 })
            : source.fetch(input, init),
      },
    );
    throw new Error("The inline run did not report the missing history");
  } catch (error) {
    if (!(error instanceof FxDailyError) || error.failed.join() !== "the ECB history") throw error;
    if (roles.length === 0 || roles.some((role) => role !== "sumdoor_service")) {
      throw new Error("Expected inline writes as sumdoor_service");
    }
  } finally {
    await database.$client.end({ timeout: 0 });
  }
}

if (import.meta.main) await runInline();
