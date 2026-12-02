import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { formatProblem, parseTokens, type TokenSheet } from "./parse-tokens";

export {
  appStylesheetProblems,
  BLOCKS,
  type Block,
  formatProblem,
  GLOBALS_REPO_PATH,
  type Parsed,
  type Problem,
  parseTokens,
  type Resolved,
  resolveTheme,
  THEMES,
  type Theme,
  type Token,
  type TokenSheet,
} from "./parse-tokens";

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = join(THIS_DIR, "..", "..", "..", "..");
export const GLOBALS_CSS = join(THIS_DIR, "globals.css");

export function loadTokens(file = GLOBALS_CSS): TokenSheet {
  const parsed = parseTokens(readFileSync(file, "utf8"), relative(REPO_ROOT, file));
  if (!parsed.ok) throw new Error(parsed.problems.map(formatProblem).join("\n"));
  return parsed.sheet;
}

export function appStylesheets(root: string): string[] {
  const apps = join(root, "apps");
  if (!existsSync(apps)) return [];
  return readdirSync(apps)
    .flatMap((app) => {
      const src = join(apps, app, "src");
      if (!existsSync(src)) return [];
      return readdirSync(src, { recursive: true, encoding: "utf8" })
        .filter((path) => path.endsWith(".css"))
        .map((path) => `apps/${app}/src/${path}`);
    })
    .sort();
}
