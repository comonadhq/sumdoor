import type { Db } from "@sumdoor/db/queries/db";
import {
  merchantAliases,
  merchantSubmissions as submissions,
  spaceMerchantOverrides as overrides,
} from "@sumdoor/db/schema";
import { and, asc, eq, inArray, isNotNull, sql } from "drizzle-orm";

import { doorError } from "../../api/errors";
import type { OnAfterCommit } from "../../trpc/init";
import { privateLogoPath, publicLogoPath } from "./logos";
import { discardUpload, prepareLogo } from "./overrides";
import { duplicateAliasIds, merchantStorage } from "./read-contracts";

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
  return () => removeLogos(paths);
}

async function removeLogos(paths: string[]) {
  if (!paths.length) return;
  const { error } = await merchantStorage().from("vault").remove(paths);
  if (error) throw doorError({ code: "SERVICE_UNAVAILABLE", reason: "logo_storage" });
}

async function copyLogo(path: string, target: string, onRollback: OnAfterCommit) {
  const vault = merchantStorage().from("vault");
  const original = await vault.download(path);
  if (original.error) throw doorError({ code: "SERVICE_UNAVAILABLE", reason: "logo_storage" });
  onRollback(() => removeLogos([target]));
  const { error } = await vault.upload(target, original.data, {
    contentType: "image/webp",
    upsert: false,
    cacheControl: "0",
  });
  if (error) throw doorError({ code: "SERVICE_UNAVAILABLE", reason: "logo_storage" });
}

async function mergePreferences(
  db: Db,
  loserId: string,
  winnerId: string,
  onRollback: OnAfterCommit,
) {
  const duplicates = await db.execute(sql`delete from public.merchant_aliases
    where scope = 'space' and space_id is not null and merchant_id = ${loserId}
    and id in (${duplicateAliasIds(loserId, winnerId, "space")})`);
  const moved = await db.execute(sql`update public.merchant_aliases set merchant_id = ${winnerId}
    where scope = 'space' and space_id is not null and merchant_id = ${loserId}`);
  const corrections = await db
    .update(submissions)
    .set({ merchantId: winnerId })
    .where(and(eq(submissions.status, "open"), eq(submissions.merchantId, loserId)));
  const discarded = await db
    .delete(overrides)
    .where(
      and(
        eq(overrides.merchantId, loserId),
        inArray(
          overrides.spaceId,
          db
            .select({ spaceId: overrides.spaceId })
            .from(overrides)
            .where(eq(overrides.merchantId, winnerId)),
        ),
      ),
    )
    .returning({ logoPath: overrides.logoPath });
  const losers = await db
    .select({ spaceId: overrides.spaceId, logoPath: overrides.logoPath })
    .from(overrides)
    .where(eq(overrides.merchantId, loserId))
    .orderBy(overrides.spaceId)
    .for("update");
  const stale = [...discarded, ...losers].flatMap(({ logoPath }) => (logoPath ? [logoPath] : []));
  for (const { spaceId, logoPath } of losers) {
    const source = and(eq(overrides.spaceId, spaceId), eq(overrides.merchantId, loserId));
    const target = logoPath ? privateLogoPath(spaceId, winnerId, crypto.randomUUID()) : null;
    if (logoPath && target) await copyLogo(logoPath, target, onRollback);
    await db.update(overrides).set({ merchantId: winnerId, logoPath: target }).where(source);
  }
  return {
    aliasCount: duplicates.count + moved.count,
    overrideCount: losers.length + discarded.length,
    submissionCount: corrections.count,
    cleanup: () => removeLogos(stale),
  };
}

export const governance = {
  mergePreferences,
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
