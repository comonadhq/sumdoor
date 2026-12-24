import { describe, expect, test } from "bun:test";

import { treeLevels, type TreeNode } from "./tree";

const node = (slug: string, parent: string | null = null): TreeNode => ({ slug, parent });

describe("treeLevels", () => {
  test("puts each parent in a level before its children, and sorts a level by slug", () => {
    const [council, income, taxes, salary, band] = [
      node("council-tax", "taxes"),
      node("income"),
      node("taxes"),
      node("salary", "income"),
      node("band-d", "council-tax"),
    ];
    expect(treeLevels([band, council, taxes, salary, income])).toEqual({
      ok: true,
      levels: [[income, taxes], [council, salary], [band]],
    });
  });

  test("gives one order whatever the input order", () => {
    const nodes = [node("b", "a"), node("c", "a"), node("a"), node("d", "c")];
    expect(treeLevels([...nodes].reverse())).toEqual(treeLevels(nodes));
  });

  test("returns no level for an empty tree", () => {
    expect(treeLevels([])).toEqual({ ok: true, levels: [] });
  });

  test("refuses a slug that two nodes carry", () => {
    expect(treeLevels([node("taxes"), node("taxes")])).toEqual({
      ok: false,
      problem: { kind: "duplicate_slug", slug: "taxes" },
    });
  });

  test("refuses a parent that is not in the tree", () => {
    expect(treeLevels([node("council-tax", "taxes")])).toEqual({
      ok: false,
      problem: { kind: "unknown_parent", slug: "council-tax", parent: "taxes" },
    });
  });

  test("refuses a cycle and names every node that never reaches the top level", () => {
    expect(treeLevels([node("top"), node("b", "a"), node("a", "b"), node("c", "a")])).toEqual({
      ok: false,
      problem: { kind: "cycle", slugs: ["a", "b", "c"] },
    });
    expect(treeLevels([node("self", "self")])).toEqual({
      ok: false,
      problem: { kind: "cycle", slugs: ["self"] },
    });
  });
});
