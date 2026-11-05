import * as ts from "typescript/unstable/ast";
import { parseGraph } from "./forecast/graph";
import { section } from "./markdown";
import {
  access,
  analyzedSources,
  type GateReport,
  importPath,
  imports,
  normalize,
  productionSource,
  reference,
  type SourceAnalysis,
  type Sources,
  sameBinding,
  walk,
} from "./source";
import { LANES as STACK_LANES } from "./stack/lanes";

const PURE = /packages\/(ledger|finance-math|recurring|matching|merchants|geo)\//;
const DB = /^(?:pg|postgres|drizzle-orm|@nech\/db)(?:\/|$)/;
const PROVIDER = /^(?:plaid|saltedge)(?:\/|$)/;
const IMPLEMENTED = new Set([
  "packages-never-import-apps",
  "api-never-imports-apps",
  "dashboard-never-imports-db",
  "provider-vocabulary-stays-in-adapters",
  "shared-kernel-is-spine",
  "ui-never-imports-services",
  "jobs-wrap-services-only",
  "routers-are-thin",
  "descriptors-from-registry-only",
  "private-schema-only-privileged",
  "cross-context-via-contracts-only",
  "money-through-minor-units",
  "events-are-catalogued",
  "globals-written-by-platform-or-jobs",
  "pure-packages-have-no-io",
]);

function declares(name: ts.BindingName | undefined, expected: string): boolean {
  if (!name) return false;
  if (ts.isIdentifier(name)) return name.text === expected;
  return name.elements.some(
    (element) => ts.isBindingElement(element) && declares(element.name, expected),
  );
}
function enclosingFunction(
  node: ts.Node,
): ts.FunctionDeclaration | ts.FunctionExpression | ts.ArrowFunction | undefined {
  let current: ts.Node | undefined = node.parent;
  while (current) {
    if (
      ts.isFunctionDeclaration(current) ||
      ts.isFunctionExpression(current) ||
      ts.isArrowFunction(current)
    )
      return current;
    current = current.parent;
  }
  return undefined;
}
function contextParameter(node: ts.Node, name: string): ts.ParameterDeclaration | undefined {
  const owner = enclosingFunction(node);
  const parameter = owner?.parameters.find(
    (item) => ts.isIdentifier(item.name) && item.name.text === name,
  );
  if (!owner || !parameter) return undefined;
  let reassigned = false;
  if (owner.body)
    walk(owner.body, (child) => {
      if (
        ts.isBinaryExpression(child) &&
        child.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
        child.operatorToken.kind <= ts.SyntaxKind.LastAssignment
      ) {
        const path = access(child.left);
        if (path?.[0] === name && (path.length === 1 || path[1] === "db" || path[1] === "spaceId"))
          reassigned = true;
      }
    });
  if (reassigned) return undefined;
  let scope: ts.Node | undefined = node.parent;
  while (scope && scope !== owner) {
    if (
      ts.isCatchClause(scope) &&
      scope.variableDeclaration !== undefined &&
      declares(scope.variableDeclaration.name, name)
    )
      return undefined;
    if (ts.isBlock(scope)) {
      for (const statement of scope.statements) {
        if (
          ts.isVariableStatement(statement) &&
          statement.declarationList.declarations.some((decl) => declares(decl.name, name))
        )
          return undefined;
        if (
          (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) &&
          statement.name?.text === name
        )
          return undefined;
      }
    }
    scope = scope.parent;
  }
  return parameter;
}
function databaseContext(
  node: ts.Node,
): { readonly name: string; readonly parameter: ts.ParameterDeclaration } | undefined {
  let call: ts.Node = normalize(node);
  if (ts.isTaggedTemplateExpression(call)) {
    let argument: ts.Node = call;
    while (normalize(argument.parent) === call) argument = argument.parent;
    const executor = argument.parent;
    if (
      !ts.isCallExpression(executor) ||
      executor.arguments.length !== 1 ||
      executor.arguments[0] !== argument ||
      !ts.isPropertyAccessExpression(normalize(executor.expression))
    )
      return undefined;
    const method = normalize(executor.expression);
    if (!ts.isPropertyAccessExpression(method) || method.name.text !== "execute") return undefined;
    call = executor;
  }
  if (!ts.isCallExpression(call)) return undefined;
  const method = normalize(call.expression);
  if (!ts.isPropertyAccessExpression(method)) return undefined;
  const database = reference(method.expression);
  if (database?.path.length !== 2 || database.path[1] !== "db") return undefined;
  const parameter = contextParameter(call, database.root.text);
  return parameter && { name: database.root.text, parameter };
}
function canonicalJob(path: string, node: ts.Node): boolean {
  if (!/^apps\/api\/src\/services\/[^/]+\/jobs\/[^/]+\.ts$/.test(path)) return false;
  const owner = enclosingFunction(node);
  const context = databaseContext(node);
  return (
    owner !== undefined &&
    ts.isFunctionDeclaration(owner) &&
    owner.name !== undefined &&
    owner.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword) === true &&
    context !== undefined &&
    owner.parameters[1] === context.parameter
  );
}

const CATEGORY_FIELDS = new Map([
  ["name", "name"],
  ["parentId", "parent_id"],
  ["icon", "icon"],
  ["colour", "colour"],
  ["flowTypeDefault", "flow_type_default"],
]);
function currentSpace(
  value: ts.Expression,
  context: { readonly name: string; readonly parameter: ts.ParameterDeclaration },
): boolean {
  return (
    access(value)?.join(".") === `${context.name}.spaceId` &&
    contextParameter(value, context.name) === context.parameter
  );
}
function operatorAvailable(file: ts.SourceFile, name: string): boolean {
  let available = true;
  walk(file, (node) => {
    if (
      (ts.isVariableDeclaration(node) || ts.isParameterDeclaration(node)) &&
      declares(node.name, name)
    )
      available = false;
    if ((ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) && node.name?.text === name)
      available = false;
    if (ts.isImportSpecifier(node) && node.name.text === name) {
      const declaration = node.parent.parent.parent;
      if (
        !ts.isImportDeclaration(declaration) ||
        !ts.isStringLiteralLikeNode(declaration.moduleSpecifier) ||
        declaration.moduleSpecifier.text !== "drizzle-orm" ||
        (node.propertyName?.text ?? node.name.text) !== name
      )
        available = false;
    }
  });
  return available;
}
function categoryQuery(
  node: ts.CallExpression,
  file: ts.SourceFile,
  analysis: SourceAnalysis,
): boolean {
  const context = databaseContext(node);
  if (!context || !ts.isPropertyAccessExpression(node.expression)) return false;
  const chain: ts.CallExpression[] = [];
  let cursor: ts.Node = node;
  while (
    ts.isPropertyAccessExpression(cursor.parent) &&
    cursor.parent.expression === cursor &&
    ts.isCallExpression(cursor.parent.parent) &&
    cursor.parent.parent.expression === cursor.parent
  ) {
    cursor = cursor.parent.parent;
    if (ts.isCallExpression(cursor)) chain.push(cursor);
  }
  const operation = node.expression.name.text;
  const fields = CATEGORY_FIELDS;
  const data = (value: ts.Expression | undefined, insert: boolean): boolean => {
    if (!value || !ts.isObjectLiteralExpression(value)) return false;
    let space = false;
    const names = new Set<string>();
    for (const property of value.properties) {
      if (
        (!ts.isPropertyAssignment(property) && !ts.isShorthandPropertyAssignment(property)) ||
        !ts.isIdentifier(property.name) ||
        names.has(property.name.text)
      )
        return false;
      const name = property.name.text;
      names.add(name);
      if (insert && name === "spaceId" && ts.isPropertyAssignment(property))
        space = currentSpace(property.initializer, context);
      else if (!fields.has(name) && !(insert && name === "id")) return false;
    }
    return names.size !== 0 && (!insert || space);
  };
  const predicate = (value: ts.Expression): { valid: boolean; scoped: boolean } => {
    if (
      !ts.isCallExpression(value) ||
      !ts.isIdentifier(value.expression) ||
      !operatorAvailable(file, value.expression.text)
    )
      return { valid: false, scoped: false };
    const args = value.arguments;
    if (value.expression.text === "and" && args.length !== 0) {
      const parts = args.map(predicate);
      return {
        valid: parts.every((part) => part.valid),
        scoped: parts.some((part) => part.scoped),
      };
    }
    if (value.expression.text === "eq" && args.length === 2 && args[0] && args[1]) {
      const column = reference(args[0]);
      const target = node.arguments[0] && reference(node.arguments[0]);
      if (
        !column ||
        !target ||
        column.path.length !== 2 ||
        target.path.length !== 1 ||
        !sameBinding(column.root, target.root, analysis)
      )
        return { valid: false, scoped: false };
      if (column.path[1] === "spaceId")
        return { valid: currentSpace(args[1], context), scoped: currentSpace(args[1], context) };
      if (column.path[1] === "id") return { valid: true, scoped: false };
    }
    return { valid: false, scoped: false };
  };
  let scoped = false;
  let assigned = false;
  for (const call of chain) {
    if (!ts.isPropertyAccessExpression(call.expression)) return false;
    const method = call.expression.name.text;
    if (method === "where" && !scoped && call.arguments.length === 1 && call.arguments[0]) {
      const result = predicate(call.arguments[0]);
      if (!result.valid || !result.scoped) return false;
      scoped = true;
    } else if (
      (method === "set" && operation === "update") ||
      (method === "values" && operation === "insert")
    ) {
      if (
        assigned ||
        call.arguments.length !== 1 ||
        !data(call.arguments[0], operation === "insert")
      )
        return false;
      assigned = true;
    } else if (method !== "returning") return false;
  }
  return operation === "insert" ? assigned : scoped && (operation === "delete" || assigned);
}
function categorySql(node: ts.Node, file: ts.SourceFile): boolean {
  if (
    !ts.isTaggedTemplateExpression(node) ||
    node.tag.getText(file) !== "sql" ||
    !operatorAvailable(file, "sql")
  )
    return false;
  const context = databaseContext(node);
  if (!context) return false;
  const expressions: ts.Expression[] = [];
  let text: string;
  if (ts.isNoSubstitutionTemplateLiteral(node.template)) text = node.template.text;
  else {
    text = node.template.head.text;
    for (const span of node.template.templateSpans) {
      text += ` __p${expressions.length}__ ${span.literal.text}`;
      expressions.push(span.expression);
    }
  }
  const update =
    /^\s*update\s+(?:public\.)?categories\s+set\s+([\s\S]+?)\s+where\s+([\s\S]+?)\s*;?\s*$/i.exec(
      text,
    );
  const deletion =
    /^\s*delete\s+from\s+(?:public\.)?categories\s+where\s+([\s\S]+?)\s*;?\s*$/i.exec(text);
  const insertion =
    /^\s*insert\s+into\s+(?:public\.)?categories\s*\(([^)]+)\)\s*values\s*\(([^)]+)\)\s*;?\s*$/i.exec(
      text,
    );
  const fields = new Set(CATEGORY_FIELDS.values());
  const expression = (value: string): ts.Expression | undefined => {
    const index = /^__p(\d+)__$/.exec(value.trim())?.[1];
    return index === undefined ? undefined : expressions[Number(index)];
  };
  if (insertion?.[1] && insertion[2]) {
    const columns = insertion[1].split(",").map((part) => part.trim().toLowerCase());
    const values = insertion[2].split(",").map((part) => part.trim());
    if (
      new Set(columns).size !== columns.length ||
      columns.length !== values.length ||
      !columns.every((column) => fields.has(column) || column === "space_id" || column === "id")
    )
      return false;
    const space = values[columns.indexOf("space_id")];
    const value = space === undefined ? undefined : expression(space);
    return (
      value !== undefined &&
      currentSpace(value, context) &&
      values.every((part) => expression(part) !== undefined)
    );
  }
  if (update?.[1]) {
    const columns = update[1]
      .split(",")
      .map((part) => /^\s*([a-z_]+)\s*=\s*(__p\d+__)\s*$/i.exec(part));
    if (!columns.every((column) => column?.[1] !== undefined && fields.has(column[1])))
      return false;
  } else if (!deletion) return false;
  const where = update?.[2] ?? deletion?.[1];
  if (!where) return false;
  let scoped = false;
  for (const part of where.split(/\s+and\s+/i)) {
    const match = /^\s*(space_id|id)\s*=\s*(__p\d+__)\s*$/i.exec(part);
    if (!match?.[1] || !match[2]) return false;
    if (match[1].toLowerCase() === "space_id") {
      const value = expression(match[2]);
      if (!value || !currentSpace(value, context)) return false;
      scoped = true;
    }
  }
  return scoped;
}

function laneSection(
  text: string,
  lane: string,
): { readonly begin: number; readonly end: number } | undefined {
  const markers = [
    ...text.matchAll(/\/\*\s*(?:═+\s*Lane\s+|─+\s*lane\s+)([ABCabc])\b[\s\S]*?\*\//g),
  ];
  const own = markers.find((marker) => marker[1]?.toLowerCase() === lane);
  if (!own || own.index === undefined) return undefined;
  const begin = own.index + own[0].length;
  return {
    begin,
    end: markers.find((marker) => (marker.index ?? 0) > begin)?.index ?? text.length,
  };
}

export function sharedLane(
  branch: string,
  sources: Sources,
  declared?: string,
): string | undefined {
  if (/^alex\/s0-/.test(branch)) return "spine";
  const session = /^alex\/b(\d{2}[a-z]?)-s(\d+[a-z]?)-/.exec(branch);
  const programme = sources.get("docs/product/programme.md");
  if (session && programme) {
    const briefs = new Map<string, string>();
    for (const [path, text] of sources) {
      const block = /^docs\/product\/blocks\/(B\d{2}[a-z]?)\.md$/.exec(path)?.[1];
      if (block) briefs.set(block, text);
    }
    return parseGraph(programme, briefs)
      .sessions.find((row) => row.id === `B${session[1]}/S${session[2]}`)
      ?.lane.toLowerCase();
  }
  if (/^alex\/b0[1-6]-/.test(branch)) return "spine";
  const known = STACK_LANES.find((lane) => lane === declared);
  return known === "ops" ? "spine" : known;
}

export async function catalogueEditAllowed(
  path: string,
  lane: string,
  sources: Sources,
): Promise<boolean> {
  if (lane === "spine") return path.startsWith("packages/i18n/messages/");
  const encoded = /^packages\/i18n\/messages\/[^/]+\/[^/]+\/(a|b|c|spine)(?:\.meta)?\.json$/.exec(
    path,
  )?.[1];
  if (encoded) return encoded === lane;
  const namespace = /^packages\/i18n\/messages\/[^/]+\/([^/]+?)(?:\.meta)?\.json$/.exec(path)?.[1];
  const registryPath = "packages/i18n/src/namespaces.ts";
  const text = sources.get(registryPath);
  if (!namespace || text === undefined) return false;
  const own = laneSection(text, lane);
  if (!own) return false;
  const file = (await analyzedSources(new Map([[registryPath, text]]))).files.get(registryPath);
  if (!file) return false;
  let seen = false;
  let foreign = false;
  walk(file, (node) => {
    if (
      !ts.isStringLiteralLikeNode(node) ||
      !(
        node.text === namespace ||
        node.text.endsWith(`/${namespace}.json`) ||
        node.text.endsWith(`/${namespace}.meta.json`)
      )
    )
      return;
    seen = true;
    const at = node.getStart(file);
    if (at < own.begin || at >= own.end) foreign = true;
  });
  return seen && !foreign;
}

export function sharedEditAllowed(before: string, after: string, lane: string): boolean {
  if (lane === "spine" || before === after) return true;
  const own = laneSection(before, lane);
  if (!own) return false;
  const prefix = before.slice(0, own.begin);
  const suffix = before.slice(own.end);
  if (!after.startsWith(prefix) || !after.endsWith(suffix)) return false;
  const previous = before.slice(own.begin, own.end).split("\n");
  const current = after
    .slice(own.begin, suffix.length === 0 ? undefined : -suffix.length)
    .split("\n");
  let position = 0;
  for (const line of current) if (line === previous[position]) position += 1;
  return position === previous.length;
}

export async function checkBoundaries(files: Sources, contract: string): Promise<GateReport> {
  return boundaryReport(files, await analyzedSources(files), contract);
}

export function boundaryReport(
  files: Sources,
  analysis: SourceAnalysis,
  contract: string,
): GateReport {
  const diagnostics: string[] = [];
  const pending: string[] = [];
  const ids = section(contract, /^## 5\. Boundary rules/, "context map").flatMap(
    (line) => /^\| `([^`]+)`/.exec(line)?.[1] ?? [],
  );
  for (const id of ids)
    if (!IMPLEMENTED.has(id)) diagnostics.push(`context-map: unimplemented boundary rule ${id}`);
  const globalRow =
    contract
      .split("\n")
      .find((line) => line.startsWith("| `globals-written-by-platform-or-jobs`")) ?? "";
  const globalNames = [...globalRow.matchAll(/`([a-z_][a-z0-9_*]*)`/g)].flatMap(
    (match) => match[1] ?? [],
  );
  const globalTarget = (name: string) =>
    globalNames.some((pattern) => {
      const snake = name.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
      return pattern.endsWith("*") ? snake.startsWith(pattern.slice(0, -1)) : snake === pattern;
    });
  const activated = new Set<string>(
    [...ids].filter((id) =>
      [
        "packages-never-import-apps",
        "api-never-imports-apps",
        "dashboard-never-imports-db",
        "provider-vocabulary-stays-in-adapters",
        "shared-kernel-is-spine",
      ].includes(id),
    ),
  );
  for (const [path, text] of files) {
    if (!productionSource(path) || !/^(?:apps|packages)\//.test(path)) continue;
    const file = analysis.files.get(path);
    if (!file) throw new Error(`missing parsed source ${path}`);
    const fail = (id: string, reason: string) => {
      activated.add(id);
      diagnostics.push(`${path}: ${id}: ${reason}`);
    };
    const ui = path.startsWith("apps/dashboard/");
    const api = path.startsWith("apps/api/");
    const jobs = path.startsWith("apps/jobs/");
    const service = /^apps\/api\/src\/services\/([^/]+)\//.exec(path)?.[1];
    const router = /^apps\/api\/src\/trpc\/routers\/(?!_app)[^/]+\.ts$/.test(path);
    if (ui) activated.add("ui-never-imports-services");
    if (jobs) activated.add("jobs-wrap-services-only");
    if (router) activated.add("routers-are-thin");
    if (service) activated.add("cross-context-via-contracts-only");
    if (PURE.test(path)) activated.add("pure-packages-have-no-io");
    for (const specifier of imports(file)) {
      if (specifier === "<dynamic>") {
        diagnostics.push(`${path}: import graph: dynamic module source is not static`);
        continue;
      }
      const target = importPath(path, specifier, files);
      if (path.startsWith("packages/") && target.startsWith("apps/"))
        fail("packages-never-import-apps", specifier);
      if (api && /^apps\/(jobs|dashboard)\//.test(target))
        fail("api-never-imports-apps", specifier);
      if (ui && (DB.test(specifier) || target.startsWith("packages/db/")))
        fail("dashboard-never-imports-db", specifier);
      if (
        ui &&
        (/\/services\/|\/providers\//.test(target) ||
          PROVIDER.test(specifier) ||
          (specifier.startsWith("@nech/") &&
            !/^@nech\/(trpc|ui|i18n|supabase)(?:\/|$)/.test(specifier)))
      )
        fail("ui-never-imports-services", specifier);
      if (
        jobs &&
        (/\/trpc\/routers\//.test(target) ||
          DB.test(specifier) ||
          target.startsWith("packages/db/"))
      )
        fail("jobs-wrap-services-only", specifier);
      if (
        router &&
        /drizzle|postgres|\/db\/|\/services\//.test(target) &&
        !target.includes(`/services/${path.split("/").at(-1)?.replace(/\.ts$/, "")}/`)
      )
        fail("routers-are-thin", specifier);
      if (service) {
        const other = /^apps\/api\/src\/services\/([^/]+)\/(.+)/.exec(target);
        if (other && other[1] !== service && !/^(read-contracts|events)\.ts$/.test(other[2] ?? ""))
          fail("cross-context-via-contracts-only", specifier);
      }
      if (
        PURE.test(path) &&
        (DB.test(specifier) ||
          /@nech\/supabase|node:(?:fs|https?|net)|(?:^|\/)fetch/.test(specifier) ||
          PROVIDER.test(specifier))
      )
        fail("pure-packages-have-no-io", specifier);
      if (!path.startsWith("packages/banking/src/providers/") && PROVIDER.test(specifier))
        fail("provider-vocabulary-stays-in-adapters", specifier);
    }
    walk(file, (node) => {
      if (
        ts.isTypeReferenceNode(node) &&
        ts.isIdentifier(node.typeName) &&
        /^(?:Item|requisition)$/.test(node.typeName.text) &&
        !path.startsWith("packages/banking/src/providers/")
      )
        fail("provider-vocabulary-stays-in-adapters", node.typeName.text);
      if (
        PURE.test(path) &&
        ts.isCallExpression(node) &&
        /^(fetch|Date\.now)$/.test(node.expression.getText(file))
      )
        fail("pure-packages-have-no-io", node.expression.getText(file));
      if (router && ts.isTaggedTemplateExpression(node) && node.tag.getText(file) === "sql")
        fail("routers-are-thin", "SQL in router");
      if (
        /packages\/db\/src\/schema\//.test(path) &&
        ts.isCallExpression(node) &&
        /^(?:parseFloat|Number)$/.test(node.expression.getText(file)) &&
        /amount|minor/.test(node.arguments.map((argument) => argument.getText(file)).join(" "))
      )
        fail("money-through-minor-units", node.getText(file));
      if (ts.isCallExpression(node) && node.expression.getText(file) === "emit") {
        activated.add("events-are-catalogued");
        const event = node.arguments[0];
        if (
          !event ||
          !ts.isStringLiteralLikeNode(event) ||
          !(files.get("docs/product/domain/events.md") ?? "").includes(event.text) ||
          !(files.get("packages/db/src/vocabularies.ts") ?? "").includes(event.text)
        )
          fail("events-are-catalogued", event?.getText(file) ?? "missing event");
      }
    });
    if (path.startsWith("packages/db/src/schema/"))
      walk(file, (node) => {
        if (!ts.isCallExpression(node) || node.expression.getText(file) !== "numeric") return;
        const options = node.arguments.find(ts.isObjectLiteralExpression);
        if (!options) return;
        const properties = options.properties.filter(ts.isPropertyAssignment);
        if (
          properties.some(
            (property) =>
              property.name.getText(file).replace(/["']/g, "") === "precision" &&
              property.initializer.getText(file) === "10",
          ) &&
          properties.some(
            (property) =>
              property.name.getText(file).replace(/["']/g, "") === "scale" &&
              property.initializer.getText(file) === "2",
          )
        )
          fail("money-through-minor-units", "decimal money type");
      });
    if (path.startsWith("packages/db/src/schema/")) activated.add("money-through-minor-units");
    if (router && file.getLineAndCharacterOfPosition(file.end).line > 100)
      fail("routers-are-thin", "router exceeds 100 lines");
    if (/^packages\/(mcp|cli)\//.test(path)) {
      activated.add("descriptors-from-registry-only");
      if (/inputSchema\s*:|registerTool\s*\(/.test(text) && !/registry/.test(text))
        fail("descriptors-from-registry-only", "hand-written descriptor without registry");
    }
    if (api || jobs) {
      activated.add("private-schema-only-privileged");
      if (
        /\bprivate\.[a-z_]+/.test(text) &&
        !/asService|privilegedProcedure|superAdminProcedure|internalProcedure|SuperAdminContext/.test(
          text,
        )
      )
        fail("private-schema-only-privileged", "private schema access without service authority");
    }
    if (api || jobs) {
      if (api) activated.add("globals-written-by-platform-or-jobs");
      const jobTargets = new Set(["fx_rates", "institutions", "security_prices"]);
      const snake = (name: string) =>
        name.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
      const authorize = (target: string, node: ts.Node) => {
        if (jobs) return;
        if (snake(target) === "categories") {
          if (
            service === "enrichment" &&
            !path.includes("/jobs/") &&
            ((ts.isCallExpression(node) && categoryQuery(node, file, analysis)) ||
              categorySql(node, file))
          )
            return;
          fail("globals-written-by-platform-or-jobs", "global write outside Platform or job body");
          return;
        }
        if (service === "platform" || !globalTarget(target)) return;
        if (jobTargets.has(snake(target)) && canonicalJob(path, node)) return;
        fail("globals-written-by-platform-or-jobs", "global write outside Platform or job body");
      };
      const queryCandidate = (node: ts.CallExpression): boolean => {
        const target = node.arguments[0];
        if (target && globalTarget(access(target)?.at(-1) ?? "")) return true;
        const receiver = access(node.expression)?.slice(0, -1) ?? [];
        if (receiver.some((part) => /^(?:db|database)$/i.test(part))) return true;
        let cursor: ts.Node = node;
        while (
          ts.isPropertyAccessExpression(cursor.parent) &&
          cursor.parent.expression === cursor &&
          ts.isCallExpression(cursor.parent.parent)
        ) {
          if (["set", "values", "where", "returning"].includes(cursor.parent.name.text))
            return true;
          cursor = cursor.parent.parent;
        }
        return false;
      };
      walk(file, (node) => {
        if (
          jobs &&
          ts.isCallExpression(node) &&
          ts.isPropertyAccessExpression(node.expression) &&
          ["select", "insert", "update", "delete", "execute"].includes(node.expression.name.text)
        )
          fail("jobs-wrap-services-only", "database access in job wrapper");
        if (
          ts.isCallExpression(node) &&
          ts.isPropertyAccessExpression(node.expression) &&
          ["insert", "update", "delete"].includes(node.expression.name.text) &&
          queryCandidate(node)
        ) {
          const target = node.arguments[0];
          if (target && ts.isIdentifier(target)) {
            let name: string | undefined = target.text;
            walk(file, (declaration) => {
              if (
                (ts.isVariableDeclaration(declaration) || ts.isParameterDeclaration(declaration)) &&
                declares(declaration.name, target.text)
              )
                name = undefined;
              if (ts.isImportSpecifier(declaration) && declaration.name.text === target.text) {
                const imported = declaration.parent.parent.parent;
                if (
                  !ts.isImportDeclaration(imported) ||
                  !ts.isStringLiteralLikeNode(imported.moduleSpecifier) ||
                  !/^@nech\/db(?:\/|$)/.test(imported.moduleSpecifier.text)
                )
                  name = undefined;
                else if (name !== undefined)
                  name = declaration.propertyName?.text ?? declaration.name.text;
              }
            });
            if (name === undefined)
              fail("globals-written-by-platform-or-jobs", "unsupported table origin");
            else authorize(name, node);
          } else if (!jobs) fail("globals-written-by-platform-or-jobs", "unsupported table origin");
        }
        if (ts.isTaggedTemplateExpression(node) || ts.isStringLiteralLikeNode(node)) {
          const text = ts.isTaggedTemplateExpression(node)
            ? node.template.getText(file)
            : node.text;
          if (/\b(?:insert\s+into|update|delete\s+from)\s+\$\{/.test(text))
            fail("globals-written-by-platform-or-jobs", "unsupported SQL table origin");
          for (const match of text.matchAll(
            /\b(?:insert\s+into|update|delete\s+from)\s+(?:(?:public|"public")\.)?"?([a-z_][a-z0-9_]*)"?/gi,
          )) {
            if (match[1]) authorize(match[1].toLowerCase(), node);
          }
        }
      });
    }
  }
  for (const id of ids) if (!activated.has(id)) pending.push(`${id}: guarded layer not built`);
  return { diagnostics: [...new Set(diagnostics)], pending };
}
