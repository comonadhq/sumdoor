import type { Db } from "@sumdoor/db/queries/db";

import type { JobChildWaiter, JobLogger } from "../jobs/context";
import type { ActivityEnvelope, DomainEvent, UndoHandler } from "./events";

// Source: ADR 0005 D4. Each position belongs to its task, regardless of module load order.
export const POSTED_EVENT = "transaction.posted";
const POSTED_STEPS = [
  "ledger.enrich",
  "ledger.detect_transfers",
  "ledger.detect_duplicates",
  "recurring.detect",
  "inbox.match",
  "analytics.rollup",
  "broadcast",
];

export type ConsumerInput = {
  readonly envelope: ActivityEnvelope;
  readonly event: DomainEvent;
  readonly idempotencyKey: string;
};

export type ConsumerInlineRuntime = {
  readonly triggerChildrenAndWait: JobChildWaiter;
  readonly transact: <R>(work: (db: Db) => Promise<R>) => Promise<R>;
  readonly log: JobLogger;
};

export type ActivityConsumer = {
  readonly event: string;
  readonly id: string;
} & (
  | { readonly kind: "task"; readonly payload: (input: ConsumerInput) => unknown }
  | {
      readonly kind: "inline";
      readonly run: (input: ConsumerInput, runtime: ConsumerInlineRuntime) => Promise<void>;
    }
);

export type NotifyPriority = 1 | 2 | 3;
export type AuditPriority = 4 | 5 | 6 | 7 | 8 | 9 | 10;

export type ActivitySpec<ActivityType extends string = string> =
  | {
      readonly type: ActivityType;
      readonly band: "notify";
      readonly priority: NotifyPriority;
      readonly when?: (payload: DomainEvent["payload"]) => boolean;
    }
  | {
      readonly type: ActivityType;
      readonly band: "audit";
      readonly priority: AuditPriority;
    };

export type EventRegistration<ActivityType extends string = string> = {
  readonly event: string;
  readonly includeCorrelationIdInKey?: boolean;
  readonly activities: readonly [ActivitySpec<ActivityType>, ...ActivitySpec<ActivityType>[]];
  readonly handler?: UndoHandler;
};

export type RegisteredEvent = {
  readonly event: string;
  readonly includeCorrelationIdInKey: boolean;
  readonly activities: readonly [ActivitySpec, ...ActivitySpec[]];
};

export type ActivityRegistry = {
  readonly registerConsumer: (consumer: ActivityConsumer) => () => void;
  readonly consumersFor: (event: string) => readonly ActivityConsumer[];
  readonly register: <const T extends readonly [string, ...string[]]>(
    activityTypes: T,
    registrations: readonly EventRegistration<T[number]>[],
  ) => void;
  readonly handlerFor: (type: string, event?: string) => UndoHandler | undefined;
  readonly get: (event: string) => RegisteredEvent | undefined;
  readonly has: (event: string) => boolean;
  readonly list: () => readonly RegisteredEvent[];
  readonly unregister: (event: string) => boolean;
};

function isValidPriority(spec: ActivitySpec): boolean {
  switch (spec.band) {
    case "notify":
      return Number.isInteger(spec.priority) && spec.priority >= 1 && spec.priority <= 3;
    case "audit":
      return Number.isInteger(spec.priority) && spec.priority >= 4 && spec.priority <= 10;
    default: {
      const exhaustive: never = spec;
      void exhaustive;
      return false;
    }
  }
}

/** Creates an in-process activity handler registry mapping domain events to Activity specs (ADR 0019 D1). */
export function createActivityRegistry(): ActivityRegistry {
  const entries = new Map<string, RegisteredEvent>();
  const handlers = new Map<string, { event: string; handler: UndoHandler }>();
  const consumers = new Map<string, Map<string, ActivityConsumer>>();

  return {
    registerConsumer(consumer) {
      const { event, id } = consumer;
      if (!event || event !== event.trim() || !id || id !== id.trim()) {
        throw new Error("activity registry: consumer event and id must be non-empty and trimmed");
      }
      if (event === POSTED_EVENT && !POSTED_STEPS.includes(id)) {
        throw new Error(`activity registry: unknown step "${id}" for ${event}`);
      }
      const handlers = consumers.get(event) ?? new Map<string, ActivityConsumer>();
      if (handlers.has(id)) {
        throw new Error(`activity registry: consumer "${id}" already registered for ${event}`);
      }
      handlers.set(id, consumer);
      consumers.set(event, handlers);
      let registered = true;
      return () => {
        if (!registered) return;
        registered = false;
        handlers.delete(id);
        if (handlers.size === 0) consumers.delete(event);
      };
    },

    consumersFor(event) {
      const handlers = consumers.get(event);
      if (!handlers) return [];
      if (event !== POSTED_EVENT) return [...handlers.values()];
      return POSTED_STEPS.flatMap((id) => handlers.get(id) ?? []);
    },
    register<const T extends readonly [string, ...string[]]>(
      activityTypes: T,
      registrations: readonly EventRegistration<T[number]>[],
    ): void {
      const allowedTypes = new Set<string>(activityTypes);
      const pending = new Map<string, RegisteredEvent>();

      for (const reg of registrations) {
        const eventName = reg.event.trim();
        if (eventName === "" || eventName !== reg.event) {
          throw new Error(
            `activity registry: event name "${reg.event}" must be non-empty and trimmed`,
          );
        }
        if (entries.has(eventName) || pending.has(eventName)) {
          throw new Error(`activity registry: event "${eventName}" is already registered`);
        }
        if (reg.activities.length === 0) {
          throw new Error(
            `activity registry: event "${eventName}" must declare at least one activity`,
          );
        }

        const seenSpecs = new Set<string>();
        const normalizedSpecs: ActivitySpec[] = [];
        for (const spec of reg.activities) {
          const activityType = spec.type.trim();
          if (activityType === "" || activityType !== spec.type) {
            throw new Error(
              `activity registry: event "${eventName}" activity type "${spec.type}" must be non-empty and trimmed`,
            );
          }
          if (!allowedTypes.has(spec.type)) {
            throw new Error(
              `activity registry: event "${eventName}" references activity type "${spec.type}" outside the supplied tuple`,
            );
          }
          if (!isValidPriority(spec)) {
            throw new Error(
              `activity registry: event "${eventName}" activity "${spec.type}" has invalid ${spec.band} priority ${String(spec.priority)}`,
            );
          }
          const specKey = `${spec.band}\u001f${spec.type}`;
          if (seenSpecs.has(specKey)) {
            throw new Error(
              `activity registry: event "${eventName}" declares duplicate ${spec.band} activity "${spec.type}"`,
            );
          }
          seenSpecs.add(specKey);
          normalizedSpecs.push({ ...spec });
        }

        const [firstSpec, ...restSpecs] = normalizedSpecs;
        if (firstSpec === undefined) {
          throw new Error(
            `activity registry: event "${eventName}" must declare at least one activity`,
          );
        }
        pending.set(eventName, {
          event: eventName,
          includeCorrelationIdInKey: reg.includeCorrelationIdInKey === true,
          activities: [firstSpec, ...restSpecs],
        });
      }

      const additions = new Map<string, { event: string; handler: UndoHandler }>();
      for (const { event, activities, handler } of registrations) {
        if (!handler) continue;
        const [audit, second] = activities.filter((spec) => spec.band === "audit");
        if (!audit || second) {
          throw new Error(`activity registry: Undo for "${event}" requires exactly one audit spec`);
        }
        if (handlers.has(audit.type) || additions.has(audit.type)) {
          throw new Error("activity registry: one handler per activity type");
        }
        additions.set(audit.type, { event, handler });
      }
      for (const [type, handler] of additions) handlers.set(type, handler);
      for (const [eventName, normalized] of pending) {
        entries.set(eventName, normalized);
      }
    },

    handlerFor(type, event) {
      const binding = handlers.get(type);
      if (event !== undefined && binding?.event !== event) return undefined;
      return binding?.handler;
    },

    get(event: string): RegisteredEvent | undefined {
      return entries.get(event);
    },

    has(event: string): boolean {
      return entries.has(event);
    },

    list(): readonly RegisteredEvent[] {
      return [...entries.values()];
    },

    unregister(event: string): boolean {
      for (const spec of entries.get(event)?.activities ?? [])
        if (handlers.get(spec.type)?.event === event) handlers.delete(spec.type);
      return entries.delete(event);
    },
  };
}

export const defaultActivityRegistry = createActivityRegistry();
