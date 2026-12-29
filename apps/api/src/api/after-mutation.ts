import { sql } from "drizzle-orm";

import { type ActivityActor, type DomainEvent, emit } from "../services/emission";
import { markAuditRecorded, type WrittenFields } from "../services/platform/audit";
import type { EntryDoor, Transaction } from "../trpc/context";
import type { DispatchHooks } from "../trpc/init";
import type { EmitAfterCommit } from "./emit-committed";
import type { SpacePrincipal } from "./resolve-principal";

export type MutationContext = {
  readonly requestId: string;
  readonly door: string;
  readonly entryDoor: EntryDoor;
  readonly principal: SpacePrincipal;
  readonly onAfterCommit: (callback: () => void) => void;
  readonly emitAfterCommit: EmitAfterCommit;
};

export type PrivilegedMutationContext = MutationContext & { readonly db: Transaction };

export type MutationAuditEntry = {
  readonly targetKind: string;
  readonly targetId: string;
  readonly before: WrittenFields | null;
  readonly after: WrittenFields | null;
};

const jsonbOf = (fields: WrittenFields | null) => (fields === null ? null : JSON.stringify(fields));

function actorOf(principal: SpacePrincipal): ActivityActor {
  switch (principal.kind) {
    case "user":
      return { actorKind: "user", actorId: principal.userId };
    case "oauth":
    case "api_key":
      return { actorKind: "agent", actorId: principal.userId };
    default: {
      const unknownKind: never = principal;
      return unknownKind;
    }
  }
}

function withCredential(principal: SpacePrincipal, event: DomainEvent): DomainEvent {
  switch (principal.kind) {
    case "user":
      return event;
    case "oauth":
      return { ...event, payload: { ...event.payload, credentialId: principal.clientId } };
    case "api_key":
      return { ...event, payload: { ...event.payload, credentialId: principal.keyId } };
    default: {
      const unknownKind: never = principal;
      return unknownKind;
    }
  }
}

function logMutation(ctx: MutationContext, events: readonly DomainEvent[]) {
  console.info(
    JSON.stringify({
      level: "info",
      event: "API Mutation",
      door: ctx.door,
      activityEvents: events.map(({ event }) => event),
      authKind: ctx.principal.kind,
      requestId: ctx.requestId,
    }),
  );
}

type RecordedDispatch = {
  readonly recorded: true;
  readonly trigger: (hooks: DispatchHooks) => void;
  readonly onFailure: () => void;
};
type MutationDispatch =
  | RecordedDispatch
  | {
      readonly event: DomainEvent;
      readonly trigger: (hooks: DispatchHooks) => void;
    };

// Source: ADR 0006 D6; B07 Contracts › Activity handler registry.
export function afterMutation(
  ctx: MutationContext,
  events: readonly DomainEvent[],
  dispatch: MutationDispatch | null = null,
): void {
  const envelope = {
    ...actorOf(ctx.principal),
    spaceId: ctx.principal.spaceId,
    door: ctx.entryDoor,
    correlationId: ctx.requestId,
  };
  if (dispatch && "recorded" in dispatch) {
    dispatch.trigger({
      emission: { envelope, events: [] },
      onSuccess: () => logMutation(ctx, events),
      onFailure: () => {
        dispatch.onFailure();
        logMutation(ctx, events);
      },
    });
    return;
  }
  if (events.length > 0) {
    ctx.emitAfterCommit(
      envelope,
      events.map((event) => withCredential(ctx.principal, event)),
    );
  }
  if (dispatch === null) {
    ctx.onAfterCommit(() => logMutation(ctx, events));
    return;
  }
  dispatch.trigger({
    emission: { envelope, events: [withCredential(ctx.principal, dispatch.event)] },
    onSuccess: () => logMutation(ctx, [...events, dispatch.event]),
    onFailure: () => {
      if (events.length > 0) logMutation(ctx, events);
    },
  });
}

// Source: ADR 0009 D2 (DS-8); B05 Contracts › Audit + snapshots.
export async function afterPrivilegedMutation(
  ctx: PrivilegedMutationContext,
  entry: MutationAuditEntry,
  events: readonly [DomainEvent, ...DomainEvent[]],
): Promise<void> {
  const afterPayload: WrittenFields = {
    ...entry.after,
    actorUserId: ctx.principal.userId,
  };
  await ctx.db.execute(sql`select set_config('app.audit_actor_id', '', true)`);
  await ctx.db.execute(sql`select private.record_platform_operation(
    null,
    ${ctx.door},
    ${entry.targetKind},
    ${entry.targetId},
    ${ctx.principal.spaceId}::uuid,
    ${jsonbOf(entry.before)}::jsonb,
    ${jsonbOf(afterPayload)}::jsonb,
    ${ctx.requestId}
  )`);
  await ctx.db.execute(sql`select set_config('app.audit_actor_id', ${ctx.principal.userId}, true)`);
  await markAuditRecorded(ctx.db);
  afterMutation(ctx, events);
}

export async function recordMutation(
  ctx: PrivilegedMutationContext,
  events: readonly DomainEvent[],
  dispatch: RecordedDispatch,
) {
  await emit(
    ctx.db,
    {
      ...actorOf(ctx.principal),
      spaceId: ctx.principal.spaceId,
      door: ctx.entryDoor,
      correlationId: ctx.requestId,
    },
    events.map((event) => withCredential(ctx.principal, event)),
  );
  afterMutation(ctx, events, dispatch);
}
