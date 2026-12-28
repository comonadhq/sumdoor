import type { Db } from "@sumdoor/db/queries/db";
import { merchants, platformAuditInPrivate as audit } from "@sumdoor/db/schema";
import { MERCHANT_STATUSES, MERCHANT_SUBMISSION_KINDS } from "@sumdoor/db/vocabularies";
import { createServerTranslator, SOURCE_LOCALE } from "@sumdoor/i18n";
import { DEDUP_TRGM_MIN, matchingKey, registrableDomain } from "@sumdoor/merchants";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";

import type { ProposalsForReview } from "../enrichment/read-contracts";

const t = createServerTranslator({ locale: SOURCE_LOCALE, namespace: "ui" });
export const REVIEW = z.strictObject({
  view: z.enum(["submissions", "directory", "audit", "access"]).default("submissions"),
});
const hit = z.object({
  id: z.guid(),
  canonicalName: z.string(),
  domain: z.string().nullable(),
  status: z.enum(MERCHANT_STATUSES),
});
const proposal = z.object({
  submissionId: z.guid(),
  merchantId: z.guid().nullable(),
  kind: z.enum(MERCHANT_SUBMISSION_KINDS),
  submitted: z.object({
    proposedName: z.string(),
    descriptor: z.string(),
    domain: z.string().nullable(),
  }),
  dedupHits: hit.array(),
});
const decisions = [
  "merchants.approve",
  "merchants.reject",
  "merchants.update",
  "merchants.retire",
  "merchants.takedown",
] as const;
const auditRow = z.object({
  id: z.guid(),
  door: z.enum(decisions),
  targetId: z.guid(),
  at: z.string(),
  lifted: z.boolean(),
});
export const REVIEWED = z.object({
  groups: z.array(
    z.object({ spaceCount: z.union([z.string(), z.int().min(3)]), proposals: proposal.array() }),
  ),
  directory: hit.extend({ takedown: z.boolean() }).array(),
  audit: auditRow.array(),
});

export function privateCount(count: number) {
  return count < 3 ? t("governance.floor") : count;
}

async function groupedProposals(db: Db, read: ProposalsForReview) {
  const groups = new Map<string, { spaces: Set<string>; proposals: z.output<typeof proposal>[] }>();
  const rows = (await read(db)).map((row) => ({
    ...row,
    matchDomain: row.domain && (registrableDomain(row.domain) ?? row.domain),
  }));
  if (!rows.length) return [];
  const candidates = await db
    .select({
      submissionId: sql<string>`proposal.id`,
      id: merchants.id,
      canonicalName: merchants.canonicalName,
      domain: merchants.domain,
      status: merchants.status,
    })
    .from(merchants)
    .innerJoin(
      sql`jsonb_to_recordset(${JSON.stringify(
        rows.map(({ id, merchantId, proposedName, matchDomain, country }) => ({
          id,
          target: merchantId,
          name: proposedName,
          domain: matchDomain,
          country,
        })),
      )}::jsonb) proposal(id uuid,target uuid,name text,domain text,country text)`,
      sql`proposal.target=${merchants.id} or proposal.domain=${merchants.domain} or
      ((proposal.country is null or proposal.country = any(${merchants.countryCodes}))
        and extensions.similarity(proposal.name,${merchants.canonicalName})>=${DEDUP_TRGM_MIN}::real)`,
    )
    .orderBy(asc(merchants.canonicalName), asc(merchants.id));
  const hits = new Map<string, typeof candidates>();
  for (const candidate of candidates) {
    const group = hits.get(candidate.submissionId) ?? [];
    group.push(candidate);
    hits.set(candidate.submissionId, group);
  }
  for (const row of rows) {
    const key = JSON.stringify([matchingKey(row.proposedName), row.matchDomain]);
    const group = groups.get(key) ?? { spaces: new Set<string>(), proposals: [] };
    group.spaces.add(row.spaceId);
    group.proposals.push(
      proposal.parse({
        submissionId: row.id,
        merchantId: row.merchantId,
        kind: row.kind,
        submitted: {
          proposedName: row.proposedName,
          descriptor: row.descriptor,
          domain: row.domain,
        },
        dedupHits: hits.get(row.id) ?? [],
      }),
    );
    groups.set(key, group);
  }
  return Array.from(groups.values(), ({ spaces, proposals }) => ({
    spaceCount: privateCount(spaces.size),
    proposals,
  }));
}

export async function reviewQueue(
  db: Db,
  { view }: z.output<typeof REVIEW>,
  read: ProposalsForReview,
) {
  const result: z.output<typeof REVIEWED> = { directory: [], groups: [], audit: [] };
  switch (view) {
    case "access":
      break;
    case "directory":
      result.directory = await db
        .select({
          id: merchants.id,
          canonicalName: merchants.canonicalName,
          domain: merchants.domain,
          status: merchants.status,
          takedown: merchants.takedown,
        })
        .from(merchants)
        .orderBy(asc(merchants.canonicalName), asc(merchants.id));
      break;
    case "audit":
      result.audit = auditRow.array().parse(
        await db
          .select({
            id: audit.id,
            door: audit.door,
            targetId: audit.targetId,
            at: audit.at,
            lifted: sql<boolean>`coalesce((${audit.after}->>'lifted')::boolean,false)`,
          })
          .from(audit)
          .where(and(eq(audit.capability, "governance"), inArray(audit.door, decisions)))
          .orderBy(desc(audit.at), desc(audit.id)),
      );
      break;
    case "submissions":
      result.groups = await groupedProposals(db, read);
      break;
    default:
      view satisfies never;
  }
  return result;
}
