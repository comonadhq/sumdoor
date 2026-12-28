import type { Db } from "@sumdoor/db/queries/db";
import {
  merchantAliases,
  merchantSubmissions as submissions,
  spaceMerchantOverrides as overrides,
} from "@sumdoor/db/schema";
import { and, asc, eq, isNotNull, sql } from "drizzle-orm";

import { doorError } from "../../api/errors";
import { publicLogoPath } from "./logos";
import { discardUpload, prepareLogo } from "./overrides";
import { merchantStorage } from "./read-contracts";

async function openSubmission(db: Db, id: string) {
  const [row] = await db
    .select({
      id: submissions.id,
      spaceId: submissions.spaceId,
      merchantId: submissions.merchantId,
      country: submissions.country,
      status: submissions.status,
    })
    .from(submissions)
    .where(eq(submissions.id, id))
    .for("update");
  if (!row) throw doorError({ code: "NOT_FOUND" });
  if (row.status !== "open") throw doorError({ code: "CONFLICT", reason: "submission_not_open" });
  return row;
}

async function decide(
  db: Db,
  id: string,
  decision: { status: "approved"; merchantId: string } | { status: "rejected" },
) {
  const [row] = await db
    .update(submissions)
    .set({ ...decision, descriptor: null, evidence: null, decidedAt: sql`now()` })
    .where(and(eq(submissions.id, id), eq(submissions.status, "open")))
    .returning({ id: submissions.id });
  if (!row) throw doorError({ code: "CONFLICT", reason: "submission_not_open" });
}

async function clearPreferences(db: Db, merchantId: string) {
  await db
    .delete(merchantAliases)
    .where(
      and(
        eq(merchantAliases.merchantId, merchantId),
        eq(merchantAliases.scope, "space"),
        isNotNull(merchantAliases.spaceId),
      ),
    );
  const deleted = await db
    .delete(overrides)
    .where(eq(overrides.merchantId, merchantId))
    .returning({ path: overrides.logoPath });
  const paths = deleted.flatMap(({ path }) => (path ? [path] : []));
  return async () => {
    if (!paths.length) return;
    const { error } = await merchantStorage().from("vault").remove(paths);
    if (error) throw doorError({ code: "SERVICE_UNAVAILABLE", reason: "logo_storage" });
  };
}

export const governance = {
  openSubmission,
  decide,
  clearPreferences,
  discardUpload,
  prepareLogo,
  publicLogoPath,
};

export function proposalsForReview(db: Db) {
  return db
    .select({
      id: submissions.id,
      spaceId: submissions.spaceId,
      merchantId: submissions.merchantId,
      kind: submissions.kind,
      proposedName: submissions.proposedName,
      domain: submissions.domain,
      descriptor: submissions.descriptor,
      country: submissions.country,
    })
    .from(submissions)
    .where(eq(submissions.status, "open"))
    .orderBy(asc(submissions.createdAt), asc(submissions.id));
}
