import { describe, expect, test } from "bun:test";

import { enGB, selectClientMessages } from "@sumdoor/i18n";
import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";

import {
  isShortcutBlocked,
  stepPeriod,
  TableShortcutsFooter,
  TRANSACTIONS_SHORTCUTS,
} from "./shortcuts";

type FakeElementSpec = {
  readonly tag: string;
  readonly attrs?: Readonly<Record<string, string>>;
  readonly isContentEditable?: boolean;
  readonly parent?: FakeElement;
};

type FakeElement = {
  readonly tag: string;
  readonly attrs: Readonly<Record<string, string>>;
  readonly isContentEditable: boolean;
  readonly parent: FakeElement | null;
  readonly closest: (selector: string) => FakeElement | null;
};

const ATTR_CLAUSE_RE = /^\[([a-z-]+)(?:="([^"]*)")?\]$/;

function matchesAttr(element: FakeElement, clause: string): boolean {
  const match = ATTR_CLAUSE_RE.exec(clause);
  if (match === null) throw new Error(`Unsupported test selector clause: ${clause}`);
  const [, name, expected] = match;
  if (name === undefined) throw new Error(`Missing attribute name in ${clause}`);
  if (!Object.hasOwn(element.attrs, name)) return false;
  return expected === undefined ? true : element.attrs[name] === expected;
}

function matchesCompound(element: FakeElement, raw: string): boolean {
  let rest = raw.trim();
  const tagMatch = /^[a-z]+/.exec(rest);
  if (tagMatch !== null) {
    if (element.tag !== tagMatch[0]) return false;
    rest = rest.slice(tagMatch[0].length);
  }
  while (rest.length > 0) {
    if (rest.startsWith(":not(")) {
      const end = rest.indexOf(")");
      if (end === -1) throw new Error(`Unclosed :not() in ${raw}`);
      if (matchesAttr(element, rest.slice(5, end))) return false;
      rest = rest.slice(end + 1);
    } else if (rest.startsWith("[")) {
      const end = rest.indexOf("]");
      if (end === -1) throw new Error(`Unclosed attribute selector in ${raw}`);
      if (!matchesAttr(element, rest.slice(0, end + 1))) return false;
      rest = rest.slice(end + 1);
    } else {
      throw new Error(`Unsupported test selector token: ${rest}`);
    }
  }
  return true;
}

const matchesSelectorList = (element: FakeElement, selectorList: string) =>
  selectorList.split(",").some((part) => matchesCompound(element, part));

function makeElement(spec: FakeElementSpec): FakeElement {
  const element: FakeElement = {
    tag: spec.tag.toLowerCase(),
    attrs: spec.attrs ?? {},
    isContentEditable: spec.isContentEditable ?? false,
    parent: spec.parent ?? null,
    closest(selector: string) {
      let current: FakeElement | null = element;
      while (current !== null) {
        if (matchesSelectorList(current, selector)) return current;
        current = current.parent;
      }
      return null;
    },
  };
  return element;
}

function makeDocument(elements: readonly FakeElement[] = []) {
  return {
    querySelector(selector: string): FakeElement | null {
      return elements.find((element) => matchesSelectorList(element, selector)) ?? null;
    },
  };
}

describe("stepPeriod", () => {
  test("steps a single whole calendar month backward and forward across year and leap boundaries", () => {
    expect(stepPeriod({ from: "2026-10-01", to: "2026-10-31" }, -1, null)).toEqual({
      from: "2026-09-01",
      to: "2026-09-30",
    });
    expect(stepPeriod({ from: "2026-10-01", to: "2026-10-31" }, 1, null)).toEqual({
      from: "2026-11-01",
      to: "2026-11-30",
    });
    expect(stepPeriod({ from: "2026-01-01", to: "2026-01-31" }, -1, null)).toEqual({
      from: "2025-12-01",
      to: "2025-12-31",
    });
    expect(stepPeriod({ from: "2024-03-01", to: "2024-03-31" }, -1, null)).toEqual({
      from: "2024-02-01",
      to: "2024-02-29",
    });
    expect(stepPeriod({ from: "2026-03-01", to: "2026-03-31" }, -1, null)).toEqual({
      from: "2026-02-01",
      to: "2026-02-28",
    });
  });

  test("steps a multi-month period by its span in months and a custom range by its span in days", () => {
    expect(stepPeriod({ from: "2026-08-01", to: "2026-10-31" }, -1, null)).toEqual({
      from: "2026-05-01",
      to: "2026-07-31",
    });
    expect(stepPeriod({ from: "2026-10-05", to: "2026-10-14" }, 1, null)).toEqual({
      from: "2026-10-15",
      to: "2026-10-24",
    });
  });

  test("starts from the month of the newest loaded row when the URL holds no period or an inverted one", () => {
    expect(stepPeriod({ from: null, to: null }, -1, "2026-10-28")).toEqual({
      from: "2026-09-01",
      to: "2026-09-30",
    });
    expect(stepPeriod({ from: null, to: null }, 1, "2026-10-28")).toEqual({
      from: "2026-11-01",
      to: "2026-11-30",
    });
    expect(stepPeriod({ from: "2026-10-31", to: "2026-10-01" }, -1, "2026-10-28")).toEqual({
      from: "2026-09-01",
      to: "2026-09-30",
    });
    expect(stepPeriod({ from: null, to: null }, -1, null)).toBeNull();
  });

  test("steps a half-open period from its single bound", () => {
    expect(stepPeriod({ from: "2026-06-15", to: null }, -1, null)).toEqual({
      from: "2026-05-01",
      to: "2026-05-31",
    });
    expect(stepPeriod({ from: null, to: "2026-06-15" }, 1, null)).toEqual({
      from: "2026-07-01",
      to: "2026-07-31",
    });
  });

  test("returns null without throwing when stepping before 1900-01 or after 9999-12", () => {
    expect(stepPeriod({ from: "1900-01-01", to: "1900-01-31" }, -1, null)).toBeNull();
    expect(stepPeriod({ from: "1900-01-01", to: "1900-03-31" }, -1, null)).toBeNull();
    expect(stepPeriod({ from: "1900-01-01", to: "1900-01-07" }, -1, null)).toBeNull();
    expect(stepPeriod({ from: "1900-01-15", to: null }, -1, null)).toBeNull();
    expect(stepPeriod({ from: null, to: null }, -1, "1900-01-15")).toBeNull();

    expect(stepPeriod({ from: "9999-12-01", to: "9999-12-31" }, 1, null)).toBeNull();
    expect(stepPeriod({ from: "9999-10-01", to: "9999-12-31" }, 1, null)).toBeNull();
    expect(stepPeriod({ from: "9999-12-25", to: "9999-12-31" }, 1, null)).toBeNull();
    expect(stepPeriod({ from: null, to: "9999-12-15" }, 1, null)).toBeNull();
    expect(stepPeriod({ from: null, to: null }, 1, "9999-12-15")).toBeNull();

    expect(stepPeriod({ from: "1900-02-01", to: "1900-02-28" }, -1, null)).toEqual({
      from: "1900-01-01",
      to: "1900-01-31",
    });
    expect(stepPeriod({ from: "9999-11-01", to: "9999-11-30" }, 1, null)).toEqual({
      from: "9999-12-01",
      to: "9999-12-31",
    });
  });
});

describe("isShortcutBlocked", () => {
  test("blocks input, textarea, contenteditable and plaintext-only targets", () => {
    const emptyDoc = makeDocument();
    const body = makeElement({ tag: "body" });
    const button = makeElement({ tag: "button", parent: body });

    expect(isShortcutBlocked(null, emptyDoc)).toBe(false);
    expect(isShortcutBlocked(button, emptyDoc)).toBe(false);
    expect(isShortcutBlocked(makeElement({ tag: "input", parent: body }), emptyDoc)).toBe(true);
    expect(isShortcutBlocked(makeElement({ tag: "textarea", parent: body }), emptyDoc)).toBe(true);

    const editable = makeElement({
      tag: "div",
      attrs: { contenteditable: "true" },
      isContentEditable: true,
      parent: body,
    });
    const editableChild = makeElement({ tag: "span", parent: editable });
    expect(isShortcutBlocked(editable, emptyDoc)).toBe(true);
    expect(isShortcutBlocked(editableChild, emptyDoc)).toBe(true);

    const bareEditable = makeElement({
      tag: "div",
      attrs: { contenteditable: "" },
      parent: body,
    });
    expect(isShortcutBlocked(bareEditable, emptyDoc)).toBe(true);
    expect(
      isShortcutBlocked(makeElement({ tag: "div", attrs: { contenteditable: "false" } }), emptyDoc),
    ).toBe(false);

    const plaintextEditable = makeElement({
      tag: "div",
      attrs: { contenteditable: "plaintext-only" },
      parent: body,
    });
    const plaintextChild = makeElement({ tag: "span", parent: plaintextEditable });
    expect(isShortcutBlocked(plaintextEditable, emptyDoc)).toBe(true);
    expect(isShortcutBlocked(plaintextChild, emptyDoc)).toBe(true);
  });

  test("blocks when an open dialog or listbox exists even if focus is outside the overlay", () => {
    const button = makeElement({ tag: "button" });
    const openDialog = makeElement({ tag: "div", attrs: { role: "dialog" } });
    const hiddenDialog = makeElement({ tag: "div", attrs: { role: "dialog", hidden: "" } });
    const ariaHiddenDialog = makeElement({
      tag: "div",
      attrs: { role: "dialog", "aria-hidden": "true" },
    });
    const openListbox = makeElement({ tag: "div", attrs: { role: "listbox" } });
    const hiddenListbox = makeElement({
      tag: "div",
      attrs: { role: "listbox", "aria-hidden": "true" },
    });

    expect(isShortcutBlocked(button, makeDocument([openDialog]))).toBe(true);
    expect(isShortcutBlocked(null, makeDocument([openDialog]))).toBe(true);
    expect(isShortcutBlocked(button, makeDocument([hiddenDialog, ariaHiddenDialog]))).toBe(false);

    expect(isShortcutBlocked(button, makeDocument([openListbox]))).toBe(true);
    const menu = makeElement({ tag: "div", attrs: { role: "menu" } });
    const popover = makeElement({
      tag: "div",
      attrs: { "data-slot": "popover-content", "data-open": "" },
    });
    expect(isShortcutBlocked(button, makeDocument([menu]))).toBe(true);
    expect(isShortcutBlocked(button, makeDocument([popover]))).toBe(true);
    expect(isShortcutBlocked(null, makeDocument([openListbox]))).toBe(true);
    expect(isShortcutBlocked(button, makeDocument([hiddenListbox]))).toBe(false);
  });
});

describe("TableShortcutsFooter", () => {
  test("lists [ and ] from TRANSACTIONS_SHORTCUTS inside kbd elements", () => {
    const html = renderToStaticMarkup(
      <NextIntlClientProvider locale="en-GB" timeZone="UTC" messages={selectClientMessages(enGB)}>
        <TableShortcutsFooter />
      </NextIntlClientProvider>,
    );
    expect(TRANSACTIONS_SHORTCUTS.map(({ key }) => key)).toEqual(["↑", "↓", "Enter", "[", "]"]);
    expect(html).toContain('data-slot="transactions-shortcuts"');
    expect(html).toContain(">[</kbd>");
    expect(html).toContain(">]</kbd>");
    expect(html).toContain(enGB.ledger.transactions.shortcuts.previousPeriod);
    expect(html).toContain(enGB.ledger.transactions.shortcuts.nextPeriod);
  });
});
