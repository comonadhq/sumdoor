import type { Database } from "@sumdoor/db";
import type { SQL } from "drizzle-orm";

import { captureUnhandledException } from "../instrument";
import {
  type ActivityEnvelope,
  type DomainEvent,
  emit,
  type EnvelopedEvents,
} from "../services/emission";
import { sqlstateOf } from "./errors";

export type EmitAfterCommit = (envelope: ActivityEnvelope, events: readonly DomainEvent[]) => void;

function logEmission(outcome: string, { envelope, events }: EnvelopedEvents, detail: object): void {
  console.error(
    JSON.stringify({
      level: "error",
      event: outcome,
      requestId: envelope.correlationId,
      spaceId: envelope.spaceId,
      events: events.map(({ event }) => event),
      ...detail,
    }),
  );
}

// Source: ADR 0006 D6; DS-281. The change is committed, so a failure is reported and never thrown.
export async function emitCommitted(
  database: Database,
  roleContext: SQL,
  emission: EnvelopedEvents,
): Promise<void> {
  try {
    const activities = await database.transaction(async (db) => {
      await db.execute(roleContext);
      return emit(db, emission.envelope, emission.events);
    });
    const unwritten = activities.filter(({ band, written }) => band === "audit" && !written);
    if (unwritten.length > 0) {
      logEmission("activity_not_written", emission, { types: unwritten.map(({ type }) => type) });
    }
  } catch (error) {
    const sqlstate = sqlstateOf(error);
    logEmission("activity_emit_failed", emission, { sqlstate });
    captureUnhandledException(error, { requestId: emission.envelope.correlationId, sqlstate });
  }
}
