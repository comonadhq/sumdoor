export type TreeNode = { readonly slug: string; readonly parent: string | null };

export type TreeProblem =
  | { readonly kind: "duplicate_slug"; readonly slug: string }
  | { readonly kind: "unknown_parent"; readonly slug: string; readonly parent: string }
  | { readonly kind: "cycle"; readonly slugs: readonly string[] };

export type TreeResult<Node extends TreeNode> =
  | { readonly ok: true; readonly levels: readonly (readonly Node[])[] }
  | { readonly ok: false; readonly problem: TreeProblem };

const bySlug = (a: TreeNode, b: TreeNode): number =>
  a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0;

/** The Category tree parents before children: one level per depth, each level sorted by slug. */
export function treeLevels<Node extends TreeNode>(nodes: readonly Node[]): TreeResult<Node> {
  const slugs = new Set<string>();
  for (const { slug } of nodes) {
    if (slugs.has(slug)) return { ok: false, problem: { kind: "duplicate_slug", slug } };
    slugs.add(slug);
  }
  for (const { slug, parent } of nodes) {
    if (parent !== null && !slugs.has(parent)) {
      return { ok: false, problem: { kind: "unknown_parent", slug, parent } };
    }
  }

  const levels: Node[][] = [];
  const placed = new Set<string>();
  let waiting = [...nodes].sort(bySlug);
  while (waiting.length > 0) {
    const level = waiting.filter(({ parent }) => parent === null || placed.has(parent));
    if (level.length === 0) {
      return { ok: false, problem: { kind: "cycle", slugs: waiting.map(({ slug }) => slug) } };
    }
    waiting = waiting.filter((node) => !level.includes(node));
    for (const { slug } of level) placed.add(slug);
    levels.push(level);
  }
  return { ok: true, levels };
}
