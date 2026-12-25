import type { Db } from "@sumdoor/db/queries/db";
import { snapshotDate, snapshotKey } from "@sumdoor/ledger/balances";

import { today } from "../../api/today";
import type { TriggerAfterCommit } from "../../trpc/init";
import { timeZone } from "../access/read-contracts";

export type WriteHooks = {
  readonly requestId: string;
  readonly triggerAfterCommit: TriggerAfterCommit;
};

/** Starts one run of `ledger.snapshot_balances` for a Space after the transaction of a write commits. */
export async function triggerSnapshot(
  db: Db,
  spaceId: string,
  { requestId, triggerAfterCommit }: WriteHooks,
): Promise<void> {
  const date = snapshotDate(today(await timeZone(db, spaceId)), today("Etc/UTC"));
  const correlationId = `${requestId}:${crypto.randomUUID()}`;
  triggerAfterCommit(
    "ledger.snapshot_balances",
    { spaceId, date },
    { idempotencyKey: snapshotKey(spaceId, correlationId) },
  );
}
