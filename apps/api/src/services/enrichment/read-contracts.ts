import { type CadenceHint, parseCadenceHint } from "@sumdoor/categories";
import type { Db } from "@sumdoor/db/queries/db";
import {
  categories,
  categoryMappings as mappings,
  merchantAliases,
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
import { normaliseDescriptor } from "@sumdoor/merchants";
import { and, asc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";

import { descriptorsByIds, ENRICHMENT_BATCH_SIZE } from "../ledger/read-contracts";
import { approvedCandidates } from "../platform/read-contracts";
import { CATEGORY_COLUMNS, categoryName, shownColour } from "./category-row";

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
  const aliases = await db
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
  const names = rows.flatMap((row) =>
    [row.rawDescription, row.counterpartyName].flatMap((text) => {
      const name = text && normaliseDescriptor(text).normalized;
      return name ? [{ id: row.id, name }] : [];
    }),
  );
  const { approved, trigrams } = await approvedCandidates(
    db,
    names,
    aliases.map((a) => a.merchantId),
  );
  const ids = new Set(approved.map((m) => m.id));
  return {
    merchants: approved.map((m) => ({ ...m, status: "approved" })),
    aliases: aliases.filter((a) => ids.has(a.merchantId)).map((a) => ({ ...a, status: "active" })),
    trigrams: trigrams.filter((t) => ids.has(t.merchantId)),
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
