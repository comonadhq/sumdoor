import type { Db } from "@sumdoor/db/queries/db";
import {
  accountKindLabels as accountKindLabelsTable,
  accountWrappers,
  countries,
  countryProfiles,
  merchants,
} from "@sumdoor/db/schema";
import type { AccountKind } from "@sumdoor/db/vocabularies";
import { ACCOUNT_KINDS, WRAPPER_LIQUIDITIES } from "@sumdoor/db/vocabularies";
import { DEDUP_TRGM_MIN, type MerchantAlias } from "@sumdoor/merchants";
import { and, asc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";

export type CountryDefaults = {
  readonly code: string;
  readonly currencyDefault: string;
  readonly localeDefault: string;
  readonly timezoneDefault: string;
};

export type AccountKindLabels = {
  readonly kind: AccountKind;
  readonly labels: Readonly<Record<string, string>>;
};

const KIND_LABELS = z.array(
  z.object({ kind: z.enum(ACCOUNT_KINDS), labels: z.record(z.string(), z.string()) }),
);

/** The onboarding defaults of each country with a profile (ADR 0012 D1). */
export async function countryDefaults(db: Db): Promise<readonly CountryDefaults[]> {
  return db
    .select({
      code: countryProfiles.code,
      currencyDefault: countryProfiles.currencyDefault,
      localeDefault: countryProfiles.localeDefault,
      timezoneDefault: countryProfiles.timezoneDefault,
    })
    .from(countryProfiles)
    .orderBy(asc(countryProfiles.code));
}

/** The names of each Account kind in one market, keyed by copy locale (ADR 0012 D1). */
export async function accountKindLabels(
  db: Db,
  countryCode: string,
): Promise<readonly AccountKindLabels[]> {
  const rows = await db
    .select({ kind: accountKindLabelsTable.kind, labels: accountKindLabelsTable.labels })
    .from(accountKindLabelsTable)
    .where(eq(accountKindLabelsTable.countryCode, countryCode))
    .orderBy(asc(accountKindLabelsTable.kind));
  return KIND_LABELS.parse(rows);
}

const WRAPPER = z.object({
  code: z.string(),
  countryCode: z.string(),
  kind: z.enum(ACCOUNT_KINDS),
  labels: z.record(z.string(), z.string()),
  availableFrom: z.iso.date().nullable(),
  availableTo: z.iso.date().nullable(),
  netWorthGroup: z.string(),
  liquidity: z.enum(WRAPPER_LIQUIDITIES),
});

export type AccountWrapper = z.output<typeof WRAPPER>;

export async function wrapperCatalogue(db: Db): Promise<readonly AccountWrapper[]> {
  const { code, countryCode, kind, labels, availableFrom, availableTo, netWorthGroup, liquidity } =
    accountWrappers;
  const rows = await db
    .select({
      code,
      countryCode,
      kind,
      labels,
      availableFrom,
      availableTo,
      netWorthGroup,
      liquidity,
    })
    .from(accountWrappers)
    .orderBy(asc(code));
  return z.array(WRAPPER).parse(rows);
}

export async function isCountry(db: Db, code: string): Promise<boolean> {
  const found = await db
    .select({ code: countries.code })
    .from(countries)
    .where(eq(countries.code, code));
  return found.length === 1;
}

export async function countryCodes(db: Db): Promise<readonly { readonly code: string }[]> {
  return db.select({ code: countries.code }).from(countries).orderBy(asc(countries.code));
}

export async function hasClientAuthorisation(
  db: Db,
  clientId: string,
  spaceId: string,
): Promise<boolean> {
  const existing = await db.execute(sql`select 1 as found
      from private.platform_audit
      where door = 'oauth.authorize'
        and target_kind = 'oauth_client'
        and target_id = ${clientId}
        and space_id = ${spaceId}::uuid
      limit 1`);
  return existing.length > 0;
}

const assignmentMerge = z.object({ loser_id: z.guid(), winner_id: z.guid() });

export async function assignmentMergeWinners(db: Db, activityId: string) {
  const rows = await db.execute(sql`select loser_id, winner_id
    from private.assignment_merge_winners(${activityId})`);
  const pairs = z.array(assignmentMerge).parse(rows);
  return new Map(pairs.map(({ loser_id, winner_id }) => [loser_id, winner_id]));
}

export async function lockApprovedMerchants(db: Db, ids: readonly string[]) {
  if (!ids.length) return true;
  const [row] = await db.execute(sql`select private.lock_rule_merchants(
    array[${sql.join(
      ids.map((id) => sql`${id}`),
      sql`,`,
    )}]::uuid[]) as approved`);
  return row?.approved === true;
}

export async function approvedMerchantsByIds(db: Db, ids: readonly string[]) {
  if (ids.length === 0) return [];
  return db
    .select({
      id: merchants.id,
      canonicalName: merchants.canonicalName,
      slug: merchants.slug,
      domain: merchants.domain,
      countryCodes: merchants.countryCodes,
      mcc: merchants.mcc,
      defaultCategoryId: merchants.defaultCategoryId,
      logoPath: merchants.logoPath,
      logoSource: merchants.logoSource,
      logoEtag: merchants.logoEtag,
      takedown: merchants.takedown,
    })
    .from(merchants)
    .where(
      and(
        eq(merchants.status, "approved"),
        isNull(merchants.mergedInto),
        inArray(merchants.id, ids),
      ),
    )
    .orderBy(asc(merchants.id));
}

export async function approvedCandidates(
  db: Db,
  names: readonly { id: string; name: string }[],
  aliases: readonly MerchantAlias[],
) {
  const trigrams = names.length
    ? await db
        .select({
          id: sql<string>`input.id`,
          merchantId: merchants.id,
          similarity: sql<number>`extensions.similarity(${merchants.canonicalName}, input.name)`,
        })
        .from(merchants)
        .innerJoin(
          sql`(values ${sql.join(
            names.map(({ id, name }) => sql`(${id}::text,${name}::text)`),
            sql`,`,
          )}) as input(id,name)`,
          sql`extensions.similarity(${merchants.canonicalName}, input.name) >= 0.55`,
        )
        .where(and(eq(merchants.status, "approved"), isNull(merchants.mergedInto)))
    : [];
  const ids = [
    ...new Set([...aliases.map((a) => a.merchantId), ...trigrams.map((t) => t.merchantId)]),
  ];
  const approved = ids.length
    ? await db
        .select({
          id: merchants.id,
          canonicalName: merchants.canonicalName,
          defaultCategoryId: merchants.defaultCategoryId,
          countryCodes: merchants.countryCodes,
          mcc: merchants.mcc,
        })
        .from(merchants)
        .where(
          and(
            eq(merchants.status, "approved"),
            isNull(merchants.mergedInto),
            inArray(merchants.id, ids),
          ),
        )
    : [];
  const allowed = new Set(approved.map((m) => m.id));
  return {
    merchants: approved.map((m) => ({ ...m, status: "approved" as const })),
    aliases: aliases
      .filter((a) => a.status === "active" && allowed.has(a.merchantId))
      .map((a) => ({ ...a, status: "active" as const })),
    trigrams: trigrams.filter((t) => allowed.has(t.merchantId)),
  };
}

export async function approvedSearch(db: Db, query: string, privateIds: string[], limit: number) {
  if (!Number.isSafeInteger(limit) || limit <= 0) return [];
  const trimmed = query.trim();
  const term = sql`nullif(btrim(lower(util.immutable_unaccent(${trimmed}))), '')`;
  const matches =
    trimmed === ""
      ? undefined
      : or(
          sql`strpos(lower(util.immutable_unaccent(${merchants.canonicalName})), ${term}) > 0`,
          sql`strpos(lower(util.immutable_unaccent(${merchants.domain})), ${term}) > 0`,
          inArray(merchants.id, privateIds),
        );
  const hits = await db
    .select({ id: merchants.id })
    .from(merchants)
    .where(and(eq(merchants.status, "approved"), isNull(merchants.mergedInto), matches))
    .orderBy(asc(merchants.canonicalName), asc(merchants.id))
    .limit(limit);
  return hits.map((hit) => hit.id);
}

export async function approvedDuplicates(
  db: Db,
  input: {
    wikidataId?: string | undefined;
    nsiId?: string | undefined;
    domain?: string | undefined;
    proposedName: string;
    country: string | null;
  },
) {
  const rank = sql`case
    when ${merchants.wikidataId} = ${input.wikidataId ?? null} then 1
    when ${merchants.nsiId} = ${input.nsiId ?? null} then 2
    when ${merchants.domain} = ${input.domain ?? null} then 3
    when ${input.country} = any(${merchants.countryCodes})
      and extensions.similarity(${merchants.canonicalName}, ${input.proposedName}) >= ${DEDUP_TRGM_MIN}::real then 4
  end`;
  return db
    .select({ id: merchants.id, canonicalName: merchants.canonicalName })
    .from(merchants)
    .where(and(eq(merchants.status, "approved"), sql`(${rank}) is not null`))
    .orderBy(rank, asc(merchants.id))
    .limit(50);
}
