import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";

import { ruleRuns, rules } from "../schema";
import type { Db } from "./db";

export type RuleRun = typeof ruleRuns.$inferSelect;

export async function lockRuleOrder(db: Db, spaceId: string) {
  await db.execute(sql`select pg_advisory_xact_lock(hashtextextended(${"rules:" + spaceId}, 0))`);
}

export function orderedRules(db: Db, spaceId: string) {
  return db
    .select()
    .from(rules)
    .where(and(eq(rules.spaceId, spaceId), isNull(rules.deletedAt)))
    .orderBy(asc(rules.priority), asc(rules.id));
}
export async function ruleIdExists(db: Db, spaceId: string, id: string) {
  const [row] = await db
    .select({ id: rules.id })
    .from(rules)
    .where(and(eq(rules.spaceId, spaceId), eq(rules.id, id)));
  return row !== undefined;
}
export async function ruleRunSpace(db: Db, id: string) {
  const [row] = await db
    .select({ spaceId: ruleRuns.spaceId })
    .from(ruleRuns)
    .where(eq(ruleRuns.id, id));
  return row?.spaceId;
}
export function runWhere(spaceId: string, id: string) {
  return and(eq(ruleRuns.spaceId, spaceId), eq(ruleRuns.id, id));
}
export async function findRun(db: Db, spaceId: string, id: string, lock = false) {
  const query = db.select().from(ruleRuns).where(runWhere(spaceId, id));
  const [row] = await (lock ? query.for("update") : query);
  return row;
}
export async function failRuleRun(
  db: Db,
  spaceId: string,
  id: string,
  reason: "execution_failed" | "dispatch_failed" | "cancelled" | "stale_preview" | "aborted",
) {
  await db
    .update(ruleRuns)
    .set({ status: "failed", failureCode: reason })
    .where(
      and(
        runWhere(spaceId, id),
        inArray(
          ruleRuns.status,
          reason === "dispatch_failed" ? ["pending"] : ["pending", "running"],
        ),
      ),
    );
}
