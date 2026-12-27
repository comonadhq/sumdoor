import { categoryColour } from "@sumdoor/categories";
import { categories } from "@sumdoor/db/schema";
import type { CategoryColour } from "@sumdoor/db/vocabularies";
import { SOURCE_LOCALE } from "@sumdoor/i18n/locales";
import { z } from "zod";

const LABELS = z.record(z.string(), z.string());

export const CATEGORY_COLUMNS = {
  id: categories.id,
  spaceId: categories.spaceId,
  parentId: categories.parentId,
  slug: categories.slug,
  name: categories.name,
  labels: categories.labels,
  icon: categories.icon,
  colour: categories.colour,
  flowTypeDefault: categories.flowTypeDefault,
  system: categories.system,
};

export type CategoryRow = Pick<typeof categories.$inferSelect, keyof typeof CATEGORY_COLUMNS>;

// Source: ADR 0023 D5; B10 Contracts › `categories`. Only Enrichment turns a row into its name.
export function categoryName({ id, name, labels }: CategoryRow): string {
  const shown = name ?? LABELS.parse(labels)[SOURCE_LOCALE];
  if (shown === undefined) throw new Error(`category ${id}: no label in ${SOURCE_LOCALE}`);
  return shown;
}

export const shownColour = ({ colour, slug }: CategoryRow): CategoryColour =>
  colour ?? categoryColour(slug);
