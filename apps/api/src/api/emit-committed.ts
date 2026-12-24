import { randomUUID } from "node:crypto";

import type { Database } from "@sumdoor/db";
import type { SQL } from "drizzle-orm";

import { captureUnhandledException } from "../instrument";
import {
  type ActivityEnvelope,
  type DomainEvent,
  emit,
  type EmittedActivity,
  type EnvelopedEvents,
} from "../services/emission";
import type { Transaction } from "../trpc/context";
import { sqlstateOf } from "./sqlstate";

export type EmitAfterCommit = (envelope: ActivityEnvelope, events: readonly DomainEvent[]) => void;

const isUnwrittenAudit = ({ band, written }: EmittedActivity) => band === "audit" && !written;

// Source: DS-281. The caller chooses the request id, so a repeat of it is a new command here.
async function emitEach(db: Transaction, { envelope, events }: EnvelopedEvents): Promise<void> {
  for (const event of events) {
    const activities = await emit(db, envelope, [event]);
    if (activities.some(isUnwrittenAudit)) {
      const correlationId = `${envelope.correlationId}:${randomUUID()}`;
      await emit(db, { ...envelope, correlationId }, [event]);
    }
  }
}

// Source: ADR 0006 D6; DS-281. The change is committed, so a failure is reported and never thrown.
export async function emitCommitted(
  database: Database,
  roleContext: SQL,
  emission: EnvelopedEvents,
): Promise<void> {
  try {
    await database.transaction(async (db) => {
      await db.execute(roleContext);
      await emitEach(db, emission);
    });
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
  }
}
