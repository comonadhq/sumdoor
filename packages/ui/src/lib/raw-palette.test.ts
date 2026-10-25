import { describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = join(import.meta.dir, "..", "..", "..", "..");
const ROOTS = ["packages/ui/src", "apps/dashboard/src", "apps/website/src"] as const;
const EXEMPT = new Set(["packages/ui/src/styles/globals.css", "packages/ui/src/charts/palette.ts"]);
const SOURCE = /\.(?:[cm]?[jt]sx?|css|mdx?|html|svg|json)$/;
const UI_TEST = /^packages\/ui\/src\/.*\.(?:test|spec)(?:-d)?\.[cm]?[jt]sx?$/;

const STOCK = readFileSync(fileURLToPath(import.meta.resolve("tailwindcss/theme.css")), "utf8");
const HUES = [...STOCK.matchAll(/--color-([a-z]+)-50:/g)].flatMap(([, hue]) =>
  hue === undefined ? [] : [hue],
);
const UTILITY =
  "(?:bg|text|border(?:-[xytrblse])?|outline|ring(?:-offset)?|inset-ring|shadow|inset-shadow|drop-shadow|text-shadow|divide|decoration|accent|caret|fill|stroke|placeholder|from|via|to)";
const VARIANTS = "(?<![\\w-])(?:[\\w-]+:)*!?-?";

const RULES = [
  {
    kind: "hex colour",
    pattern: /(?<![\w&#])#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})(?![\w-])/gi,
  },
  {
    kind: "colour function",
    pattern: /(?<![\w-])(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(/gi,
  },
  {
    kind: "palette class",
    pattern: new RegExp(
      `${VARIANTS}${UTILITY}-(?:(?:${HUES.join("|")})-(?:50|[1-9]00|950)|black|white)(?:/[\\w.%-]+)?(?![\\w-])`,
      "g",
    ),
  },
  {
    kind: "serif or proportional figures",
    pattern: /(?<![\w-])(?:[\w-]+:)*(?:font-serif|proportional-nums)(?![\w-])/g,
  },
] as const;

function sourceFiles(repo: string): string[] {
  return ROOTS.flatMap((root) => {
    const dir = join(repo, root);
    if (!existsSync(dir)) return [];
    return readdirSync(dir, { recursive: true, encoding: "utf8" })
      .map((path) => `${root}/${path}`)
      .filter((file) => SOURCE.test(file) && !UI_TEST.test(file) && !EXEMPT.has(file));
  }).sort();
}

function findings(repo: string): string[] {
  return sourceFiles(repo).flatMap((file) =>
    readFileSync(join(repo, file), "utf8")
      .split("\n")
      .flatMap((line, index) =>
        RULES.flatMap(({ kind, pattern }) =>
          [...line.matchAll(pattern)].map((match) => ({
            column: match.index + 1,
            kind,
            text: match[0],
          })),
        )
          .sort((a, b) => a.column - b.column)
          .map(({ column, kind, text }) => `${file}:${index + 1}:${column} ${kind} ${text}`),
      ),
  );
}

function plantRepo(files: Readonly<Record<string, string>>): string {
  const repo = mkdtempSync(join(tmpdir(), "nech-raw-palette-"));
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, file)), { recursive: true });
    writeFileSync(join(repo, file), text);
  }
  return repo;
}

describe("raw palette", () => {
  test("no hex, colour function, stock palette class, serif or proportional figures in the three roots", () => {
    expect(findings(REPO)).toEqual([]);
  });

  test("the scan reads each of the three roots", () => {
    expect(sourceFiles(REPO)).toEqual(
      expect.arrayContaining([
        "packages/ui/src/components/button.tsx",
        "apps/dashboard/src/app/[locale]/layout.tsx",
        "apps/website/src/app/page.tsx",
      ]),
    );
  });

  test("planted raw colours red the scan with file, line and column; the exempt files and the tests of packages/ui do not", () => {
    const repo = plantRepo({
      "packages/ui/src/components/planted.tsx": [
        'export const A = () => <i className="bg-[#B83737] hover:text-red-500 dark:border-white/10" />;',
        'export const B = () => <i className="bg-neutral-soft text-neutral-ink whitespace-nowrap font-mono" />;',
        'export const C = () => <i className="md:font-serif proportional-nums" style={{ color: "oklch(0.6 0.2 30)" }} />;',
      ].join("\n"),
      "apps/dashboard/src/app/page.tsx": 'export const shade = "rgb(0 0 0 / 0.5)";\n',
      "apps/website/src/app/site.css": "a { color: #fff; }\n",
      "packages/ui/src/styles/globals.css": ":root { --background: #fff; }\n",
      "packages/ui/src/charts/palette.ts": 'export const ink = "#121212";\n',
      "packages/ui/src/components/planted.test.tsx": 'const planted = "bg-red-500 #fff";\n',
      "apps/dashboard/src/app/planted.test.ts": 'const planted = "bg-[#C0FFEE]";\n',
    });
    try {
      expect(findings(repo)).toEqual([
        "apps/dashboard/src/app/page.tsx:1:23 colour function rgb(",
        "apps/dashboard/src/app/planted.test.ts:1:22 hex colour #C0FFEE",
        "apps/website/src/app/site.css:1:12 hex colour #fff",
        "packages/ui/src/components/planted.tsx:1:42 hex colour #B83737",
        "packages/ui/src/components/planted.tsx:1:51 palette class hover:text-red-500",
        "packages/ui/src/components/planted.tsx:1:70 palette class dark:border-white/10",
        "packages/ui/src/components/planted.tsx:3:38 serif or proportional figures md:font-serif",
        "packages/ui/src/components/planted.tsx:3:52 serif or proportional figures proportional-nums",
        "packages/ui/src/components/planted.tsx:3:88 colour function oklch(",
      ]);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });
});
