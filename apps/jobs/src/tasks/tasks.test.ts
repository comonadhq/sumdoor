import { expect, spyOn, test } from "bun:test";

import { TASK_IDS } from "@sumdoor/jobs";
import { resourceCatalog } from "@trigger.dev/core/v3";

import { applyTask } from "./enrichment/apply";
import { applyMergeTask } from "./enrichment/apply-merge";
import { enrichTask } from "./enrichment/enrich";
import { reResolveTask } from "./enrichment/re-resolve";
import { fxDailyTask } from "./fx/daily";
import { ingestTask } from "./inbox/ingest";
import { matchTask } from "./inbox/match";
import { noMatchSweepTask } from "./inbox/no-match-sweep";
import { rollupTask } from "./insights/rollup";
import { detectDuplicatesTask } from "./ledger/detect-duplicates";
import { detectTransfersTask } from "./ledger/detect-transfers";
import { exportTask } from "./ledger/export";
import { importCsvTask } from "./ledger/import-csv";
import { recomputeBaseTask } from "./ledger/recompute-base";
import { recomputeBaseAccountTask } from "./ledger/recompute-base-account";
import { retrySnapshotsTask } from "./ledger/retry-snapshots";
import { retrySnapshotsSpaceTask } from "./ledger/retry-snapshots-space";
import { snapshotBalancesTask } from "./ledger/snapshot-balances";
import { snapshotBalancesDailyTask } from "./ledger/snapshot-balances-daily";
import { notificationDeliverTask } from "./notifications/deliver";
import { notificationDispatchTask } from "./notifications/dispatch";
import { detectRecurringTask } from "./recurring/detect";
import { remindTask } from "./recurring/remind";
import { remindSpaceTask } from "./recurring/remind-space";

test("[control:FX-570-TRIGGER] Trigger registers one fx.daily slot alongside the shared db limit", async () => {
  const register = spyOn(resourceCatalog, "registerTaskMetadata");
  try {
    const freshModule = "./fx/daily.ts?registration";
    await import(freshModule);
    expect(register).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "fx.daily",
        concurrency: { inline: { total: 1 }, limits: ["db"] },
      }),
    );
  } finally {
    register.mockRestore();
  }
});

test("each registered task id has one Trigger task that carries it (ADR 0005 D1)", () => {
  const tasks = [
    fxDailyTask,
    snapshotBalancesTask,
    snapshotBalancesDailyTask,
    detectTransfersTask,
    applyTask,
    rollupTask,
    detectRecurringTask,
    remindTask,
    remindSpaceTask,

    importCsvTask,
    detectDuplicatesTask,
    notificationDispatchTask,
    notificationDeliverTask,
    retrySnapshotsTask,
    retrySnapshotsSpaceTask,
    recomputeBaseTask,
    recomputeBaseAccountTask,
    exportTask,
    enrichTask,
    applyMergeTask,
    reResolveTask,
    ingestTask,
    matchTask,
    noMatchSweepTask,
  ];
  expect(tasks.map(({ id }) => id)).toEqual([...TASK_IDS]);
});

test("duplicate detection uses the shared database queue", async () => {
  const register = spyOn(resourceCatalog, "registerTaskMetadata");
  try {
    const freshModule = "./ledger/detect-duplicates.ts?registration";
    await import(freshModule);
    expect(register).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "ledger.detect_duplicates",
        concurrency: expect.objectContaining({ limits: ["db"] }),
      }),
    );
  } finally {
    register.mockRestore();
  }
});

test("[control:B20-QUEUE] the hourly fan-out and both workers share the database limit", async () => {
  const register = spyOn(resourceCatalog, "registerTaskMetadata");
  const schedule = spyOn(resourceCatalog, "updateTaskMetadata");
  try {
    for (const file of ["detect", "remind", "remind-space"]) {
      await import(`./recurring/${file}.ts?registration`);
      expect(register).toHaveBeenCalledWith(
        expect.objectContaining({
          id: `recurring.${file.replace("-", "_")}`,
          concurrency: expect.objectContaining({ limits: ["db"] }),
        }),
      );
    }
    expect(schedule).toHaveBeenCalledWith(
      "recurring.remind",
      expect.objectContaining({
        schedule: expect.objectContaining({ cron: "0 * * * *", timezone: "UTC" }),
      }),
    );
  } finally {
    schedule.mockRestore();
    register.mockRestore();
  }
});
