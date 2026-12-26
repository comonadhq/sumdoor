import { describe, expect, test } from "bun:test";

import dynamic from "next/dynamic";
import { forwardRef, lazy, memo } from "react";

import {
  type CommandPageProps,
  type CommandPageRegistration,
  isSearchResultValue,
  resolveSearchRegistry,
  type ResultSourceRegistration,
  SEARCH_REGISTRY,
  type SearchRegistration,
  searchResultValue,
} from "./registry";

const REACT_LAZY_TYPE = Symbol.for("react.lazy");
const REACT_MEMO_TYPE = Symbol.for("react.memo");
const REACT_FORWARD_REF_TYPE = Symbol.for("react.forward_ref");

function isLoadableFunction(value: unknown): boolean {
  return (
    typeof value === "function" &&
    (Reflect.get(value, "displayName") === "LoadableComponent" ||
      value.name === "LoadableComponent")
  );
}

function isLazyComponent(component: unknown): boolean {
  if (isLoadableFunction(component)) {
    return true;
  }
  if (typeof component !== "object" || component === null) {
    return false;
  }
  const tag: unknown = Reflect.get(component, "$$typeof");
  if (tag === REACT_LAZY_TYPE) {
    return true;
  }
  if (tag === REACT_MEMO_TYPE) {
    return isLazyComponent(Reflect.get(component, "type"));
  }
  if (tag === REACT_FORWARD_REF_TYPE) {
    return isLoadableFunction(Reflect.get(component, "render"));
  }
  return false;
}

function eagerRegistrationIds(registrations: readonly SearchRegistration[]): string[] {
  return registrations
    .filter((registration) => !isLazyComponent(registration.component))
    .map((registration) => registration.id);
}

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
  test("keeps one section for the spine and for each lane, in order, and resolves with unique ids", async () => {
    const source = await Bun.file(new URL("./registry.ts", import.meta.url)).text();
    const sections = [...source.matchAll(/^ {2}\/\* lane: (\S+) \*\/$/gm)];
    const resolved = resolveSearchRegistry(SEARCH_REGISTRY);

    expect(sections.map(([, section]) => section)).toEqual(["spine", "A", "B", "C"]);
    expect(resolved.resultSources.length + resolved.commandPages.length).toBe(
      SEARCH_REGISTRY.length,
    );
  });

  test("enforces lazy components on every registered row and flags eager components", () => {
    const LazyResults = lazy(async () => ({ default: () => null }));
    const DynamicPage = dynamic<CommandPageProps>(async () => () => null);
    const MemoLazyResults = memo(LazyResults);
    const EagerMemo = memo(() => null);
    const EagerForwardRef = forwardRef<HTMLDivElement, CommandPageProps>(() => null);

    expect(eagerRegistrationIds(SEARCH_REGISTRY)).toEqual([]);
    expect(
      eagerRegistrationIds([
        { ...HITS, id: "lazy-results", component: LazyResults },
        { ...SHORTCUTS, id: "dynamic-page", component: DynamicPage },
        { ...HITS, id: "memo-lazy-results", component: MemoLazyResults },
        HITS,
        { ...HITS, id: "eager-memo", component: EagerMemo },
        { ...SHORTCUTS, id: "eager-forward-ref", component: EagerForwardRef },
      ]),
    ).toEqual(["planted-hits", "eager-memo", "eager-forward-ref"]);
  });
});

describe("resolveSearchRegistry", () => {
  test("returns empty groups when no rows are registered", () => {
    expect(resolveSearchRegistry([])).toEqual({
      resultSources: [],
      commandPages: [],
    });
  });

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

describe("searchResultValue", () => {
  test("prefixes server-matched result values and distinguishes them from built-in commands", () => {
    const value = searchResultValue("global", "tx-1");
    expect(value).toBe("source:global:tx-1");
    expect(isSearchResultValue(value)).toBe(true);
    expect(isSearchResultValue("/transactions")).toBe(false);
    expect(isSearchResultValue("page:shortcuts")).toBe(false);
  });
});
