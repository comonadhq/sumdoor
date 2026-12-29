import type { Root } from "react-dom/client";

export class DomEvent {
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

export class DomNode {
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
  clientWidth = 100;
  clientHeight = 40;
  scrollLeft = 0;
  scrollTop = 0;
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
      width: this.clientWidth,
      height: this.clientHeight,
      right: this.clientWidth,
      bottom: this.clientHeight,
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

export function createTestDom() {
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
    setTimeout,
    clearTimeout,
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
    ["HTMLButtonElement", DomNode],
    ["HTMLLabelElement", DomNode],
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
    [
      "MutationObserver",
      class {
        observe() {}
        disconnect() {}
        takeRecords() {
          return [];
        }
      },
    ],
    [
      "ResizeObserver",
      class {
        observe() {}
        disconnect() {}
      },
    ],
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

function isRoot(value: unknown): value is Root {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof Reflect.get(value, "render") === "function" &&
    typeof Reflect.get(value, "unmount") === "function"
  );
}

export function createMountedRoot(
  createRootFn: typeof import("react-dom/client").createRoot,
  container: DomNode,
): Root {
  const created: unknown = Reflect.apply(createRootFn, undefined, [container]);
  if (!isRoot(created)) {
    throw new Error("expected createRoot to return a React Root");
  }
  return created;
}
