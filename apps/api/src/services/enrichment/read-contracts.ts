import { type CadenceHint, parseCadenceHint } from "@sumdoor/categories";
import type { Db } from "@sumdoor/db/queries/db";
import {
  categories,
  categoryMappings as mappings,
  merchantAliases,
  merchantSubmissions,
  rules,
  spaceMerchantOverrides,
} from "@sumdoor/db/schema";
import {
  MERCHANT_ALIAS_KINDS,
  MERCHANT_ALIAS_PROVIDERS,
  MERCHANT_ALIAS_SCOPES,
} from "@sumdoor/db/vocabularies";
import type {
  CategoryColour,
  CategoryFlowTypeDefault,
  CategoryMappingMatch,
  CategoryMappingProvider,
} from "@sumdoor/db/vocabularies";
import { ALIAS_TIERS, normaliseDescriptor, resolveMerchant } from "@sumdoor/merchants";
import { createClient } from "@supabase/supabase-js";
import { and, asc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";

import { homeCountry } from "../access/read-contracts";
import {
  descriptorsByIds,
  ENRICHMENT_BATCH_SIZE,
  type SearchMatchMode,
} from "../ledger/read-contracts";
import { submittedTransaction } from "../notifications/read-contracts";
import {
  approvedCandidates,
  approvedMerchantsByIds,
  approvedSearch,
} from "../platform/read-contracts";
import { CATEGORY_COLUMNS, categoryName, shownColour } from "./category-row";
import { resolveLogos } from "./logos";

export async function systemCategoryBySlug(db: Db, slug: string) {
  const [row] = await db
    .select({ id: categories.id })
    .from(categories)
    .where(and(isNull(categories.spaceId), eq(categories.system, true), eq(categories.slug, slug)));
  if (!row) throw new Error("Missing global system Category: " + slug);
  return row.id;
}

export type CategoryMapping = {
  readonly categoryId: string;
  readonly match: CategoryMappingMatch;
};

/** The Category of each Provider code: the row of the home country, else the row for every market (ADR 0012 D1). */
export async function categoryMappings(
  db: Db,
  batch: {
    readonly provider: CategoryMappingProvider;
    readonly codes: readonly string[];
    readonly country: string | null;
  },
): Promise<ReadonlyMap<string, CategoryMapping>> {
  if (batch.codes.length === 0) return new Map();
  const everyMarket = isNull(mappings.country);
  const rows = await db
    .select({
      code: mappings.providerCode,
      categoryId: mappings.categoryId,
      match: mappings.match,
    })
    .from(mappings)
    .where(
      and(
        eq(mappings.provider, batch.provider),
        inArray(mappings.providerCode, [...new Set(batch.codes)]),
        batch.country === null ? everyMarket : or(everyMarket, eq(mappings.country, batch.country)),
      ),
    )
    .orderBy(sql`${mappings.country} nulls first`);
  return new Map(rows.map(({ code, ...mapping }) => [code, mapping]));
}

export type ResolvedCategory = {
  readonly id: string;
  readonly parentId: string | null;
  readonly slug: string;
  readonly name: string;
  readonly icon: string | null;
  readonly colour: CategoryColour;
  readonly flowTypeDefault: CategoryFlowTypeDefault | null;
  readonly system: boolean;
  readonly cadenceHint: CadenceHint | null;
  readonly amountAgnostic: boolean;
};

function cadenceHintOf(id: string, stored: unknown): CadenceHint | null {
  if (stored === null) return null;
  const parsed = parseCadenceHint(stored);
  if (!parsed.ok) throw new Error(`category ${id}: ${parsed.problem}`);
  return parsed.value;
}

/** The Categories a row of the Space can name, by id: its own and every global one, whatever its countries (ADR 0012 D1). */
export async function categoriesByIds(
  db: Db,
  spaceId: string,
  ids: readonly string[],
): Promise<readonly ResolvedCategory[]> {
  if (ids.length === 0) return [];
  const rows = await db
    .select({
      ...CATEGORY_COLUMNS,
      cadenceHint: categories.cadenceHint,
      amountAgnostic: categories.amountAgnostic,
    })
    .from(categories)
    .where(
      and(
        inArray(categories.id, [...new Set(ids)]),
        or(isNull(categories.spaceId), eq(categories.spaceId, spaceId)),
      ),
    )
    .orderBy(asc(categories.id));
  return rows.map((row) => ({
    id: row.id,
    parentId: row.parentId,
    slug: row.slug,
    name: categoryName(row),
    icon: row.icon,
    colour: shownColour(row),
    flowTypeDefault: row.flowTypeDefault,
    system: row.system,
    cadenceHint: cadenceHintOf(row.id, row.cadenceHint),
    amountAgnostic: row.amountAgnostic,
  }));
}

export const CANDIDATE_PROCEDURE = "merchants.candidates";
export const candidateInput = z.strictObject({
  spaceId: z.guid(),
  transactionIds: z.array(z.guid()).min(1).max(ENRICHMENT_BATCH_SIZE),
});
export const candidateResult = z.strictObject({
  merchants: z.array(
    z.strictObject({
      id: z.guid(),
      canonicalName: z.string(),
      countryCodes: z.array(z.string()),
      mcc: z.array(z.string()),
      defaultCategoryId: z.guid().nullable(),
      status: z.literal("approved"),
    }),
  ),
  aliases: z.array(
    z.strictObject({
      id: z.guid(),
      merchantId: z.guid(),
      kind: z.enum(MERCHANT_ALIAS_KINDS),
      pattern: z.string(),
      weight: z.int(),
      spaceId: z.guid().nullable(),
      provider: z.enum(MERCHANT_ALIAS_PROVIDERS).nullable(),
      country: z.string().nullable(),
      scope: z.enum(MERCHANT_ALIAS_SCOPES),
      status: z.literal("active"),
    }),
  ),
  trigrams: z.array(
    z.strictObject({ id: z.guid(), merchantId: z.guid(), similarity: z.number().min(0).max(1) }),
  ),
});
export type CandidateResult = z.infer<typeof candidateResult>;

export async function merchantCandidates(
  db: Db,
  { spaceId, transactionIds }: z.infer<typeof candidateInput>,
): Promise<CandidateResult> {
  const rows = await descriptorsByIds(db, spaceId, transactionIds);
  if (!rows.length || rows.length !== new Set(transactionIds).size)
    return { merchants: [], aliases: [], trigrams: [] };
  const aliases = await activeAliases(db, spaceId);
  const names = rows.flatMap((row) =>
    [row.rawDescription, row.counterpartyName].flatMap((text) => {
      const name = text && normaliseDescriptor(text).normalized;
      return name ? [{ id: row.id, name }] : [];
    }),
  );
  return approvedCandidates(db, names, aliases);
}

function activeAliases(db: Db, spaceId: string) {
  return db
    .select()
    .from(merchantAliases)
    .where(
      and(
        eq(merchantAliases.status, "active"),
        or(
          and(eq(merchantAliases.scope, "global"), isNull(merchantAliases.spaceId)),
          and(eq(merchantAliases.scope, "space"), eq(merchantAliases.spaceId, spaceId)),
        ),
      ),
    );
}

const GUESS_TIERS: readonly string[] = [...ALIAS_TIERS.map(([source]) => source), "trigram"];

export async function merchantGuess(db: Db, spaceId: string, descriptor: string) {
  const unresolved = {
    resolved: false,
    merchantId: null,
    source: "descriptor",
    confidence: null,
  } as const;
  const name = normaliseDescriptor(descriptor).normalized;
  if (!name) return unresolved;
  const country = await homeCountry(db, spaceId);
  if (!country) return unresolved;
  const { merchants, aliases, trigrams } = await approvedCandidates(
    db,
    [{ id: "descriptor", name }],
    await activeAliases(db, spaceId),
  );
  const spaceAliasIds = new Set(
    aliases.filter((alias) => alias.scope === "space").map((alias) => alias.id),
  );
  const matches = MERCHANT_ALIAS_PROVIDERS.map((provider) =>
    resolveMerchant(
      { rawDescriptor: descriptor, provider, spaceId, homeCountry: country, amountSign: "debit" },
      { merchants, aliases, trigramCandidates: trigrams },
    ),
  ).filter((match) => match.resolved);
  const corrections = matches.filter(
    (match) => match.matchedAliasId !== null && spaceAliasIds.has(match.matchedAliasId),
  );
  const candidates = corrections.length ? corrections : matches;
  const [best] = candidates.sort(
    (a, b) =>
      GUESS_TIERS.indexOf(a.source) - GUESS_TIERS.indexOf(b.source) ||
      b.confidence - a.confidence ||
      (a.matchedAliasId ?? "").localeCompare(b.matchedAliasId ?? ""),
  );
  if (!best || candidates.some((match) => match.merchantId !== best.merchantId)) return unresolved;
  const merchant = merchants.find((m) => m.id === best.merchantId);
  if (!merchant) return unresolved;
  return {
    resolved: true as const,
    merchantId: merchant.id,
    canonicalName: merchant.canonicalName,
    source: best.source,
    confidence: best.confidence,
  };
}

export async function merchantNames(db: Db, spaceId: string, ids: readonly string[]) {
  if (!ids.length) return new Map<string, string | null>();
  const overrides = await db
    .select({ id: spaceMerchantOverrides.merchantId, name: spaceMerchantOverrides.displayName })
    .from(spaceMerchantOverrides)
    .where(
      and(
        eq(spaceMerchantOverrides.spaceId, spaceId),
        inArray(spaceMerchantOverrides.merchantId, [...ids]),
      ),
    );
  return new Map(overrides.map(({ id, name }) => [id, name]));
}

export async function childHints(
  db: Db,
  spaceId: string,
  country: string | null,
  parents: readonly string[],
) {
  if (!country || !parents.length) return [];
  return db
    .select({ id: categories.id, parentId: categories.parentId, hints: categories.payeeHints })
    .from(categories)
    .where(
      and(
        or(isNull(categories.spaceId), eq(categories.spaceId, spaceId)),
        inArray(categories.parentId, [...parents]),
        sql`${country} = any(${categories.countryCodes})`,
      ),
    )
    .orderBy(asc(categories.id));
}

export const LOGO = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("monogram"), name: z.string(), takenDown: z.boolean() }),
  z.object({ kind: z.enum(["admin", "private", "provider"]), name: z.string(), src: z.string() }),
  z.object({
    kind: z.literal("brandfetch"),
    name: z.string(),
    domain: z.string(),
    brandfetchClientId: z.string(),
  }),
]);

export const MERCHANT_STORAGE = z.object({
  SUPABASE_URL: z.url(),
  SUPABASE_SECRET_KEY: z.string().trim().min(1),
});

export function merchantStorage() {
  const config = MERCHANT_STORAGE.parse(process.env);
  return createClient(config.SUPABASE_URL, config.SUPABASE_SECRET_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  }).storage;
}

export const MERCHANT = z.object({
  id: z.guid(),
  canonicalName: z.string(),
  domain: z.string().nullable(),
  displayName: z.string(),
  privateName: z.string().nullable(),
  logo: LOGO,
});
export type MerchantView = z.output<typeof MERCHANT>;
export async function matchingPrivateNames(
  db: Db,
  spaceId: string,
  mode: SearchMatchMode,
  query: string,
) {
  const { displayName, merchantId } = spaceMerchantOverrides;
  const matches =
    mode === "fts"
      ? sql`util.generate_transactions_fts(null, ${displayName}, null)
        @@ plainto_tsquery('pg_catalog.simple', util.immutable_unaccent(${query}))`
      : sql`extensions.word_similarity(${query}, ${displayName}) >= 0.6::real`;
  const rows = await db
    .select({ merchantId })
    .from(spaceMerchantOverrides)
    .where(and(eq(spaceMerchantOverrides.spaceId, spaceId), matches));
  const approved = await approvedMerchantsByIds(
    db,
    rows.map((row) => row.merchantId),
  );
  return approved.map((row) => row.id);
}

export async function searchMerchants(
  db: Db,
  spaceId: string,
  { query: rawQuery, limit }: { query: string; limit: number },
) {
  const query = rawQuery.trim();
  if (!Number.isSafeInteger(limit) || limit <= 0) return [];
  const term = sql`nullif(btrim(lower(util.immutable_unaccent(${query}))), '')`;
  const overrides =
    query === ""
      ? []
      : await db
          .select({ id: spaceMerchantOverrides.merchantId })
          .from(spaceMerchantOverrides)
          .where(
            and(
              eq(spaceMerchantOverrides.spaceId, spaceId),
              sql`strpos(lower(util.immutable_unaccent(${spaceMerchantOverrides.displayName})), ${term}) > 0`,
            ),
          );
  const ids = await approvedSearch(
    db,
    query,
    overrides.map((o) => o.id),
    limit,
  );
  const views = await merchantViews(db, spaceId, ids);
  return ids.flatMap((id) => views.get(id) ?? []);
}

async function visibleMerchants(db: Db, spaceId: string, ids: readonly string[]) {
  const approved = await approvedMerchantsByIds(db, [...new Set(ids)]);
  if (!approved.length) return [];
  const overrides = await db
    .select()
    .from(spaceMerchantOverrides)
    .where(
      and(
        eq(spaceMerchantOverrides.spaceId, spaceId),
        inArray(
          spaceMerchantOverrides.merchantId,
          approved.map((m) => m.id),
        ),
      ),
    );
  const byId = new Map(overrides.map((o) => [o.merchantId, o]));
  return approved.map((merchant) => {
    const override = byId.get(merchant.id) ?? null;
    return { merchant, override, name: override?.displayName ?? merchant.canonicalName };
  });
}

export async function merchantDisplayNames(db: Db, spaceId: string, ids: readonly string[]) {
  if (!ids.length) return new Map<string, string>();
  const [access] = await db.execute(
    sql`select has_table_privilege(current_user, 'public.merchants', 'select') as allowed`,
  );
  if (access?.allowed !== true) return new Map<string, string>();
  const rows = await visibleMerchants(db, spaceId, ids);
  return new Map(rows.map(({ merchant, name }) => [merchant.id, name]));
}

export async function merchantViews(
  db: Db,
  spaceId: string,
  ids: readonly string[],
): Promise<Map<string, MerchantView>> {
  const rows = await visibleMerchants(db, spaceId, ids);
  if (!rows.length) return new Map();
  const logos = await resolveLogos(merchantStorage(), spaceId, rows);
  return new Map(
    rows.map(({ merchant: { id, canonicalName, domain }, name, override }, i) => {
      const logo = logos[i];
      if (!logo) throw new Error("Missing Merchant logo result");
      return [
        id,
        {
          id,
          canonicalName,
          domain,
          displayName: name,
          privateName: override?.displayName ?? null,
          logo,
        },
      ];
    }),
  );
}

export type Governance = typeof import("./merchant-governance").governance;
export type ProposalsForReview = typeof import("./merchant-governance").proposalsForReview;

export async function preferenceSpaces(db: Db, merchantId: string) {
  const aliases = await db
    .selectDistinct({ spaceId: merchantAliases.spaceId })
    .from(merchantAliases)
    .where(and(eq(merchantAliases.merchantId, merchantId), eq(merchantAliases.scope, "space")));
  const overrides = await db
    .select({ spaceId: spaceMerchantOverrides.spaceId })
    .from(spaceMerchantOverrides)
    .where(eq(spaceMerchantOverrides.merchantId, merchantId));
  return [...aliases, ...overrides].flatMap(({ spaceId }) => (spaceId ? [spaceId] : []));
}

export async function mergePreferenceSpaces(db: Db, merchantId: string) {
  const condition = JSON.stringify({ all: [{ field: "merchantId", values: [merchantId] }] });
  const ruleSpaces = await db
    .selectDistinct({ spaceId: rules.spaceId })
    .from(rules)
    .where(
      and(
        isNull(rules.deletedAt),
        or(
          sql`${rules.actions}->>'merchantId' = ${merchantId}`,
          sql`${rules.conditions} @> ${condition}::jsonb`,
        ),
      ),
    );
  const corrections = await db
    .selectDistinct({ spaceId: merchantSubmissions.spaceId })
    .from(merchantSubmissions)
    .where(
      and(eq(merchantSubmissions.status, "open"), eq(merchantSubmissions.merchantId, merchantId)),
    );
  return [
    ...(await preferenceSpaces(db, merchantId)),
    ...ruleSpaces.map(({ spaceId }) => spaceId),
    ...corrections.map(({ spaceId }) => spaceId),
  ];
}

export const MERGE_PROCEDURE = "merchants.mergeSource";
export const mergeSource = z.object({ canonicalName: z.string() }).nullable();

export function duplicateAliasIds(loserId: string, winnerId: string, scope: "space" | "global") {
  return sql`select id from (
    select id, row_number() over (
      partition by space_id, kind, pattern, provider, country
      order by (merchant_id = ${winnerId}) desc, (status = 'active') desc, weight desc, id
    ) as position
    from public.merchant_aliases
    where scope = ${scope} and merchant_id in (${loserId}, ${winnerId})
  ) ranked where position > 1`;
}

export const DECISION_PROCEDURE = "merchants.resolutionSource";
export const resolutionSource = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("skip") }),
  z.object({
    kind: z.literal("rejected"),
    spaceId: z.guid(),
    transactionId: z.guid().optional(),
    proposedName: z.string(),
  }),
  z.object({ kind: z.literal("retired"), merchantId: z.guid() }),
  z.object({
    kind: z.enum(["approved", "updated"]),
    merchantId: z.guid(),
    canonicalName: z.string(),
  }),
]);
export type ResolutionSource = z.output<typeof resolutionSource>;

export async function resolutionSourceFor(
  db: Db,
  input: { merchantId?: string | undefined; submissionId?: string | undefined },
): Promise<ResolutionSource> {
  let merchantId = input.merchantId;
  if (input.submissionId) {
    const [row] = await db
      .select({
        spaceId: merchantSubmissions.spaceId,
        merchantId: merchantSubmissions.merchantId,
        status: merchantSubmissions.status,
        proposedName: merchantSubmissions.proposedName,
      })
      .from(merchantSubmissions)
      .where(eq(merchantSubmissions.id, input.submissionId));
    if (!row || row.status === "open") return { kind: "skip" };
    if (row.status === "rejected") {
      const transactionId = await submittedTransaction(db, row.spaceId, input.submissionId);
      return {
        kind: "rejected",
        spaceId: row.spaceId,
        proposedName: row.proposedName,
        ...(transactionId ? { transactionId } : {}),
      };
    }
    merchantId = row.merchantId ?? undefined;
  }
  if (!merchantId) return { kind: "skip" };
  const [merchant] = await approvedMerchantsByIds(db, [merchantId]);
  if (!merchant) return input.submissionId ? { kind: "skip" } : { kind: "retired", merchantId };
  return {
    kind: input.submissionId ? "approved" : "updated",
    merchantId,
    canonicalName: merchant.canonicalName,
  };
}

import { runWhere } from "@sumdoor/db/queries/rules";
import { ruleRuns } from "@sumdoor/db/schema";
export { ruleRunSpace } from "@sumdoor/db/queries/rules";
export async function ruleRunStatus(db: Db, spaceId: string, id: string) {
  const [row] = await db
    .select({ status: ruleRuns.status })
    .from(ruleRuns)
    .where(runWhere(spaceId, id));
  return row?.status;
}
