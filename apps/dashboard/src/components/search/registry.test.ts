import { describe, expect, test } from "bun:test";

import {
  type CommandPageRegistration,
  resolveSearchRegistry,
  type ResultSourceRegistration,
  SEARCH_REGISTRY,
} from "./registry";

const HITS: ResultSourceRegistration = {
  kind: "results",
  id: "planted-hits",
  block: "B09",
  component: () => null,
};

const SHORTCUTS: CommandPageRegistration = {
  kind: "page",
  id: "planted-shortcuts",
  block: "B09",
  labelKey: "common.theme.light",
  component: () => null,
};

describe("SEARCH_REGISTRY", () => {
  test("ships with no row and one section for the spine and for each lane, in order", async () => {
    const source = await Bun.file(new URL("./registry.ts", import.meta.url)).text();
    const sections = [...source.matchAll(/^ {2}\/\* lane: (\S+) \*\/$/gm)];

    expect(SEARCH_REGISTRY).toEqual([]);
    expect(sections.map(([, section]) => section)).toEqual(["spine", "A", "B", "C"]);
  });
});

describe("resolveSearchRegistry", () => {
  test("splits the rows by kind and keeps the order in which they are registered", () => {
    const moreHits: ResultSourceRegistration = { ...HITS, id: "planted-more-hits" };

    expect(resolveSearchRegistry([HITS, SHORTCUTS, moreHits])).toEqual({
      resultSources: [HITS, moreHits],
      commandPages: [SHORTCUTS],
    });
  });

  test("refuses two rows with one id across both kinds and names the id", () => {
    expect(() => resolveSearchRegistry([HITS, { ...SHORTCUTS, id: HITS.id }])).toThrow(
      new Error('Duplicate search registration id "planted-hits"'),
    );
  });
});
