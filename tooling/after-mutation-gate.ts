import { type BindingPattern, type CallExpression, type Node, parseSync } from "oxc-parser";

export interface MutationInspection {
  readonly checked: readonly string[];
  readonly violations: readonly string[];
}

function isNode(value: unknown): value is Node {
  return typeof value === "object" && value !== null && "type" in value && "start" in value;
}

function children(node: Node): Node[] {
  const result: Node[] = [];
  for (const value of Object.values(node)) {
    if (isNode(value)) result.push(value);
    else if (Array.isArray(value)) result.push(...value.filter(isNode));
  }
  return result;
}

function functionBody(node: Node) {
  if (
    node.type === "FunctionDeclaration" ||
    node.type === "FunctionExpression" ||
    node.type === "ArrowFunctionExpression"
  ) {
    return node.body;
  }
}

interface Scope {
  readonly parent?: Scope;
  readonly bindings: Map<string, Node>;
}

function bind(scope: Scope, pattern: BindingPattern, value: Node = pattern) {
  switch (pattern.type) {
    case "Identifier":
      scope.bindings.set(pattern.name, value);
      return;
    case "AssignmentPattern":
      bind(scope, pattern.left);
      return;
    case "ObjectPattern":
      for (const property of pattern.properties) {
        bind(scope, property.type === "RestElement" ? property.argument : property.value);
      }
      return;
    case "ArrayPattern":
      for (const element of pattern.elements) {
        if (element) bind(scope, element.type === "RestElement" ? element.argument : element);
      }
  }
}

function localBindings(tree: Node) {
  const scopes = new Map<Node, Scope>();
  const imports = new Map<Node, string>();
  const mutations: { call: CallExpression; owner: Node }[] = [];

  function index(node: Node, scope: Scope, owner?: Node) {
    if (node.type === "FunctionDeclaration" && node.id) bind(scope, node.id, node);
    if (
      node.type === "FunctionDeclaration" ||
      node.type === "FunctionExpression" ||
      node.type === "ArrowFunctionExpression"
    ) {
      scope = { parent: scope, bindings: new Map() };
      if (node.id) bind(scope, node.id, node);
      for (const param of node.params) {
        if (param.type === "RestElement") bind(scope, param.argument);
        else if (param.type !== "TSParameterProperty") bind(scope, param);
      }
    } else if (
      node.type === "BlockStatement" ||
      node.type === "CatchClause" ||
      node.type === "SwitchStatement" ||
      node.type === "ForStatement" ||
      node.type === "ForOfStatement" ||
      node.type === "ForInStatement"
    ) {
      scope = { parent: scope, bindings: new Map() };
      if (node.type === "CatchClause" && node.param) bind(scope, node.param);
    }
    if (node.type === "Identifier") scopes.set(node, scope);
    if (node.type === "ImportDeclaration" && node.importKind !== "type") {
      for (const spec of node.specifiers) {
        if (spec.type === "ImportSpecifier" && spec.importKind === "type") continue;
        bind(scope, spec.local, spec);
        imports.set(spec, node.source.value);
      }
    }
    if (node.type === "VariableDeclarator") {
      bind(scope, node.id, node.init ?? node.id);
      owner = node.id;
    }
    if (node.type === "Property") owner = node.key;
    if (
      node.type === "CallExpression" &&
      node.callee.type === "MemberExpression" &&
      !node.callee.computed &&
      node.callee.property.name === "mutation"
    ) {
      mutations.push({ call: node, owner: owner ?? node.callee });
    }
    for (const child of children(node)) index(child, scope, owner);
  }

  function resolve(node: Node, seen = new Set<Node>()): Node {
    if (seen.has(node)) return node;
    seen.add(node);
    if (
      node.type === "ParenthesizedExpression" ||
      node.type === "TSAsExpression" ||
      node.type === "TSSatisfiesExpression"
    ) {
      return resolve(node.expression, seen);
    }
    if (node.type === "Identifier") {
      for (let scope = scopes.get(node); scope; scope = scope.parent) {
        const binding = scope.bindings.get(node.name);
        if (binding) return resolve(binding, seen);
      }
    }
    return node;
  }

  index(tree, { bindings: new Map() });
  return { resolve, imports, mutations };
}

export function inspectMutations(file: string, source: string): MutationInspection {
  const parsed = parseSync(file, source);
  if (parsed.errors.length)
    throw new Error(`${file}: ${parsed.errors.map((error) => error.message).join(", ")}`);
  const { resolve, imports, mutations } = localBindings(parsed.program);
  const checked: string[] = [];
  const violations: string[] = [];

  function importedName(node: Node) {
    if (node.type === "ImportSpecifier")
      return node.imported.type === "Identifier" ? node.imported.name : node.imported.value;
    if (node.type === "Identifier") return node.name;
    if (
      node.type === "MemberExpression" &&
      !node.computed &&
      resolve(node.object).type === "ImportNamespaceSpecifier"
    )
      return node.property.name;
  }

  function isAfterMutation(node: Node) {
    if (importedName(node) !== "afterMutation") return false;
    const binding = node.type === "MemberExpression" ? resolve(node.object) : node;
    return imports.get(binding)?.endsWith("/api/after-mutation");
  }

  function isSpace(expression: Node, seen = new Set<Node>()): boolean {
    const node = resolve(expression);
    if (seen.has(node)) return false;
    seen.add(node);
    const name = importedName(node);
    if (name === "spaceProcedure" || name === "rowScoped") return true;
    if (node.type === "MemberExpression") return isSpace(node.object, seen);
    if (node.type === "CallExpression") {
      if (isSpace(node.callee, seen)) return true;
      return (
        !!functionBody(resolve(node.callee)) &&
        node.arguments.some((argument) => isSpace(argument, seen))
      );
    }
    if (node.type === "ConditionalExpression")
      return isSpace(node.consequent, seen) || isSpace(node.alternate, seen);
    const body = functionBody(node);
    if (!body) return false;
    if (body.type !== "BlockStatement") return isSpace(body, seen);
    return body.body.some(
      (statement) =>
        statement.type === "ReturnStatement" &&
        statement.argument &&
        isSpace(statement.argument, seen),
    );
  }

  function invokes(expression: Node, seen = new Set<Node>()): boolean {
    const node = resolve(expression);
    if (isAfterMutation(node)) return true;
    const body = functionBody(node);
    if (!body || seen.has(node)) return false;
    return outcome(body, new Set(seen).add(node)) === "recorded";
  }

  function outcome(node: Node, seen: Set<Node>): "next" | "exit" | "recorded" {
    if (node.type === "BlockStatement") {
      for (const statement of node.body) {
        const result = outcome(statement, seen);
        if (result !== "next") return result;
      }
      return "next";
    }
    if (node.type === "IfStatement") {
      const yes = outcome(node.consequent, seen);
      const no = node.alternate ? outcome(node.alternate, seen) : "next";
      if (node.test.type === "Literal" && typeof node.test.value === "boolean")
        return node.test.value ? yes : no;
      if (yes === "next" || no === "next") return "next";
      return yes === "exit" ? no : yes;
    }
    if (node.type === "ThrowStatement") return "exit";
    if (node.type === "ReturnStatement")
      return node.argument && records(node.argument, seen) ? "recorded" : "exit";
    if (node.type.endsWith("Statement") && node.type !== "ExpressionStatement") return "next";
    return records(node, seen) ? "recorded" : "next";
  }

  function records(node: Node, seen: Set<Node>): boolean {
    if (node.type === "ConditionalExpression") {
      return records(node.consequent, seen) && records(node.alternate, seen);
    }
    if (node.type === "CallExpression" && invokes(node.callee, seen)) return true;
    if (
      functionBody(node) ||
      node.type === "ClassExpression" ||
      node.type === "ClassDeclaration" ||
      node.type === "BinaryExpression" ||
      node.type === "LogicalExpression" ||
      node.type === "AssignmentExpression"
    )
      return false;
    return children(node).some((child) => records(child, seen));
  }

  for (const { call, owner } of mutations) {
    if (call.callee.type !== "MemberExpression" || !isSpace(call.callee.object)) continue;
    const door = `${file}:${source.slice(owner.start, owner.end)}`;
    checked.push(door);
    const handler = call.arguments[0];
    if (!handler || !invokes(handler)) violations.push(door);
  }
  return { checked, violations };
}
