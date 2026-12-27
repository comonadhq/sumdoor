import { expect, test } from "bun:test";

import { createDatabase } from "@sumdoor/db";
import { sql } from "drizzle-orm";

import { DATABASE_URL, loginAs } from "../../api/src/__tests__/harness";
import { fakeEcb } from "../../api/src/services/fx/__tests__/fake-ecb";
import { monday, observeWrites, week } from "../../api/src/services/fx/__tests__/inline-overlap";
import { runFxDailyTask } from "./tasks/fx/daily";
import { runTriggerExplicitBody } from "./trigger-context";

test("[control:FX-570-CROSS-RUNTIME] the Trigger and inline writers commit a continuous history on independent sessions", async () => {
  const owner = createDatabase(loginAs("postgres", "postgres"), { max: 1 });
  const dates = async () =>
    (
      await owner.execute(sql`select date::text as day from public.fx_rates
    where quote = 'TZS' order by date`)
    ).map(({ day }) => day);
  const app = crypto.randomUUID();
  const url = new URL(DATABASE_URL);
  url.searchParams.set("application_name", app);
  const roles: string[] = [];
  let child: Bun.Subprocess | undefined;
  let waiting = false;
  let started = false;

  async function startInline(role: string) {
    roles.push(role);
    if (child) throw new Error("Expected one Trigger write");
    expect(await dates()).toEqual([]);
    child = Bun.spawn({
      cmd: [
        process.execPath,
        "--no-env-file",
        "../../api/src/services/fx/__tests__/inline-overlap.ts",
      ],
      cwd: import.meta.dir,
      env: { DATABASE_URL: url.toString() },
      stderr: "inherit",
    });
    const deadline = Date.now() + 3000;
    while (child.exitCode === null && Date.now() < deadline) {
      const [row] = await owner.execute(sql`select 1 from pg_stat_activity activity
        where application_name = ${app} and state = 'idle' and query like '%pg_try_advisory_lock%'
        and not exists (select from pg_locks where pid = activity.pid and locktype = 'advisory' and granted)`);
      if (row) {
        waiting = true;
        return;
      }
      await Bun.sleep(10);
    }
  }

  try {
    expect(await dates()).toEqual([]);
    started = true;
    const output = await runTriggerExplicitBody(
      {
        databaseUrl: loginAs("sumdoor_jobs", "sumdoor_jobs"),
        correlationId: crypto.randomUUID(),
        apiInternalUrl: "",
        internalApiKey: "",
        signal: new AbortController().signal,
      },
      (ctx) =>
        runFxDailyTask(
          { date: "1998-06-01" },
          observeWrites(
            {
              ...ctx,
              triggerTask: async (taskId) => ({ mode: "trigger", taskId, runId: "retry" }),
            },
            startInline,
          ),
          fakeEcb({ history: monday, frankfurter: monday }),
        ),
    );
    expect(output.backfillWritten).toBe(1);
    expect(roles).toEqual(["sumdoor_jobs"]);
    expect(await child?.exited).toBe(0);
    expect(await dates()).toEqual(Object.keys(week));
    expect(waiting).toBe(true);
  } finally {
    if (child?.exitCode === null) child.kill();
    await child?.exited;
    try {
      if (started)
        await owner.execute(
          sql`delete from public.fx_rates where quote = 'TZS' and date between '1998-06-01' and '1998-06-03'`,
        );
    } finally {
      await owner.$client.end({ timeout: 0 });
    }
  }
}, 10000);
