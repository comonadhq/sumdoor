import { transactions } from "@sumdoor/db";
import { createAccount } from "@sumdoor/db/queries/accounts";
import type { Db } from "@sumdoor/db/queries/db";
import type { DomainEvent } from "@sumdoor/db/queries/events";
import { eq, sql } from "drizzle-orm";

import type { Transaction } from "../../../trpc/context";
import { jobContextIn } from "../../fx/__tests__/fx-store";
import type { ExplicitJobContext, JobLogEntry } from "../../jobs/context";
import { run as runRetrySpace } from "../jobs/retry-snapshots-space";

export const NO_SNAPSHOT = {
  baseAmountMinor: null,
  baseCurrency: null,
  fxRate: null,
  fxRateDate: null,
} as const;

export type MintedSpace = { readonly userId: string; readonly spaceId: string };

export async function mintSpace(db: Db, baseCurrency: string | null): Promise<MintedSpace> {
  const userId = crypto.randomUUID();
  await db.execute(sql`insert into auth.users (id, email)
    values (${userId}, ${`${userId}@sumdoor.localhost`})`);
  const [space] = await db.execute(sql`update public.spaces set base_currency = ${baseCurrency}
    where owner_id = ${userId} returning id`);
  return { userId, spaceId: String(space?.id) };
}

export async function mintAccount(db: Db, spaceId: string, currency: string): Promise<string> {
  const { account } = await createAccount(db, spaceId, {
    name: `Snapshot ${currency}`,
    kind: "checking",
    classification: "asset",
    currency,
  });
  return account.id;
}

export async function insertRow(
  db: Db,
  row: Pick<typeof transactions.$inferInsert, "spaceId" | "accountId" | "currency"> &
    Partial<typeof transactions.$inferInsert>,
): Promise<string> {
  const [inserted] = await db
    .insert(transactions)
    .values({ bookedDate: "2026-10-30", amountMinor: -1000, status: "posted", ...row })
    .returning({ id: transactions.id });
  if (inserted === undefined) throw new Error("expected one Transaction");
  return inserted.id;
}

export async function storedSnapshot(db: Db, id: string) {
  const [row] = await db
    .select({
      baseAmountMinor: transactions.baseAmountMinor,
      baseCurrency: transactions.baseCurrency,
      fxRate: transactions.fxRate,
      fxRateDate: transactions.fxRateDate,
    })
    .from(transactions)
    .where(eq(transactions.id, id));
  return row;
}

export type RetryRun = {
  readonly ctx: ExplicitJobContext;
  readonly events: Array<readonly [string, DomainEvent]>;
  readonly childKeys: Array<string | undefined>;
  readonly logs: JobLogEntry[];
};

export function retryRunIn(
  tx: Transaction,
  role: "sumdoor_jobs" | "sumdoor_service",
  spaces: { readonly healthy: readonly string[]; readonly failing?: readonly string[] },
): RetryRun {
  const events: RetryRun["events"] = [];
  const childKeys: RetryRun["childKeys"] = [];
  const logs: JobLogEntry[] = [];
  const ctx: ExplicitJobContext = jobContextIn(tx, role, {
    correlationId: "run_retry",
    recordEvents: (spaceId, recorded) => {
      events.push(...recorded.map((event) => [spaceId, event] as const));
    },
    triggerTask: async (taskId) => {
      throw new Error(`the retry starts no other task, and it started ${taskId}`);
    },
    triggerChildrenAndWait: async (children) => {
      const failedEntityIds: string[] = [];
      for (const { entityId, idempotencyKey } of children) {
        childKeys.push(idempotencyKey);
        if (spaces.failing?.includes(entityId)) failedEntityIds.push(entityId);
        if (spaces.healthy.includes(entityId)) await runRetrySpace({ spaceId: entityId }, ctx);
      }
      return { outcomes: [], failedEntityIds };
    },
    log: { info: (entry) => logs.push(entry), error: (entry) => logs.push(entry) },
  });
  return { ctx, events, childKeys, logs };
}
