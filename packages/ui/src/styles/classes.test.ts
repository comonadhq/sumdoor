import { describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import tailwindcss from "@tailwindcss/postcss";
import { parseSync } from "oxc-parser";
import postcss from "postcss";

import { focusRing, focusRingInset } from "../lib/utils";
import { BLOCKS, loadTokens } from "./tokens";

const GLOBALS = join(import.meta.dir, "globals.css");
const COMPONENTS = join(import.meta.dir, "..", "components");
const BRAND = join(import.meta.dir, "..", "brand");
const CHARTS = join(import.meta.dir, "..", "charts");
const SANKEY = join(import.meta.dir, "..", "sankey");
const LIB = join(import.meta.dir, "..", "lib");
const MARKER = /^(group|peer)(\/[\w-]+)?$/;

type AstNode = { type?: unknown; [key: string]: unknown };

function isNode(value: unknown): value is AstNode {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function children(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  return isNode(value) ? Object.values(value) : [];
}

function property(node: unknown, name: string): unknown {
  if (!isNode(node) || node.type !== "ObjectExpression") return undefined;
  const found = children(node.properties).find(
    (entry) => isNode(entry) && isNode(entry.key) && entry.key.name === name,
  );
  return isNode(found) ? found.value : undefined;
}

function classValues(node: unknown): string[] {
  if (!isNode(node)) return [];
  switch (node.type) {
    case "Literal":
      return typeof node.value === "string" ? [node.value] : [];
    case "TemplateLiteral":
      return children(node.quasis).flatMap((quasi) =>
        isNode(quasi) && isNode(quasi.value) && typeof quasi.value.cooked === "string"
          ? [quasi.value.cooked]
          : [],
      );
    case "LogicalExpression":
      return node.operator === "&&"
        ? classValues(node.right)
        : [...classValues(node.left), ...classValues(node.right)];
    case "ConditionalExpression":
      return [...classValues(node.consequent), ...classValues(node.alternate)];
    case "ArrayExpression":
      return children(node.elements).flatMap(classValues);
    case "CallExpression":
      return isNode(node.callee) && node.callee.name === "cn"
        ? children(node.arguments).flatMap(classValues)
        : [];
    default:
      return [];
  }
}

function cvaValues(args: unknown[]): string[] {
  const [base, config] = args;
  const variants = property(config, "variants");
  const options = isNode(variants) ? children(variants.properties) : [];
  return [
    ...classValues(base),
    ...options.flatMap((option) =>
      isNode(option) && isNode(option.value)
        ? children(option.value.properties).flatMap((entry) =>
            isNode(entry) ? classValues(entry.value) : [],
          )
        : [],
    ),
  ];
}

function componentClasses(file: string, text: string): string[] {
  const { program, errors } = parseSync(file, text, { lang: "tsx", sourceType: "module" });
  if (errors.length > 0) throw new Error(`${file} does not parse`);
  const found: string[] = [];
  const stack: unknown[] = [program];
  while (stack.length > 0) {
    const node = stack.pop();
    if (isNode(node) && node.type === "JSXAttribute" && isNode(node.name)) {
      if (node.name.name === "className") {
        const { value } = node;
        found.push(...classValues(isNode(value) ? (value.expression ?? value) : value));
      }
    }
    if (isNode(node) && node.type === "CallExpression" && isNode(node.callee)) {
      if (node.callee.name === "cn") found.push(...classValues(node));
      if (node.callee.name === "cva") found.push(...cvaValues(children(node.arguments)));
    }
    stack.push(...children(node));
  }
  const names = found.flatMap((value) => value.split(/\s+/));
  return [...new Set(names)].filter((name) => name && !MARKER.test(name)).sort();
}

function escapeClass(name: string): string {
  return name.replace(/[^\w-]/g, (char) => `\\${char}`);
}

function builds(css: string, name: string): boolean {
  const selector = `.${escapeClass(name)}`.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");
  return new RegExp(`${selector}(?![\\w\\\\-])`).test(css);
}

async function build(base: string): Promise<string> {
  const { css } = await postcss([tailwindcss({ base, optimize: false })]).process(
    readFileSync(GLOBALS, "utf8"),
    { from: GLOBALS },
  );
  return css;
}

function deadClasses(css: string, files: readonly [string, string][]): string[] {
  const dead = files.flatMap(([file, text]) =>
    componentClasses(file, text)
      .filter((name) => !builds(css, name))
      .map((name) => `${file}: ${name}`),
  );
  return dead.sort();
}

const FOUR_PX = ["checkbox.tsx", "switch.tsx"];

function fourPxFiles(files: readonly [string, string][]): string[] {
  return files
    .filter(([file, text]) => componentClasses(file, text).includes("rounded-sm"))
    .map(([file]) => file)
    .sort();
}

const HIDDEN_OUTLINE = new Set(["outline-hidden", "outline-none"]);
const FOCUS_FILL = /^(?:focus|data-\[selected=true\]|data-highlighted):bg-/;
const RING_CLASS = /(?:^|:)outline-ring$/;
const RING_HELPERS = new Set(["focusRing", "focusRingInset"]);
const OUTLINELESS_SLOTS = new Set([
  "dialog-content",
  "drawer-content",
  "popover-content",
  "menu-content",
  "select-content",
  "command-input",
]);

function namesRing(node: unknown): boolean {
  if (isNode(node) && node.type === "Identifier" && typeof node.name === "string") {
    return RING_HELPERS.has(node.name);
  }
  if (isNode(node) && node.type === "Literal" && typeof node.value === "string") {
    return node.value.split(/\s+/).some((name) => RING_CLASS.test(name));
  }
  return children(node).some(namesRing);
}

function attribute(element: AstNode, name: string): unknown {
  const found = children(element.attributes).find(
    (entry) => isNode(entry) && isNode(entry.name) && entry.name.name === name,
  );
  if (!isNode(found)) return undefined;
  const { value } = found;
  return isNode(value) ? (value.expression ?? value) : value;
}

function focusCueGaps(files: readonly [string, string][]): string[] {
  return files
    .flatMap(([file, text]) => {
      const { program } = parseSync(file, text, { lang: "tsx", sourceType: "module" });
      const found: string[] = [];
      const stack: unknown[] = [program];
      while (stack.length > 0) {
        const node = stack.pop();
        if (isNode(node) && node.type === "JSXOpeningElement") {
          const classes = attribute(node, "className");
          const slot = attribute(node, "data-slot");
          const name = isNode(slot) && typeof slot.value === "string" ? slot.value : "(no slot)";
          const names = classValues(classes).flatMap((value) => value.split(/\s+/));
          if (names.some((cls) => HIDDEN_OUTLINE.has(cls)) && !OUTLINELESS_SLOTS.has(name)) {
            found.push(`${file}: ${name} hides its outline`);
          }
          if (names.some((cls) => FOCUS_FILL.test(cls)) && !namesRing(classes)) {
            found.push(`${file}: ${name} paints a focus fill with no ring`);
          }
        }
        stack.push(...children(node));
      }
      return found;
    })
    .sort();
}

const FOREIGN =
  /^--(?:tw-|anchor-(?:width|height)$|available-(?:width|height)$|transform-origin$|drawer-|dialog-|toast-)/;

function unknownVariables(
  files: readonly [string, string][],
  tokens: ReadonlySet<string>,
): string[] {
  return files
    .flatMap(([file, text]) => {
      const own = new Set([...text.matchAll(/["[](--[a-z][\w-]*)["\]:]/g)].map(([, name]) => name));
      return [...text.matchAll(/\((--[a-z][\w-]*)/g)].flatMap(([, name]) =>
        name === undefined || tokens.has(name) || own.has(name) || FOREIGN.test(name)
          ? []
          : [`${file}: ${name}`],
      );
    })
    .sort();
}

function tokenNames(): Set<string> {
  const { blocks } = loadTokens();
  return new Set(BLOCKS.flatMap((block) => [...blocks[block].keys()]));
}

function components(): [string, string][] {
  return [
    ...[COMPONENTS, BRAND, CHARTS, SANKEY].flatMap((dir) =>
      readdirSync(dir, { recursive: true, encoding: "utf8" })
        .filter((name) => /\.tsx?$/.test(name) && !name.includes(".test."))
        .map((name): [string, string] => [name, readFileSync(join(dir, name), "utf8")]),
    ),
    ...readdirSync(LIB)
      .filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts"))
      .map((name): [string, string] => [name, readFileSync(join(LIB, name), "utf8")]),
  ];
}

describe("every class a base component names builds a rule on the tokens", () => {
  test("the class reader finds the classes of cn, cva and className, never a variant name", () => {
    const text = `const v = cva("inline-flex", { variants: { size: { sm: "h-8" } }, defaultVariants: { size: "sm" } });
const a = <i className={cn("p-1", side === "right" && "inset-y-0", open ? "bg-card" : "bg-muted")} />;
const b = <span className="group/row sr-only" />;`;
    expect(componentClasses("probe.tsx", text)).toEqual([
      "bg-card",
      "bg-muted",
      "h-8",
      "inline-flex",
      "inset-y-0",
      "p-1",
      "sr-only",
    ]);
  });

  test("each class in packages/ui/src/components and the focus rings builds CSS", async () => {
    const base = mkdtempSync(join(tmpdir(), "sumdoor-ui-classes-"));
    try {
      const css = await build(base);
      const rings: [string, string][] = [
        ["focusRing", `cn("${focusRing}")`],
        ["focusRingInset", `cn("${focusRingInset}")`],
      ];
      expect(deadClasses(css, [...components(), ...rings])).toEqual([]);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  test("a planted stock radius, a raw colour and a role a theme lacks are reported by name", async () => {
    const base = mkdtempSync(join(tmpdir(), "sumdoor-ui-classes-"));
    try {
      const planted = `export const P = () => <div className={cn("bg-card rounded-lg bg-black/50 text-accent-foreground")} />;`;
      writeFileSync(join(base, "planted.tsx"), planted);
      const css = await build(base);
      expect(deadClasses(css, [["planted.tsx", planted]])).toEqual([
        "planted.tsx: bg-black/50",
        "planted.tsx: rounded-lg",
        "planted.tsx: text-accent-foreground",
      ]);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  test("only the 16px checkbox and the switch thumb take the 4px rounded-sm, and a planted menu item is named", () => {
    const planted: [string, string] = [
      "menu-item.tsx",
      `export const I = () => <div className={cn("rounded-sm px-2 focus:bg-accent")} />;`,
    ];
    expect(fourPxFiles(components())).toEqual(FOUR_PX);
    expect(fourPxFiles([...components(), planted])).toEqual([...FOUR_PX, "menu-item.tsx"].sort());
  });

  test("only the dialog and popover content and the command input hide their outline, and each focus or selection fill comes with the ring", () => {
    const planted: [string, string] = [
      "menu.tsx",
      `const A = () => <Item data-slot="hidden-ring" className={cn("outline-hidden", focusRingInset)} />;
const B = () => <Item data-slot="fill-only" className={cn("focus:bg-accent")} />;
const C = () => <Item data-slot="selected" className="data-[selected=true]:bg-accent data-[selected=true]:outline-ring" />;
const D = () => <Item data-slot="ringed" className={cn("focus:bg-accent", focusRingInset)} />;`,
    ];
    expect(focusCueGaps(components())).toEqual([]);
    expect(focusCueGaps([planted])).toEqual([
      "menu.tsx: fill-only paints a focus fill with no ring",
      "menu.tsx: hidden-ring hides its outline",
    ]);
  });

  test("each variable a base component reads is a token, its own, or UI SDK's, and a misspelt one is named", () => {
    const planted: [string, string] = [
      "planted.tsx",
      `const s = { "--normal-bg": "var(--popovr)" };
const P = () => <i style={s} className="shadow-[inset_0_-1px_0_var(--bordr)] origin-(--transform-origin) bg-(--normal-bg)" />;`,
    ];
    expect(unknownVariables(components(), tokenNames())).toEqual([]);
    expect(unknownVariables([planted], tokenNames())).toEqual([
      "planted.tsx: --bordr",
      "planted.tsx: --popovr",
    ]);
  });
});
