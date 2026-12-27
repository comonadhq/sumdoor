import { type CadenceHint, parseCadenceHint } from "@sumdoor/categories";
import type { Db } from "@sumdoor/db/queries/db";
import { categories, categoryMappings as mappings } from "@sumdoor/db/schema";
import type {
  CategoryColour,
  CategoryFlowTypeDefault,
  CategoryMappingMatch,
  CategoryMappingProvider,
} from "@sumdoor/db/vocabularies";
import { and, asc, eq, inArray, isNull, or, sql } from "drizzle-orm";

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
