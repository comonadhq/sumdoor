import { randomUUID } from "node:crypto";

import type { Database } from "@sumdoor/db";
import type { SQL } from "drizzle-orm";

import { captureUnhandledException } from "../instrument";
import {
  ActivityConsumerFailureError,
  type ActivityEnvelope,
  type ConsumerFailure,
  dispatchConsumers,
  type DomainEvent,
  emit,
  type EmittedActivity,
  type EnvelopedEvents,
} from "../services/emission";
import { defaultConsoleJobLogger } from "../services/jobs/context";
import { jobDispatcherOf } from "../services/jobs/dispatcher-of";
import type { Transaction } from "../trpc/context";
import { sqlstateOf } from "./errors";

export type EmitAfterCommit = (envelope: ActivityEnvelope, events: readonly DomainEvent[]) => void;

const isUnwrittenAudit = ({ band, written }: EmittedActivity) => band === "audit" && !written;

// Source: DS-281. The caller chooses the request id, so a repeat of it is a new command here.
async function emitEach(db: Transaction, { envelope, events }: EnvelopedEvents) {
  const recorded: EnvelopedEvents[] = [];
  for (const event of events) {
    const activities = await emit(db, envelope, [event]);
    let effective = envelope;
    if (activities.some(isUnwrittenAudit)) {
      const correlationId = `${envelope.correlationId}:${randomUUID()}`;
      effective = { ...envelope, correlationId };
      await emit(db, effective, [event]);
    }
    recorded.push({ envelope: effective, events: [event] });
  }
  return recorded;
}

// Source: ADR 0006 D6; DS-281. The change is committed, so a failure is reported and never thrown.
export async function emitCommitted(
  database: Database,
  roleContext: SQL,
  emission: EnvelopedEvents,
): Promise<void> {
  const transact = <R>(work: (db: Transaction) => Promise<R>) =>
    database.transaction(async (db) => {
      await db.execute(roleContext);
      return work(db);
    });
  let committed: readonly EnvelopedEvents[];
  try {
    committed = await transact((db) => emitEach(db, emission));
  } catch (error) {
    const sqlstate = sqlstateOf(error);
    const requestId = emission.envelope.correlationId;
    console.error(
      JSON.stringify({
        level: "error",
        event: "activity_emit_failed",
        requestId,
        spaceId: emission.envelope.spaceId,
        events: emission.events.map(({ event }) => event),
        sqlstate,
      }),
    );
    captureUnhandledException(error, { requestId, sqlstate });
    committed = [emission];
  }
  for (const { envelope, events } of committed) {
    const requestId = envelope.correlationId;
    let failures: readonly ConsumerFailure[];
    try {
      failures = await dispatchConsumers(envelope, events, {
        transact,
        log: defaultConsoleJobLogger(),
        triggerChildrenAndWait: (children) =>
          jobDispatcherOf(database).triggerChildrenAndWait(children),
      });
    } catch (error) {
      captureUnhandledException(error, { requestId });
      continue;
    }
    if (failures.length > 0) {
      captureUnhandledException(new ActivityConsumerFailureError(failures), { requestId });
    }
  }
}
