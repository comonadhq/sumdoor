import {
  activities,
  notificationDeliveries as deliveries,
  notificationSettings as cells,
} from "@sumdoor/db/schema";
import { atCapacity, channelEnabled, quietUntil } from "@sumdoor/notifications/policy";
import { requireDefinition } from "@sumdoor/notifications/registry";
import { and, asc, desc, eq, inArray, ne, or, sql } from "drizzle-orm";
import { z } from "zod";

import { doorError } from "../../api/errors";
import { today } from "../../api/today";
import { captureUnhandledException } from "../../instrument";
import type { Transaction } from "../../trpc/context";
import type { WithServiceTransaction } from "../../trpc/init";
import { readNotificationPreferences, timeZone } from "../access/read-contracts";
import { expectedBills, outstandingEssential } from "../recurring/read-contracts";
import { dueEmailLeader, MAX_ATTEMPTS } from "./jobs";
import { type EmailConfig, type Outcome, stale, transmit } from "./transport";
import { canUnsubscribe, currentSubscriptionKeyVersion } from "./unsubscribe";

class EmailDeliveryCapError extends Error {
  override readonly name = "EmailDeliveryCapError";
}

const exportPayload = z.object({
  jobId: z.uuid(),
  signedUrlExpiresAt: z.iso.datetime({ offset: true }).optional(),
});
const email = z.email();
const reminder = z.object({ occurrenceId: z.guid(), dueDate: z.iso.date(), source: z.string() });
const miss = z.object({ seriesId: z.guid(), expectedDate: z.iso.date() });

type Claim = typeof deliveries.$inferSelect;
type Mail = Parameters<typeof transmit>[1];
type NoSend = { outcome: Extract<Outcome, { status: "skipped" | "failed" }> };
type Decision = { mail: Omit<Mail, "firstAttemptAt"> } | NoSend;

async function capped(db: Transaction, leader: Claim, type: string, at: number) {
  const previous = await db
    .select({ sentAt: deliveries.sentAt })
    .from(deliveries)
    .where(
      and(
        eq(deliveries.spaceId, leader.spaceId),
        eq(deliveries.channel, "email"),
        ne(deliveries.id, leader.id),
        or(
          eq(deliveries.status, "sending"),
          sql`${deliveries.sentAt} > now() - interval '24 hours'`,
        ),
      ),
    );
  const send = { spaceId: leader.spaceId, channel: leader.channel, at };
  return atCapacity(
    requireDefinition(type),
    send,
    previous.map((row) => ({
      ...send,
      at: row.sentAt ? Math.min(at, Date.parse(row.sentAt)) : at,
    })),
  );
}

type GroupRow = Pick<typeof activities.$inferSelect, "type" | "payload"> & {
  id: string;
  activityId: string;
};

async function freezeGroup(
  db: Transaction,
  leader: Claim,
  group: GroupRow[],
  kept: GroupRow[],
  disabled: ReadonlySet<string>,
) {
  const first = kept[0];
  if (!first || group.length === kept.length) return;
  const surviving = new Set(kept.map((row) => row.id));
  const reasonFor = (id: string) => (disabled.has(id) ? "setting_off" : "resolved");
  const skipped = { status: "skipped", combinedIntoId: null, finishedAt: sql`now()` } as const;
  for (const reason of ["setting_off", "resolved"] as const) {
    const ids = group
      .filter(({ id }) => id !== leader.id && !surviving.has(id) && reasonFor(id) === reason)
      .map(({ id }) => id);
    if (ids.length)
      await db
        .update(deliveries)
        .set({ ...skipped, reason })
        .where(inArray(deliveries.id, ids));
  }
  if (first.id === leader.id) return;
  const reason = reasonFor(leader.id);
  await db
    .update(deliveries)
    .set({ ...skipped, reason, activityId: null })
    .where(eq(deliveries.id, first.id));
  await db
    .update(deliveries)
    .set({ activityId: first.activityId })
    .where(eq(deliveries.id, leader.id));
  await db
    .update(deliveries)
    .set({ activityId: leader.activityId })
    .where(eq(deliveries.id, first.id));
}

async function selectGroup(
  db: Transaction,
  leader: Claim,
  group: GroupRow[],
  now: number,
  preferences: Awaited<ReturnType<typeof readNotificationPreferences>>,
): Promise<{ kept: GroupRow[]; disabled: Set<string> } | NoSend> {
  const { spaceId } = leader;
  if (!preferences) return { outcome: { status: "skipped", reason: "resolved" } };
  const frozen = leader.firstAttemptAt !== null;
  const overrides = await db
    .select()
    .from(cells)
    .where(and(eq(cells.spaceId, spaceId), eq(cells.channel, "email")));
  const kept: GroupRow[] = [];
  const disabled = new Set<string>();
  const due = new Map<string, Map<string, Awaited<ReturnType<typeof expectedBills>>[number]>>();
  let asOf: string | undefined;
  for (const item of group) {
    const { type, payload } = item;
    const row = requireDefinition(type);
    if (
      !channelEnabled(
        row,
        "email",
        overrides.filter((cell) => cell.type === type),
      )
    ) {
      if (frozen) return { outcome: { status: "skipped", reason: "setting_off" } };
      disabled.add(item.id);
      continue;
    }
    if (preferences.email_paused && row.class !== "legal")
      return { outcome: { status: "skipped", reason: "paused" } };
    if (frozen) continue;
    const facts = z.record(z.string(), z.unknown()).parse(payload);
    if (row.event === "bill.due_soon") {
      const notice = reminder.safeParse(facts);
      if (!notice.success) continue;
      const { dueDate, occurrenceId } = notice.data;
      asOf ??= today(await timeZone(db, spaceId));
      if (dueDate < asOf) continue;
      let byId = due.get(dueDate);
      if (!byId) {
        const bills = await expectedBills(db, spaceId, { dueDate });
        byId = new Map(bills.map((bill) => [bill.id, bill]));
        due.set(dueDate, byId);
      }
      const current = byId.get(occurrenceId);
      if (
        !current ||
        current.source !== notice.data.source ||
        !row.stillRelevant?.({
          dueDate: notice.data.dueDate,
          expectedDate: current.expectedDate,
          status: current.status,
        })
      )
        continue;
    } else if (row.event === "series.missed") {
      const notice = miss.safeParse(facts);
      if (
        !notice.success ||
        !(await outstandingEssential(db, spaceId, notice.data.seriesId, notice.data.expectedDate))
      )
        continue;
    } else if (row.stillRelevant && !row.stillRelevant(facts)) continue;
    kept.push(item);
  }
  if (frozen) return { kept: group, disabled };
  const first = kept[0];
  if (!first)
    return { outcome: { status: "skipped", reason: disabled.size ? "setting_off" : "resolved" } };
  if (await capped(db, leader, first.type, now))
    return { outcome: { status: "skipped", reason: "cap" } };
  return { kept, disabled };
}

async function evaluate(
  db: Transaction,
  leader: Claim,
  now: number,
  preferences: Awaited<ReturnType<typeof readNotificationPreferences>>,
): Promise<Decision> {
  const { id, spaceId, firstAttemptAt, detail } = leader;
  if (firstAttemptAt && stale(firstAttemptAt, now))
    return { outcome: { status: "failed", reason: "stale" } };
  const group = await db
    .select({
      id: deliveries.id,
      activityId: activities.id,
      type: activities.type,
      payload: activities.payload,
    })
    .from(deliveries)
    .innerJoin(activities, eq(activities.id, deliveries.activityId))
    .where(
      and(
        eq(deliveries.spaceId, spaceId),
        or(eq(deliveries.id, id), eq(deliveries.combinedIntoId, id)),
      ),
    )
    .orderBy(desc(sql`${deliveries.id} = ${id}`), asc(deliveries.id));
  if (!group.length) return { outcome: { status: "skipped", reason: "resolved" } };
  const selection = await selectGroup(db, leader, group, now, preferences);
  if ("outcome" in selection) return selection;
  const notices = [];
  for (const { type, payload } of selection.kept) {
    if (type === "export_completed") {
      const data = exportPayload.safeParse(payload);
      if (
        !data.success ||
        (firstAttemptAt === null &&
          data.data.signedUrlExpiresAt &&
          Date.parse(data.data.signedUrlExpiresAt) <= now)
      )
        return { outcome: { status: "skipped", reason: "resolved" } };
      notices.push({ type, jobId: data.data.jobId });
    } else notices.push({ type });
  }
  const [address] = await db.execute(sql`select private.user_email(${spaceId}) as email`);
  const to = email.safeParse(address?.email);
  if (!to.success) return { outcome: { status: "skipped", reason: "suppressed" } };
  if (firstAttemptAt === null)
    await freezeGroup(db, leader, group, selection.kept, selection.disabled);
  return { mail: { deliveryId: id, spaceId, notices, detail, to: to.data } };
}

async function claim(db: Transaction, id: string, env: EmailConfig) {
  const [candidate] = await db
    .select({ leader: deliveries, type: activities.type })
    .from(deliveries)
    .innerJoin(activities, eq(activities.id, deliveries.activityId))
    .where(and(eq(deliveries.id, id), dueEmailLeader()))
    .for("update", { of: deliveries });
  if (!candidate) return null;
  const { leader, type } = candidate;
  const { spaceId, firstAttemptAt: first, attempts } = leader;
  await db.execute(sql`select pg_advisory_xact_lock(hashtextextended(${spaceId} || ':email',0))`);
  const now = Date.now();
  if (attempts >= MAX_ATTEMPTS) {
    const reason = first && stale(first, now) ? "stale" : "provider_5xx";
    await db
      .update(deliveries)
      .set({ status: "failed", reason, finishedAt: sql`now()` })
      .where(eq(deliveries.id, id));
    return null;
  }
  const preferences = await readNotificationPreferences(db, spaceId);
  if (
    preferences &&
    requireDefinition(type).class !== "security" &&
    (!first || !stale(first, now))
  ) {
    const release = quietUntil(
      now,
      (await timeZone(db, spaceId)) ?? "Etc/UTC",
      preferences.quiet_hours,
    );
    if (release > now) {
      await db
        .update(deliveries)
        .set({
          status: "held",
          reason: "quiet_hours",
          scheduledFor: new Date(release).toISOString(),
        })
        .where(eq(deliveries.id, id));
      return null;
    }
  }
  const decision = await evaluate(db, leader, now, preferences);
  if ("outcome" in decision) {
    const { status, reason } = decision.outcome;
    await db
      .update(deliveries)
      .set({ status, reason, finishedAt: sql`now()` })
      .where(eq(deliveries.id, id));
    return { outcome: decision.outcome, spaceId };
  }
  const plannedKeyVersion =
    first === null && decision.mail.notices.every(({ type }) => canUnsubscribe(type))
      ? currentSubscriptionKeyVersion(env.SUMDOOR_EMAIL_LINK_SECRET)
      : leader.linkKeyVersion;
  const [reservation] = await db
    .update(deliveries)
    .set({
      status: "sending",
      reason: null,
      combineKey: null,
      attempts: sql`${deliveries.attempts}+1`,
      firstAttemptAt: sql`coalesce(${deliveries.firstAttemptAt},clock_timestamp())`,
      linkKeyVersion: plannedKeyVersion,
      scheduledFor: sql`clock_timestamp()+interval '5 minutes'`,
    })
    .where(eq(deliveries.id, id))
    .returning({
      attempt: deliveries.attempts,
      firstAttemptAt: deliveries.firstAttemptAt,
      linkKeyVersion: deliveries.linkKeyVersion,
    });
  if (!reservation?.firstAttemptAt) throw new Error("Missing email claim");
  return {
    attempt: reservation.attempt,
    mail: {
      ...decision.mail,
      firstAttemptAt: reservation.firstAttemptAt,
      linkKeyVersion: reservation.linkKeyVersion,
    },
  };
}

async function finish(db: Transaction, id: string, attempt: number, outcome: Outcome) {
  const terminal = outcome.status !== "pending";
  const accepted = outcome.status === "sent";
  await db
    .update(deliveries)
    .set({
      status: outcome.status,
      reason: accepted ? null : outcome.reason,
      providerMessageId: accepted ? outcome.providerMessageId : null,
      sentAt: accepted ? sql`now()` : null,
      finishedAt: terminal ? sql`now()` : null,
      scheduledFor: terminal ? undefined : sql`now()`,
    })
    .where(
      and(
        eq(deliveries.id, id),
        eq(deliveries.status, "sending"),
        eq(deliveries.attempts, attempt),
      ),
    );
}

type AttemptResult = { readonly outcome: Outcome; readonly attempt: number };

export function settleAttempt({ outcome, attempt }: AttemptResult): Outcome {
  if (outcome.status === "pending" && attempt >= MAX_ATTEMPTS)
    return { status: "failed", reason: outcome.reason };
  return outcome;
}

export async function send(
  deliveryId: string,
  transaction: WithServiceTransaction,
  env: EmailConfig,
) {
  const work = await transaction((db) => claim(db, deliveryId, env));
  if (!work) return;
  if (work.outcome) {
    if (work.outcome.reason === "cap")
      captureUnhandledException(new EmailDeliveryCapError(), {
        requestId: deliveryId,
        spaceId: work.spaceId,
      });
    return;
  }
  const { attempt, mail } = work;
  const outcome = settleAttempt({ attempt, outcome: await transmit(env, mail) });
  await transaction((db) => finish(db, deliveryId, attempt, outcome));
  if (outcome.status === "pending")
    throw doorError({ code: "SERVICE_UNAVAILABLE", reason: outcome.reason });
}
