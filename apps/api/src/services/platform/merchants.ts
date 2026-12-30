import type { Db } from "@sumdoor/db/queries/db";
import { merchants } from "@sumdoor/db/schema";
import { MERCHANT_ALIAS_KINDS } from "@sumdoor/db/vocabularies";
import { createServerTranslator, SOURCE_LOCALE } from "@sumdoor/i18n";
import {
  globalPattern,
  LOGO_BASE64_MAX,
  matchingKey,
  registrableDomain,
  validMerchantText,
  validProposedName,
} from "@sumdoor/merchants";
import { and, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";

import type { Confirmation } from "../../api/confirm";
import { doorError } from "../../api/errors";
import { captureUnhandledException } from "../../instrument";
import type { Transaction } from "../../trpc/context";
import type { OnAfterCommit, TriggerAfterCommit } from "../../trpc/init";
import type { DomainEvent, SpaceEvents } from "../emission";
import {
  duplicateAliasIds,
  type Governance,
  merchantStorage,
  mergePreferenceSpaces,
  preferenceSpaces,
} from "../enrichment/read-contracts";
import { merchantEvidenceSpaces } from "../inbox/read-contracts";
import { merchantSpaces, mergeTransactions } from "../ledger/read-contracts";
import { recurringMerchantSpaces } from "../recurring/read-contracts";
import { auditedWrite, type SuperAdminContext } from "./audit";
import { privateCount } from "./merchant-review";

const t = createServerTranslator({ locale: SOURCE_LOCALE, namespace: "ui" });

type Context = SuperAdminContext & {
  confirmation: Confirmation;
  principal: { spaceId: string };
  onAfterCommit: OnAfterCommit;
  onRollback: OnAfterCommit;
  afterServiceCommit: (work: (db: Transaction) => Promise<void>) => void;
  triggerAfterCommit: TriggerAfterCommit;
};
const canonicalName = z.string().refine(validProposedName).trim();
const reviewedDomain = z
  .string()
  .trim()
  .transform((value, ctx) => {
    const domain = registrableDomain(value);
    if (domain) return domain;
    ctx.addIssue({ code: "custom", message: "Expected a registrable domain" });
    return z.NEVER;
  })
  .nullable()
  .optional();
export const REJECT = z.strictObject({ submissionId: z.guid() });
export const APPROVE = REJECT.extend({
  canonicalName,
  domain: reviewedDomain,
  aliasKind: z.enum(MERCHANT_ALIAS_KINDS),
  pattern: z.string().trim().min(1).max(256).refine(validMerchantText),
}).refine(({ aliasKind, pattern }) =>
  aliasKind === "regex"
    ? !!globalPattern(pattern)
    : aliasKind === "normalized" || aliasKind === "prefix"
      ? !!matchingKey(pattern)
      : true,
);

const target = z.strictObject({ merchantId: z.guid() });
const rightsUrl = z.url({ protocol: /^https$/ }).refine((value) => {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  return !url.username && !url.password;
});
export const UPDATE = target
  .extend({
    canonicalName: canonicalName.optional(),
    domain: reviewedDomain,
    file: z.string().max(LOGO_BASE64_MAX).meta({ contentEncoding: "base64" }).optional(),
    uploadPath: z.string().optional(),
    permission: z.enum(["brand_kit", "written_permission"]).optional(),
    sourceUrl: rightsUrl.optional(),
    termsUrl: rightsUrl.optional(),
  })
  .refine(({ canonicalName, domain, file, uploadPath, permission, sourceUrl, termsUrl }) => {
    const rights = [permission, sourceUrl, termsUrl];
    if (file === undefined && uploadPath === undefined)
      return (!!canonicalName || domain !== undefined) && rights.every((v) => v === undefined);
    return (file === undefined || uploadPath === undefined) && rights.every((v) => v !== undefined);
  });
export const MERGE = z.strictObject({
  loserId: z.uuid().toLowerCase(),
  winnerId: z.uuid().toLowerCase(),
});
const count = z.union([z.literal(t("governance.floor")), z.int().min(3)]);
export const MERGED = z.strictObject({
  spaceCount: count,
  transactionCount: count,
  aliasCount: count,
  overrideCount: count,
  submissionCount: count,
});
export const RETIRE = target.extend({ reason: z.enum(["invalid", "erasure"]) });
export const TAKEDOWN = target.extend({ lifted: z.boolean() });
export const DECISION = z.object({
  submissionId: z.guid(),
  merchantId: z.guid().optional(),
  status: z.enum(["approved", "rejected"]),
});
export const CHANGE = z.object({
  merchantId: z.guid(),
  status: z.enum(["approved", "retired"]),
  takedown: z.boolean(),
});

async function approved(db: Db, id: string, lock: "update" | "none" = "update") {
  const query = db
    .select()
    .from(merchants)
    .where(and(eq(merchants.id, id), eq(merchants.status, "approved")));
  const [row] = await (lock === "update" ? query.for("update") : query);
  if (!row) throw doorError({ code: "NOT_FOUND" });
  return row;
}
async function affected(db: Db, id: string) {
  return new Set([...(await merchantSpaces(db, id)), ...(await preferenceSpaces(db, id))]);
}
function forSpaces(spaces: Set<string>, event: DomainEvent): SpaceEvents[] {
  return Array.from(spaces, (spaceId) => ({ spaceId, events: [event] }));
}
function updated(id: string, fields: string[]): DomainEvent {
  return {
    event: "merchant.updated",
    keyParts: [id],
    payload: { merchantId: id, fields },
    undo: null,
  };
}
function refresh(ctx: Context, source: { merchantId: string } | { submissionId: string }) {
  ctx.triggerAfterCommit("merchants.re_resolve", source, { idempotencyKey: crypto.randomUUID() });
}

export async function approve(ctx: Context, input: z.output<typeof APPROVE>, helpers: Governance) {
  const { canonicalName, aliasKind, pattern, submissionId } = input;
  const proposal = await helpers.openSubmission(ctx.db, submissionId);
  ctx.confirmation.confirm(
    t("governance.approvalEffect", { notice: t("merchants.notice.approved.body") }),
  );
  const merchantId = proposal.merchantId ?? crypto.randomUUID();
  const current = proposal.merchantId ? await approved(ctx.db, merchantId) : null;
  const domain = input.domain === undefined ? current?.domain : input.domain;
  const fields = {
    canonicalName,
    domain: domain ?? null,
    status: "approved" as const,
    ...(!current && proposal.country ? { countryCodes: [proposal.country] } : {}),
  };
  const aliasId = crypto.randomUUID();
  await auditedWrite(
    ctx,
    {
      targetKind: "merchant",
      targetId: merchantId,
      spaceId: proposal.spaceId,
      before: current
        ? { canonicalName: current.canonicalName, domain: current.domain }
        : { status: "open" },
      after: { ...fields, submissionId, aliasId, aliasKind },
    },
    async (db) => {
      if (current) await db.update(merchants).set(fields).where(eq(merchants.id, merchantId));
      else await db.insert(merchants).values({ id: merchantId, slug: merchantId, ...fields });
      await db.execute(sql`insert into public.merchant_aliases(id,merchant_id,kind,pattern,weight,scope,space_id)
      values (${aliasId},${merchantId},${aliasKind},${pattern},1,'global',null)`);
      await helpers.decide(db, submissionId, { status: "approved", merchantId });
      const events: SpaceEvents[] = [
        {
          spaceId: proposal.spaceId,
          events: [
            {
              event: "merchant.approved",
              keyParts: [merchantId, submissionId],
              payload: { submissionId, merchantId, canonicalName, domain: fields.domain },
              undo: null,
            },
          ],
        },
      ];
      if (current)
        events.push(
          ...forSpaces(
            await affected(db, merchantId),
            updated(merchantId, ["canonicalName", "domain"]),
          ),
        );
      return events;
    },
    (events) => events,
  );
  refresh(ctx, { submissionId });
  return { submissionId, merchantId, status: fields.status };
}

export async function reject(
  ctx: Context,
  { submissionId }: z.output<typeof REJECT>,
  helpers: Governance,
) {
  const { spaceId } = await helpers.openSubmission(ctx.db, submissionId);
  ctx.confirmation.confirm(
    t("governance.rejectionEffect", { notice: t("merchants.notice.rejected.body") }),
  );
  const status = "rejected" as const;
  await auditedWrite(
    ctx,
    {
      targetKind: "merchant_submission",
      targetId: submissionId,
      spaceId,
      before: { status: "open" },
      after: { status },
    },
    async (db) => {
      await helpers.decide(db, submissionId, { status });
      return forSpaces(new Set([spaceId]), {
        event: "merchant.rejected",
        keyParts: [submissionId],
        payload: { submissionId },
        undo: null,
      });
    },
    (events) => events,
  );
  refresh(ctx, { submissionId });
  return { submissionId, status };
}

const noLogo = { logoPath: null, logoSource: null, logoEtag: null };

function storageFailure(): never {
  throw doorError({ code: "SERVICE_UNAVAILABLE", reason: "logo_storage" });
}

async function removePublic(path: string) {
  const { error } = await merchantStorage().from("media").remove([path]);
  if (error) storageFailure();
}

function cleanupAfterCommit(ctx: Context, merchantId: string, remove: () => Promise<void>) {
  ctx.onAfterCommit(async () => {
    try {
      await remove();
    } catch (error) {
      console.error(
        JSON.stringify({ level: "error", event: "merchant_logo_cleanup_failed", merchantId }),
      );
      captureUnhandledException(error, { requestId: ctx.requestId });
    }
  });
}

async function publish(ctx: Context, path: string, bytes: Buffer, replace: boolean) {
  const media = merchantStorage().from("media");
  const prior = replace ? await media.download(path) : null;
  if (prior?.error) storageFailure();
  const upload = async (data: Buffer | Blob) => {
    const { error } = await media.upload(path, data, {
      contentType: "image/webp",
      upsert: true,
      cacheControl: "0",
    });
    if (error) storageFailure();
  };
  await upload(bytes);
  ctx.onRollback(() => (prior ? upload(prior.data) : removePublic(path)));
}

export async function update(ctx: Context, input: z.output<typeof UPDATE>, helpers: Governance) {
  const { merchantId, canonicalName, permission, sourceUrl, termsUrl } = input;
  const { spaceId } = ctx.principal;
  const target = async (lock: "update" | "none") => {
    const row = await approved(ctx.db, merchantId, lock);
    if (row.takedown && permission) throw doorError({ code: "CONFLICT", reason: "takedown" });
    return row;
  };
  const discard = async (error: unknown): Promise<never> => {
    if (input.uploadPath) await helpers.discardUpload(spaceId, input.uploadPath);
    throw error;
  };
  await target("none").catch(discard);
  const spaces = await affected(ctx.db, merchantId).catch(discard);
  ctx.confirmation.confirm(t("governance.updateEffect", { count: privateCount(spaces.size) }));
  const logo = await helpers.prepareLogo(spaceId, input.file, input.uploadPath).catch(discard);
  const row = await target("update");
  const logoPath = helpers.publicLogoPath(merchantId);
  const changes = {
    ...(canonicalName ? { canonicalName } : {}),
    ...(input.domain !== undefined ? { domain: input.domain } : {}),
    ...(logo ? { logoPath, logoSource: "admin" as const, logoEtag: logo.etag } : {}),
  };
  await auditedWrite(
    ctx,
    {
      targetKind: "merchant",
      targetId: merchantId,
      spaceId: null,
      before: { canonicalName: row.canonicalName, domain: row.domain, logoEtag: row.logoEtag },
      after: {
        ...changes,
        ...(permission && sourceUrl && termsUrl ? { permission, sourceUrl, termsUrl } : {}),
      },
    },
    async (db) => {
      await db.update(merchants).set(changes).where(eq(merchants.id, merchantId));
      if (logo) await publish(ctx, logoPath, logo.bytes, !!row.logoPath);
      return forSpaces(spaces, updated(merchantId, Object.keys(changes)));
    },
    (events) => events,
  );
  if (canonicalName && canonicalName !== row.canonicalName) refresh(ctx, { merchantId });
  return { merchantId, status: "approved" as const, takedown: row.takedown };
}

export async function retire(
  ctx: Context,
  { merchantId, reason }: z.output<typeof RETIRE>,
  helpers: Governance,
) {
  const row = await approved(ctx.db, merchantId);
  const spaces = await affected(ctx.db, merchantId);
  const erase = reason === "erasure";
  ctx.confirmation.confirm(
    erase
      ? t("governance.erasureEffect", { count: privateCount(spaces.size) })
      : t("governance.retireEffect", { count: privateCount(spaces.size) }),
  );
  const status = "retired" as const;
  await auditedWrite(
    ctx,
    {
      targetKind: "merchant",
      targetId: merchantId,
      spaceId: null,
      before: erase ? { merchantId } : { canonicalName: row.canonicalName, status: row.status },
      after: { status, reason },
    },
    async (db) => {
      await db
        .update(merchants)
        .set({
          status,
          ...noLogo,
          ...(erase
            ? {
                canonicalName: t("governance.removed"),
                slug: `removed-${merchantId.slice(0, 8)}`,
                domain: null,
                countryCodes: [],
                mcc: [],
                defaultCategoryId: null,
              }
            : {}),
        })
        .where(eq(merchants.id, merchantId));
      await db.execute(
        sql`delete from public.merchant_aliases where merchant_id=${merchantId} and scope='global' and space_id is null`,
      );
      cleanupAfterCommit(ctx, merchantId, await helpers.clearPreferences(db, merchantId));
      if (row.logoPath)
        cleanupAfterCommit(ctx, merchantId, () => removePublic(helpers.publicLogoPath(merchantId)));
      return forSpaces(spaces, {
        event: "merchant.retired",
        keyParts: [merchantId],
        payload: { merchantId, reason },
        undo: null,
      });
    },
    (events) => events,
  );
  refresh(ctx, { merchantId });
  return { merchantId, status, takedown: row.takedown };
}

export async function takedown(
  ctx: Context,
  { merchantId, lifted }: z.output<typeof TAKEDOWN>,
  helpers: Governance,
) {
  const row = await approved(ctx.db, merchantId);
  const count = privateCount((await affected(ctx.db, merchantId)).size);
  ctx.confirmation.confirm(
    lifted ? t("governance.liftEffect", { count }) : t("governance.removeEffect", { count }),
  );
  if (row.takedown !== lifted) throw doorError({ code: "CONFLICT", reason: "takedown_unchanged" });
  await auditedWrite(
    ctx,
    {
      targetKind: "merchant",
      targetId: merchantId,
      spaceId: null,
      before: { takedown: row.takedown },
      after: { lifted },
    },
    async (db) => {
      await db
        .update(merchants)
        .set({ takedown: !lifted, ...noLogo })
        .where(eq(merchants.id, merchantId));
      return { merchantId, lifted };
    },
    () => [],
  );
  let replaced = false;
  ctx.afterServiceCommit(async (db) => {
    const [current] = await db
      .select()
      .from(merchants)
      .where(eq(merchants.id, merchantId))
      .for("update");
    replaced = !!current?.logoPath;
    if (current?.status !== "approved" || current.takedown === lifted) return;
    for (const spaceId of await affected(db, merchantId)) {
      await db.execute(
        sql`select private.broadcast_merchant_takedown(${spaceId},${merchantId},${lifted})`,
      );
    }
  });
  if (!lifted && row.logoPath)
    cleanupAfterCommit(ctx, merchantId, async () => {
      if (!replaced) await removePublic(helpers.publicLogoPath(merchantId));
    });
  return { merchantId, status: "approved" as const, takedown: !lifted };
}

export async function mergeSourceFor(db: Db, { loserId, winnerId }: z.output<typeof MERGE>) {
  const [winner] = await db
    .select({ canonicalName: merchants.canonicalName })
    .from(merchants)
    .where(
      and(
        eq(merchants.id, winnerId),
        eq(merchants.status, "approved"),
        sql`exists (select from public.merchants loser where loser.id = ${loserId}
        and loser.status = 'retired' and loser.merged_into = ${winnerId})`,
      ),
    );
  return winner ?? null;
}

async function lockMerge(db: Db, loserId: string, winnerId: string) {
  const pair = await db
    .select({
      id: merchants.id,
      status: merchants.status,
      mergedInto: merchants.mergedInto,
      logoPath: merchants.logoPath,
    })
    .from(merchants)
    .where(inArray(merchants.id, [loserId, winnerId]))
    .orderBy(merchants.id)
    .for("update");
  const loser = pair.find((row) => row.id === loserId);
  if (!loser || pair.length !== 2) throw doorError({ code: "NOT_FOUND" });
  const [prior] = await db
    .select({ id: merchants.id })
    .from(merchants)
    .where(eq(merchants.mergedInto, loserId))
    .limit(1);
  if (prior || pair.some((row) => row.status !== "approved" || row.mergedInto))
    throw doorError({ code: "CONFLICT", reason: "invalid_merge" });

  const rows = await mergeTransactions(db, loserId);
  const locked = new Map(rows.map((r) => [r.spaceId, r.lockedIds]));
  const spaces = new Set([
    ...locked.keys(),
    ...(await mergePreferenceSpaces(db, loserId)),
    ...(await merchantEvidenceSpaces(db, loserId)),
    ...(await recurringMerchantSpaces(db, loserId)),
  ]);
  const spaceCount = privateCount(spaces.size);
  const transactionCount = privateCount(rows.reduce((total, row) => total + row.count, 0));
  return { loser, spaces, locked, spaceCount, transactionCount };
}

export async function merge(ctx: Context, input: z.output<typeof MERGE>, helpers: Governance) {
  const { loserId, winnerId } = input;
  if (loserId === winnerId) throw doorError({ code: "BAD_REQUEST", reason: "same_merchant" });
  const { counts } = await auditedWrite(
    ctx,
    {
      targetKind: "merchant",
      targetId: loserId,
      spaceId: null,
      before: { status: "approved" },
      after: { status: "retired", mergedInto: winnerId },
    },
    async (db) => {
      const { loser, spaces, locked, spaceCount, transactionCount } = await lockMerge(
        db,
        loserId,
        winnerId,
      );
      ctx.confirmation.confirm(
        `${t("governance.mergeEffect", { spaceCount })} ${t("governance.mergeRows", { transactionCount })}`,
      );

      await db
        .update(merchants)
        .set({ status: "retired", mergedInto: winnerId, ...noLogo })
        .where(eq(merchants.id, loserId));
      const duplicates = await db.execute(sql`delete from public.merchant_aliases
        where scope = 'global' and space_id is null and merchant_id = ${loserId}
        and id in (${duplicateAliasIds(loserId, winnerId, "global")})`);
      const moved =
        await db.execute(sql`update public.merchant_aliases set merchant_id = ${winnerId}
        where scope = 'global' and space_id is null and merchant_id = ${loserId}`);
      const preferences = await helpers.mergePreferences(db, loserId, winnerId, ctx.onRollback);
      cleanupAfterCommit(ctx, loserId, preferences.cleanup);
      if (loser.logoPath)
        cleanupAfterCommit(ctx, loserId, () => removePublic(helpers.publicLogoPath(loserId)));
      return {
        spaces,
        locked,
        counts: {
          spaceCount,
          transactionCount,
          aliasCount: privateCount(duplicates.count + moved.count + preferences.aliasCount),
          overrideCount: privateCount(preferences.overrideCount),
          submissionCount: privateCount(preferences.submissionCount),
        },
      };
    },
    ({ spaces, locked }) =>
      Array.from(spaces, (spaceId) => ({
        spaceId,
        events: [
          {
            event: "merchant.merged",
            keyParts: [loserId],
            payload: { loserId, winnerId, skippedTransactionIds: locked.get(spaceId) ?? [] },
            undo: null,
          },
        ],
      })),
  );
  ctx.triggerAfterCommit("merchants.apply_merge", input, {
    idempotencyKey: `merchants.apply_merge:${loserId}`,
  });
  return counts;
}
