import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

import { composite, contrastRatio, oklabDistance, parseColour, type Rgba } from "./colour";
import { FLOOR, PAIRS, SEPARATION_FLOOR, SEPARATION_PAIRS } from "./pairs";
import {
  formatProblem,
  GLOBALS_CSS,
  GLOBALS_REPO_PATH,
  parseTokens,
  resolveTheme,
  type Theme,
  THEMES,
} from "./tokens";

const LANDED = readFileSync(GLOBALS_CSS, "utf8");

type Values = ReadonlyMap<string, string>;

function valuesOf(css: string, theme: Theme): Values {
  const parsed = parseTokens(css, GLOBALS_REPO_PATH);
  if (!parsed.ok) throw new Error(parsed.problems.map(formatProblem).join("\n"));
  const resolved = resolveTheme(parsed.sheet, theme);
  if (!resolved.ok) throw new Error(resolved.problems.map(formatProblem).join("\n"));
  return resolved.values;
}

function colourOf(values: Values, role: string): Rgba | string {
  const value = values.get(`--${role}`);
  if (value === undefined) return `--${role} is not declared`;
  return parseColour(value) ?? `--${role} is not a colour`;
}

function pairFailures(css: string, theme: Theme): string[] {
  const values = valuesOf(css, theme);
  const page = colourOf(values, "background");
  return PAIRS.flatMap(({ foreground, background, kind }) => {
    const ink = colourOf(values, foreground);
    const surface = colourOf(values, background);
    const name = `${theme} ${foreground} on ${background}`;
    if (typeof page === "string") return [`${name}: ${page}`];
    if (typeof ink === "string") return [`${name}: ${ink}`];
    if (typeof surface === "string") return [`${name}: ${surface}`];
    const ratio = contrastRatio(ink, composite(surface, page));
    return ratio >= FLOOR[kind] ? [] : [`${name} ${ratio.toFixed(2)} < ${FLOOR[kind]}`];
  });
}

function separationFailures(css: string, theme: Theme): string[] {
  const values = valuesOf(css, theme);
  return SEPARATION_PAIRS.flatMap(([one, other]) => {
    const a = colourOf(values, one);
    const b = colourOf(values, other);
    const name = `${theme} ${one} ~ ${other}`;
    if (typeof a === "string") return [`${name}: ${a}`];
    if (typeof b === "string") return [`${name}: ${b}`];
    const distance = oklabDistance(a, b);
    return distance >= SEPARATION_FLOOR
      ? []
      : [`${name} ${distance.toFixed(4)} < ${SEPARATION_FLOOR}`];
  });
}

function plant(from: string, to: string): string {
  if (!LANDED.includes(from)) throw new Error(`the landed globals.css has no ${from}`);
  return LANDED.replace(from, to);
}

describe("contrast pairs, measured from the landed globals.css", () => {
  test.each([...THEMES])("every pair in pairs.ts meets its floor in %s", (theme) => {
    expect(pairFailures(LANDED, theme)).toEqual([]);
  });

  test.each([...THEMES])(
    "every two --band-* hues in %s are at the OKLab separation floor or above",
    (theme) => {
      expect(separationFailures(LANDED, theme)).toEqual([]);
    },
  );

  test.each([
    [
      "the old light --band-kept #9A9A94",
      ["--band-kept: #8c8c87;", "--band-kept: #9a9a94;"],
      ["light band-kept on background 2.83 < 3", "light band-kept on card 2.62 < 3"],
    ],
    [
      "a translucent light --ring, composited over each surface",
      ["--ring: #121212;", "--ring: rgb(18 18 18 / 0.2);"],
      [
        "light ring on background 1.55 < 3",
        "light ring on card 1.54 < 3",
        "light ring on accent 1.54 < 3",
        "light ring on muted 1.53 < 3",
        "light ring on popover 1.54 < 3",
      ],
    ],
    [
      "a paired role that is not a colour",
      ["--input: #84827c;", "--input: var(--hatch);"],
      ["background", "card", "accent", "muted", "popover"].map(
        (surface) => `light input on ${surface}: --input is not a colour`,
      ),
    ],
    [
      "a light --warning-soft wash too dark for the warning ink on it",
      ["--warning-soft: #fff7e6;", "--warning-soft: #f5c58a;"],
      ["light warning-ink on warning-soft 3.55 < 4.5"],
    ],
  ] as const)("%s reds contrast", (_, [from, to], expected) => {
    const css = plant(from, to);
    expect(pairFailures(css, "light")).toEqual([...expected]);
    expect(pairFailures(css, "dark")).toEqual([]);
  });

  test("a dark --band-savings near --band-income, but not equal, reds separation", () => {
    const css = plant("--band-savings: #73c2b0;", "--band-savings: #6cba9f;");
    expect(separationFailures(css, "dark")).toEqual([
      `dark band-income ~ band-savings 0.0395 < ${SEPARATION_FLOOR}`,
    ]);
    expect(separationFailures(css, "light")).toEqual([]);
  });

  test("a --popover changed alone reds the pairs that dialogs, menus and toasts paint on it", () => {
    const css = plant("--popover: var(--card);", "--popover: #d0cec8;");
    expect({ light: pairFailures(css, "light"), dark: pairFailures(css, "dark") }).toEqual({
      light: [
        "light muted-foreground on popover 3.94 < 4.5",
        "light input on popover 2.44 < 3",
        "light destructive on popover 3.67 < 4.5",
      ],
      dark: [
        "dark popover-foreground on popover 1.51 < 4.5",
        "dark muted-foreground on popover 2.19 < 4.5",
        "dark ring on popover 1.06 < 3",
        "dark primary on popover 1.51 < 3",
        "dark destructive on popover 1.92 < 4.5",
      ],
    });
  });
});
