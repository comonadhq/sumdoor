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

function conflict(reason: "already_undone" | "not_undoable" | "undo_stale"): never {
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
  const source = await undoSource(db, spaceId, id);
  if (!source) throw doorError({ code: "FORBIDDEN" });
  if (source.receipt) conflict("already_undone");
  const handler = defaultActivityRegistry.handlerFor(source.type);
  if (!handler || source.undo === null) conflict("not_undoable");
  requireScope(principal, handler.requiredScope);
  const change = handler.prepare(source);
  if (!change) conflict("not_undoable");
  if (!(await reserveUndo(db, spaceId, source.id))) conflict("already_undone");
  if (!(await change.check(db, spaceId))) conflict("undo_stale");
  confirm(change.effect());
  const written = await change.inverse(db, spaceId, hooks);
  if (!written.ok) throw doorError(written.refusal);
  const event: DomainEvent = {
    event: "activity.undone",
    keyParts: [source.id],
    payload: { activityId: source.id, type: source.type },
    undo: null,
  };
  return { result: { id: source.id, type: source.type }, events: [event, ...written.events] };
}
