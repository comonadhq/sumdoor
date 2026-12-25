import { expect, test } from "bun:test";

import { categoryNodes, categorySearch, firstMatch, searchCategories } from "./category-tree";
import type { Category } from "./door-types";

const category = (id: string, name: string, parentId: string | null = null): Category => ({
  id,
  parentId,
  slug: id,
  name,
  icon: null,
  colour: "chart-1",
  colourChosen: false,
  flowTypeDefault: null,
  system: false,
  seeded: true,
});

const TREE = [
  category("eating-out", "Eating out"),
  category("cafe", "Café", "eating-out"),
  category("espresso", "Espresso", "cafe"),
  category("housing", "Housing"),
  category("rent", "Rent", "housing"),
];

test("each Category knows its depth and the name of its parent", () => {
  expect(categoryNodes(TREE).map(({ category: { id }, ...place }) => [id, place])).toEqual([
    ["eating-out", { depth: 0, parentName: null }],
    ["cafe", { depth: 1, parentName: "Eating out" }],
    ["espresso", { depth: 2, parentName: "Café" }],
    ["housing", { depth: 0, parentName: null }],
    ["rent", { depth: 1, parentName: "Housing" }],
  ]);
});

test("a search keeps each match and every ancestor of a match, and nothing else", () => {
  expect([...searchCategories(TREE, "espresso")].sort()).toEqual([
    ["cafe", "ancestor"],
    ["eating-out", "ancestor"],
    ["espresso", "match"],
  ]);
});

test("a Category that matches is a match, also when a child of it matches", () => {
  const tree = [category("parent", "Car"), category("child", "Car wash", "parent")];
  const matches = [
    ["child", "match"],
    ["parent", "match"],
  ] as const;
  expect([...searchCategories(tree, "car")].sort()).toEqual(matches.map((row) => [...row]));
  expect([...searchCategories([...tree].reverse(), "car")].sort()).toEqual(
    matches.map((row) => [...row]),
  );
});

test("a search does not depend on case, accents or outer spaces", () => {
  expect([...searchCategories(TREE, "  CAFE ")]).toEqual([
    ["cafe", "match"],
    ["eating-out", "ancestor"],
  ]);
});

test("a search that no name holds finds nothing, and an empty one finds each Category", () => {
  expect([...searchCategories(TREE, "zebra")]).toEqual([]);
  expect([...searchCategories(TREE, " ").values()]).toEqual(TREE.map(() => "match"));
});

test("[control:B10-S4-MATCH] the first match is a Category that the search names, not its ancestor", () => {
  const find = categorySearch(TREE);
  expect(
    ["espresso", "rent", "zebra", "", "rent"].map((query) => firstMatch(TREE, find(query))),
  ).toEqual(["espresso", "rent", null, "eating-out", "rent"]);
});
