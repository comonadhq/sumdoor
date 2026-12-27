import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { resolve } from "node:path";

import { enGB, selectClientMessages } from "@sumdoor/i18n";
import { act, type ReactNode, Suspense, use, useEffect, useReducer, useRef } from "react";
import type { Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";

import { I18nClientProvider } from "../../i18n/client-provider";
import {
  CLOSED_COMMAND_MENU,
  type CommandMenuAction,
  type CommandMenuState,
  reduceCommandMenu,
} from "./command-menu-state";
import {
  type CommandPageProps,
  type ResultSourceProps,
  SEARCH_REGISTRY,
  type SearchRegistration,
  searchResultValue,
} from "./registry";

class DomEvent {
  readonly type: string;
  readonly bubbles: boolean;
  readonly cancelable: boolean;
  readonly key: string;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly shiftKey: boolean;
  readonly altKey: boolean;
  defaultPrevented = false;
  target: unknown = null;
  currentTarget: unknown = null;

  constructor(
    type: string,
    init?: {
      readonly bubbles?: boolean;
      readonly cancelable?: boolean;
      readonly key?: string;
      readonly metaKey?: boolean;
      readonly ctrlKey?: boolean;
      readonly shiftKey?: boolean;
      readonly altKey?: boolean;
    },
  ) {
    this.type = type;
    this.bubbles = init?.bubbles ?? false;
    this.cancelable = init?.cancelable ?? false;
    this.key = init?.key ?? "";
    this.metaKey = init?.metaKey ?? false;
    this.ctrlKey = init?.ctrlKey ?? false;
    this.shiftKey = init?.shiftKey ?? false;
    this.altKey = init?.altKey ?? false;
  }

  preventDefault(): void {
    if (this.cancelable) {
      this.defaultPrevented = true;
    }
  }

  stopPropagation(): void {}
  stopImmediatePropagation(): void {}

  composedPath(): unknown[] {
    return this.target !== null ? [this.target] : [];
  }
}

class FakeIFrameElement {}
class FakeFieldSetElement {}
class FakeSlotElement {}
class FakeShadowRoot {}

class DomNode {
  readonly nodeType: 1 | 3 | 8 | 9;
  readonly nodeName: string;
  readonly tagName: string;
  readonly localName: string;
  readonly namespaceURI = "http://www.w3.org/1999/xhtml";
  parentNode: DomNode | null = null;
  readonly childNodes: DomNode[] = [];
  ownerDocument: DomNode;
  nodeValue: string;
  readonly attributes = new Map<string, string>();
  readonly listeners = new Map<string, Set<(event: DomEvent) => void>>();
  readonly styleValues = new Map<string, string>();
  readonly style: {
    setProperty(name: string, value: string): void;
    removeProperty(name: string): void;
    getPropertyValue(name: string): string;
    getPropertyPriority(): string;
    display: string;
  };
  private internalValue = "";
  hidden = false;
  disabled = false;
  documentElement: DomNode | null = null;
  head: DomNode | null = null;
  body: DomNode | null = null;
  activeElement: DomNode | null = null;
  defaultView: unknown = null;
  oninput: unknown = null;
  onchange: unknown = null;
  animations: readonly { readonly finished: Promise<void> }[] = [];

  constructor(nodeType: 1 | 3 | 8 | 9, nodeName: string, ownerDoc?: DomNode, nodeValue = "") {
    this.nodeType = nodeType;
    this.nodeName = nodeName;
    this.tagName = nodeName;
    this.localName = nodeName.toLowerCase();
    this.ownerDocument = ownerDoc ?? this;
    this.nodeValue = nodeValue;
    const values = this.styleValues;
    this.style = {
      setProperty(name: string, value: string) {
        values.set(name, value);
      },
      removeProperty(name: string) {
        values.delete(name);
      },
      getPropertyValue(name: string) {
        return values.get(name) ?? "";
      },
      getPropertyPriority() {
        return "";
      },
      get display() {
        return values.get("display") ?? "";
      },
      set display(next: string) {
        values.set("display", next);
      },
    };
  }

  get parentElement(): DomNode | null {
    return this.parentNode !== null && this.parentNode.nodeType === 1 ? this.parentNode : null;
  }

  get firstChild(): DomNode | null {
    return this.childNodes[0] ?? null;
  }

  get lastChild(): DomNode | null {
    return this.childNodes.at(-1) ?? null;
  }

  get nextSibling(): DomNode | null {
    if (this.parentNode === null) return null;
    const index = this.parentNode.childNodes.indexOf(this);
    return index >= 0 ? (this.parentNode.childNodes[index + 1] ?? null) : null;
  }

  get previousSibling(): DomNode | null {
    if (this.parentNode === null) return null;
    const index = this.parentNode.childNodes.indexOf(this);
    return index > 0 ? (this.parentNode.childNodes[index - 1] ?? null) : null;
  }

  get isConnected(): boolean {
    if (this === this.ownerDocument) return true;
    let current = this.parentNode;
    while (current !== null) {
      if (current === this.ownerDocument) return true;
      current = current.parentNode;
    }
    return false;
  }

  get value(): string {
    return this.internalValue;
  }

  set value(next: string) {
    this.internalValue = String(next);
  }

  get type(): string {
    return this.attributes.get("type") ?? (this.localName === "input" ? "text" : "");
  }

  set type(next: string) {
    this.attributes.set("type", String(next));
  }

  get id(): string {
    return this.attributes.get("id") ?? "";
  }

  set id(next: string) {
    this.attributes.set("id", String(next));
  }

  get className(): string {
    return this.attributes.get("class") ?? "";
  }

  set className(next: string) {
    this.attributes.set("class", String(next));
  }

  get children(): DomNode[] {
    return this.childNodes.filter((child) => child.nodeType === 1);
  }

  get textContent(): string {
    if (this.nodeType === 3) return this.nodeValue;
    if (this.nodeType === 8) return "";
    return this.childNodes.map((child) => child.textContent).join("");
  }

  set textContent(next: string) {
    if (this.nodeType === 3 || this.nodeType === 8) {
      this.nodeValue = next;
      return;
    }
    for (const child of Array.from(this.childNodes)) {
      this.removeChild(child);
    }
    if (next !== "") {
      this.appendChild(new DomNode(3, "#text", this.ownerDocument, next));
    }
  }

  getRootNode(): DomNode {
    return this.isConnected ? this.ownerDocument : this;
  }

  contains(other: unknown): boolean {
    let current = other instanceof DomNode ? other : null;
    while (current !== null) {
      if (current === this) return true;
      current = current.parentNode;
    }
    return false;
  }

  appendChild(child: DomNode): DomNode {
    if (child.parentNode !== null) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }

  append(...nodes: readonly (DomNode | string)[]): void {
    for (const node of nodes) {
      this.appendChild(
        typeof node === "string" ? new DomNode(3, "#text", this.ownerDocument, node) : node,
      );
    }
  }

  prepend(...nodes: readonly (DomNode | string)[]): void {
    const first = this.firstChild;
    for (const node of nodes) {
      this.insertBefore(
        typeof node === "string" ? new DomNode(3, "#text", this.ownerDocument, node) : node,
        first,
      );
    }
  }

  after(...nodes: readonly (DomNode | string)[]): void {
    const next = this.nextSibling;
    for (const node of nodes) {
      this.parentNode?.insertBefore(
        typeof node === "string" ? new DomNode(3, "#text", this.ownerDocument, node) : node,
        next,
      );
    }
  }

  insertBefore(child: DomNode, ref: DomNode | null): DomNode {
    if (child.parentNode !== null) child.parentNode.removeChild(child);
    child.parentNode = this;
    if (ref === null) {
      this.childNodes.push(child);
      return child;
    }
    const index = this.childNodes.indexOf(ref);
    if (index === -1) this.childNodes.push(child);
    else this.childNodes.splice(index, 0, child);
    return child;
  }

  removeChild(child: DomNode): DomNode {
    const index = this.childNodes.indexOf(child);
    if (index >= 0) {
      this.childNodes.splice(index, 1);
      child.parentNode = null;
      if (
        this.ownerDocument.activeElement !== null &&
        child.contains(this.ownerDocument.activeElement)
      ) {
        this.ownerDocument.activeElement = this.ownerDocument.body;
      }
    }
    return child;
  }

  remove(): void {
    this.parentNode?.removeChild(this);
  }

  setAttribute(name: string, value: string): void {
    const key = name.toLowerCase();
    this.attributes.set(key, String(value));
    if (key === "hidden") this.hidden = true;
  }

  removeAttribute(name: string): void {
    const key = name.toLowerCase();
    this.attributes.delete(key);
    if (key === "hidden") this.hidden = false;
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name.toLowerCase()) ?? null;
  }

  hasAttribute(name: string): boolean {
    return this.attributes.has(name.toLowerCase());
  }

  get tabIndex(): number {
    const raw = this.getAttribute("tabindex");
    if (raw === null) return -1;
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? parsed : -1;
  }

  toggleAttribute(name: string, force?: boolean): boolean {
    const present = this.hasAttribute(name);
    const shouldAdd = force ?? !present;
    if (shouldAdd) {
      this.setAttribute(name, "");
      return true;
    }
    this.removeAttribute(name);
    return false;
  }

  focus(): void {
    if (!this.isFocusable()) return;
    this.ownerDocument.activeElement = this;
  }

  isFocusable(): boolean {
    if (this.nodeType !== 1) return false;
    if (this.hasAttribute("tabindex")) return true;
    switch (this.localName) {
      case "input":
      case "button":
      case "a":
      case "select":
      case "textarea":
        return true;
      default:
        return false;
    }
  }

  blur(): void {
    if (this.ownerDocument.activeElement === this) {
      this.ownerDocument.activeElement = this.ownerDocument.body;
    }
  }

  showPopover(): void {}
  hidePopover(): void {}

  addEventListener(
    type: string,
    listener: (event: DomEvent) => void,
    options?: boolean | { readonly capture?: boolean },
  ): void {
    const capture = typeof options === "boolean" ? options : Boolean(options?.capture);
    const key = `${type}:${capture ? "c" : "b"}`;
    let bucket = this.listeners.get(key);
    if (bucket === undefined) {
      bucket = new Set();
      this.listeners.set(key, bucket);
    }
    bucket.add(listener);
  }

  removeEventListener(
    type: string,
    listener: (event: DomEvent) => void,
    options?: boolean | { readonly capture?: boolean },
  ): void {
    const capture = typeof options === "boolean" ? options : Boolean(options?.capture);
    this.listeners.get(`${type}:${capture ? "c" : "b"}`)?.delete(listener);
  }

  dispatchEvent(event: DomEvent): boolean {
    event.target ??= this;
    const path: DomNode[] = [this];
    for (let current = this.parentNode; current !== null; current = current.parentNode) {
      path.push(current);
    }
    for (let index = path.length - 1; index >= 0; index -= 1) {
      const node = path[index];
      if (node === undefined) continue;
      event.currentTarget = node;
      for (const listener of Array.from(node.listeners.get(`${event.type}:c`) ?? [])) {
        listener(event);
      }
    }
    for (let index = 0; index < path.length; index += 1) {
      const node = path[index];
      if (node === undefined) continue;
      event.currentTarget = node;
      for (const listener of Array.from(node.listeners.get(`${event.type}:b`) ?? [])) {
        listener(event);
      }
      if (!event.bubbles) break;
    }
    return !event.defaultPrevented;
  }

  matches(selector: string): boolean {
    if (selector.includes(",")) {
      return selector.split(",").some((part) => this.matches(part.trim()));
    }
    if (selector.startsWith("[") && selector.endsWith("]")) {
      const inner = selector.slice(1, -1);
      const eq = inner.indexOf("=");
      if (eq === -1) return this.hasAttribute(inner);
      const attr = inner.slice(0, eq);
      const expected = inner.slice(eq + 1).replace(/^"|"$/g, "");
      return this.getAttribute(attr) === expected;
    }
    return this.localName === selector.toLowerCase();
  }

  closest(selector: string): DomNode | null {
    if (this.nodeType === 1 && this.matches(selector)) return this;
    let current = this.parentElement;
    while (current !== null) {
      if (current.matches(selector)) return current;
      current = current.parentElement;
    }
    return null;
  }

  querySelectorAll(selector: string): DomNode[] {
    const matches: DomNode[] = [];
    const walk = (node: DomNode) => {
      for (const child of node.childNodes) {
        if (child.nodeType === 1) {
          if (child.matches(selector)) matches.push(child);
          walk(child);
        }
      }
    };
    walk(this);
    return matches;
  }

  querySelector(selector: string): DomNode | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  getElementById(id: string): DomNode | null {
    return this.querySelector(`[id="${id}"]`);
  }

  createElement(tag: string): DomNode {
    return new DomNode(1, tag.toUpperCase(), this.ownerDocument);
  }

  createElementNS(_ns: string, tag: string): DomNode {
    return new DomNode(1, tag.toUpperCase(), this.ownerDocument);
  }

  createTextNode(text: string): DomNode {
    return new DomNode(3, "#text", this.ownerDocument, text);
  }

  createComment(text: string): DomNode {
    return new DomNode(8, "#comment", this.ownerDocument, text);
  }

  createTreeWalker(root: DomNode): { nextNode(): DomNode | null } {
    const nodes: DomNode[] = [];
    const walk = (node: DomNode) => {
      for (const child of node.childNodes) {
        if (child.nodeType === 1) {
          nodes.push(child);
          walk(child);
        }
      }
    };
    walk(root);
    let cursor = -1;
    return {
      nextNode: () => {
        cursor += 1;
        return nodes[cursor] ?? null;
      },
    };
  }

  getBoundingClientRect() {
    return {
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      width: 100,
      height: 40,
      right: 100,
      bottom: 40,
      toJSON: () => ({}),
    };
  }

  getAnimations(): readonly { readonly finished: Promise<void> }[] {
    return this.animations;
  }

  compareDocumentPosition(other: DomNode): number {
    const order: DomNode[] = [];
    const walk = (node: DomNode) => {
      order.push(node);
      for (const child of node.childNodes) walk(child);
    };
    walk(this.ownerDocument);
    const a = order.indexOf(this);
    const b = order.indexOf(other);
    if (a === -1 || b === -1) return 1;
    return a < b ? 4 : 2;
  }
}

function createTestDom() {
  const doc = new DomNode(9, "#document");
  const html = doc.createElement("html");
  const head = doc.createElement("head");
  const body = doc.createElement("body");
  doc.documentElement = html;
  doc.head = head;
  doc.body = body;
  doc.activeElement = body;
  doc.appendChild(html);
  html.appendChild(head);
  html.appendChild(body);

  const windowListeners = new Map<string, Set<(event: DomEvent) => void>>();
  const pendingFrames = new Set<ReturnType<typeof setTimeout>>();
  const win = {
    document: doc,
    navigator: { userAgent: "bun", platform: "MacIntel", maxTouchPoints: 0 },
    HTMLElement: DomNode,
    HTMLInputElement: DomNode,
    HTMLIFrameElement: FakeIFrameElement,
    HTMLFieldSetElement: FakeFieldSetElement,
    HTMLSlotElement: FakeSlotElement,
    ShadowRoot: FakeShadowRoot,
    Element: DomNode,
    Node: DomNode,
    Event: DomEvent,
    KeyboardEvent: DomEvent,
    MouseEvent: DomEvent,
    addEventListener(type: string, listener: (event: DomEvent) => void) {
      let bucket = windowListeners.get(type);
      if (bucket === undefined) {
        bucket = new Set();
        windowListeners.set(type, bucket);
      }
      bucket.add(listener);
    },
    removeEventListener(type: string, listener: (event: DomEvent) => void) {
      windowListeners.get(type)?.delete(listener);
    },
    dispatchEvent(event: DomEvent) {
      for (const listener of Array.from(windowListeners.get(event.type) ?? [])) {
        listener(event);
      }
      return !event.defaultPrevented;
    },
    getComputedStyle: () => ({
      display: "block",
      visibility: "visible",
      direction: "ltr",
      overflowY: "visible",
      scrollPaddingTop: "0",
      scrollPaddingBottom: "0",
      transitionDuration: "0.15s",
      transitionDelay: "0s",
      animationDuration: "0s",
      animationDelay: "0s",
      animationIterationCount: "1",
    }),
    requestAnimationFrame: (callback: () => void) => {
      const id = setTimeout(() => {
        pendingFrames.delete(id);
        callback();
      }, 0);
      pendingFrames.add(id);
      return id;
    },
    cancelAnimationFrame: (id: ReturnType<typeof setTimeout>) => {
      pendingFrames.delete(id);
      clearTimeout(id);
    },
  };
  doc.defaultView = win;

  const entries: readonly (readonly [string, unknown])[] = [
    ["window", win],
    ["document", doc],
    ["HTMLElement", DomNode],
    ["HTMLInputElement", DomNode],
    ["HTMLIFrameElement", FakeIFrameElement],
    ["HTMLFieldSetElement", FakeFieldSetElement],
    ["HTMLSlotElement", FakeSlotElement],
    ["ShadowRoot", FakeShadowRoot],
    ["Element", DomNode],
    ["Node", DomNode],
    ["Event", DomEvent],
    ["KeyboardEvent", DomEvent],
    ["getComputedStyle", win.getComputedStyle],
    ["requestAnimationFrame", win.requestAnimationFrame],
    ["cancelAnimationFrame", win.cancelAnimationFrame],
    ["IS_REACT_ACT_ENVIRONMENT", true],
  ];
  const saved = entries.map(
    ([key]) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
  );
  const install = () => {
    for (const [key, value] of entries) {
      Reflect.set(globalThis, key, value);
    }
  };
  const restore = () => {
    for (const [key, descriptor] of saved) {
      if (descriptor === undefined) {
        Reflect.deleteProperty(globalThis, key);
      } else {
        Object.defineProperty(globalThis, key, descriptor);
      }
    }
  };
  install();

  return {
    doc,
    win,
    install,
    reset() {
      for (const id of pendingFrames) {
        clearTimeout(id);
      }
      pendingFrames.clear();
      for (const child of Array.from(body.childNodes)) {
        body.removeChild(child);
      }
      doc.activeElement = body;
      windowListeners.clear();
    },
    restore() {
      for (const id of pendingFrames) {
        clearTimeout(id);
      }
      pendingFrames.clear();
      restore();
    },
  };
}

type TestDom = ReturnType<typeof createTestDom>;

const LIVE_CHILD_ENV = "SUMDOOR_COMMAND_MENU_LIVE_CHILD";
const IS_LIVE_CHILD = process.env[LIVE_CHILD_ENV] === "1";
const DASHBOARD_ROOT = resolve(import.meta.dir, "../../..");
const EXPECTED_LIVE_TESTS = [
  "wires combobox input typing through CommandDialog onQueryChange and suppresses empty copy while loading",
  "opens a registered command page by clicking its CommandItem through cmdk page wiring",
  "toggles open and closed on Meta+K and Ctrl+K and ignores unmodified k",
  "returns focus to the combobox input when Back leaves a command page",
  "returns to the root list on Escape from a page with no input, and closes on Escape at the root",
  "closes the dialog when clicking the dialog close button on an active command page",
  "keeps registered rows unmounted before open and keeps content mounted during the close transition",
  "keeps focus inside the dialog when a command page opens and preserves child focus",
] as const;

const liveDom: TestDom | undefined = IS_LIVE_CHILD ? createTestDom() : undefined;
const { CommandItem } = await import("@sumdoor/ui/components/command");
const { CommandMenuView } = await import("./command-menu");
const reactDomClient = IS_LIVE_CHILD ? await import("react-dom/client") : undefined;
liveDom?.restore();

if (liveDom !== undefined) {
  afterAll(() => {
    liveDom.restore();
  });
}

function isRoot(value: unknown): value is Root {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof Reflect.get(value, "render") === "function" &&
    typeof Reflect.get(value, "unmount") === "function"
  );
}

function createMountedRoot(
  createRootFn: typeof import("react-dom/client").createRoot,
  container: DomNode,
): Root {
  const created: unknown = Reflect.apply(createRootFn, undefined, [container]);
  if (!isRoot(created)) {
    throw new Error("expected createRoot to return a React Root");
  }
  return created;
}

function typeIntoInput(input: DomNode, nextValue: string): void {
  const valueSetter = Object.getOwnPropertyDescriptor(DomNode.prototype, "value")?.set;
  if (valueSetter === undefined) {
    throw new Error("expected DomNode.prototype.value setter");
  }
  Reflect.apply(valueSetter, input, [nextValue]);
  input.dispatchEvent(new DomEvent("input", { bubbles: true, cancelable: true }));
}

function requireElement(element: DomNode | null | undefined, label: string): DomNode {
  if (element === null || element === undefined) {
    throw new Error(`expected ${label} to be rendered`);
  }
  return element;
}

const mounted: { results: ResultSourceProps[]; pages: CommandPageProps[] } = {
  results: [],
  pages: [],
};
const pushed: string[] = [];

const BUILT_IN_COMMAND_LABELS = [
  "Home",
  "Transactions",
  "Accounts",
  "Merchants",
  "Inbox",
  "Flow",
  "Calendar",
  "Recurring",
  "Budgets",
  "Categories",
  "Debts",
  "Investments",
  "Trips",
  "Settings",
  "Light",
  "Dark",
  "Sign out",
];

const PLANTED: readonly SearchRegistration[] = [
  {
    kind: "results",
    id: "planted-hits",
    block: "B09",
    component: (props) => {
      mounted.results.push(props);
      return (
        <CommandItem
          value={searchResultValue("planted-hits", "tx-1")}
          label="Tesco Extra"
          onSelect={() => props.onNavigate("/transactions?id=1")}
        >
          Hits for “{props.query}”
        </CommandItem>
      );
    },
  },
  {
    kind: "page",
    id: "planted-page",
    block: "B09",
    labelKey: "shell.sheets.quickSheetTitle",
    component: (props) => {
      mounted.pages.push(props);
      return (
        <div>
          <p>Planted page body</p>
          <button type="button" data-testid="planted-back" onClick={props.onBack}>
            Back
          </button>
          <button type="button" data-testid="planted-close" onClick={props.onClose}>
            Close
          </button>
        </div>
      );
    },
  },
];

function renderView(
  state: CommandMenuState,
  dispatch: (action: CommandMenuAction) => void,
  registrations: readonly SearchRegistration[],
): string {
  mounted.results.length = 0;
  mounted.pages.length = 0;
  const view: ReactNode = (
    <I18nClientProvider locale="en-GB" messages={selectClientMessages(enGB)} strict>
      <CommandMenuView
        state={state}
        dispatch={dispatch}
        registrations={registrations}
        onNavigate={(href) => {
          pushed.push(href);
        }}
        onSelectTheme={() => {}}
        onSignOut={() => {}}
      />
    </I18nClientProvider>
  );
  return renderToStaticMarkup(view);
}

function openMenu(registrations: readonly SearchRegistration[] = PLANTED) {
  let state = CLOSED_COMMAND_MENU;
  let html = "";
  const render = () => {
    html = renderView(state, dispatch, registrations);
  };
  const dispatch = (action: CommandMenuAction) => {
    state = reduceCommandMenu(state, action);
    render();
  };
  dispatch({ type: "toggled" });
  return {
    dispatch,
    state: () => state,
    html: () => html,
    openPage: (id: string) => {
      expect(html).toContain(`-option-page:${id}"`);
      dispatch({ type: "pages-changed", pages: [...state.pages, id] });
    },
  };
}

function optionLabels(html: string): string[] {
  const labels: string[] = [];
  let parts: string[] | null = null;
  new HTMLRewriter()
    .on('[role="option"]', {
      element(element) {
        if (element.hasAttribute("hidden")) return;
        const next: string[] = [];
        parts = next;
        element.onEndTag(() => {
          labels.push(next.join(""));
          parts = null;
        });
      },
      text(chunk) {
        parts?.push(chunk.text);
      },
    })
    .transform(html);
  return labels;
}

function only<T>(values: readonly T[]): T {
  const [value] = values;
  if (value === undefined || values.length !== 1) {
    throw new Error(`expected one mount, got ${values.length}`);
  }
  return value;
}

beforeEach(() => {
  pushed.length = 0;
  mounted.results.length = 0;
  mounted.pages.length = 0;
});

if (!IS_LIVE_CHILD) {
  describe("CommandMenu registrations", () => {
    test("mounts no result source and no page while cmdk is closed", () => {
      const closedHtml = renderView(CLOSED_COMMAND_MENU, () => {}, PLANTED);
      expect(closedHtml).toContain('data-testid="command-trigger"');
      expect(closedHtml).not.toContain('role="option"');
      expect(mounted).toEqual({ results: [], pages: [] });

      const staleClosedHtml = renderView(
        { open: false, query: "tesco", pages: ["planted-page"], loadingSources: ["planted-hits"] },
        () => {},
        PLANTED,
      );
      expect(staleClosedHtml).not.toContain("Planted page body");
      expect(mounted).toEqual({ results: [], pages: [] });
    });

    test("mounts a result source with the typed query beside the built-in commands", () => {
      const menu = openMenu();
      expect(only(mounted.results).query).toBe("");

      menu.dispatch({ type: "query-changed", query: "tesco" });

      expect(only(mounted.results).query).toBe("tesco");
      expect(menu.html()).toContain("Hits for “tesco”");
      expect(menu.html()).toContain("Sign out");
      expect(mounted.pages).toEqual([]);
    });

    test("keeps server-matched result hits visible for non-fuzzy queries while filtering built-ins", () => {
      const menu = openMenu();

      menu.dispatch({ type: "query-changed", query: "monzo" });
      expect(optionLabels(menu.html())).toEqual(["Hits for “monzo”"]);

      menu.dispatch({ type: "query-changed", query: "tesko" });
      expect(optionLabels(menu.html())).toEqual(["Hits for “tesko”"]);

      menu.dispatch({ type: "query-changed", query: "trns" });
      expect(optionLabels(menu.html())).toEqual(["Transactions", "Hits for “trns”"]);
    });

    test("forwards result source loading state to cmdk and clears it on close or page change", () => {
      const menu = openMenu();
      expect(menu.html()).not.toContain('aria-busy="true"');

      only(mounted.results).onLoadingChange(true);
      expect(menu.html()).toMatch(/data-slot="command"[^>]*data-loading=""/);
      expect(menu.html()).toContain('aria-busy="true"');
      expect(menu.html()).toContain('data-slot="command-empty"');
      expect(menu.html()).not.toContain("No matching commands.");

      only(mounted.results).onLoadingChange(false);
      expect(menu.html()).not.toContain('aria-busy="true"');

      only(mounted.results).onLoadingChange(true);
      menu.openPage("planted-page");
      expect(menu.state().loadingSources).toEqual([]);
      expect(menu.html()).not.toContain('data-loading=""');

      only(mounted.pages).onBack();
      only(mounted.results).onLoadingChange(true);
      only(mounted.results).onClose();
      expect(menu.state()).toEqual(CLOSED_COMMAND_MENU);
    });

    test("closes cmdk, unmounts the source and pushes the href when a source navigates", () => {
      const menu = openMenu();

      only(mounted.results).onNavigate("/transactions?sheet=transaction&id=1");

      expect(menu.state()).toEqual(CLOSED_COMMAND_MENU);
      expect(pushed).toEqual(["/transactions?sheet=transaction&id=1"]);
      expect(mounted).toEqual({ results: [], pages: [] });
    });

    test("closes cmdk and pushes nothing when a source closes it", () => {
      const menu = openMenu();

      only(mounted.results).onClose();

      expect(menu.state()).toEqual(CLOSED_COMMAND_MENU);
      expect(pushed).toEqual([]);
      expect(mounted).toEqual({ results: [], pages: [] });
    });

    test("opens a registered page in place of the root commands, and back returns to the root list", () => {
      const menu = openMenu();
      menu.dispatch({ type: "query-changed", query: "quick" });
      expect(menu.html()).toContain("Quick sheet");

      menu.openPage("planted-page");

      expect(menu.html()).toContain("Planted page body");
      expect(menu.html()).not.toContain("Sign out");
      expect(menu.html()).not.toContain('role="combobox"');
      expect(mounted.results).toEqual([]);

      only(mounted.pages).onBack();

      expect(menu.html()).toContain('role="combobox"');
      expect(menu.html()).toContain("Sign out");
      expect(only(mounted.results).query).toBe("");
      expect(mounted.pages).toEqual([]);
    });

    test("unmounts an open page on close and opens again at the root list with no query", () => {
      const menu = openMenu();
      menu.openPage("planted-page");
      menu.dispatch({ type: "query-changed", query: "arrow" });

      only(mounted.pages).onClose();
      expect(menu.state().open).toBe(false);
      expect(mounted).toEqual({ results: [], pages: [] });

      menu.dispatch({ type: "close-completed" });
      expect(menu.state()).toEqual(CLOSED_COMMAND_MENU);

      menu.dispatch({ type: "toggled" });
      expect(only(mounted.results).query).toBe("");
      expect(mounted.pages).toEqual([]);
      expect(menu.html()).toContain("Sign out");
    });

    test("renders only the built-in commands when no rows are registered", () => {
      const menu = openMenu([]);

      expect(optionLabels(menu.html())).toEqual(BUILT_IN_COMMAND_LABELS);
    });

    test("includes every built-in command when rendering the shipped registry", () => {
      const menu = openMenu(SEARCH_REGISTRY);
      const labels = optionLabels(menu.html());

      for (const label of BUILT_IN_COMMAND_LABELS) {
        expect(labels).toContain(label);
      }
    });

    test("isolates a suspending result source and command page from the outer shell", () => {
      const pending = new Promise<string>(() => {});
      const suspendingRows: readonly SearchRegistration[] = [
        {
          kind: "results",
          id: "suspending-source",
          block: "B09",
          component: () => (
            <CommandItem value={searchResultValue("suspending-source", "1")}>
              {use(pending)}
            </CommandItem>
          ),
        },
        ...PLANTED,
        {
          kind: "page",
          id: "suspending-page",
          block: "B09",
          labelKey: "shell.sheets.quickSheetTitle",
          component: () => <p>{use(pending)}</p>,
        },
      ];

      const rootHtml = renderToStaticMarkup(
        <Suspense fallback={<p>SHELL_FALLBACK</p>}>
          <I18nClientProvider locale="en-GB" messages={selectClientMessages(enGB)} strict>
            <CommandMenuView
              state={{ open: true, query: "monzo", pages: [], loadingSources: [] }}
              dispatch={() => {}}
              registrations={suspendingRows}
              onNavigate={() => {}}
              onSelectTheme={() => {}}
              onSignOut={() => {}}
            />
          </I18nClientProvider>
        </Suspense>,
      );
      expect(rootHtml).not.toContain("SHELL_FALLBACK");
      expect(rootHtml).toContain("Sign out");
      expect(rootHtml).toContain("Hits for “monzo”");

      const pageHtml = renderToStaticMarkup(
        <Suspense fallback={<p>SHELL_FALLBACK</p>}>
          <I18nClientProvider locale="en-GB" messages={selectClientMessages(enGB)} strict>
            <CommandMenuView
              state={{ open: true, query: "", pages: ["suspending-page"], loadingSources: [] }}
              dispatch={() => {}}
              registrations={suspendingRows}
              onNavigate={() => {}}
              onSelectTheme={() => {}}
              onSignOut={() => {}}
            />
          </I18nClientProvider>
        </Suspense>,
      );
      expect(pageHtml).not.toContain("SHELL_FALLBACK");
      expect(pageHtml).toContain('role="dialog"');
      expect(pageHtml).toContain('data-testid="command-trigger"');
    });
  });

  describe("CommandMenu live cmdk wiring", () => {
    test("runs the live cmdk wiring suite in an isolated browser-global process", () => {
      const childEnv: NodeJS.ProcessEnv = {
        ...process.env,
        [LIVE_CHILD_ENV]: "1",
        NO_COLOR: "1",
      };
      delete childEnv.FORCE_COLOR;
      delete childEnv.GITHUB_ACTIONS;

      const run = Bun.spawnSync([process.execPath, "test", import.meta.path], {
        cwd: DASHBOARD_ROOT,
        env: childEnv,
        stdout: "pipe",
        stderr: "pipe",
      });

      const stdout = Bun.stripANSI(new TextDecoder().decode(run.stdout));
      const stderr = Bun.stripANSI(new TextDecoder().decode(run.stderr));
      const output = `${stdout}\n${stderr}`;

      if (run.exitCode !== 0) {
        throw new Error(
          `Isolated CommandMenu live cmdk wiring child failed (exit ${String(run.exitCode)}):\n${output}`,
        );
      }

      expect(output).toMatch(new RegExp(`\\b${EXPECTED_LIVE_TESTS.length} pass\\b`));
      expect(output).toMatch(/\b0 fail\b/);
      expect(output).toContain(`Ran ${EXPECTED_LIVE_TESTS.length} tests across 1 file.`);
      for (const name of EXPECTED_LIVE_TESTS) {
        expect(output).toContain(`(pass) CommandMenu live cmdk wiring > ${name}`);
      }
    }, 30_000);
  });
} else if (liveDom !== undefined && reactDomClient !== undefined) {
  const testDom = liveDom;
  const { createRoot } = reactDomClient;

  async function mountLiveMenu(registrations: readonly SearchRegistration[] = PLANTED) {
    testDom.install();
    testDom.reset();
    const container = testDom.doc.createElement("div");
    testDom.doc.body?.appendChild(container);
    const root = createMountedRoot(createRoot, container);
    let latestState = CLOSED_COMMAND_MENU;

    function LiveHarness() {
      const [state, dispatch] = useReducer(reduceCommandMenu, CLOSED_COMMAND_MENU);
      latestState = state;
      return (
        <I18nClientProvider locale="en-GB" messages={selectClientMessages(enGB)} strict>
          <CommandMenuView
            state={state}
            dispatch={dispatch}
            registrations={registrations}
            onNavigate={(href) => {
              pushed.push(href);
            }}
            onSelectTheme={() => {}}
            onSignOut={() => {}}
          />
        </I18nClientProvider>
      );
    }

    await act(async () => {
      root.render(<LiveHarness />);
    });

    const visibleOptionLabels = () =>
      container
        .querySelectorAll('[role="option"]')
        .filter((option) => !option.hasAttribute("hidden"))
        .map((option) => option.textContent);

    return {
      container,
      state: () => latestState,
      visibleOptionLabels,
      async click(element: DomNode) {
        await act(async () => {
          element.dispatchEvent(new DomEvent("click", { bubbles: true, cancelable: true }));
        });
      },
      async type(query: string) {
        const input = requireElement(
          container.querySelector('[role="combobox"]'),
          "combobox input",
        );
        await act(async () => {
          typeIntoInput(input, query);
        });
      },
      async unmount() {
        try {
          await act(async () => {
            root.unmount();
          });
          await new Promise((resolve) => setTimeout(resolve, 0));
        } finally {
          testDom.restore();
        }
      },
    };
  }

  describe("CommandMenu live cmdk wiring", () => {
    test("wires combobox input typing through CommandDialog onQueryChange and suppresses empty copy while loading", async () => {
      let reportLoading: ((loading: boolean) => void) | undefined;
      const asyncRegistrations: readonly SearchRegistration[] = [
        {
          kind: "results",
          id: "async-hits",
          block: "B09",
          component: (props) => {
            reportLoading = props.onLoadingChange;
            if (props.query !== "monzo" && props.query !== "tesko") {
              return null;
            }
            return (
              <CommandItem
                value={searchResultValue("async-hits", "tx-1")}
                label="Tesco Extra"
                onSelect={() => props.onNavigate("/transactions?id=1")}
              >
                Server hit for “{props.query}”
              </CommandItem>
            );
          },
        },
      ];

      const live = await mountLiveMenu(asyncRegistrations);
      try {
        expect(live.container.querySelector('[role="dialog"]')).toBeNull();
        expect(reportLoading).toBeUndefined();

        await live.click(
          requireElement(
            live.container.querySelector('[data-testid="command-trigger"]'),
            "trigger",
          ),
        );
        expect(live.container.querySelector('[role="dialog"]')).not.toBeNull();

        await live.type("monzo");
        expect(live.state().query).toBe("monzo");
        expect(live.visibleOptionLabels()).toEqual(["Server hit for “monzo”"]);

        await live.type("tesko");
        expect(live.state().query).toBe("tesko");
        expect(live.visibleOptionLabels()).toEqual(["Server hit for “tesko”"]);

        await live.type("zzzzzz");
        expect(live.visibleOptionLabels()).toEqual([]);

        await act(async () => {
          reportLoading?.(true);
        });
        const empty = requireElement(
          live.container.querySelector('[data-slot="command-empty"]'),
          "command-empty",
        );
        expect(empty.hasAttribute("data-loading")).toBe(true);
        expect(empty.textContent).toBe("");

        await act(async () => {
          reportLoading?.(false);
        });
        expect(empty.hasAttribute("data-loading")).toBe(false);
        expect(empty.textContent).toBe("No matching commands.");
      } finally {
        await live.unmount();
      }
    });

    test("opens a registered command page by clicking its CommandItem through cmdk page wiring", async () => {
      const live = await mountLiveMenu(PLANTED);
      try {
        await live.click(
          requireElement(
            live.container.querySelector('[data-testid="command-trigger"]'),
            "trigger",
          ),
        );

        const pageOption = requireElement(
          live.container
            .querySelectorAll('[role="option"]')
            .find((option) => option.getAttribute("id")?.includes("-option-page:planted-page")),
          "registered page option",
        );
        await live.click(pageOption);

        expect(live.state().pages).toEqual(["planted-page"]);
        expect(live.container.textContent).toContain("Planted page body");
        expect(live.container.querySelector('[role="combobox"]')).toBeNull();

        await live.click(
          requireElement(
            live.container.querySelector('[data-testid="planted-back"]'),
            "back button",
          ),
        );
        expect(live.state().pages).toEqual([]);

        const transactionsOption = requireElement(
          live.container
            .querySelectorAll('[role="option"]')
            .find((option) => option.textContent === "Transactions"),
          "Transactions option",
        );
        await live.click(transactionsOption);
        expect(pushed).toEqual(["/transactions"]);
        expect(live.state().open).toBe(false);
      } finally {
        await live.unmount();
      }
    });

    test("toggles open and closed on Meta+K and Ctrl+K and ignores unmodified k", async () => {
      const live = await mountLiveMenu(PLANTED);
      try {
        const plainKey = new DomEvent("keydown", { key: "k", cancelable: true });
        await act(async () => {
          testDom.win.dispatchEvent(plainKey);
        });
        expect(plainKey.defaultPrevented).toBe(false);
        expect(live.state().open).toBe(false);

        const metaOpen = new DomEvent("keydown", { key: "k", metaKey: true, cancelable: true });
        await act(async () => {
          testDom.win.dispatchEvent(metaOpen);
        });
        expect(metaOpen.defaultPrevented).toBe(true);
        expect(live.state().open).toBe(true);
        expect(live.container.querySelector('[role="dialog"]')).not.toBeNull();

        const metaClose = new DomEvent("keydown", { key: "K", metaKey: true, cancelable: true });
        await act(async () => {
          testDom.win.dispatchEvent(metaClose);
        });
        expect(metaClose.defaultPrevented).toBe(true);
        expect(live.state().open).toBe(false);
        expect(live.container.querySelector('[role="dialog"]')).toBeNull();

        const ctrlOpen = new DomEvent("keydown", { key: "k", ctrlKey: true, cancelable: true });
        await act(async () => {
          testDom.win.dispatchEvent(ctrlOpen);
        });
        expect(live.state().open).toBe(true);

        const ctrlClose = new DomEvent("keydown", { key: "k", ctrlKey: true, cancelable: true });
        await act(async () => {
          testDom.win.dispatchEvent(ctrlClose);
        });
        expect(live.state().open).toBe(false);
      } finally {
        await live.unmount();
      }
    });

    test("returns focus to the combobox input when Back leaves a command page", async () => {
      const live = await mountLiveMenu(PLANTED);
      try {
        await live.click(
          requireElement(
            live.container.querySelector('[data-testid="command-trigger"]'),
            "trigger",
          ),
        );
        const pageOption = requireElement(
          live.container
            .querySelectorAll('[role="option"]')
            .find((option) => option.getAttribute("id")?.includes("-option-page:planted-page")),
          "registered page option",
        );
        await live.click(pageOption);

        const backButton = requireElement(
          live.container.querySelector('[data-testid="planted-back"]'),
          "back button",
        );
        backButton.focus();
        expect(testDom.doc.activeElement).toBe(backButton);

        await live.click(backButton);

        const combobox = requireElement(
          live.container.querySelector('[role="combobox"]'),
          "combobox input",
        );
        expect(testDom.doc.activeElement).toBe(combobox);
      } finally {
        await live.unmount();
      }
    });

    test("returns to the root list on Escape from a page with no input, and closes on Escape at the root", async () => {
      const live = await mountLiveMenu(PLANTED);
      const pressEscape = async () => {
        const target = requireElement(testDom.doc.activeElement, "focused element");
        await act(async () => {
          target.dispatchEvent(
            new DomEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
          );
        });
      };
      try {
        await live.click(
          requireElement(
            live.container.querySelector('[data-testid="command-trigger"]'),
            "trigger",
          ),
        );
        const pageOption = requireElement(
          live.container
            .querySelectorAll('[role="option"]')
            .find((option) => option.getAttribute("id")?.includes("-option-page:planted-page")),
          "registered page option",
        );
        await live.click(pageOption);
        expect(live.state()).toMatchObject({ open: true, pages: ["planted-page"] });

        await pressEscape();
        expect(live.state()).toMatchObject({ open: true, query: "", pages: [] });
        expect(live.visibleOptionLabels()).toContain("Sign out");

        await pressEscape();
        expect(live.state().open).toBe(false);
      } finally {
        await live.unmount();
      }
    });

    test("closes the dialog when clicking the dialog close button on an active command page", async () => {
      const live = await mountLiveMenu(PLANTED);
      try {
        await live.click(
          requireElement(
            live.container.querySelector('[data-testid="command-trigger"]'),
            "trigger",
          ),
        );
        const pageOption = requireElement(
          live.container
            .querySelectorAll('[role="option"]')
            .find((option) => option.getAttribute("id")?.includes("-option-page:planted-page")),
          "registered page option",
        );
        await live.click(pageOption);
        expect(live.state()).toMatchObject({ open: true, pages: ["planted-page"] });

        await live.click(
          requireElement(
            live.container.querySelector('[data-slot="dialog-close"]'),
            "dialog close button",
          ),
        );
        expect(live.state().open).toBe(false);
        expect(live.container.querySelector('[role="dialog"]')).toBeNull();
      } finally {
        await live.unmount();
      }
    });

    test("keeps registered rows unmounted before open and keeps content mounted during the close transition", async () => {
      let sourceMounts = 0;
      const trackedRegistrations: readonly SearchRegistration[] = [
        {
          kind: "results",
          id: "tracked-hits",
          block: "B09",
          component: (props) => {
            sourceMounts += 1;
            return (
              <CommandItem
                value={searchResultValue("tracked-hits", "tx-1")}
                label="Tesco Extra"
                onSelect={() => props.onNavigate("/transactions?id=1")}
              >
                Tracked for “{props.query}”
              </CommandItem>
            );
          },
        },
        {
          kind: "page",
          id: "tracked-page",
          block: "B09",
          labelKey: "shell.sheets.quickSheetTitle",
          component: (props) => (
            <div>
              <p>Tracked page body</p>
              <button type="button" data-testid="tracked-close" onClick={props.onClose}>
                Close
              </button>
            </div>
          ),
        },
      ];

      const live = await mountLiveMenu(trackedRegistrations);
      try {
        expect(sourceMounts).toBe(0);
        expect(live.container.querySelector('[role="dialog"]')).toBeNull();

        await live.click(
          requireElement(
            live.container.querySelector('[data-testid="command-trigger"]'),
            "trigger",
          ),
        );
        await live.type("monzo");
        expect(live.visibleOptionLabels()).toEqual(["Tracked for “monzo”"]);

        const dialog = requireElement(live.container.querySelector('[role="dialog"]'), "dialog");
        let finishExit: (() => void) | undefined;
        dialog.animations = [
          {
            finished: new Promise<void>((resolve) => {
              finishExit = resolve;
            }),
          },
        ];

        await act(async () => {
          testDom.win.dispatchEvent(
            new DomEvent("keydown", { key: "k", metaKey: true, cancelable: true }),
          );
        });

        expect(live.state().open).toBe(false);
        expect(live.container.querySelector('[role="dialog"]')).not.toBeNull();
        expect(live.container.querySelector('[role="combobox"]')).not.toBeNull();
        expect(live.visibleOptionLabels()).toEqual(["Tracked for “monzo”"]);

        await act(async () => {
          finishExit?.();
          await Promise.resolve();
        });
        expect(live.container.querySelector('[role="dialog"]')).toBeNull();
        expect(live.state()).toEqual(CLOSED_COMMAND_MENU);

        await live.click(
          requireElement(
            live.container.querySelector('[data-testid="command-trigger"]'),
            "trigger",
          ),
        );
        expect(live.state().query).toBe("");
        expect(live.state().pages).toEqual([]);

        const pageOption = requireElement(
          live.container
            .querySelectorAll('[role="option"]')
            .find((option) => option.getAttribute("id")?.includes("-option-page:tracked-page")),
          "tracked page option",
        );
        await live.click(pageOption);
        expect(live.container.textContent).toContain("Tracked page body");

        const mountsBeforePageClose = sourceMounts;
        const pageDialog = requireElement(
          live.container.querySelector('[role="dialog"]'),
          "dialog",
        );
        let finishPageExit: (() => void) | undefined;
        pageDialog.animations = [
          {
            finished: new Promise<void>((resolve) => {
              finishPageExit = resolve;
            }),
          },
        ];

        await live.click(
          requireElement(live.container.querySelector('[data-testid="tracked-close"]'), "close"),
        );
        expect(live.state().open).toBe(false);
        expect(live.container.textContent).toContain("Tracked page body");
        expect(sourceMounts).toBe(mountsBeforePageClose);

        await act(async () => {
          finishPageExit?.();
          await Promise.resolve();
        });
        expect(live.container.querySelector('[role="dialog"]')).toBeNull();
        expect(live.state()).toEqual(CLOSED_COMMAND_MENU);
      } finally {
        await live.unmount();
      }
    });

    test("keeps focus inside the dialog when a command page opens and preserves child focus", async () => {
      const live = await mountLiveMenu(PLANTED);
      try {
        await live.click(
          requireElement(
            live.container.querySelector('[data-testid="command-trigger"]'),
            "trigger",
          ),
        );
        const combobox = requireElement(
          live.container.querySelector('[role="combobox"]'),
          "combobox input",
        );
        combobox.focus();
        expect(testDom.doc.activeElement).toBe(combobox);

        const pageOption = requireElement(
          live.container
            .querySelectorAll('[role="option"]')
            .find((option) => option.getAttribute("id")?.includes("-option-page:planted-page")),
          "registered page option",
        );
        await live.click(pageOption);

        const dialog = requireElement(live.container.querySelector('[role="dialog"]'), "dialog");
        expect(testDom.doc.activeElement?.tagName).not.toBe("BODY");
        expect(dialog.contains(testDom.doc.activeElement)).toBe(true);
        const pageContainer = requireElement(
          live.container.querySelector('[data-slot="command-page"]'),
          "command page container",
        );
        expect(pageContainer.getAttribute("tabindex")).toBe("-1");
        expect(testDom.doc.activeElement).toBe(pageContainer);

        await live.click(
          requireElement(
            live.container.querySelector('[data-testid="planted-back"]'),
            "back button",
          ),
        );
        const restoredCombobox = requireElement(
          live.container.querySelector('[role="combobox"]'),
          "combobox input after back",
        );
        expect(testDom.doc.activeElement).toBe(restoredCombobox);
      } finally {
        await live.unmount();
      }

      function AutoFocusPage({ onBack }: CommandPageProps) {
        const fieldRef = useRef<HTMLInputElement>(null);
        useEffect(() => {
          fieldRef.current?.focus();
        }, []);
        return (
          <div>
            <input ref={fieldRef} data-testid="page-field" />
            <button type="button" data-testid="autofocus-back" onClick={onBack}>
              Back
            </button>
          </div>
        );
      }

      const focusRegistrations: readonly SearchRegistration[] = [
        {
          kind: "page",
          id: "autofocus-page",
          block: "B09",
          labelKey: "shell.sheets.quickSheetTitle",
          component: AutoFocusPage,
        },
      ];
      const focusLive = await mountLiveMenu(focusRegistrations);
      try {
        await focusLive.click(
          requireElement(
            focusLive.container.querySelector('[data-testid="command-trigger"]'),
            "trigger",
          ),
        );
        const pageOption = requireElement(
          focusLive.container
            .querySelectorAll('[role="option"]')
            .find((option) => option.getAttribute("id")?.includes("-option-page:autofocus-page")),
          "autofocus page option",
        );
        await focusLive.click(pageOption);

        const pageField = requireElement(
          focusLive.container.querySelector('[data-testid="page-field"]'),
          "page field",
        );
        expect(testDom.doc.activeElement).toBe(pageField);
      } finally {
        await focusLive.unmount();
      }
    });
  });
}
