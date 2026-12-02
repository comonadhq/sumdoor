import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import postcss from "postcss";

import { cn } from "./utils";

const GLOBALS = join(import.meta.dir, "..", "styles", "globals.css");

const PREFIX = { radius: "rounded", spacing: "h", shadow: "shadow", text: "text" } as const;
const STOCK = { radius: "rounded-full", spacing: "h-9", shadow: "shadow-none", text: "text-base" };
type Namespace = keyof typeof PREFIX;

function isNamespace(name: string): name is Namespace {
  return Object.hasOwn(PREFIX, name);
}

function themeClasses(): [Namespace, string][] {
  const rows: [Namespace, string][] = [];
  postcss.parse(readFileSync(GLOBALS, "utf8")).walkAtRules("theme", (rule) => {
    rule.walkDecls((decl) => {
      const [, namespace, key] =
        /^--(radius|spacing|shadow|text)-([a-z0-9]+)$/.exec(decl.prop) ?? [];
      if (namespace && key && isNamespace(namespace))
        rows.push([namespace, `${PREFIX[namespace]}-${key}`]);
    });
  });
  return rows;
}

describe("cn on the theme that globals.css declares", () => {
  const rows = themeClasses();

  test("the theme keys are read from globals.css", () => {
    expect(rows).toContainEqual(["radius", "rounded-table"]);
  });

  test.each(rows)("a later %s key overrides a stock class: %s", (namespace, name) => {
    expect(cn(STOCK[namespace], name)).toBe(name);
  });

  test("a text size and a text colour are two groups, so both stay", () => {
    expect(cn("text-2xs", "text-muted-foreground")).toBe("text-2xs text-muted-foreground");
  });
});
