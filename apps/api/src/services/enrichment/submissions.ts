import type { Db } from "@sumdoor/db/queries/db";
import { merchantSubmissions } from "@sumdoor/db/schema";
import { createServerTranslator, SOURCE_LOCALE } from "@sumdoor/i18n";
import {
  registrableDomain,
  REJECTIONS_PAUSE_DAYS,
  REJECTIONS_THRESHOLD,
  SUBMISSIONS_OPEN_MAX,
  SUBMISSIONS_PER_7D_MAX,
  validMerchantText,
  validProposedName,
} from "@sumdoor/merchants";
import { sql } from "drizzle-orm";
import { z } from "zod";

import { doorError } from "../../api/errors";
import { homeCountry } from "../access/read-contracts";
import type { DomainEvent } from "../emission";
import { correctionSource, type SuggestName } from "../ledger/read-contracts";
import { approvedDuplicates, approvedMerchantsByIds } from "../platform/read-contracts";
import { descriptor, lockMerchantChanges } from "./aliases";

const t = createServerTranslator({ locale: SOURCE_LOCALE, namespace: "ui" });
export const SUBMIT = z.strictObject({
  transactionId: z.guid(),
  consent: z.literal(true),
  proposedName: z
    .string()
    .refine(validProposedName)
    .transform((value) => value.trim()),
  domain: z.string().max(253).optional(),
  merchantId: z.guid().optional(),
  wikidataId: z
    .string()
    .regex(/^Q[1-9]\d*$/)
    .max(80)
    .optional(),
  nsiId: z.string().trim().min(1).max(128).refine(validMerchantText).optional(),
  country: z
    .string()
    .regex(/^[A-Z]{2}$/)
    .optional(),
});
export const SUBMITTED = z.object({
  submissionId: z.guid(),
  displayName: z.string().nullable(),
  dedupHits: z.array(z.object({ id: z.guid(), canonicalName: z.string() })),
});

const quota = z.object({
  open: z.int(),
  weekly: z.int(),
  weeklyDelay: z.int().nullable(),
  pauseDelay: z.int().nullable(),
});

async function checkQuota(db: Db, spaceId: string) {
  await lockMerchantChanges(db, spaceId);
  const [row] = await db.execute(sql`
    with recent as (
      select status, created_at, decided_at
      from ${merchantSubmissions}
      where space_id = ${spaceId} and (
        status = 'open' or created_at > now() - interval '7 days'
        or decided_at > now() - make_interval(days => ${2 * REJECTIONS_PAUSE_DAYS})
      )
    ), rejected as (
      select decided_at, lag(decided_at, ${REJECTIONS_THRESHOLD - 1}) over (order by decided_at) as first_at
      from recent where status = 'rejected'
    ), weekly as (
      select created_at from recent where created_at > now() - interval '7 days'
    )
    select
      (select count(*)::int from recent where status = 'open') as open,
      (select count(*)::int from weekly) as weekly,
      (select ceil(extract(epoch from min(created_at) + interval '7 days' - now()))::int
        from weekly) as "weeklyDelay",
      (select ceil(extract(epoch from max(decided_at) + make_interval(days => ${REJECTIONS_PAUSE_DAYS}) - now()))::int
        from rejected
        where first_at > decided_at - make_interval(days => ${REJECTIONS_PAUSE_DAYS})) as "pauseDelay"
  `);
  const { open, weekly, weeklyDelay, pauseDelay } = quota.parse(row);
  if (pauseDelay && pauseDelay > 0) refuse("rejections_pause", REJECTIONS_THRESHOLD, pauseDelay);
  if (weekly >= SUBMISSIONS_PER_7D_MAX && weeklyDelay)
    refuse("weekly_submissions", weekly, weeklyDelay);
  if (open >= SUBMISSIONS_OPEN_MAX) refuse("open_submissions", open, 86400);
}

function refuse(
  reason: "open_submissions" | "weekly_submissions" | "rejections_pause",
  count: number,
  retryAfterSeconds: number,
): never {
  const date = new Date(Date.now() + retryAfterSeconds * 1000).toISOString().slice(0, 10);
  const values = { count, date };
  const error =
    reason === "open_submissions"
      ? t("merchants.openSubmissions", values)
      : reason === "weekly_submissions"
        ? t("merchants.weeklySubmissions", values)
        : t("merchants.rejectionsPause", values);
  throw doorError({ code: "RATE_LIMITED", reason, retryAfterSeconds, error });
}

export async function submitMerchant(
  db: Db,
  spaceId: string,
  input: z.output<typeof SUBMIT>,
  write: SuggestName,
) {
  const { transactionId, proposedName, merchantId } = input;
  const domain = input.domain === undefined ? undefined : registrableDomain(input.domain);
  if (input.domain !== undefined && !domain)
    throw doorError({ code: "BAD_REQUEST", reason: "domain: expected a registrable domain" });
  const [source] = await correctionSource(db, spaceId, transactionId);
  if (!source) throw doorError({ code: "FORBIDDEN" });
  const normalized = source.rawDescription && descriptor(source);
  if (!normalized) throw doorError({ code: "BAD_REQUEST", reason: "missing_descriptor" });
  if (merchantId && !(await approvedMerchantsByIds(db, [merchantId])).length)
    throw doorError({ code: "NOT_FOUND" });
  await checkQuota(db, spaceId);
  const dedupHits = await approvedDuplicates(db, {
    proposedName,
    domain,
    country: input.country ?? source.countryCode ?? (await homeCountry(db, spaceId)),
    wikidataId: input.wikidataId,
    nsiId: input.nsiId,
  });
  const submissionId = crypto.randomUUID();
  await db.execute(sql`
    insert into ${merchantSubmissions}
      (id, space_id, kind, merchant_id, descriptor, proposed_name, domain, dedup_hits)
    values (
      ${submissionId}, ${spaceId}, ${merchantId ? "correction" : "new"}, ${merchantId ?? null},
      ${normalized}, ${proposedName}, ${domain ?? null}, ${JSON.stringify(dedupHits)}::jsonb
    )
  `);
  const saved = await write(db, spaceId, source, proposedName);
  if (!saved.ok) throw doorError(saved.refusal);
  const { displayName } = saved;
  const event: DomainEvent = {
    event: "merchant.submitted",
    keyParts: [submissionId],
    payload: { submissionId, transactionId, dedupHits },
    undo: null,
  };
  return { result: { submissionId, dedupHits, displayName }, event };
}
