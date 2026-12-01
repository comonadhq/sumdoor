import { readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { parseSync } from "oxc-parser";
import { cell, findTable, rowCells, sectionAt } from "../markdown";
import { REPO_ROOT } from "../never-name";
import { dropParentheses } from "./briefs";
import { type Docs, readTree } from "./read";

const EVENTS_DOC = "docs/product/domain/events.md";
const CONTEXT_MAP = "docs/product/domain/context-map.md";
const VOCABULARIES_FILE = "packages/db/src/vocabularies.ts";
const NOTIFICATIONS_EVENTS_MODULE = "apps/api/src/services/notifications/events";
const NOTIFICATIONS_REGISTRY_MODULE = "apps/api/src/services/notifications/registry";

const ACTIVITY_TUPLE_NAME = /^(?:LANE_[A-Z]|SPINE)_ACTIVITY_TYPES$/;
const EVENT_NAME_PATTERN = /^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/;
const ACTIVITY_TYPE_PATTERN = /^[a-z][a-z0-9_]*$/;
const SERVICE_EVENTS_FILE = /^apps\/api\/src\/services\/([^/]+)\/events\.ts$/;
const SOURCE_FILE_EXT = /\.(?:[mc]?ts|tsx)$/;
const TEST_FILE_PATTERN = /\.(?:test|test-d|spec)\.(?:[mc]?ts|tsx)$/;

export type EventsCataloguedInput = {
  readonly docs: Docs;
  readonly vocabulariesSource: string | undefined;
  readonly sources: ReadonlyMap<string, string>;
};

type CatalogEntry = {
  readonly event: string;
  readonly line: number;
  readonly activityTypes: ReadonlySet<string>;
};

type AstNode = {
  readonly type?: unknown;
  readonly start?: unknown;
  readonly [key: string]: unknown;
};

type ImportBinding = {
  readonly source: string;
  readonly imported: string;
};

const VALUE_WRAPPING_TS_NODES = new Set([
  "TSAsExpression",
  "TSSatisfiesExpression",
  "TSNonNullExpression",
  "TSInstantiationExpression",
  "TSTypeAssertion",
]);

const TYPE_CHILD_KEYS = new Set([
  "typeAnnotation",
  "returnType",
  "typeParameters",
  "typeArguments",
  "superTypeArguments",
  "implements",
]);

function isNode(value: unknown): value is AstNode {
  return typeof value === "object" && value !== null && !Array.isArray(value);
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

function stringLiteralValue(node: unknown): string | null {
  const unwrapped = unwrapExpression(node);
  if (!isNode(unwrapped)) return null;
  if (unwrapped.type === "Literal" && typeof unwrapped.value === "string") {
    return unwrapped.value;
  }
  if (
    unwrapped.type === "TemplateLiteral" &&
    Array.isArray(unwrapped.expressions) &&
    unwrapped.expressions.length === 0
  ) {
    const quasis = unwrapped.quasis;
    if (
      Array.isArray(quasis) &&
      quasis.length === 1 &&
      isNode(quasis[0]) &&
      isNode(quasis[0].value) &&
      typeof quasis[0].value.cooked === "string"
    ) {
      return quasis[0].value.cooked;
    }
  }
  return null;
}

function identifierName(node: unknown): string | null {
  const unwrapped = unwrapExpression(node);
  if (isNode(unwrapped) && unwrapped.type === "Identifier" && typeof unwrapped.name === "string") {
    return unwrapped.name;
  }
  return null;
}

function propertyName(node: unknown, computed: boolean): string | null {
  if (!computed) return identifierName(node) ?? stringLiteralValue(node);
  return stringLiteralValue(node);
}

function lineOfOffset(source: string, offset: unknown): number {
  if (typeof offset !== "number" || !Number.isFinite(offset) || offset <= 0) return 1;
  let line = 1;
  const limit = Math.min(offset, source.length);
  for (let i = 0; i < limit; i += 1) {
    if (source.charCodeAt(i) === 10) line += 1;
  }
  return line;
}

function parseTs(file: string, content: string): ReturnType<typeof parseSync> {
  return parseSync(file, content, {
    lang: file.endsWith(".tsx") ? "tsx" : "ts",
    sourceType: "module",
    preserveParens: false,
  });
}

function walkAst(root: unknown, onNode: (node: AstNode) => void): void {
  const stack: unknown[] = [root];
  while (stack.length > 0) {
    const current = stack.pop();
    if (Array.isArray(current)) {
      for (let i = current.length - 1; i >= 0; i -= 1) {
        stack.push(current[i]);
      }
      continue;
    }
    if (!isNode(current)) continue;
    const nodeType = typeof current.type === "string" ? current.type : "";
    if (nodeType.startsWith("TS") && !VALUE_WRAPPING_TS_NODES.has(nodeType)) continue;
    onNode(current);
    const entries = Object.entries(current);
    for (let i = entries.length - 1; i >= 0; i -= 1) {
      const entry = entries[i];
      if (entry === undefined) continue;
      const [key, child] = entry;
      if (key === "type" || TYPE_CHILD_KEYS.has(key)) continue;
      if (typeof child === "object" && child !== null) {
        stack.push(child);
      }
    }
  }
}

function parseEventsCatalogue(text: string): {
  readonly entries: ReadonlyMap<string, CatalogEntry>;
  readonly problems: string[];
} {
  const problems: string[] = [];
  const entries = new Map<string, CatalogEntry>();

  let catalogue: ReturnType<typeof sectionAt>;
  try {
    catalogue = sectionAt(text, /^## 2\. Catalogue$/, EVENTS_DOC);
  } catch (error) {
    return { entries, problems: [error instanceof Error ? error.message : String(error)] };
  }

  const lines = catalogue.lines;
  const expectedColumns = ["Event", "Producer", "Payload", "Consumers", "Activity", "Key"];
  let tableCount = 0;

  for (let i = 0; i < lines.length; i += 1) {
    const header = rowCells(lines[i] ?? "");
    if (header === null || !expectedColumns.every((col) => header.includes(col))) continue;
    const ruleLine = rowCells(lines[i + 1] ?? "");
    if (ruleLine === null || !ruleLine.every((c) => /^:?-+:?$/.test(c))) continue;

    tableCount += 1;
    const eventIdx = header.indexOf("Event");
    const activityIdx = header.indexOf("Activity");

    let r = i + 2;
    for (; r < lines.length; r += 1) {
      const line = lines[r] ?? "";
      if (line.trim() === "") break;
      const cells = rowCells(line);
      if (cells === null) {
        problems.push(`${EVENTS_DOC}:${catalogue.offset + r + 1}: malformed table row`);
        break;
      }
      const lineNum = catalogue.offset + r + 1;
      const eventCell = cells[eventIdx] ?? "";
      const activityCell = cells[activityIdx] ?? "";

      const eventNames = [...eventCell.matchAll(/`([^`]+)`/g)]
        .map((match) => (match[1] ?? "").trim())
        .filter((name) => name !== "");

      if (eventNames.length === 0) {
        problems.push(`${EVENTS_DOC}:${lineNum}: catalogue row names no backticked event`);
        continue;
      }

      const activityStripped = dropParentheses(activityCell);
      const activityTypes = new Set<string>();
      for (const match of activityStripped.matchAll(/`([^`]+)`/g)) {
        const token = (match[1] ?? "").trim();
        if (ACTIVITY_TYPE_PATTERN.test(token)) {
          activityTypes.add(token);
        }
      }

      for (const eventName of eventNames) {
        if (!EVENT_NAME_PATTERN.test(eventName)) {
          problems.push(
            `${EVENTS_DOC}:${lineNum}: "${eventName}" is not a valid <prefix>.<name> event id`,
          );
          continue;
        }
        const existing = entries.get(eventName);
        if (existing !== undefined) {
          problems.push(
            `${EVENTS_DOC}:${lineNum}: event "${eventName}" duplicates line ${existing.line}`,
          );
          continue;
        }
        entries.set(eventName, { event: eventName, line: lineNum, activityTypes });
      }
    }
    i = r;
  }

  if (tableCount === 0) {
    problems.push(`${EVENTS_DOC}: no catalogue tables found under ## 2. Catalogue`);
  }

  return { entries, problems };
}

function parseVocabularyActivityTuples(source: string): {
  readonly tuples: ReadonlyMap<string, ReadonlySet<string>>;
  readonly allTypes: ReadonlySet<string>;
  readonly problems: string[];
} {
  const tuples = new Map<string, ReadonlySet<string>>();
  const allTypes = new Set<string>();
  const problems: string[] = [];

  const parsed = parseTs(VOCABULARIES_FILE, source);
  if (parsed.errors.length > 0) {
    problems.push(`${VOCABULARIES_FILE}:1: failed to parse vocabularies file`);
    return { tuples, allTypes, problems };
  }

  const body =
    isNode(parsed.program) && Array.isArray(parsed.program.body) ? parsed.program.body : [];
  for (const stmt of body) {
    if (!isNode(stmt) || stmt.type !== "ExportNamedDeclaration") continue;
    const decl = stmt.declaration;
    if (!isNode(decl) || decl.type !== "VariableDeclaration" || !Array.isArray(decl.declarations)) {
      continue;
    }
    for (const item of decl.declarations) {
      if (!isNode(item) || item.type !== "VariableDeclarator") continue;
      const name = identifierName(item.id);
      if (name === null || !ACTIVITY_TUPLE_NAME.test(name)) continue;
      const line = lineOfOffset(source, item.start);
      const init = unwrapExpression(item.init);
      if (!isNode(init) || init.type !== "ArrayExpression" || !Array.isArray(init.elements)) {
        problems.push(`${VOCABULARIES_FILE}:${line}: ${name} must be a literal string array tuple`);
        continue;
      }
      const values = new Set<string>();
      for (const el of init.elements) {
        const value = stringLiteralValue(el);
        if (value === null || !ACTIVITY_TYPE_PATTERN.test(value)) {
          problems.push(
            `${VOCABULARIES_FILE}:${line}: ${name} contains a non-literal or invalid activity type`,
          );
          continue;
        }
        if (values.has(value)) {
          problems.push(`${VOCABULARIES_FILE}:${line}: ${name} lists duplicate type "${value}"`);
          continue;
        }
        values.add(value);
        allTypes.add(value);
      }
      tuples.set(name, values);
    }
  }

  return { tuples, allTypes, problems };
}

function collectImports(program: unknown): ReadonlyMap<string, ImportBinding> {
  const bindings = new Map<string, ImportBinding>();
  if (!isNode(program) || !Array.isArray(program.body)) return bindings;
  for (const stmt of program.body) {
    if (!isNode(stmt) || stmt.type !== "ImportDeclaration" || stmt.importKind === "type") continue;
    const source = stringLiteralValue(stmt.source);
    if (source === null || !Array.isArray(stmt.specifiers)) continue;
    for (const spec of stmt.specifiers) {
      if (!isNode(spec) || spec.importKind === "type") continue;
      const local = identifierName(spec.local);
      if (local === null) continue;
      if (spec.type === "ImportSpecifier") {
        const imported = identifierName(spec.imported) ?? stringLiteralValue(spec.imported);
        if (imported !== null) {
          bindings.set(local, { source, imported });
        }
      } else if (spec.type === "ImportNamespaceSpecifier") {
        bindings.set(local, { source, imported: "*" });
      } else if (spec.type === "ImportDefaultSpecifier") {
        bindings.set(local, { source, imported: "default" });
      }
    }
  }
  return bindings;
}

function collectConstBindings(program: unknown): ReadonlyMap<string, unknown> {
  const bindings = new Map<string, unknown>();
  walkAst(program, (node) => {
    if (node.type !== "VariableDeclaration" || node.kind !== "const") return;
    if (!Array.isArray(node.declarations)) return;
    for (const decl of node.declarations) {
      if (!isNode(decl) || decl.type !== "VariableDeclarator") continue;
      const name = identifierName(decl.id);
      if (name !== null && decl.init !== undefined && decl.init !== null) {
        bindings.set(name, unwrapExpression(decl.init));
      }
    }
  });
  return bindings;
}

function stripTsExtension(modulePath: string): string {
  return modulePath.replace(/\.(?:[mc]?[jt]s|[jt]sx)$/, "").replace(/\/index$/, "");
}

function resolveImportTarget(fromFile: string, specifier: string): string {
  if (!specifier.startsWith(".")) return specifier;
  const dir = posix.dirname(fromFile);
  return stripTsExtension(posix.normalize(posix.join(dir, specifier)));
}

function isNotificationsEventsImport(fromFile: string, specifier: string): boolean {
  return resolveImportTarget(fromFile, specifier) === NOTIFICATIONS_EVENTS_MODULE;
}

function isVocabulariesImport(fromFile: string, specifier: string): boolean {
  if (specifier === "@sumdoor/db/vocabularies") return true;
  return resolveImportTarget(fromFile, specifier) === stripTsExtension(VOCABULARIES_FILE);
}

function isNotificationsRegistryImport(fromFile: string, specifier: string): boolean {
  return resolveImportTarget(fromFile, specifier) === NOTIFICATIONS_REGISTRY_MODULE;
}

function resolveNotificationsCallee(
  fromFile: string,
  callee: unknown,
  imports: ReadonlyMap<string, ImportBinding>,
): "registerActivityEvents" | "emit" | "emitNotice" | null {
  const unwrapped = unwrapExpression(callee);
  const direct = identifierName(unwrapped);
  if (direct !== null) {
    const binding = imports.get(direct);
    if (binding === undefined || !isNotificationsEventsImport(fromFile, binding.source)) {
      return null;
    }
    if (
      binding.imported === "registerActivityEvents" ||
      binding.imported === "emit" ||
      binding.imported === "emitNotice"
    ) {
      return binding.imported;
    }
    return null;
  }
  if (isNode(unwrapped) && unwrapped.type === "MemberExpression") {
    const objName = identifierName(unwrapped.object);
    const prop = propertyName(unwrapped.property, unwrapped.computed === true);
    if (objName === null || prop === null) return null;
    const binding = imports.get(objName);
    if (binding === undefined) return null;
    if (binding.imported === "*" && isNotificationsEventsImport(fromFile, binding.source)) {
      if (prop === "registerActivityEvents" || prop === "emit" || prop === "emitNotice") {
        return prop;
      }
    }
    if (
      binding.imported === "defaultActivityRegistry" &&
      prop === "register" &&
      isNotificationsRegistryImport(fromFile, binding.source)
    ) {
      return "registerActivityEvents";
    }
  }
  return null;
}

function resolveExpression(
  node: unknown,
  constBindings: ReadonlyMap<string, unknown>,
  seen = new Set<string>(),
): unknown {
  const unwrapped = unwrapExpression(node);
  const ident = identifierName(unwrapped);
  if (ident !== null && constBindings.has(ident) && !seen.has(ident)) {
    const nextSeen = new Set(seen);
    nextSeen.add(ident);
    return resolveExpression(constBindings.get(ident), constBindings, nextSeen);
  }
  return unwrapped;
}

function resolveStaticString(
  node: unknown,
  constBindings: ReadonlyMap<string, unknown>,
): string | null {
  const resolved = resolveExpression(node, constBindings);
  return stringLiteralValue(resolved);
}

function resolveArrayElements(
  node: unknown,
  constBindings: ReadonlyMap<string, unknown>,
): readonly unknown[] | null {
  const resolved = resolveExpression(node, constBindings);
  if (
    !isNode(resolved) ||
    resolved.type !== "ArrayExpression" ||
    !Array.isArray(resolved.elements)
  ) {
    return null;
  }
  const elements: unknown[] = [];
  for (const el of resolved.elements) {
    if (isNode(el) && el.type === "SpreadElement") {
      const nested = resolveArrayElements(el.argument, constBindings);
      if (nested === null) return null;
      elements.push(...nested);
      continue;
    }
    elements.push(el);
  }
  return elements;
}

function objectPropertyValue(
  obj: AstNode,
  key: string,
  constBindings: ReadonlyMap<string, unknown>,
): unknown {
  if (!Array.isArray(obj.properties)) return undefined;
  let found: unknown;
  for (const prop of obj.properties) {
    if (!isNode(prop)) continue;
    if (prop.type === "SpreadElement") {
      const spreadObj = resolveExpression(prop.argument, constBindings);
      if (isNode(spreadObj) && spreadObj.type === "ObjectExpression") {
        const nested = objectPropertyValue(spreadObj, key, constBindings);
        if (nested !== undefined) found = nested;
      }
      continue;
    }
    if (prop.type !== "Property") continue;
    const propKey = propertyName(prop.key, prop.computed === true);
    if (propKey === key) {
      found = prop.value;
    }
  }
  return found;
}

function checkContextMapStatus(docs: Docs): string[] {
  const text = docs.get(CONTEXT_MAP);
  if (text === undefined) return [`${CONTEXT_MAP}: the file is missing`];
  try {
    const { offset, lines } = sectionAt(text, /^## 5\. Boundary rules/, CONTEXT_MAP);
    const table = findTable(lines, ["Rule id", "Status"], CONTEXT_MAP);
    const row = table.rows.find(
      (candidate) => cell(table, candidate, "Rule id", CONTEXT_MAP) === "`events-are-catalogued`",
    );
    if (row === undefined) {
      return [`${CONTEXT_MAP}: §5 Boundary rules has no row for \`events-are-catalogued\``];
    }
    const status = cell(table, row, "Status", CONTEXT_MAP);
    if (!status.startsWith("active")) {
      return [
        `${CONTEXT_MAP}:${offset + row.index + 1}: events-are-catalogued Status is "${status}"; expected "active · B07"`,
      ];
    }
    return [];
  } catch (error) {
    return [error instanceof Error ? error.message : String(error)];
  }
}

/** Enforces `events-are-catalogued` across registrations, emit() literals, events.md, and vocabularies.ts (context-map.md §5). */
export function checkEventsCatalogued(input: EventsCataloguedInput): string[] {
  const problems: string[] = [];

  const eventsText = input.docs.get(EVENTS_DOC);
  if (eventsText === undefined) {
    return [`${EVENTS_DOC}: the file is missing`];
  }
  if (input.vocabulariesSource === undefined) {
    return [`${VOCABULARIES_FILE}: the file is missing`];
  }

  problems.push(...checkContextMapStatus(input.docs));

  const catalogue = parseEventsCatalogue(eventsText);
  problems.push(...catalogue.problems);

  const vocab = parseVocabularyActivityTuples(input.vocabulariesSource);
  problems.push(...vocab.problems);

  for (const [file, content] of [...input.sources.entries()].sort(([a], [b]) =>
    a.localeCompare(b),
  )) {
    const stripped = stripTsExtension(file);
    if (stripped === NOTIFICATIONS_EVENTS_MODULE || stripped === NOTIFICATIONS_REGISTRY_MODULE) {
      continue;
    }

    const parsed = parseTs(file, content);
    if (parsed.errors.length > 0) {
      problems.push(`${file}:1: failed to parse TypeScript file`);
      continue;
    }

    const imports = collectImports(parsed.program);
    const constBindings = collectConstBindings(parsed.program);
    let registerCallsInFile = 0;

    walkAst(parsed.program, (node) => {
      if (node.type !== "CallExpression") return;
      const calleeKind = resolveNotificationsCallee(file, node.callee, imports);
      if (calleeKind === null) return;

      const args = Array.isArray(node.arguments) ? node.arguments : [];
      const callLine = lineOfOffset(content, node.start);

      if (calleeKind === "registerActivityEvents") {
        registerCallsInFile += 1;
        const tupleArg = unwrapExpression(args[0]);
        const tupleIdent = identifierName(tupleArg);
        let resolvedTupleName: string | null = null;
        let resolvedTupleValues: ReadonlySet<string> | undefined;

        if (tupleIdent !== null) {
          const tupleBinding = imports.get(tupleIdent);
          if (
            tupleBinding !== undefined &&
            isVocabulariesImport(file, tupleBinding.source) &&
            vocab.tuples.has(tupleBinding.imported)
          ) {
            resolvedTupleName = tupleBinding.imported;
            resolvedTupleValues = vocab.tuples.get(tupleBinding.imported);
          }
        } else if (isNode(tupleArg) && tupleArg.type === "MemberExpression") {
          const objName = identifierName(tupleArg.object);
          const prop = propertyName(tupleArg.property, tupleArg.computed === true);
          if (objName !== null && prop !== null) {
            const nsBinding = imports.get(objName);
            if (
              nsBinding !== undefined &&
              nsBinding.imported === "*" &&
              isVocabulariesImport(file, nsBinding.source) &&
              vocab.tuples.has(prop)
            ) {
              resolvedTupleName = prop;
              resolvedTupleValues = vocab.tuples.get(prop);
            }
          }
        }

        if (resolvedTupleName === null || resolvedTupleValues === undefined) {
          problems.push(
            `${file}:${callLine}: registerActivityEvents() must pass an exported *_ACTIVITY_TYPES tuple from ${VOCABULARIES_FILE}`,
          );
        }

        const registrationNodes = resolveArrayElements(args[1], constBindings);
        if (registrationNodes === null) {
          problems.push(
            `${file}:${callLine}: registerActivityEvents() registrations must be statically inspectable`,
          );
          return;
        }

        for (const regNode of registrationNodes) {
          const resolvedReg = resolveExpression(regNode, constBindings);
          const regLine = lineOfOffset(
            content,
            isNode(resolvedReg) ? resolvedReg.start : node.start,
          );
          if (!isNode(resolvedReg) || resolvedReg.type !== "ObjectExpression") {
            problems.push(
              `${file}:${regLine}: registerActivityEvents() entry must be an object literal`,
            );
            continue;
          }

          const eventName = resolveStaticString(
            objectPropertyValue(resolvedReg, "event", constBindings),
            constBindings,
          );
          if (eventName === null) {
            problems.push(
              `${file}:${regLine}: registerActivityEvents() entry must declare a static string event name`,
            );
            continue;
          }

          const catalogEntry = catalogue.entries.get(eventName);
          if (catalogEntry === undefined) {
            problems.push(
              `${file}:${regLine}: registered event "${eventName}" has no row in ${EVENTS_DOC} §2`,
            );
          }

          const activityNodes = resolveArrayElements(
            objectPropertyValue(resolvedReg, "activities", constBindings),
            constBindings,
          );
          if (activityNodes === null || activityNodes.length === 0) {
            problems.push(
              `${file}:${regLine}: registered event "${eventName}" must declare a static non-empty activities array`,
            );
            continue;
          }

          for (const specNode of activityNodes) {
            const resolvedSpec = resolveExpression(specNode, constBindings);
            const specLine = lineOfOffset(
              content,
              isNode(resolvedSpec) ? resolvedSpec.start : regLine,
            );
            if (!isNode(resolvedSpec) || resolvedSpec.type !== "ObjectExpression") {
              problems.push(
                `${file}:${specLine}: activity spec for "${eventName}" must be an object literal`,
              );
              continue;
            }
            const typeName = resolveStaticString(
              objectPropertyValue(resolvedSpec, "type", constBindings),
              constBindings,
            );
            if (typeName === null) {
              problems.push(
                `${file}:${specLine}: activity spec for "${eventName}" must declare a static string type`,
              );
              continue;
            }
            if (!vocab.allTypes.has(typeName)) {
              problems.push(
                `${file}:${specLine}: activity type "${typeName}" for "${eventName}" is listed in no activity-type tuple in ${VOCABULARIES_FILE}`,
              );
            } else if (resolvedTupleValues !== undefined && !resolvedTupleValues.has(typeName)) {
              problems.push(
                `${file}:${specLine}: activity type "${typeName}" for "${eventName}" is not in ${resolvedTupleName} of ${VOCABULARIES_FILE}`,
              );
            }
            if (catalogEntry !== undefined) {
              if (catalogEntry.activityTypes.size === 0) {
                problems.push(
                  `${file}:${specLine}: event "${eventName}" registers activity "${typeName}", but ${EVENTS_DOC}:${catalogEntry.line} marks it as writing no Activity row`,
                );
              } else if (!catalogEntry.activityTypes.has(typeName)) {
                problems.push(
                  `${file}:${specLine}: activity type "${typeName}" for "${eventName}" is not listed in the Activity column of ${EVENTS_DOC}:${catalogEntry.line}`,
                );
              }
            }
          }
        }
        return;
      }

      if (calleeKind === "emit") {
        const firstArgStr = resolveStaticString(args[0], constBindings);
        if (firstArgStr !== null && !catalogue.entries.has(firstArgStr)) {
          problems.push(
            `${file}:${callLine}: emit() event "${firstArgStr}" has no row in ${EVENTS_DOC} §2`,
          );
        }

        const eventItems = resolveArrayElements(args[2], constBindings);
        if (eventItems !== null) {
          for (const item of eventItems) {
            const resolvedItem = resolveExpression(item, constBindings);
            if (!isNode(resolvedItem) || resolvedItem.type !== "ObjectExpression") continue;
            const eventName = resolveStaticString(
              objectPropertyValue(resolvedItem, "event", constBindings),
              constBindings,
            );
            if (eventName !== null && !catalogue.entries.has(eventName)) {
              const itemLine = lineOfOffset(content, resolvedItem.start);
              problems.push(
                `${file}:${itemLine}: emit() event "${eventName}" has no row in ${EVENTS_DOC} §2`,
              );
            }
          }
        }
        return;
      }

      if (calleeKind === "emitNotice") {
        const resolvedInput = resolveExpression(args[1], constBindings);
        if (isNode(resolvedInput) && resolvedInput.type === "ObjectExpression") {
          const typeName = resolveStaticString(
            objectPropertyValue(resolvedInput, "type", constBindings),
            constBindings,
          );
          if (typeName !== null && !vocab.allTypes.has(typeName)) {
            problems.push(
              `${file}:${callLine}: emitNotice() activity type "${typeName}" is listed in no activity-type tuple in ${VOCABULARIES_FILE}`,
            );
          }
        }
      }
    });

    if (SERVICE_EVENTS_FILE.test(file) && registerCallsInFile === 0) {
      problems.push(`${file}:1: service events file contains no registerActivityEvents() call`);
    }
  }

  return problems;
}

function isScannedSource(file: string): boolean {
  if (!file.startsWith("apps/") && !file.startsWith("packages/")) return false;
  if (!SOURCE_FILE_EXT.test(file)) return false;
  if (TEST_FILE_PATTERN.test(file)) return false;
  return true;
}

/** Reads docs, vocabularies.ts, and non-test TypeScript source files from the repository tree. */
export function readEventsCataloguedInput(
  root = REPO_ROOT,
  tree = readTree(root),
): EventsCataloguedInput {
  let vocabulariesSource: string | undefined;
  if (tree.files.includes(VOCABULARIES_FILE)) {
    vocabulariesSource = readFileSync(join(root, VOCABULARIES_FILE), "utf8");
  }
  const sources = new Map<string, string>();
  for (const file of tree.files) {
    if (!isScannedSource(file)) continue;
    const text = readFileSync(join(root, file), "utf8");
    if (
      SERVICE_EVENTS_FILE.test(file) ||
      text.includes("events") ||
      text.includes("defaultActivityRegistry")
    ) {
      sources.set(file, text);
    }
  }
  return { docs: tree.docs, vocabulariesSource, sources };
}
