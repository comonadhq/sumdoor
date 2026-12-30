import type { Db } from "@sumdoor/db/queries/db";
import type { MergeState } from "@sumdoor/db/queries/duplicates";
import { duplicateCandidates as d } from "@sumdoor/db/schema";
import { orderedIds } from "@sumdoor/ledger/candidates";
import { and, eq } from "drizzle-orm";

type Candidate = MergeState["decisions"][number];

export async function decide(
  db: Db,
  spaceId: string,
  candidate: Candidate,
  status: Candidate["status"],
  evidence: unknown = candidate.evidence,
) {
  const [saved] = await db
    .update(d)
    .set({ status, evidence })
    .where(and(eq(d.spaceId, spaceId), eq(d.id, candidate.id), eq(d.status, candidate.status)))
    .returning({ id: d.id });
  if (!saved) throw new Error("Duplicate decision changed");
}

export function dismissalMoves(
  decisions: Candidate[],
  { canonicalId, loserId }: { canonicalId: string; loserId: string },
) {
  const moves = [];
  for (const row of decisions) {
    if (row.status !== "dismissed" || (row.aId !== loserId && row.bId !== loserId)) continue;
    const peer = row.aId === loserId ? row.bId : row.aId;
    if (peer === canonicalId) continue;
    const [aId, bId] = orderedIds(canonicalId, peer);
    const existing = decisions.find((other) => other.aId === aId && other.bId === bId);
    moves.push({ id: row.id, peer, aId, bId, existing });
  }
  return moves;
}

export async function followDismissals(
  db: Db,
  spaceId: string,
  moves: ReturnType<typeof dismissalMoves>,
) {
  for (const { id, aId, bId, existing } of moves) {
    if (existing) {
      if (existing.status === "open") await decide(db, spaceId, existing, "dismissed");
    } else {
      await db
        .update(d)
        .set({ aId, bId })
        .where(and(eq(d.spaceId, spaceId), eq(d.id, id), eq(d.status, "dismissed")));
    }
  }
}
