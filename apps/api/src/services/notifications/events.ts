import type { Db } from "@sumdoor/db/queries/db";
import type { DomainEvent, JsonObject } from "@sumdoor/db/queries/events";
import { activities, spaces } from "@sumdoor/db/schema";
import type { ActivityBand, ActivityDoor } from "@sumdoor/db/vocabularies";
import { eq, sql } from "drizzle-orm";

import {
  type ActivitySpec,
  type AuditPriority,
  defaultActivityRegistry,
  type EventRegistration,
  type NotifyPriority,
} from "./registry";

export type {
  ActivitySpec,
  AuditPriority,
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
  readonly type: string;
  readonly priority: NotifyPriority;
  readonly dedupKey: string;
  readonly payload: JsonObject;
  readonly undo?: JsonObject | null;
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
  const groupId = normalizeOptionalGroupId(input.groupId);

  const [space] = await db
    .select({ ownerId: spaces.ownerId })
    .from(spaces)
    .where(eq(spaces.id, input.spaceId))
    .limit(1);
  if (space === undefined) {
    throw new SpaceAccessError(input.spaceId);
  }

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
      undo: input.undo ?? null,
      status: "unread",
      groupId,
      dedupKey: input.dedupKey,
      correlationId: input.correlationId,
      userId: space.ownerId,
    })
    .onConflictDoNothing({
      target: [activities.spaceId, activities.type, activities.dedupKey],
      where: sql`${activities.band} = 'notify'`,
    })
    .returning({ id: activities.id });

  const [row] = inserted;
  if (row === undefined) {
    return {
      written: false,
      activityId: null,
      band: "notify",
      type: input.type,
      dedupKey: input.dedupKey,
    };
  }
  return {
    written: true,
    activityId: row.id,
    band: "notify",
    type: input.type,
    dedupKey: input.dedupKey,
  };
}

type PlannedActivity = {
  readonly spec: ActivitySpec;
  readonly dedupKey: string;
  readonly payload: JsonObject;
  readonly undo: JsonObject | null;
  readonly groupId: string | null;
};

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
    const keyParts: readonly [string, ...string[]] = registration.includeCorrelationIdInKey
      ? [...domainEvent.keyParts, envelope.correlationId]
      : domainEvent.keyParts;
    const dedupKey = joinDedupKey(keyParts);
    const groupId = normalizeOptionalGroupId(domainEvent.groupId);
    const undo = domainEvent.undo ?? null;

    for (const spec of registration.activities) {
      const batchKey = `${spec.band}\u001f${spec.type}\u001f${dedupKey}`;
      if (seenKeys.has(batchKey)) {
        throw new DuplicateActivityEventError(spec.band, spec.type, dedupKey);
      }
      seenKeys.add(batchKey);
      planned.push({
        spec,
        dedupKey,
        payload: domainEvent.payload,
        undo,
        groupId,
      });
    }
  }
  return { actorId, planned };
}

/** Throws what `emit()` would refuse before it writes, so a producer fails inside its own transaction (ADR 0006 D6). */
export function assertEmittable(envelope: ActivityEnvelope, events: readonly DomainEvent[]): void {
  planActivities(envelope, events);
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
    switch (item.spec.band) {
      case "notify": {
        const notice: EmitNoticeInput = {
          ...envelope,
          type: item.spec.type,
          priority: item.spec.priority,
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
            spaceId: envelope.spaceId,
            type: item.spec.type,
            band: "audit",
            priority: item.spec.priority,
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
            type: item.spec.type,
            dedupKey: item.dedupKey,
          });
        } else {
          results.push({
            written: true,
            activityId: row.id,
            band: "audit",
            type: item.spec.type,
            dedupKey: item.dedupKey,
          });
        }
        break;
      }
      default: {
        const exhaustive: never = item.spec;
        throw new ActivityValidationError(`activities: unsupported band ${String(exhaustive)}`);
      }
    }
  }

  return results;
}
