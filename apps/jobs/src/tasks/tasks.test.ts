import { expect, test } from "bun:test";

import { TASK_IDS } from "@sumdoor/jobs";

import { fxDailyTask } from "./fx/daily";
import { recomputeBaseTask } from "./ledger/recompute-base";
import { recomputeBaseAccountTask } from "./ledger/recompute-base-account";
import { retrySnapshotsTask } from "./ledger/retry-snapshots";
import { retrySnapshotsSpaceTask } from "./ledger/retry-snapshots-space";
import { snapshotBalancesTask } from "./ledger/snapshot-balances";
import { snapshotBalancesDailyTask } from "./ledger/snapshot-balances-daily";

test("each registered task id has one Trigger task that carries it (ADR 0005 D1)", () => {
  const tasks = [
    fxDailyTask,
    snapshotBalancesTask,
    snapshotBalancesDailyTask,
    retrySnapshotsTask,
    retrySnapshotsSpaceTask,
    recomputeBaseTask,
    recomputeBaseAccountTask,
  ];
  expect(tasks.map(({ id }) => id)).toEqual([...TASK_IDS]);
});
