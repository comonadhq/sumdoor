import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

import { parseSync } from "oxc-parser";

// Source: DZ-101, ADR 0029 D1–D3; docs/product/design-system.md §9.
export const UI_SDK_SOURCE_ROOTS = [
  "packages/ui/src",
  "apps/dashboard/src",
  "apps/website/src",
] as const;

const CODE_FILE = /\.[cm]?[jt]sx?$/;
const CSS_FILE = /\.css$/i;
const JSX_FILE = /\.[jt]sx$/;
const TEST_FILE = /\.(?:test|spec)(?:-d)?\.[cm]?[jt]sx?$/;

export const FORBIDDEN_UI_PACKAGES =
  /^(?:radix-ui(?:\/|$)|@radix-ui\/|cmdk(?:\/|$)|sonner(?:\/|$)|tw-animate-css(?:\/|$))/i;
export const FORBIDDEN_UI_STYLESHEET = /^@ui-sdk\/.+\.css(?:[?#].*)?$/i;
export const UI_SDK_IMPORT = /^@ui-sdk\/(?:react|core)(?:\/|$)/;

const BARE_INTERACTIVE_ELEMENTS = new Set(["button", "select", "textarea", "dialog", "label"]);

const INTERACTIVE_WIDGET_ROLES = new Set([
  "dialog",
  "alertdialog",
  "menu",
  "menubar",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "listbox",
  "option",
  "combobox",
  "tablist",
  "tab",
  "tabpanel",
  "switch",
  "slider",
  "radiogroup",
  "radio",
  "checkbox",
  "separator",
  "toolbar",
  "tree",
  "treeitem",
  "tooltip",
  "spinbutton",
  "progressbar",
  "meter",
]);

export const NON_PRIMITIVE_COMPONENTS = new Set([
  "amount.tsx",
  "empty-state.tsx",
  "icons.tsx",
  "kbd.tsx",
  "logo-img.tsx",
  "read.tsx",
  "skeleton.tsx",
  "status-chip.tsx",
  "table.tsx",
]);

export const REQUIRED_UI_SDK_PACKAGES = ["@ui-sdk/core", "@ui-sdk/react"] as const;

export type UiSdkRepoRoot = string;
export type UiSdkFindings = readonly string[];
export type UiSdkManifestEntry = { readonly path: string; readonly data: unknown };
export type UiSdkSourceEntry = { readonly path: string; readonly text: string };
export type UiSdkCssEntry = { readonly path: string; readonly text: string };
export type UiSdkCssEntries = readonly UiSdkCssEntry[];
export type UiSdkManifestEntries = readonly UiSdkManifestEntry[];
export type UiSdkSourceEntries = readonly UiSdkSourceEntry[];
export type UiSdkComponentFiles = readonly string[];

type AstNode = { type?: unknown; start?: unknown; [key: string]: unknown };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNode(value: unknown): value is AstNode {
  return isRecord(value);
}

function childValues(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  return isNode(value) ? Object.values(value) : [];
}

function lineStarts(text: string): number[] {
  const starts = [0];
  for (let index = 0; index < text.length; index += 1) {
    if (text.charCodeAt(index) === 10) starts.push(index + 1);
  }
  return starts;
}

function lineOf(starts: readonly number[], offset: unknown): number {
  if (typeof offset !== "number" || offset < 0) return 1;
  let low = 0;
  let high = starts.length - 1;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    const start = starts[mid];
    if (start !== undefined && start <= offset) {
      low = mid;
    } else {
      high = mid - 1;
    }
  }
  return low + 1;
}

function stringValues(node: unknown): string[] {
  if (!isNode(node)) return [];
  switch (node.type) {
    case "Literal":
      return typeof node.value === "string" ? [node.value] : [];
    case "JSXExpressionContainer":
    case "ParenthesizedExpression":
    case "TSAsExpression":
    case "TSNonNullExpression":
    case "TSSatisfiesExpression":
    case "TSTypeAssertion":
      return stringValues(node.expression);
    case "TSLiteralType":
      return stringValues(node.literal);
    case "ConditionalExpression":
      return [...stringValues(node.consequent), ...stringValues(node.alternate)];
    case "LogicalExpression":
      return [...stringValues(node.left), ...stringValues(node.right)];
    case "TemplateLiteral": {
      const expressions = Array.isArray(node.expressions) ? node.expressions : [];
      if (expressions.length > 0) return [];
      return childValues(node.quasis).flatMap((quasi) =>
        isNode(quasi) && isNode(quasi.value) && typeof quasi.value.cooked === "string"
          ? [quasi.value.cooked]
          : [],
      );
    }
    default:
      return [];
  }
}

function staticStringLiteral(node: unknown): string | undefined {
  if (!isNode(node)) return undefined;
  switch (node.type) {
    case "Literal":
      return typeof node.value === "string" ? node.value : undefined;
    case "JSXExpressionContainer":
    case "ParenthesizedExpression":
    case "TSAsExpression":
    case "TSNonNullExpression":
    case "TSSatisfiesExpression":
    case "TSTypeAssertion":
      return staticStringLiteral(node.expression);
    case "TemplateLiteral": {
      const expressions = Array.isArray(node.expressions) ? node.expressions : [];
      if (expressions.length > 0) return undefined;
      const quasis = childValues(node.quasis);
      if (quasis.length !== 1) return undefined;
      const [quasi] = quasis;
      return isNode(quasi) && isNode(quasi.value) && typeof quasi.value.cooked === "string"
        ? quasi.value.cooked
        : undefined;
    }
    default:
      return undefined;
  }
}

function hasHiddenType(attributes: unknown[]): boolean {
  let hidden = false;
  for (const attr of attributes) {
    if (!isNode(attr)) continue;
    if (attr.type === "JSXSpreadAttribute") {
      hidden = false;
      continue;
    }
    if (
      attr.type === "JSXAttribute" &&
      isNode(attr.name) &&
      attr.name.type === "JSXIdentifier" &&
      attr.name.name === "type"
    ) {
      hidden = staticStringLiteral(attr.value) === "hidden";
    }
  }
  return hidden;
}

function hasValueModuleBinding(node: AstNode): boolean {
  if (node.type === "ImportDeclaration") {
    if (node.importKind === "type" || !Array.isArray(node.specifiers)) return false;
    return node.specifiers.some((spec) => isNode(spec) && spec.importKind !== "type");
  }
  if (node.type === "ExportNamedDeclaration") {
    if (node.exportKind === "type" || !Array.isArray(node.specifiers)) return false;
    return node.specifiers.some((spec) => isNode(spec) && spec.exportKind !== "type");
  }
  if (node.type === "ExportAllDeclaration") {
    return node.exportKind !== "type";
  }
  return false;
}

function isUiSdkRuntimeModule(spec: string): boolean {
  return (
    UI_SDK_IMPORT.test(spec) &&
    !FORBIDDEN_UI_STYLESHEET.test(spec) &&
    !/\.json(?:[?#].*)?$/i.test(spec)
  );
}

function langFor(file: string): "ts" | "tsx" | "js" | "jsx" {
  if (file.endsWith(".tsx")) return "tsx";
  if (file.endsWith(".jsx")) return "jsx";
  if (file.endsWith(".ts") || file.endsWith(".mts") || file.endsWith(".cts")) return "ts";
  return "js";
}

export function listUiCodeFiles(repo: UiSdkRepoRoot): string[] {
  return UI_SDK_SOURCE_ROOTS.flatMap((root) => {
    const dir = join(repo, root);
    if (!existsSync(dir)) return [];
    return readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => {
        const rel = relative(dir, join(entry.parentPath, entry.name)).replaceAll("\\", "/");
        return `${root}/${rel}`;
      })
      .filter((file) => CODE_FILE.test(file) && !TEST_FILE.test(file));
  }).sort();
}

function listManifests(repo: UiSdkRepoRoot): string[] {
  const found: string[] = [];
  if (existsSync(join(repo, "package.json"))) found.push("package.json");
  for (const parent of ["apps", "packages"]) {
    const dir = join(repo, parent);
    if (!existsSync(dir)) continue;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const candidate = `${parent}/${entry.name}/package.json`;
      if (existsSync(join(repo, candidate))) found.push(candidate);
    }
  }
  if (existsSync(join(repo, "tooling/package.json"))) found.push("tooling/package.json");
  return found.sort();
}

function recordKeys(value: unknown): string[] {
  return isRecord(value) ? Object.keys(value) : [];
}

export function inspectManifestEntries(entries: UiSdkManifestEntries): UiSdkFindings {
  const issues: string[] = [];
  let sawRoot = false;
  let sawUi = false;
  for (const { path: manifest, data: parsed } of entries) {
    if (manifest === "package.json") sawRoot = true;
    if (manifest === "packages/ui/package.json") sawUi = true;
    if (!isRecord(parsed)) continue;
    const sections: [string, unknown][] = [
      ["dependencies", parsed.dependencies],
      ["devDependencies", parsed.devDependencies],
      ["peerDependencies", parsed.peerDependencies],
      ["optionalDependencies", parsed.optionalDependencies],
      ["overrides", parsed.overrides],
      ["resolutions", parsed.resolutions],
    ];
    if (isRecord(parsed.workspaces)) {
      sections.push(["workspaces.catalog", parsed.workspaces.catalog]);
      if (isRecord(parsed.workspaces.catalogs)) {
        for (const [catalogName, table] of Object.entries(parsed.workspaces.catalogs)) {
          sections.push([`workspaces.catalogs.${catalogName}`, table]);
        }
      }
    }
    for (const [section, table] of sections) {
      for (const name of recordKeys(table)) {
        if (FORBIDDEN_UI_PACKAGES.test(name)) {
          issues.push(`${manifest} (${section}) forbidden package ${name}`);
        }
      }
    }
    if (manifest === "package.json") {
      const catalog =
        isRecord(parsed.workspaces) && isRecord(parsed.workspaces.catalog)
          ? parsed.workspaces.catalog
          : undefined;
      for (const pkg of REQUIRED_UI_SDK_PACKAGES) {
        const version = catalog?.[pkg];
        if (typeof version !== "string" || version.trim().length === 0) {
          issues.push(`${manifest} (workspaces.catalog) missing required package ${pkg}`);
        }
      }
    }
    if (manifest === "packages/ui/package.json") {
      const deps = isRecord(parsed.dependencies) ? parsed.dependencies : undefined;
      for (const pkg of REQUIRED_UI_SDK_PACKAGES) {
        if (deps?.[pkg] !== "catalog:") {
          issues.push(`${manifest} (dependencies) missing catalog dependency ${pkg}`);
        }
      }
    }
  }
  if (!sawRoot) issues.push("package.json: missing manifest");
  if (!sawUi) issues.push("packages/ui/package.json: missing manifest");
  return issues.sort();
}

export function inspectManifests(repo: UiSdkRepoRoot): UiSdkFindings {
  const entries: UiSdkManifestEntry[] = listManifests(repo).map((path) => ({
    path,
    data: JSON.parse(readFileSync(join(repo, path), "utf8")),
  }));
  return inspectManifestEntries(entries);
}

export function inspectAllowlistFiles(componentFiles: UiSdkComponentFiles): UiSdkFindings {
  const present = new Set(componentFiles);
  const issues: string[] = [];
  for (const name of NON_PRIMITIVE_COMPONENTS) {
    if (!present.has(name)) {
      issues.push(
        `packages/ui/src/components/${name}: missing allowlisted non-primitive component`,
      );
    }
  }
  return issues.sort();
}

export function inspectSourceEntries(entries: UiSdkSourceEntries): UiSdkFindings {
  const issues: string[] = [];
  for (const { path: file, text } of entries) {
    const { program, errors } = parseSync(file, text, {
      lang: langFor(file),
      sourceType: "module",
    });
    if (errors.length > 0) {
      issues.push(`${file}:1 parse error`);
      continue;
    }

    const starts = lineStarts(text);
    const checkJsx = JSX_FILE.test(file);
    let importsUiSdk = false;
    const stack: unknown[] = [program];

    while (stack.length > 0) {
      const node = stack.pop();
      if (Array.isArray(node)) {
        stack.push(...node);
        continue;
      }
      if (!isNode(node)) continue;

      if (
        (node.type === "ImportDeclaration" ||
          node.type === "ExportNamedDeclaration" ||
          node.type === "ExportAllDeclaration") &&
        isNode(node.source) &&
        typeof node.source.value === "string"
      ) {
        const spec = node.source.value;
        if (FORBIDDEN_UI_PACKAGES.test(spec)) {
          issues.push(`${file}:${lineOf(starts, node.start)} forbidden import ${spec}`);
        } else if (FORBIDDEN_UI_STYLESHEET.test(spec)) {
          issues.push(`${file}:${lineOf(starts, node.start)} forbidden stylesheet ${spec}`);
        } else if (isUiSdkRuntimeModule(spec) && hasValueModuleBinding(node)) {
          importsUiSdk = true;
        }
      }

      if (
        node.type === "TSImportEqualsDeclaration" &&
        isNode(node.moduleReference) &&
        node.moduleReference.type === "TSExternalModuleReference"
      ) {
        for (const spec of stringValues(node.moduleReference.expression)) {
          if (FORBIDDEN_UI_PACKAGES.test(spec)) {
            issues.push(`${file}:${lineOf(starts, node.start)} forbidden import ${spec}`);
          } else if (FORBIDDEN_UI_STYLESHEET.test(spec)) {
            issues.push(`${file}:${lineOf(starts, node.start)} forbidden stylesheet ${spec}`);
          }
        }
      }

      if (node.type === "TSImportType") {
        for (const spec of stringValues(node.source)) {
          if (FORBIDDEN_UI_PACKAGES.test(spec)) {
            issues.push(`${file}:${lineOf(starts, node.start)} forbidden import ${spec}`);
          } else if (FORBIDDEN_UI_STYLESHEET.test(spec)) {
            issues.push(`${file}:${lineOf(starts, node.start)} forbidden stylesheet ${spec}`);
          }
        }
      }

      if (node.type === "ImportExpression") {
        for (const spec of stringValues(node.source)) {
          if (FORBIDDEN_UI_PACKAGES.test(spec)) {
            issues.push(`${file}:${lineOf(starts, node.start)} forbidden import ${spec}`);
          } else if (FORBIDDEN_UI_STYLESHEET.test(spec)) {
            issues.push(`${file}:${lineOf(starts, node.start)} forbidden stylesheet ${spec}`);
          }
        }
      }

      if (
        node.type === "CallExpression" &&
        isNode(node.callee) &&
        node.callee.type === "Identifier" &&
        node.callee.name === "require" &&
        Array.isArray(node.arguments)
      ) {
        const [first] = node.arguments;
        for (const spec of stringValues(first)) {
          if (FORBIDDEN_UI_PACKAGES.test(spec)) {
            issues.push(`${file}:${lineOf(starts, node.start)} forbidden require ${spec}`);
          } else if (FORBIDDEN_UI_STYLESHEET.test(spec)) {
            issues.push(`${file}:${lineOf(starts, node.start)} forbidden stylesheet ${spec}`);
          }
        }
      }

      if (checkJsx && node.type === "JSXOpeningElement" && isNode(node.name)) {
        if (node.name.type === "JSXIdentifier" && typeof node.name.name === "string") {
          const tag = node.name.name;
          const attrs = Array.isArray(node.attributes) ? node.attributes : [];
          if (BARE_INTERACTIVE_ELEMENTS.has(tag)) {
            issues.push(`${file}:${lineOf(starts, node.start)} bare native <${tag}>`);
          } else if (tag === "input" && !hasHiddenType(attrs)) {
            issues.push(`${file}:${lineOf(starts, node.start)} bare native <input>`);
          }
        }
      }

      if (checkJsx && node.type === "JSXAttribute" && isNode(node.name)) {
        if (node.name.type === "JSXIdentifier" && node.name.name === "asChild") {
          issues.push(`${file}:${lineOf(starts, node.start)} legacy asChild prop`);
        }
        if (node.name.type === "JSXIdentifier" && node.name.name === "role") {
          for (const raw of stringValues(node.value)) {
            for (const token of raw.trim().split(/\s+/)) {
              const role = token.toLowerCase();
              if (role.length > 0 && INTERACTIVE_WIDGET_ROLES.has(role)) {
                issues.push(
                  `${file}:${lineOf(starts, node.start)} hand-rolled ARIA widget role="${role}"`,
                );
              }
            }
          }
        }
      }

      stack.push(...childValues(node));
    }

    if (file.startsWith("packages/ui/src/components/") && checkJsx) {
      const base = file.slice("packages/ui/src/components/".length);
      if (!NON_PRIMITIVE_COMPONENTS.has(base) && !importsUiSdk) {
        issues.push(
          `${file}:1 interactive primitive must import from @ui-sdk/react or @ui-sdk/core`,
        );
      }
    }
  }
  return issues.sort();
}

export function inspectSourceFiles(repo: UiSdkRepoRoot): UiSdkFindings {
  const entries: UiSdkSourceEntry[] = listUiCodeFiles(repo).map((path) => ({
    path,
    text: readFileSync(join(repo, path), "utf8"),
  }));
  const issues = [...inspectSourceEntries(entries)];
  const componentDir = join(repo, "packages/ui/src/components");
  if (existsSync(componentDir)) {
    const componentFiles = readdirSync(componentDir, { withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => entry.name);
    issues.push(...inspectAllowlistFiles(componentFiles));
  }
  return issues.sort();
}

export function listUiCssFiles(repo: UiSdkRepoRoot): string[] {
  return UI_SDK_SOURCE_ROOTS.flatMap((root) => {
    const dir = join(repo, root);
    if (!existsSync(dir)) return [];
    return readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => {
        const rel = relative(dir, join(entry.parentPath, entry.name)).replaceAll("\\", "/");
        return `${root}/${rel}`;
      })
      .filter((file) => CSS_FILE.test(file));
  }).sort();
}

const GLOBALS_CSS_PATH = "packages/ui/src/styles/globals.css";
const CSS_IMPORT_RULE =
  /@import\s+(?:url\(\s*)?(?:"([^"]+)"|'([^']+)'|([^\s"');]+))\s*\)?[^;]*(?:;|$)/gi;
const CSS_TAILWIND_IMPORT =
  /@import\s+(?:url\(\s*)?["']?tailwindcss["']?\s*\)?(?:\s+[^;]*)?(?:;|$)/i;

function inspectCssImportRules(path: string, css: string): string[] {
  const issues: string[] = [];
  for (const match of css.matchAll(CSS_IMPORT_RULE)) {
    const spec = match[1] ?? match[2] ?? match[3];
    if (spec === undefined) continue;
    if (FORBIDDEN_UI_STYLESHEET.test(spec)) {
      issues.push(`${path}: forbidden stylesheet ${spec}`);
    } else if (FORBIDDEN_UI_PACKAGES.test(spec)) {
      issues.push(`${path}: forbidden import ${spec}`);
    }
  }
  return issues;
}

export function inspectGlobalsCssText(entry: UiSdkCssEntry): UiSdkFindings {
  const css = entry.text.replace(/\/\*[\s\S]*?\*\//g, "");
  const issues = inspectCssImportRules(entry.path, css);
  if (entry.path === GLOBALS_CSS_PATH) {
    const layerMatch = /@layer\s+ui-sdk\s*;/i.exec(css);
    const tailwindMatch = CSS_TAILWIND_IMPORT.exec(css);
    if (layerMatch === null) {
      issues.push(`${entry.path}: missing @layer ui-sdk; declaration`);
    } else if (tailwindMatch === null) {
      issues.push(`${entry.path}: missing @import "tailwindcss"; declaration`);
    } else if (layerMatch.index > tailwindMatch.index) {
      issues.push(`${entry.path}: @layer ui-sdk; must appear before @import "tailwindcss";`);
    }
  }
  return issues.sort();
}

export function inspectCssEntries(entries: UiSdkCssEntries): UiSdkFindings {
  const issues: string[] = [];
  let sawGlobals = false;
  for (const entry of entries) {
    if (entry.path === GLOBALS_CSS_PATH) sawGlobals = true;
    issues.push(...inspectGlobalsCssText(entry));
  }
  if (!sawGlobals) {
    issues.push(`${GLOBALS_CSS_PATH}: missing stylesheet`);
  }
  return issues.sort();
}

export function inspectGlobalsCss(repo: UiSdkRepoRoot): UiSdkFindings {
  const entries: UiSdkCssEntry[] = listUiCssFiles(repo).map((path) => ({
    path,
    text: readFileSync(join(repo, path), "utf8"),
  }));
  return inspectCssEntries(entries);
}

export function inspectUiSdk(repo: UiSdkRepoRoot): UiSdkFindings {
  return [...inspectManifests(repo), ...inspectSourceFiles(repo), ...inspectGlobalsCss(repo)];
}

if (import.meta.main) {
  const repo = join(import.meta.dir, "..", "..");
  const problems = inspectUiSdk(repo);
  if (problems.length > 0) {
    for (const problem of problems) {
      process.stderr.write(`${problem}\n`);
    }
    process.exit(1);
  }
  process.stdout.write("ui-sdk: clean\n");
}
