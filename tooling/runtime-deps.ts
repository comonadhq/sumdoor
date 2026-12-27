import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";

import { parseSync } from "oxc-parser";

export const REPO_ROOT = resolve(import.meta.dir, "..");

export const VIRTUAL_MODULE_ALLOWLIST: Readonly<Record<string, readonly string[]>> = {
  "apps/docs": ["fumadocs-mdx:collections"],
};

export interface WorkspaceManifest {
  readonly name?: string;
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly peerDependencies?: Readonly<Record<string, string>>;
  readonly devDependencies?: Readonly<Record<string, string>>;
}

export interface WorkspaceSourceFile {
  readonly path: string;
  readonly content: string;
}

export interface WorkspaceRuntimeInput {
  readonly workspaceDir: string;
  readonly manifest: WorkspaceManifest;
  readonly files: readonly WorkspaceSourceFile[];
}

export type RuntimeDepFailureKind =
  "dev_dependency_only" | "undeclared_dependency" | "parse_error" | "invalid_manifest";

export interface RuntimeDepViolation {
  readonly kind: RuntimeDepFailureKind;
  readonly workspaceDir: string;
  readonly file: string;
  readonly specifier?: string;
  readonly packageName?: string;
  readonly message: string;
}

export type RuntimeDepsVerdict =
  | { readonly ok: true }
  | { readonly ok: false; readonly violations: readonly RuntimeDepViolation[] };

type ExtractSpecifiersResult =
  | { readonly ok: true; readonly specifiers: readonly string[] }
  | { readonly ok: false; readonly errors: readonly string[] };

type AstNode = { readonly type?: unknown; readonly [key: string]: unknown };

const WORKSPACE_GROUPS = ["apps", "packages"] as const;
const WORKSPACE_SRC_PREFIX = /^(?:apps|packages)\/[^/]+\/src\//;
const WORKSPACE_SRC_TEST_DIR = /^(?:apps|packages)\/[^/]+\/src\/test\//;
const RUNTIME_SOURCE_EXTENSION = /\.(?:[mc]?[jt]s|[jt]sx)$/;
const DECLARATION_FILE = /\.d\.[mc]?ts$/;
const TEST_OR_STORY_FILE = /(?:\.(?:test|test-d|spec|stories)|_test)\.(?:[mc]?[jt]s|[jt]sx)$/;
const SKIPPED_DIR_SEGMENTS = new Set(["node_modules", ".next", ".turbo", "dist", "__tests__"]);

const TYPE_CHILD_KEYS = new Set([
  "typeAnnotation",
  "returnType",
  "typeParameters",
  "typeArguments",
  "superTypeArguments",
  "implements",
]);

const VALUE_WRAPPING_TS_NODES = new Set([
  "TSAsExpression",
  "TSSatisfiesExpression",
  "TSNonNullExpression",
  "TSInstantiationExpression",
  "TSTypeAssertion",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNode(value: unknown): value is AstNode {
  return isRecord(value);
}

function isExecutableTsValueEdge(parent: AstNode, parentType: string, key: string): boolean {
  if (VALUE_WRAPPING_TS_NODES.has(parentType) && key === "expression") return true;
  if (parentType === "TSModuleDeclaration" && parent.declare !== true && key === "body") {
    return true;
  }
  if (parentType === "TSModuleBlock" && key === "body") return true;
  if (parentType === "TSEnumDeclaration" && parent.declare !== true && key === "body") return true;
  if (parentType === "TSEnumBody" && key === "members") return true;
  if (parentType === "TSEnumMember" && key === "initializer") return true;
  if (parentType === "TSParameterProperty" && key === "parameter") return true;
  if (parentType === "TSExportAssignment" && key === "expression") return true;
  return false;
}

function nextInTypeContext(parent: AstNode, key: string, parentInType: boolean): boolean {
  if (parentInType) return true;
  if (parent.declare === true) return true;
  if (TYPE_CHILD_KEYS.has(key)) return true;
  const parentType = typeof parent.type === "string" ? parent.type : "";
  if (parentType.startsWith("TS") && !isExecutableTsValueEdge(parent, parentType, key)) {
    return true;
  }
  return false;
}

function unwrapExpression(node: unknown): unknown {
  let current = node;
  while (
    isNode(current) &&
    typeof current.type === "string" &&
    (current.type === "ParenthesizedExpression" ||
      current.type === "ChainExpression" ||
      VALUE_WRAPPING_TS_NODES.has(current.type))
  ) {
    current = current.expression;
  }
  return current;
}

function extractStaticStringLiterals(node: unknown): string[] {
  const unwrapped = unwrapExpression(node);
  if (!isNode(unwrapped)) return [];
  if (unwrapped.type === "Literal" && typeof unwrapped.value === "string") {
    return [unwrapped.value];
  }
  if (
    unwrapped.type === "TemplateLiteral" &&
    Array.isArray(unwrapped.expressions) &&
    unwrapped.expressions.length === 0 &&
    Array.isArray(unwrapped.quasis) &&
    unwrapped.quasis.length === 1 &&
    isNode(unwrapped.quasis[0]) &&
    isNode(unwrapped.quasis[0].value) &&
    typeof unwrapped.quasis[0].value.cooked === "string"
  ) {
    return [unwrapped.quasis[0].value.cooked];
  }
  if (unwrapped.type === "ConditionalExpression") {
    return [
      ...extractStaticStringLiterals(unwrapped.consequent),
      ...extractStaticStringLiterals(unwrapped.alternate),
    ];
  }
  return [];
}

function parserLangForFile(filePath: string): "ts" | "tsx" | "js" | "jsx" {
  if (filePath.endsWith(".tsx")) return "tsx";
  if (filePath.endsWith(".jsx")) return "jsx";
  if (/\.(?:js|mjs|cjs)$/.test(filePath)) return "js";
  return "ts";
}

export function isRuntimeSourceFile(relPath: string): boolean {
  const normalized = relPath.replaceAll("\\", "/");
  if (!WORKSPACE_SRC_PREFIX.test(normalized)) return false;
  if (!RUNTIME_SOURCE_EXTENSION.test(normalized)) return false;
  if (DECLARATION_FILE.test(normalized)) return false;
  if (TEST_OR_STORY_FILE.test(normalized)) return false;
  if (WORKSPACE_SRC_TEST_DIR.test(normalized)) return false;
  const segments = normalized.split("/");
  return !segments.some((segment) => SKIPPED_DIR_SEGMENTS.has(segment));
}

export function extractRuntimeImportSpecifiers(
  filePath: string,
  content: string,
): ExtractSpecifiersResult {
  const parsed = parseSync(filePath, content, {
    lang: parserLangForFile(filePath),
    sourceType: "module",
    preserveParens: false,
  });
  if (parsed.errors.length > 0) {
    return {
      ok: false,
      errors: parsed.errors.map((error) => error.message),
    };
  }

  const specifiers = new Set<string>();
  const stack: Array<{ readonly value: unknown; readonly inTypeContext: boolean }> = [
    { value: parsed.program, inTypeContext: false },
  ];

  while (stack.length > 0) {
    const frame = stack.pop();
    if (frame === undefined) continue;
    const { value: current, inTypeContext } = frame;
    if (Array.isArray(current)) {
      for (let i = current.length - 1; i >= 0; i -= 1) {
        stack.push({ value: current[i], inTypeContext });
      }
      continue;
    }
    if (!isNode(current)) continue;

    if (!inTypeContext) {
      switch (current.type) {
        case "ImportDeclaration": {
          if (current.importKind !== "type") {
            const specs = Array.isArray(current.specifiers) ? current.specifiers : [];
            const hasValueSpecifier =
              specs.length === 0 ||
              specs.some((spec) => isNode(spec) && spec.importKind !== "type");
            if (hasValueSpecifier) {
              for (const lit of extractStaticStringLiterals(current.source)) {
                specifiers.add(lit);
              }
            }
          }
          break;
        }
        case "ExportNamedDeclaration": {
          if (
            current.exportKind !== "type" &&
            current.source !== null &&
            current.source !== undefined
          ) {
            const specs = Array.isArray(current.specifiers) ? current.specifiers : [];
            const hasValueSpecifier =
              specs.length === 0 ||
              specs.some((spec) => isNode(spec) && spec.exportKind !== "type");
            if (hasValueSpecifier) {
              for (const lit of extractStaticStringLiterals(current.source)) {
                specifiers.add(lit);
              }
            }
          }
          break;
        }
        case "ExportAllDeclaration": {
          if (current.exportKind !== "type") {
            for (const lit of extractStaticStringLiterals(current.source)) {
              specifiers.add(lit);
            }
          }
          break;
        }
        case "ImportExpression": {
          for (const lit of extractStaticStringLiterals(current.source)) {
            specifiers.add(lit);
          }
          break;
        }
        case "TSImportEqualsDeclaration": {
          if (
            current.importKind !== "type" &&
            current.declare !== true &&
            isNode(current.moduleReference) &&
            current.moduleReference.type === "TSExternalModuleReference"
          ) {
            for (const lit of extractStaticStringLiterals(current.moduleReference.expression)) {
              specifiers.add(lit);
            }
          }
          break;
        }
        case "CallExpression": {
          const callee = unwrapExpression(current.callee);
          if (
            isNode(callee) &&
            callee.type === "Identifier" &&
            callee.name === "require" &&
            Array.isArray(current.arguments) &&
            current.arguments.length === 1
          ) {
            for (const lit of extractStaticStringLiterals(current.arguments[0])) {
              specifiers.add(lit);
            }
          }
          break;
        }
        default:
          break;
      }
    }

    const entries = Object.entries(current);
    for (let i = entries.length - 1; i >= 0; i -= 1) {
      const entry = entries[i];
      if (entry === undefined) continue;
      const [key, child] = entry;
      if (key !== "type" && typeof child === "object" && child !== null) {
        stack.push({
          value: child,
          inTypeContext: nextInTypeContext(current, key, inTypeContext),
        });
      }
    }
  }

  return { ok: true, specifiers: [...specifiers].sort((a, b) => a.localeCompare(b)) };
}

function isAllowedVirtualModule(workspaceDir: string, specifier: string): boolean {
  const allowed = VIRTUAL_MODULE_ALLOWLIST[workspaceDir] ?? [];
  return allowed.some((prefix) => specifier === prefix || specifier.startsWith(`${prefix}/`));
}

export function resolveExternalPackageName(workspaceDir: string, specifier: string): string | null {
  if (
    specifier === "." ||
    specifier === ".." ||
    specifier.startsWith("./") ||
    specifier.startsWith("../")
  ) {
    return null;
  }
  if (specifier.startsWith("@/")) return null;
  if (specifier.startsWith("node:") || specifier === "bun" || specifier.startsWith("bun:")) {
    return null;
  }
  if (isAllowedVirtualModule(workspaceDir, specifier)) return null;

  const clean = specifier.split(/[?#]/, 1)[0] ?? specifier;
  if (clean.startsWith("@")) {
    const parts = clean.split("/");
    const scope = parts[0] ?? "";
    const name = parts[1] ?? "";
    if (parts.length >= 2 && scope.length > 1 && name.length > 0) {
      return `${scope}/${name}`;
    }
    return clean;
  }
  return clean.split("/", 1)[0] ?? clean;
}

export function verifyWorkspaceRuntimeDeps(
  workspaces: readonly WorkspaceRuntimeInput[],
): RuntimeDepsVerdict {
  const violations: RuntimeDepViolation[] = [];

  for (const workspace of workspaces) {
    const runtimeDeps = new Set<string>([
      ...Object.keys(workspace.manifest.dependencies ?? {}),
      ...Object.keys(workspace.manifest.peerDependencies ?? {}),
    ]);
    const devDeps = new Set<string>(Object.keys(workspace.manifest.devDependencies ?? {}));

    for (const file of workspace.files) {
      if (!isRuntimeSourceFile(file.path)) continue;
      const extracted = extractRuntimeImportSpecifiers(file.path, file.content);
      if (!extracted.ok) {
        violations.push({
          kind: "parse_error",
          workspaceDir: workspace.workspaceDir,
          file: file.path,
          message: `${file.path}: failed to parse module (${extracted.errors.join("; ")})`,
        });
        continue;
      }

      for (const specifier of extracted.specifiers) {
        const packageName = resolveExternalPackageName(workspace.workspaceDir, specifier);
        if (packageName === null) continue;
        if (runtimeDeps.has(packageName)) continue;

        if (devDeps.has(packageName)) {
          violations.push({
            kind: "dev_dependency_only",
            workspaceDir: workspace.workspaceDir,
            file: file.path,
            specifier,
            packageName,
            message: `${file.path}: runtime import "${specifier}" resolves to "${packageName}", which is declared only in ${workspace.workspaceDir}/package.json devDependencies`,
          });
        } else {
          violations.push({
            kind: "undeclared_dependency",
            workspaceDir: workspace.workspaceDir,
            file: file.path,
            specifier,
            packageName,
            message: `${file.path}: runtime import "${specifier}" resolves to "${packageName}", which is missing from ${workspace.workspaceDir}/package.json dependencies and peerDependencies`,
          });
        }
      }
    }
  }

  return violations.length === 0 ? { ok: true } : { ok: false, violations };
}

function parseDependencyMap(
  raw: unknown,
  field: string,
  manifestPath: string,
  workspaceDir: string,
  violations: RuntimeDepViolation[],
): Record<string, string> | undefined {
  if (raw === undefined) return undefined;
  if (!isRecord(raw)) {
    violations.push({
      kind: "invalid_manifest",
      workspaceDir,
      file: manifestPath,
      message: `${manifestPath}: "${field}" must be a JSON object`,
    });
    return undefined;
  }
  const map: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value !== "string") {
      violations.push({
        kind: "invalid_manifest",
        workspaceDir,
        file: manifestPath,
        message: `${manifestPath}: ${field}["${key}"] must be a string`,
      });
      continue;
    }
    map[key] = value;
  }
  return map;
}

function readWorkspaceManifest(
  root: string,
  workspaceDir: string,
  violations: RuntimeDepViolation[],
): WorkspaceManifest | null {
  const manifestRelPath = `${workspaceDir}/package.json`;
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(join(root, manifestRelPath), "utf8"));
  } catch {
    violations.push({
      kind: "invalid_manifest",
      workspaceDir,
      file: manifestRelPath,
      message: `${manifestRelPath}: not readable as JSON`,
    });
    return null;
  }
  if (!isRecord(parsed)) {
    violations.push({
      kind: "invalid_manifest",
      workspaceDir,
      file: manifestRelPath,
      message: `${manifestRelPath}: not a JSON object`,
    });
    return null;
  }

  return {
    name: typeof parsed.name === "string" ? parsed.name : undefined,
    dependencies: parseDependencyMap(
      parsed.dependencies,
      "dependencies",
      manifestRelPath,
      workspaceDir,
      violations,
    ),
    peerDependencies: parseDependencyMap(
      parsed.peerDependencies,
      "peerDependencies",
      manifestRelPath,
      workspaceDir,
      violations,
    ),
    devDependencies: parseDependencyMap(
      parsed.devDependencies,
      "devDependencies",
      manifestRelPath,
      workspaceDir,
      violations,
    ),
  };
}

function collectWorkspaceRuntimeFiles(root: string, workspaceDir: string): WorkspaceSourceFile[] {
  const srcDir = join(root, workspaceDir, "src");
  if (!existsSync(srcDir)) return [];

  const files: WorkspaceSourceFile[] = [];
  function walk(currentDir: string): void {
    for (const entry of readdirSync(currentDir, { withFileTypes: true })) {
      const fullPath = join(currentDir, entry.name);
      const relPath = relative(root, fullPath).split(sep).join("/");
      if (entry.isDirectory()) {
        if (SKIPPED_DIR_SEGMENTS.has(entry.name)) continue;
        if (WORKSPACE_SRC_TEST_DIR.test(`${relPath}/`)) continue;
        walk(fullPath);
        continue;
      }
      if (!isRuntimeSourceFile(relPath)) continue;
      files.push({
        path: relPath,
        content: readFileSync(fullPath, "utf8"),
      });
    }
  }
  walk(srcDir);
  files.sort((a, b) => a.path.localeCompare(b.path));
  return files;
}

export function checkRepositoryRuntimeDeps(root: string = REPO_ROOT): RuntimeDepsVerdict {
  const manifestViolations: RuntimeDepViolation[] = [];
  const workspaces: WorkspaceRuntimeInput[] = [];

  for (const group of WORKSPACE_GROUPS) {
    const groupDir = join(root, group);
    if (!existsSync(groupDir)) continue;
    const entries = readdirSync(groupDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort((a, b) => a.localeCompare(b));

    for (const name of entries) {
      const workspaceDir = `${group}/${name}`;
      if (!existsSync(join(root, workspaceDir, "package.json"))) continue;
      const manifest = readWorkspaceManifest(root, workspaceDir, manifestViolations);
      if (manifest === null) continue;
      const files = collectWorkspaceRuntimeFiles(root, workspaceDir);
      workspaces.push({ workspaceDir, manifest, files });
    }
  }

  const verified = verifyWorkspaceRuntimeDeps(workspaces);
  const allViolations = verified.ok
    ? manifestViolations
    : [...manifestViolations, ...verified.violations];
  return allViolations.length === 0 ? { ok: true } : { ok: false, violations: allViolations };
}
