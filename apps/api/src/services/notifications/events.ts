import { createHash } from "node:crypto";

import type { Db } from "@sumdoor/db/queries/db";
import { activities, notificationSettings } from "@sumdoor/db/schema";
import {
  type ActivityBand,
  type ActivityDoor,
  LANE_A_ACTIVITY_TYPES,
  LANE_B_ACTIVITY_TYPES,
} from "@sumdoor/db/vocabularies";
import { deliveryPlans, isNews, noticeKey, type NoticeSource } from "@sumdoor/notifications/policy";
import { requireDefinition } from "@sumdoor/notifications/registry";
import type { Scope } from "@sumdoor/permissions/scopes";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";

import type { DoorError } from "../../api/errors";
import type { TriggerAfterCommit } from "../../trpc/init";
import { readNotificationPreferences, spaceOwnerId, timeZone } from "../access/read-contracts";
import type { DomainEvent as LedgerEvent, JsonObject } from "../ledger/events";
import {
  type ActivityConsumer,
  type ActivitySpec,
  type AuditPriority,
  type ConsumerInlineRuntime,
  type ConsumerInput,
  defaultActivityRegistry,
  type EventRegistration,
  type NotifyPriority,
  POSTED_EVENT,
  type RegisteredEvent,
} from "./registry";

type DomainEvent = LedgerEvent & {
  readonly noticeSource?: NoticeSource;
  readonly auditId?: string;
};

export type {
  ActivityConsumer,
  ActivitySpec,
  AuditPriority,
  ConsumerInlineRuntime,
  ConsumerInput,
  DomainEvent,
  EventRegistration,
  JsonObject,
  NotifyPriority,
};

export type ActivityActor =
  | { readonly actorKind: "user" | "agent"; readonly actorId: string }
  | { readonly actorKind: "platform" | "system"; readonly actorId?: null };

export type ActivityEnvelope = ActivityActor & {
  readonly spaceId: string;
  readonly door: ActivityDoor | null;
  readonly correlationId: string;
};

export type EmitNoticeInput = ActivityEnvelope & {
  readonly source?: NoticeSource;
  readonly type: string;
  readonly priority: NotifyPriority;
  readonly dedupKey: string;
  readonly payload: JsonObject;
  readonly undo?: null;
  readonly groupId?: string | null;
};

export type EmittedActivity =
  | {
      readonly written: true;
      readonly activityId: string;
      readonly band: ActivityBand;
      readonly type: string;
      readonly dedupKey: string;
    }
  | {
      readonly written: false;
      readonly activityId: null;
      readonly band: ActivityBand;
      readonly type: string;
      readonly dedupKey: string;
    };

export class UnregisteredActivityEventError extends Error {
  override readonly name = "UnregisteredActivityEventError";

  constructor(readonly event: string) {
    super(`activities: event "${event}" is not registered`);
  }
}

export class DuplicateActivityEventError extends Error {
  override readonly name = "DuplicateActivityEventError";

  constructor(
    readonly band: ActivityBand,
    readonly type: string,
    readonly dedupKey: string,
  ) {
    super(
      `activities: duplicate ${band} activity "${type}" for key "${dedupKey}" in one emit() call`,
    );
  }
}

export class ActivityValidationError extends Error {
  override readonly name = "ActivityValidationError";
}

export class SpaceAccessError extends Error {
  override readonly name = "SpaceAccessError";

  constructor(readonly spaceId: string) {
    super(`activities: Space "${spaceId}" is not accessible for the current role`);
  }
}

/** Joins idempotency key parts injectively by percent-encoding each non-blank part and joining with `:`. */
export function joinDedupKey(parts: readonly [string, ...string[]]): string {
  if (parts.length === 0) {
    throw new ActivityValidationError("activities: dedup key requires at least one part");
  }
  const encoded: string[] = [];
  for (const part of parts) {
    if (part.trim() === "") {
      throw new ActivityValidationError("activities: dedup key parts must be non-blank");
    }
    encoded.push(encodeURIComponent(part));
  }
  return encoded.join(":");
}

function validateEnvelope(envelope: ActivityEnvelope): string | null {
  if (envelope.spaceId.trim() === "") {
    throw new ActivityValidationError("activities: spaceId must be non-blank");
  }
  if (envelope.correlationId.trim() === "") {
    throw new ActivityValidationError("activities: correlationId must be non-blank");
  }
  switch (envelope.actorKind) {
    case "user":
    case "agent":
      if (envelope.actorId.trim() === "") {
        throw new ActivityValidationError(
          `activities: actorKind "${envelope.actorKind}" requires a non-blank actorId`,
        );
      }
      return envelope.actorId;
    case "platform":
    case "system":
      if (envelope.actorId !== undefined && envelope.actorId !== null) {
        throw new ActivityValidationError(
          `activities: actorKind "${envelope.actorKind}" must not carry an actorId`,
        );
      }
      return null;
    default: {
      const exhaustive: never = envelope;
      throw new ActivityValidationError(`activities: unsupported actorKind ${String(exhaustive)}`);
    }
  }
}

function normalizeOptionalGroupId(groupId: string | null | undefined): string | null {
  if (groupId === undefined || groupId === null) return null;
  if (groupId.trim() === "") {
    throw new ActivityValidationError("activities: groupId must be null or non-blank");
  }
  return groupId;
}

/** Registers a bounded context's domain events and their Activity rows against its lane's activity-type tuple (ADR 0019 D1). */
export function registerActivityEvents<const T extends readonly [string, ...string[]]>(
  activityTypes: T,
  registrations: readonly EventRegistration<T[number]>[],
): void {
  defaultActivityRegistry.register(activityTypes, registrations);
}

registerActivityEvents(LANE_A_ACTIVITY_TYPES, [
  {
    event: "activity.undone",
    activities: [{ type: "activity_undone", band: "audit", priority: 4 }],
  },
]);

registerActivityEvents(LANE_B_ACTIVITY_TYPES, [
  {
    event: "notification.marked_read",
    includeCorrelationIdInKey: true,
    activities: [{ type: "notification_marked_read", band: "audit", priority: 4 }],
  },
  {
    event: "notification.preferences_changed",
    includeCorrelationIdInKey: true,
    activities: [{ type: "notification_preferences_changed", band: "audit", priority: 4 }],
  },
  {
    event: "notification.settings_changed",
    includeCorrelationIdInKey: true,
    activities: [{ type: "notification_settings_changed", band: "audit", priority: 4 }],
  },
]);

export type UndoHooks = {
  readonly inboxWriters?: import("../ledger/read-contracts").InboxWriters;
  readonly requestId: string;
  readonly triggerAfterCommit: TriggerAfterCommit;
};
type InverseResult =
  | { ok: true; events: readonly (DomainEvent & { undo: null })[] }
  | { ok: false; refusal: DoorError };

type ConfirmUndo = (effect: string) => void;

export interface UndoHandler {
  readonly requiredScope: Scope;
  readonly prepare: (
    source: unknown,
  ) =>
    | null
    | ((db: Db, spaceId: string, hooks: UndoHooks, confirm: ConfirmUndo) => Promise<InverseResult>);
}

export const CREATION_DIGEST = z.hash("sha256");

/** Binds undo to a newly created row without copying its contents into the Activity. */
export function creationDigest(row: object): string {
  const fields = Object.entries(row).sort(([left], [right]) =>
    left < right ? -1 : left > right ? 1 : 0,
  );
  return createHash("sha256").update(JSON.stringify(fields)).digest("hex");
}

export function defineUndo<T, P>(handler: {
  requiredScope: Scope;
  schema: z.ZodType<T>;
  effect: (change: T) => string;
  check: (
    db: Db,
    spaceId: string,
    change: T,
  ) => Promise<{ ok: true; prepared: P } | { ok: false; refusal: DoorError }>;
  inverse: (
    db: Db,
    spaceId: string,
    change: T,
    hooks: UndoHooks,
    prepared: P,
  ) => Promise<InverseResult>;
}): UndoHandler {
  return {
    requiredScope: handler.requiredScope,
    prepare(source) {
      const parsed = handler.schema.safeParse(source);
      if (!parsed.success) return null;
      return async (db, spaceId, hooks, confirm) => {
        const checked = await handler.check(db, spaceId, parsed.data);
        if (!checked.ok) return checked;
        confirm(handler.effect(parsed.data));
        return handler.inverse(db, spaceId, parsed.data, hooks, checked.prepared);
      };
    },
  };
}

export const registerActivityConsumer = defaultActivityRegistry.registerConsumer;

function eventKey(registration: RegisteredEvent, envelope: ActivityEnvelope, event: DomainEvent) {
  return joinDedupKey(
    registration.includeCorrelationIdInKey
      ? [...event.keyParts, envelope.correlationId]
      : event.keyParts,
  );
}

export type ConsumerFailure = {
  readonly eventName: string;
  readonly consumerId: string;
  readonly spaceId: string;
  readonly correlationId: string;
  readonly idempotencyKey: string;
};

export class ActivityConsumerFailureError extends Error {
  override readonly name = "ActivityConsumerFailureError";
  readonly failures: readonly (Omit<ConsumerFailure, "eventName"> & { readonly event: string })[];

  constructor(failures: readonly ConsumerFailure[]) {
    super("Activity consumer failed");
    this.failures = failures.map(
      ({ consumerId, eventName, spaceId, correlationId, idempotencyKey }) => ({
        consumerId,
        event: eventName,
        spaceId,
        correlationId,
        idempotencyKey,
      }),
    );
  }
}

async function runConsumer(
  consumer: ActivityConsumer,
  input: ConsumerInput,
  runtime: ConsumerInlineRuntime,
): Promise<void> {
  switch (consumer.kind) {
    case "inline":
      return consumer.run(input, runtime);
    case "task": {
      const summary = await runtime.triggerChildrenAndWait([
        {
          id: consumer.id,
          entityId: input.envelope.spaceId,
          idempotencyKey: input.idempotencyKey,
          payload: consumer.payload(input),
        },
      ]);
      if (!summary.outcomes[0]?.ok) throw new Error("Consumer task did not succeed");
      return;
    }
    default: {
      const exhaustive: never = consumer;
      return exhaustive;
    }
  }
}

/** Runs registered consumers only after the producer commits (ADR 0005 D2, D4, DS-315). */
export async function dispatchConsumers(
  envelope: ActivityEnvelope,
  events: readonly DomainEvent[],
  runtime: ConsumerInlineRuntime,
): Promise<readonly ConsumerFailure[]> {
  const failures: ConsumerFailure[] = [];
  for (const event of events) {
    const consumers = defaultActivityRegistry.consumersFor(event.event);
    if (consumers.length === 0) continue;
    const registration = defaultActivityRegistry.get(event.event);
    if (!registration) throw new UnregisteredActivityEventError(event.event);
    const key = eventKey(registration, envelope, event);
    const digest = createHash("sha256")
      .update(JSON.stringify([event.event, key]))
      .digest("hex");
    for (const consumer of consumers) {
      const idempotencyKey = `${consumer.id}:${envelope.spaceId}:${digest}`;
      try {
        await runConsumer(consumer, { envelope, event, idempotencyKey }, runtime);
      } catch {
        const ids = {
          eventName: event.event,
          consumerId: consumer.id,
          spaceId: envelope.spaceId,
          correlationId: envelope.correlationId,
          idempotencyKey,
        };
        failures.push(ids);
        runtime.log.error({ event: "activity_consumer_failed", ids });
        if (event.event === POSTED_EVENT) break;
      }
    }
  }
  return failures;
}

/** Writes one notify-band Activity into the caller's transaction, resolving the Space's owner (ADR 0019 D1, D5). */
export async function emitNotice(db: Db, input: EmitNoticeInput): Promise<EmittedActivity> {
  const actorId = validateEnvelope(input);
  if (input.type.trim() === "") {
    throw new ActivityValidationError("activities: notice type must be non-blank");
  }
  if (input.dedupKey.trim() === "") {
    throw new ActivityValidationError("activities: notice dedupKey must be non-blank");
  }
  if (!Number.isInteger(input.priority) || input.priority < 1 || input.priority > 3) {
    throw new ActivityValidationError(
      `activities: notify priority must be 1, 2 or 3, got ${String(input.priority)}`,
    );
  }
  const definition = requireDefinition(input.type);
  if (definition.priority !== input.priority)
    throw new ActivityValidationError("Notice priority does not match the matrix");
  const groupId = normalizeOptionalGroupId(input.groupId);

  const ownerId = await spaceOwnerId(db, input.spaceId);
  if (ownerId === null) {
    throw new SpaceAccessError(input.spaceId);
  }

  const zone = (await timeZone(db, input.spaceId)) ?? "Etc/UTC";
  const at = Date.now();
  const dedupKey = noticeKey(definition, input.dedupKey, input.payload, at, zone);
  const unwritten = {
    written: false,
    activityId: null,
    band: "notify",
    type: input.type,
    dedupKey,
  } as const;
  if (!isNews(input.type, input.source, at, zone)) return unwritten;

  const inserted = await db
    .insert(activities)
    .values({
      spaceId: input.spaceId,
      type: input.type,
      band: "notify",
      priority: input.priority,
      actorKind: input.actorKind,
      actorId,
      door: input.door,
      payload: input.payload,
      undo: null,
      status: "unread",
      groupId,
      dedupKey,
      correlationId: input.correlationId,
      userId: ownerId,
    })
    .onConflictDoNothing({
      target: [activities.spaceId, activities.type, activities.dedupKey],
      where: sql`${activities.band} = 'notify'`,
    })
    .returning({ id: activities.id });

  const [row] = inserted;
  if (row === undefined) return unwritten;

  const preferences = await readNotificationPreferences(db, input.spaceId);
  if (preferences === null) throw new SpaceAccessError(input.spaceId);
  const overrides = await db
    .select({ channel: notificationSettings.channel, enabled: notificationSettings.enabled })
    .from(notificationSettings)
    .where(
      and(
        eq(notificationSettings.spaceId, input.spaceId),
        eq(notificationSettings.type, input.type),
      ),
    );
  for (const plan of deliveryPlans(definition, {
    ...input,
    preferences,
    overrides,
    at,
    timeZone: zone,
  })) {
    await db.execute(sql`select private.enqueue_deliveries(
      ${input.spaceId}, ${row.id}, ${plan.channel}, ${plan.combineKey},
      ${plan.status}, ${plan.reason}, ${new Date(plan.scheduledFor).toISOString()}, ${plan.detail}
    )`);
  }
  return {
    written: true,
    activityId: row.id,
    band: "notify",
    type: input.type,
    dedupKey,
  };
}

type PlannedActivity = {
  readonly dedupKey: string;
  readonly payload: JsonObject;
  readonly groupId: string | null;
} & (
  | (Extract<ActivitySpec, { band: "audit" }> & {
      readonly auditId: string | undefined;
      readonly undo: JsonObject | null;
    })
  | (Extract<ActivitySpec, { band: "notify" }> & {
      readonly undo: null;
      readonly source?: NoticeSource;
    })
);

function planActivities(
  envelope: ActivityEnvelope,
  events: readonly DomainEvent[],
): { readonly actorId: string | null; readonly planned: readonly PlannedActivity[] } {
  const actorId = validateEnvelope(envelope);
  const planned: PlannedActivity[] = [];
  const seenKeys = new Set<string>();

  for (const domainEvent of events) {
    const registration = defaultActivityRegistry.get(domainEvent.event);
    if (registration === undefined) {
      throw new UnregisteredActivityEventError(domainEvent.event);
    }
    const dedupKey = eventKey(registration, envelope, domainEvent);
    const groupId = normalizeOptionalGroupId(domainEvent.groupId);
    const undo = domainEvent.undo ?? null;
    if (undo !== null) {
      const audit = registration.activities.find((spec) => spec.band === "audit");
      if (!audit || !defaultActivityRegistry.handlerFor(audit.type, registration.event)) {
        throw new ActivityValidationError(
          `Missing undo handler for ${audit?.type ?? registration.activities[0].type}`,
        );
      }
    }

    const data = { dedupKey, payload: domainEvent.payload, groupId };
    for (const spec of registration.activities) {
      if (spec.band === "notify" && spec.when && !spec.when(domainEvent.payload)) continue;
      const batchKey = `${spec.band}\u001f${spec.type}\u001f${dedupKey}`;
      if (seenKeys.has(batchKey)) {
        throw new DuplicateActivityEventError(spec.band, spec.type, dedupKey);
      }
      seenKeys.add(batchKey);
      planned.push(
        spec.band === "audit"
          ? { ...spec, ...data, undo, auditId: domainEvent.auditId }
          : {
              ...spec,
              ...data,
              undo: null,
              ...(domainEvent.noticeSource && { source: domainEvent.noticeSource }),
            },
      );
    }
  }
  return { actorId, planned };
}

/** Throws what `emit()` would refuse before it writes, so a producer fails inside its own transaction (ADR 0006 D6). */
export function assertEmittable(envelope: ActivityEnvelope, events: readonly DomainEvent[]): void {
  planActivities(envelope, events);
}

export function deferredNotices(
  envelope: ActivityEnvelope,
  events: readonly DomainEvent[],
): EmitNoticeInput[] {
  return planActivities(envelope, events).planned.flatMap((item) =>
    item.band === "notify" ? [{ ...envelope, ...item }] : [],
  );
}

/** Writes Activities in the caller's transaction. The returned EmittedActivity[] excludes deferred notices. */
export async function emit(
  db: Db,
  envelope: ActivityEnvelope,
  events: readonly DomainEvent[],
  deferNotice?: (notice: EmitNoticeInput) => void,
): Promise<readonly EmittedActivity[]> {
  const { actorId, planned } = planActivities(envelope, events);
  const results: EmittedActivity[] = [];
  for (const item of planned) {
    switch (item.band) {
      case "notify": {
        const notice: EmitNoticeInput = {
          ...envelope,
          ...(item.source && { source: item.source }),
          type: item.type,
          priority: item.priority,
          dedupKey: item.dedupKey,
          payload: item.payload,
          undo: item.undo,
          groupId: item.groupId,
        };
        if (deferNotice) deferNotice(notice);
        else results.push(await emitNotice(db, notice));
        break;
      }
      case "audit": {
        const inserted = await db
          .insert(activities)
          .values({
            id: item.auditId,
            spaceId: envelope.spaceId,
            type: item.type,
            band: "audit",
            priority: item.priority,
            actorKind: envelope.actorKind,
            actorId,
            door: envelope.door,
            payload: item.payload,
            undo: item.undo,
            status: null,
            groupId: item.groupId,
            dedupKey: item.dedupKey,
            correlationId: envelope.correlationId,
            userId: null,
          })
          .onConflictDoNothing({
            target: [
              activities.spaceId,
              activities.type,
              activities.dedupKey,
              activities.correlationId,
            ],
            where: sql`${activities.band} = 'audit'`,
          })
          .returning({ id: activities.id });

        const [row] = inserted;
        if (row === undefined) {
          results.push({
            written: false,
            activityId: null,
            band: "audit",
            type: item.type,
            dedupKey: item.dedupKey,
          });
        } else {
          results.push({
            written: true,
            activityId: row.id,
            band: "audit",
            type: item.type,
            dedupKey: item.dedupKey,
          });
        }
        break;
      }
      default: {
        const exhaustive: never = item;
        throw new ActivityValidationError(`activities: unsupported band ${String(exhaustive)}`);
      }
    }
  }

  return results;
}

export function postedSource({ envelope: { spaceId }, event: { payload } }: ConsumerInput) {
  const { transactionId, importBatchId, syncRunId, postedIds } = payload;
  if (
    [transactionId, importBatchId, syncRunId].filter((id) => id !== undefined).length > 1 ||
    payload.to !== undefined
  )
    throw new Error("Ambiguous posted Transaction source");
  if (importBatchId !== undefined)
    return { spaceId, importBatchId: z.string().parse(importBatchId) };
  if (syncRunId !== undefined) return { spaceId, syncRunId: z.string().parse(syncRunId) };
  return {
    spaceId,
    transactionId:
      transactionId === undefined
        ? z.tuple([z.string()]).parse(postedIds)[0]
        : z.string().parse(transactionId),
  };
}
