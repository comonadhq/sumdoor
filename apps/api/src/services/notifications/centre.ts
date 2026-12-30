import type { Db } from "@sumdoor/db/queries/db";
import { activities } from "@sumdoor/db/schema";
import { NOTIFICATION_DEFINITIONS, requireDefinition } from "@sumdoor/notifications/registry";
import type { Scope } from "@sumdoor/permissions/scopes";
import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";

import { completedTransactionExports, descriptorsByIds } from "../ledger/read-contracts";
import { notifyRows } from "./read-contracts";

const definitions = [...NOTIFICATION_DEFINITIONS.values()];
const notice = z.object({
  activityId: z.uuid(),
  status: z.enum(["unread", "read"]),
  createdAt: z.iso.datetime(),
  copyKey: z.enum(definitions.map((row) => row.copyKey.title)),
  bodyKey: z.enum(definitions.map((row) => row.copyKey.body)),
  detail: z
    .object({
      href: z.string(),
      actionKey: z.enum(definitions.map((row) => row.copyKey.action)),
      description: z.string().optional(),
    })
    .optional(),
});
export const CENTRE = z.object({
  unreadCount: z.int().nonnegative(),
  groups: z.array(z.object({ notices: z.array(notice) })),
});
export const MARK_READ = z.strictObject({ activityIds: z.array(z.uuid()).min(1) });
export const MARKED = z.object({ activityIds: z.array(z.uuid()) });

const destinations = new Map([
  ["bill_due", "/calendar"],
  ["invoice_due", "/calendar"],
  ["series_amount_changed", "/recurring"],
  ["series_account_changed", "/recurring"],
  ["series_missed", "/recurring"],
  ["transaction_needs_review", "/transactions?view=review"],
  ["duplicate_found", "/transactions?view=review"],
  ["import_completed", "/transactions"],
  ["merchant_approved", "/transactions"],
  ["merchant_rejected", "/transactions"],
  ["api_key_created", "/settings/developer"],
  ["oauth_client_authorised", "/settings/developer"],
  ["base_currency_changed", "/settings"],
  ["base_currency_recomputed", "/accounts"],
  ["receipt_match_suggested", "/inbox"],
  ["receipt_matched", "/inbox"],
  ["inbox_address_rotated", "/inbox"],
]);

export async function listNotices(db: Db, spaceId: string, permitted: (scope: Scope) => boolean) {
  const rows = await notifyRows(db, spaceId);
  const projected = rows.map((row) => {
    const definition = requireDefinition(row.type);
    const allowed = permitted(definition.entityScope);
    const id =
      allowed && row.type === "transaction_needs_review"
        ? z.uuid().safeParse(row.transactionId).data
        : undefined;
    const job =
      allowed && row.type === "export_completed" ? z.uuid().safeParse(row.jobId).data : undefined;
    return {
      row,
      copy: definition.copyKey,
      link: allowed ? destinations.get(row.type) : undefined,
      id,
      job,
    };
  });
  const ids = projected.flatMap(({ id }) => (id ? [id] : []));
  const jobs = projected.flatMap(({ job }) => (job ? [job] : []));
  const completed = jobs.length
    ? await completedTransactionExports(db, spaceId, jobs)
    : new Set<string>();
  const descriptions = new Map(
    (ids.length ? await descriptorsByIds(db, spaceId, ids) : []).map((row) => [
      row.id,
      row.counterpartyName ?? row.rawDescription,
    ]),
  );
  const groups = new Map<string, z.output<typeof notice>[]>();
  let unreadCount = 0;
  for (const { row, copy, link, id, job } of projected) {
    const href = job && completed.has(job) ? "/transactions?sheet=export&id=" + job : link;
    const { activityId, status, createdAt } = row;
    if (status === null) throw new Error("A notice needs a status");
    if (status === "unread") unreadCount++;
    const description = id && descriptions.get(id);
    const key = row.group === null ? "single:" + activityId : "group:" + row.group;
    const notices = groups.get(key) ?? [];
    notices.push({
      activityId,
      status,
      createdAt: new Date(createdAt).toISOString(),
      copyKey: copy.title,
      bodyKey: copy.body,
      ...(href
        ? { detail: { href, actionKey: copy.action, ...(description ? { description } : {}) } }
        : {}),
    });
    groups.set(key, notices);
  }
  return { unreadCount, groups: Array.from(groups.values(), (notices) => ({ notices })) };
}

export async function markRead(db: Db, spaceId: string, ids: string[]) {
  const unique = [...new Set(ids.map((id) => id.toLowerCase()))];
  const target = and(
    eq(activities.spaceId, spaceId),
    eq(activities.band, "notify"),
    inArray(activities.id, unique),
  );
  const found = await db
    .select({ id: activities.id })
    .from(activities)
    .where(target)
    .orderBy(activities.id)
    .for("no key update");
  if (found.length !== unique.length) return null;
  const changed = await db
    .update(activities)
    .set({ status: "read" })
    .where(and(target, eq(activities.status, "unread")))
    .returning({ id: activities.id });
  const changedIds = new Set(changed.map((row) => row.id));
  return unique.filter((id) => changedIds.has(id));
}
