import { composite, contrastRatio, parseColour } from "./colour";
import { FLOOR, PAIRS, type PairKind } from "./pairs";
import {
  formatProblem,
  GLOBALS_REPO_PATH,
  parseTokens,
  resolveTheme,
  type TokenSheet,
} from "./parse-tokens";

export type TokenGroup = "surfaces" | "status" | "money" | "charts" | "sidebar" | "layout";

export interface TokenContrastSummary {
  readonly floor: number;
  readonly kind: PairKind;
  readonly lightLowest: { readonly ratio: number; readonly against: string };
  readonly darkLowest: { readonly ratio: number; readonly against: string };
}

export interface TokenGalleryRow {
  readonly name: string;
  readonly group: TokenGroup;
  readonly lightRaw: string;
  readonly darkRaw: string;
  readonly lightResolved: string;
  readonly darkResolved: string;
  readonly isColor: boolean;
  readonly contrast: TokenContrastSummary | null;
}

function groupForToken(name: string): TokenGroup {
  if (name.startsWith("--sidebar")) return "sidebar";
  if (name.startsWith("--chart-")) return "charts";
  if (
    name.startsWith("--positive-") ||
    name.startsWith("--warning-") ||
    name.startsWith("--info-") ||
    name.startsWith("--danger-") ||
    name.startsWith("--neutral-")
  ) {
    return "status";
  }
  if (
    name === "--inflow" ||
    name === "--transfer" ||
    name === "--pending" ||
    name === "--data" ||
    name === "--liability" ||
    name.startsWith("--band-")
  ) {
    return "money";
  }
  if (name === "--radius" || name === "--elevation-sheet" || name === "--hatch") {
    return "layout";
  }
  return "surfaces";
}

export function themeTokenNames(sheet: TokenSheet): string[] {
  const names = new Set<string>([
    ...sheet.blocks.root.keys(),
    ...sheet.blocks.dark.keys(),
    ...sheet.blocks.shared.keys(),
  ]);
  return [...names].sort();
}

function measurePair(
  values: ReadonlyMap<string, string>,
  foreground: string,
  background: string,
): number {
  const page = parseColour(values.get("--background") ?? "");
  const ink = parseColour(values.get(`--${foreground}`) ?? "");
  const surface = parseColour(values.get(`--${background}`) ?? "");
  if (page === undefined || ink === undefined || surface === undefined) {
    throw new Error(`Cannot measure contrast for --${foreground} on --${background}`);
  }
  return contrastRatio(ink, composite(surface, page));
}

export function buildTokenGallery(css: string, file = GLOBALS_REPO_PATH): TokenGalleryRow[] {
  const parsed = parseTokens(css, file);
  if (!parsed.ok) throw new Error(parsed.problems.map(formatProblem).join("\n"));

  const light = resolveTheme(parsed.sheet, "light");
  if (!light.ok) throw new Error(light.problems.map(formatProblem).join("\n"));

  const dark = resolveTheme(parsed.sheet, "dark");
  if (!dark.ok) throw new Error(dark.problems.map(formatProblem).join("\n"));

  const pairsByForeground = new Map<string, typeof PAIRS>();
  for (const pair of PAIRS) {
    const key = `--${pair.foreground}`;
    const existing = pairsByForeground.get(key) ?? [];
    pairsByForeground.set(key, [...existing, pair]);
  }

  return themeTokenNames(parsed.sheet).map((name) => {
    const lightRaw =
      parsed.sheet.blocks.shared.get(name)?.value ??
      parsed.sheet.blocks.root.get(name)?.value ??
      "";
    const darkRaw =
      parsed.sheet.blocks.shared.get(name)?.value ??
      parsed.sheet.blocks.dark.get(name)?.value ??
      parsed.sheet.blocks.root.get(name)?.value ??
      "";
    const lightResolved = light.values.get(name) ?? lightRaw;
    const darkResolved = dark.values.get(name) ?? darkRaw;
    const isColor =
      parseColour(lightResolved) !== undefined && parseColour(darkResolved) !== undefined;

    const pairs = pairsByForeground.get(name);
    let contrast: TokenContrastSummary | null = null;
    if (pairs !== undefined && pairs.length > 0) {
      let lightLowest = { ratio: Number.POSITIVE_INFINITY, against: "" };
      let darkLowest = { ratio: Number.POSITIVE_INFINITY, against: "" };
      let floor = 0;
      let kind: PairKind = "non-text";

      for (const pair of pairs) {
        const pairFloor = FLOOR[pair.kind];
        if (pairFloor > floor) {
          floor = pairFloor;
          kind = pair.kind;
        }
        const lightRatio = measurePair(light.values, pair.foreground, pair.background);
        if (lightRatio < lightLowest.ratio) {
          lightLowest = { ratio: lightRatio, against: `--${pair.background}` };
        }
        const darkRatio = measurePair(dark.values, pair.foreground, pair.background);
        if (darkRatio < darkLowest.ratio) {
          darkLowest = { ratio: darkRatio, against: `--${pair.background}` };
        }
      }

      contrast = {
        floor,
        kind,
        lightLowest: {
          ratio: Math.round(lightLowest.ratio * 100) / 100,
          against: lightLowest.against,
        },
        darkLowest: {
          ratio: Math.round(darkLowest.ratio * 100) / 100,
          against: darkLowest.against,
        },
      };
    }

    return {
      name,
      group: groupForToken(name),
      lightRaw,
      darkRaw,
      lightResolved,
      darkResolved,
      isColor,
      contrast,
    };
  });
}
