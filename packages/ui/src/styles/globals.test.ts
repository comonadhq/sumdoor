import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import tailwindcss from "@tailwindcss/postcss";
import postcss from "postcss";

const GLOBALS = join(import.meta.dir, "globals.css");

async function build(classes: readonly string[]): Promise<string> {
  const base = mkdtempSync(join(tmpdir(), "nech-ui-globals-"));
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

  test.each(["bg-red-500", "text-white", "shadow-sm"])("%s builds no rule", (name) => {
    expect(css).not.toContain(`.${name} {`);
  });
});
