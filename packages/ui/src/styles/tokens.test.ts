import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  appStylesheetProblems,
  appStylesheets,
  formatProblem,
  GLOBALS_CSS,
  GLOBALS_REPO_PATH,
  loadTokens,
  parseTokens,
  REPO_ROOT,
  resolveTheme,
  THEMES,
  type TokenSheet,
} from "./tokens";

const LANDED = readFileSync(GLOBALS_CSS, "utf8");

type Parts = { theme?: string; root?: string; dark?: string; shared?: string; tail?: string };

function sheetCss(parts: Parts = {}): string {
  return [
    `@theme inline { ${parts.theme ?? "--color-card: var(--card);"} }`,
    `:root { ${parts.root ?? "--card: #fff;"} }`,
    `.dark { ${parts.dark ?? "--card: #000;"} }`,
    `:root, .dark { ${parts.shared ?? "--radius: 6px;"} }`,
    parts.tail ?? "",
  ].join("\n");
}

function problemsOf(css: string, file = "x.css"): string[] {
  const parsed = parseTokens(css, file);
  return parsed.ok ? [] : parsed.problems.map(formatProblem);
}

function plant(css: string, from: string, to: string): string {
  if (!css.includes(from)) throw new Error(`the landed globals.css has no ${from}`);
  return css.replace(from, to);
}

function at(css: string, text: string): string {
  const offset = css.indexOf(text);
  const before = css.slice(0, offset).split("\n");
  return `${before.length}:${(before.at(-1) ?? "").length + 1}`;
}

function sheetOf(css: string): TokenSheet {
  const parsed = parseTokens(css, GLOBALS_REPO_PATH);
  if (!parsed.ok) throw new Error(parsed.problems.map(formatProblem).join("\n"));
  return parsed.sheet;
}

function mirrorProblems(sheet: TokenSheet): string[] {
  const { theme, root, dark, shared } = sheet.blocks;
  const problems: string[] = [];
  for (const name of root.keys())
    if (!dark.has(name)) problems.push(`${name} is in :root and has no .dark twin`);
  for (const name of dark.keys())
    if (!root.has(name)) problems.push(`${name} is in .dark and has no :root twin`);
  for (const name of shared.keys())
    if (root.has(name) || dark.has(name))
      problems.push(`${name} is in the shared block and in a theme block`);
  for (const [name, token] of theme) {
    const role = name.slice("--color-".length);
    if (name.startsWith("--color-") && !name.endsWith("*") && token.value !== `var(--${role})`)
      problems.push(`${name} paints ${token.value}, not var(--${role})`);
  }
  for (const mode of THEMES) {
    const resolved = resolveTheme(sheet, mode);
    if (!resolved.ok)
      problems.push(...resolved.problems.map((p) => `${mode}: ${formatProblem(p)}`));
  }
  return problems;
}

describe("tokens.ts reads globals.css with a CSS parser and reports line and column", () => {
  test("the landed globals.css has its four token blocks, in order, and no token outside them", () => {
    expect(problemsOf(LANDED, GLOBALS_REPO_PATH)).toEqual([]);
  });

  test.each([
    [
      "a token outside the four blocks",
      sheetCss({ tail: "@layer base { body { --card: #000; } }" }),
      ["x.css:5:22 --card is outside the four token blocks"],
    ],
    [
      "a token declared at the top level of the sheet",
      sheetCss({ tail: "--muted: #eee;" }),
      ["x.css:5:1 --muted is outside the four token blocks"],
    ],
    [
      "a plain @theme block in place of @theme inline",
      sheetCss().replace("@theme inline {", "@theme {"),
      [
        "x.css:1:10 --color-card is outside the four token blocks",
        "x.css:1:1 the @theme inline block is missing",
      ],
    ],
    [
      "a token marked !important",
      sheetCss({ root: "--card: #fff !important;" }),
      ["x.css:2:9 --card is marked !important"],
    ],
    [
      "a token declared twice in one block",
      sheetCss({ dark: "--card: #000; --card: #111;" }),
      ["x.css:3:23 --card is declared twice in .dark"],
    ],
    [
      "the blocks out of order",
      [
        "@theme inline { --color-card: var(--card); }",
        ".dark { --card: #000; }",
        ":root { --card: #fff; }",
        ":root, .dark { --radius: 6px; }",
      ].join("\n"),
      ["x.css:3:1 the :root block must come before the .dark block"],
    ],
    [
      "a fifth block",
      sheetCss({ tail: ":root { --muted: #eee; }" }),
      ["x.css:5:1 a second :root block; each token block appears once"],
    ],
    [
      "a token in a rule nested in a block",
      sheetCss({ root: "--card: #fff; .x { --muted: #eee; }" }),
      ["x.css:2:28 --muted is outside the four token blocks"],
    ],
    [
      "an escaped selector that only looks like .dark",
      sheetCss({ tail: ".dark\\:x { --muted: #eee; }" }),
      ["x.css:5:12 --muted is outside the four token blocks"],
    ],
    [
      "a missing block",
      sheetCss().replace(".dark { --card: #000; }", ""),
      ["x.css:1:1 the .dark block is missing"],
    ],
    [
      "a syntax error",
      sheetCss({ tail: "@layer base { body { color: red; }" }),
      ["x.css:5:1 Unclosed block"],
    ],
    [
      "token text in a comment and in a string, which are not tokens",
      sheetCss({
        tail: '/* --muted: #eee; */\n@layer base { body::before { content: "--muted: #eee"; } }',
      }),
      [],
    ],
  ])("%s", (_, css, expected) => {
    expect(problemsOf(css)).toEqual(expected);
  });

  test("each theme follows the cascade: light is :root then the shared block, dark adds .dark", () => {
    const sheet = loadTokens();
    const pick = (mode: (typeof THEMES)[number], names: readonly string[]) => {
      const resolved = resolveTheme(sheet, mode);
      return resolved.ok ? names.map((name) => resolved.values.get(name)) : resolved.problems;
    };
    expect(pick("light", ["--hatch", "--chart-7", "--font-sans", "--color-sidebar-ring"])).toEqual([
      "repeating-linear-gradient(45deg, #e8e6e1 0 4px, transparent 4px 8px)",
      "#8c8c87",
      "var(--font-geist-sans), ui-sans-serif, system-ui, sans-serif",
      "#121212",
    ]);
    expect(pick("dark", ["--neutral-soft", "--chart-7", "--radius-sm"])).toEqual([
      "#1c1c1c",
      "#6b6b66",
      "calc(6px - 2px)",
    ]);
  });

  test("escaped token declarations and references resolve to the same role", () => {
    const sheet = sheetOf(
      sheetCss({
        root: String.raw`--c\61rd: #fff;`,
        theme: String.raw`--color-card: var(--ca\rd);`,
      }),
    );
    const resolved = resolveTheme(sheet, "light");
    expect(resolved.ok ? resolved.values.get("--color-card") : resolved.problems).toEqual("#fff");
  });

  test.each([
    ["a fallback when the name is unknown", "--a: var(--nope, var(--card));", ["#fff"], []],
    [
      "a cycle",
      "--a: var(--b); --b: var(--a);",
      [undefined],
      ["x.css:4:16 --a -> --b -> --a is a cycle"],
    ],
    [
      "an unknown name with no fallback",
      "--a: var(--nope);",
      [undefined],
      ["x.css:4:16 --a refers to --nope, which no token block declares"],
    ],
    ["a quoted ) in a fallback", '--a: var(--nope, ")");', ['")"'], []],
    [
      "a font variable that next/font does not set",
      "--a: var(--font-geist-serif);",
      [undefined],
      ["x.css:4:16 --a refers to --font-geist-serif, which no token block declares"],
    ],
  ])("var() chains: %s", (_, shared, values, problems) => {
    const parsed = parseTokens(sheetCss({ shared }), "x.css");
    if (!parsed.ok) throw new Error(parsed.problems.map(formatProblem).join("\n"));
    const resolved = resolveTheme(parsed.sheet, "light");
    expect(resolved.ok ? [resolved.values.get("--a")] : [undefined]).toEqual(values);
    expect(resolved.ok ? [] : resolved.problems.map(formatProblem)).toEqual(problems);
  });
});

describe("token mirror", () => {
  test("every role has a twin in both themes, each --color-* paints its own role, and every var() resolves", () => {
    expect(mirrorProblems(loadTokens())).toEqual([]);
  });

  test.each([
    [
      "a role with no dark twin",
      ["--overlay: rgb(0 0 0 / 0.6);", ""],
      () => ["--overlay is in :root and has no .dark twin"],
    ],
    [
      "a --color-* key that paints another role",
      ["--color-card: var(--card);", "--color-card: var(--muted);"],
      () => ["--color-card paints var(--muted), not var(--card)"],
    ],
    [
      "a role in the shared block and in a theme block",
      ["--radius: 6px;", "--radius: 6px;\n  --card: #f7f6f3;"],
      () => ["--card is in the shared block and in a theme block"],
    ],
    [
      "a --sidebar-* alias of a role that does not exist",
      ["--sidebar-ring: var(--ring);", "--sidebar-ring: var(--rings);"],
      (css: string) =>
        THEMES.map(
          (mode) =>
            `${mode}: ${GLOBALS_REPO_PATH}:${at(css, "--sidebar-ring:")} --sidebar-ring refers to --rings, which no token block declares`,
        ),
    ],
  ] as const)("%s reds the mirror", (_, [from, to], expected) => {
    const css = plant(LANDED, from, to);
    expect(mirrorProblems(sheetOf(css))).toEqual(expected(css));
  });
});

describe("app stylesheets", () => {
  test.each([String.raw`--c\61rd`, String.raw`\2d\2d card`, String.raw`--ca\rd`])(
    "an escaped %s property cannot override a shared token",
    (name) => {
      expect(
        appStylesheetProblems(`:root { ${name}: white; }`, "app.css", loadTokens()).map(
          formatProblem,
        ),
      ).toEqual(["app.css:1:9 --card sets a token of packages/ui/src/styles/globals.css"]);
    },
  );

  test("no stylesheet under apps/*/src sets a token of globals.css or declares @theme", () => {
    const sheet = loadTokens();
    const problems = appStylesheets(REPO_ROOT).flatMap((file) =>
      appStylesheetProblems(readFileSync(join(REPO_ROOT, file), "utf8"), file, sheet),
    );
    expect(problems.map(formatProblem)).toEqual([]);
  });

  test("a planted app stylesheet that sets a token reds, and its own layout variable does not", () => {
    const root = mkdtempSync(join(tmpdir(), "nech-ui-app-css-"));
    try {
      const file = "apps/web/src/app/site.css";
      const css =
        "@theme { --color-brand: #f00; }\n:root { --card: #fff; --header-offset: 0px; }\n";
      mkdirSync(join(root, "apps/web/src/app"), { recursive: true });
      writeFileSync(join(root, file), css);
      expect(appStylesheets(root)).toEqual([file]);
      expect(appStylesheetProblems(css, file, loadTokens()).map(formatProblem)).toEqual([
        "apps/web/src/app/site.css:1:1 @theme declares tokens outside packages/ui/src/styles/globals.css",
        "apps/web/src/app/site.css:2:9 --card sets a token of packages/ui/src/styles/globals.css",
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
