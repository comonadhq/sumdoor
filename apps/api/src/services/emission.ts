import "./access/events";
import "./enrichment/events";
import "./inbox/events";
import "./ledger/events";
import "./insights/events";
import "./platform/events";
import "./recurring/events";

import type { ActivityEnvelope, DomainEvent } from "./notifications/events";

export {
  type ActivityActor,
  ActivityConsumerFailureError,
  type ActivityEnvelope,
  assertEmittable,
  type ConsumerFailure,
  dispatchConsumers,
  type DomainEvent,
  emit,
  emitNotice,
  type EmitNoticeInput,
  type EmittedActivity,
} from "./notifications/events";

export type SpaceEvents = { readonly spaceId: string; readonly events: readonly DomainEvent[] };

export type EnvelopedEvents = {
  readonly envelope: ActivityEnvelope;
  readonly events: readonly DomainEvent[];
};
