import type { Category } from "./door-types";

export type CategoryNode = {
  readonly category: Category;
  readonly depth: number;
  readonly parentName: string | null;
};

export type TreeMatch = "match" | "ancestor";

export function categoryNodes(parentsFirst: readonly Category[]): readonly CategoryNode[] {
  const byId = new Map<string, CategoryNode>();
  for (const category of parentsFirst) {
    const parent = category.parentId === null ? undefined : byId.get(category.parentId);
    byId.set(category.id, {
      category,
      depth: parent === undefined ? 0 : parent.depth + 1,
      parentName: parent?.category.name ?? null,
    });
  }
  return [...byId.values()];
}

const searchable = (text: string) =>
  text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().trim();

export function searchCategories(
  categories: readonly Category[],
  query: string,
): ReadonlyMap<string, TreeMatch> {
  const wanted = searchable(query);
  const byId = new Map(categories.map((category) => [category.id, category]));
  const found = new Map<string, TreeMatch>();
  for (const category of categories) {
    if (!searchable(category.name).includes(wanted)) continue;
    found.set(category.id, "match");
    let parentId = category.parentId;
    while (parentId !== null && !found.has(parentId)) {
      found.set(parentId, "ancestor");
      parentId = byId.get(parentId)?.parentId ?? null;
    }
  }
  return found;
}

export function categorySearch(
  categories: readonly Category[],
): (query: string) => ReadonlyMap<string, TreeMatch> {
  let last = { query: "", found: searchCategories(categories, "") };
  return (query) => {
    if (query !== last.query) last = { query, found: searchCategories(categories, query) };
    return last.found;
  };
}

export const firstMatch = (
  categories: readonly Category[],
  found: ReadonlyMap<string, TreeMatch>,
): string | null => categories.find(({ id }) => found.get(id) === "match")?.id ?? null;
