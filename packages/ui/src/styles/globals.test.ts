import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import tailwindcss from "@tailwindcss/postcss";
import postcss from "postcss";

const GLOBALS = join(import.meta.dir, "globals.css");
const PACKAGE = join(import.meta.dir, "..", "..");

async function buildSources(files: Readonly<Record<string, string>>): Promise<string> {
  const root = mkdtempSync(join(PACKAGE, ".globals-probe-"));
  try {
    const sheet = join(root, "styles", "globals.css");
    mkdirSync(join(root, "styles"));
    writeFileSync(sheet, readFileSync(GLOBALS, "utf8"));
    for (const [file, text] of Object.entries(files)) writeFileSync(join(root, file), text);
    const { css } = await postcss([tailwindcss({ base: root, optimize: false })]).process(
      readFileSync(sheet, "utf8"),
      { from: sheet },
    );
    return css;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

async function build(classes: readonly string[]): Promise<string> {
  const base = mkdtempSync(join(tmpdir(), "sumdoor-ui-globals-"));
  try {
    writeFileSync(join(base, "page.html"), `<div class="${classes.join(" ")}"></div>`);
    const { css } = await postcss([tailwindcss({ base, optimize: false })]).process(
      readFileSync(GLOBALS, "utf8"),
      { from: GLOBALS },
    );
    return css.replace(/\s+/g, " ");
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
}

const css = await build([
  "bg-card",
  "dark:bg-card",
  "shadow-sheet",
  "bg-red-500",
  "text-white",
  "shadow-sm",
  "font-sans",
  "font-mono",
  "font-serif",
  "font-medium",
  "text-2xs",
  "rounded-md",
  "rounded-sm",
  "rounded-table",
  "rounded-full",
  "rounded-lg",
  "h-row",
]);

describe("globals.css as the dashboard's PostCSS build compiles it", () => {
  test("a role class paints its role variable, and dark: follows the .dark class", () => {
    expect(css).toContain(".bg-card { background-color: var(--card); }");
    expect(css).toContain(
      ".dark\\:bg-card:where(.dark, .dark *) { background-color: var(--card); }",
    );
    expect(css).toContain(".shadow-sheet { --tw-shadow: var(--elevation-sheet);");
    expect(css).not.toContain("prefers-color-scheme");
  });

  test.each(["bg-red-500", "text-white", "shadow-sm", "font-serif", "rounded-lg"])(
    "%s builds no rule",
    (name) => {
      expect(css).not.toContain(`.${name} {`);
    },
  );

  test("the font roles read the variables next/font sets on <html>, and the weights still build", () => {
    expect(css).toContain(
      ".font-sans { font-family: var(--font-geist-sans), ui-sans-serif, system-ui, sans-serif; }",
    );
    expect(css).toContain(
      ".font-mono { font-family: var(--font-geist-mono), ui-monospace, monospace; }",
    );
    expect(css).toContain(
      "--default-font-family: var(--font-geist-sans), ui-sans-serif, system-ui, sans-serif;",
    );
    expect(css).toContain(
      "html, :host { line-height: 1.5; -webkit-text-size-adjust: 100%; tab-size: 4; font-family: var(--default-font-family,",
    );
    expect(css).toContain(".font-medium { --tw-font-weight: var(--font-weight-medium);");
  });

  test("the body is 14/20 and metadata has an 11px step on a 16px line", () => {
    expect(css).toContain(
      "body { background-color: var(--background); color: var(--foreground); font-size: var(--text-sm); line-height: var(--tw-leading, var(--text-sm--line-height));",
    );
    expect(css).toContain(
      ".text-2xs { font-size: 0.6875rem; line-height: var(--tw-leading, 1rem); }",
    );
  });

  test("controls take --radius, the thumb and checkbox 2px less, tables --radius-table, and the radio a circle", () => {
    expect(css).toContain(".rounded-md { border-radius: var(--radius); }");
    expect(css).toContain(".rounded-sm { border-radius: calc(var(--radius) - 2px); }");
    expect(css).toContain(".rounded-table { border-radius: 0px; }");
    expect(css).toContain(".rounded-full { border-radius: calc(infinity * 1px); }");
  });

  test("a density size from design-system.md §3 builds as a size utility", () => {
    expect(css).toContain(".h-row { height: 45px; }");
  });

  test("a class that only a test file names builds no rule, and the same class in a component builds", async () => {
    const probe = await buildSources({
      "planted.test.tsx": 'export const T = <i className="bg-[#C0FFEE]" />;',
      "planted.tsx": 'export const C = <i className="bg-[#BADA55]" />;',
    });
    expect(probe.match(/background-color: #\w+;/g)).toEqual(["background-color: #BADA55;"]);
  });
});
