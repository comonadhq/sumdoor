import type { Database } from "@sumdoor/db";
import { duplicateCandidates } from "@sumdoor/db/schema";
import { orderedIds } from "@sumdoor/ledger/candidates";

import { userPrincipal } from "../../../__tests__/harness";
import { rlsContextStatement } from "../../../api/roles";
import { dispatchConsumers, emit } from "../../emission";
import { jobDispatcherOf } from "../../jobs/dispatcher-of";
import { confirmMerge, previewMerge } from "../duplicates";

export async function mergeReceipt(
  api: Database,
  db: Database,
  owner: { spaceId: string; user: { id: string } },
  loserId: string,
  canonicalId: string,
) {
  const {
    spaceId,
    user: { id: actorId },
  } = owner;
  const [aId, bId] = orderedIds(loserId, canonicalId);
  const candidateId = crypto.randomUUID();
  await db.insert(duplicateCandidates).values({
    id: candidateId,
    spaceId,
    aId,
    bId,
    tier: 4,
    score: 1,
    evidence: { sameAmount: true },
  });
  const input = { candidateId, choice: canonicalId };
  const envelope = {
    spaceId,
    actorId,
    actorKind: "user",
    correlationId: crypto.randomUUID(),
    door: "trpc",
  } as const;
  const { events, id } = await api.transaction(async (tx) => {
    await tx.execute(rlsContextStatement(userPrincipal(actorId, spaceId)));
    const preview = await previewMerge(tx, spaceId, input);
    if (!preview.ok) throw new Error("Missing preview");
    const change = await confirmMerge(
      tx,
      spaceId,
      { ...input, effect: preview.result.effect },
      { requestId: envelope.correlationId, triggerAfterCommit: () => {} },
    );
    if (!change.ok) throw new Error("Merge refused");
    const [audit] = await emit(tx, envelope, change.events);
    if (!audit?.activityId) throw new Error("Missing audit");
    return { events: change.events, id: audit.activityId };
  });
  const deliver = () =>
    dispatchConsumers(envelope, events, {
      transact: (work) => db.transaction(work),
      triggerChildrenAndWait: jobDispatcherOf(api).triggerChildrenAndWait,
      log: { info: () => {}, error: () => {} },
    });
  return { id, deliver };
}
