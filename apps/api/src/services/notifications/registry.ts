export type NotifyPriority = 1 | 2 | 3;
export type AuditPriority = 4 | 5 | 6 | 7 | 8 | 9 | 10;

export type ActivitySpec<ActivityType extends string = string> =
  | {
      readonly type: ActivityType;
      readonly band: "notify";
      readonly priority: NotifyPriority;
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
};

export type RegisteredEvent = {
  readonly event: string;
  readonly includeCorrelationIdInKey: boolean;
  readonly activities: readonly [ActivitySpec, ...ActivitySpec[]];
};

export type ActivityRegistry = {
  readonly register: <const T extends readonly [string, ...string[]]>(
    activityTypes: T,
    registrations: readonly EventRegistration<T[number]>[],
  ) => void;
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

  return {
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

      for (const [eventName, normalized] of pending) {
        entries.set(eventName, normalized);
      }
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
      return entries.delete(event);
    },
  };
}

export const defaultActivityRegistry = createActivityRegistry();
