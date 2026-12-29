import { activitySpaceId, reserveUndo, undoSource } from "@sumdoor/db/queries/activity-undo";
import type { Db } from "@sumdoor/db/queries/db";
import { z } from "zod";

import { doorError } from "../../api/errors";
import type { SpacePrincipal } from "../../api/resolve-principal";
import { requireScope } from "../../api/scope";
import type { TriggerAfterCommit } from "../../trpc/init";
import type { DomainEvent } from "./events";
import { defaultActivityRegistry } from "./registry";

export const UNDO_INPUT = z.strictObject({ id: z.guid() });
export const UNDONE = z.object({ id: z.guid(), type: z.string() });
export const spaceOfActivity = activitySpaceId;

function conflict(reason: "already_undone" | "not_undoable"): never {
  throw doorError({ code: "CONFLICT", reason });
}

export async function undoActivity(
  db: Db,
  principal: SpacePrincipal,
  id: string,
  confirm: (effect: string) => void,
  hooks: { requestId: string; triggerAfterCommit: TriggerAfterCommit },
) {
  const { spaceId } = principal;
  const audit = await undoSource(db, spaceId, id);
  if (!audit) throw doorError({ code: "FORBIDDEN" });
  if (audit.receipt) conflict("already_undone");
  if (audit.undo === null) conflict("not_undoable");
  const handler = defaultActivityRegistry.handlerFor(audit.type);
  if (!handler) conflict("not_undoable");
  requireScope(principal, handler.requiredScope);
  const change = handler.prepare(audit);
  if (!change) conflict("not_undoable");
  if (!(await reserveUndo(db, spaceId, audit.id))) conflict("already_undone");
  const written = await change(db, spaceId, hooks, confirm);
  if (!written.ok) throw doorError(written.refusal);
  const event: DomainEvent = {
    event: "activity.undone",
    keyParts: [audit.id],
    payload: { activityId: audit.id, type: audit.type },
    undo: null,
  };
  return { result: { id: audit.id, type: audit.type }, events: [event, ...written.events] };
}
