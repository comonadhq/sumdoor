import { posix } from "node:path";

import {
  type BindingPattern,
  type CallExpression,
  type Expression,
  type Node,
  parseSync,
} from "oxc-parser";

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

function isFunction(node: Node): node is Node & {
  type: "FunctionDeclaration" | "FunctionExpression" | "ArrowFunctionExpression";
} {
  return (
    node.type === "FunctionDeclaration" ||
    node.type === "FunctionExpression" ||
    node.type === "ArrowFunctionExpression"
  );
}

function functionBody(node: Node) {
  if (isFunction(node) && !node.generator) return node.body;
}

function wrappedExpression(node: Node) {
  if (
    node.type === "ParenthesizedExpression" ||
    node.type === "TSNonNullExpression" ||
    node.type === "TSInstantiationExpression" ||
    node.type === "TSTypeAssertion" ||
    node.type === "TSAsExpression" ||
    node.type === "TSSatisfiesExpression"
  ) {
    return node.expression;
  }
}

function staticName(key: Node, computed: boolean) {
  if (!computed && key.type === "Identifier") return key.name;
  if (key.type === "Literal" && typeof key.value === "string") return key.value;
  if (key.type === "TemplateLiteral" && key.expressions.length === 0)
    return key.quasis[0]?.value.cooked ?? undefined;
}

interface Binding {
  readonly values: Node[];
  constant: boolean;
}

interface Scope {
  readonly parent?: Scope;
  readonly bindings: Map<string, Binding>;
}

type Identifier = Node & { type: "Identifier" };
type Target = Identifier | (Node & { type: "MemberExpression" });

function visitTargets(
  pattern: Node,
  visit: (target: Target, value?: Expression) => void,
  value?: Expression,
) {
  const inner = wrappedExpression(pattern);
  if (inner) return visitTargets(inner, visit, value);
  switch (pattern.type) {
    case "VariableDeclaration":
      for (const declaration of pattern.declarations) visitTargets(declaration.id, visit);
      return;
    case "Identifier":
    case "MemberExpression":
      visit(pattern, value);
      return;
    case "AssignmentPattern":
      visitTargets(pattern.left, visit);
      return;
    case "RestElement":
      visitTargets(pattern.argument, visit);
      return;
    case "ObjectPattern":
      for (const property of pattern.properties) {
        if (property.type === "RestElement") {
          visitTargets(property.argument, visit);
          continue;
        }
        const { key, computed } = property;
        const name = staticName(key, computed);
        if (!value || name === undefined) {
          visitTargets(property.value, visit);
          continue;
        }
        visitTargets(property.value, visit, {
          type: "MemberExpression",
          object: value,
          property: { type: "Identifier", name, start: key.start, end: key.end },
          computed: false,
          optional: false,
          start: property.start,
          end: property.end,
        });
      }
      return;
    case "ArrayPattern":
      for (const [index, element] of pattern.elements.entries()) {
        if (!element) continue;
        const part = value?.type === "ArrayExpression" ? value.elements[index] : undefined;
        visitTargets(element, visit, part && part.type !== "SpreadElement" ? part : undefined);
      }
  }
}

function bind(scope: Scope, id: Identifier, value: Node = id) {
  const binding = scope.bindings.get(id.name);
  if (binding) {
    binding.constant = false;
    binding.values.push(value);
  } else {
    scope.bindings.set(id.name, { values: [value], constant: true });
  }
}

function bindDeclaration(scope: Scope, pattern: BindingPattern, value?: Expression) {
  visitTargets(
    pattern,
    (target, part) => {
      if (target.type === "Identifier") bind(scope, target, part);
    },
    value,
  );
}

function localBindings(tree: Node) {
  const scopes = new Map<Node, Scope>();
  const imports = new Map<Node, string>();
  const writes: { target: Target; value?: Expression }[] = [];
  const properties = new Map<Node, Map<string, Node[]>>();
  const calls: { call: CallExpression; owner: Node }[] = [];

  function write(target: Target, value?: Expression) {
    writes.push({ target, value });
  }

  function index(node: Node, scope: Scope, owner?: Node, varScope = scope, parent?: Node) {
    if (node.type === "FunctionDeclaration" && node.id) bind(scope, node.id, node);
    if (
      node.type === "ClassDeclaration" ||
      node.type === "TSEnumDeclaration" ||
      node.type === "TSModuleDeclaration"
    ) {
      let id: Node | null = node.id;
      while (id?.type === "TSQualifiedName") id = id.left;
      if (id?.type === "Identifier") bind(scope, id, node);
    }
    if (isFunction(node)) {
      scope = { parent: scope, bindings: new Map() };
      varScope = scope;
      if (node.type === "FunctionExpression" && node.id) bind(scope, node.id, node);
      for (const param of node.params) {
        if (param.type === "RestElement") bindDeclaration(scope, param.argument);
        else if (param.type !== "TSParameterProperty") bindDeclaration(scope, param);
      }
    } else if (node.type === "StaticBlock" || node.type === "TSModuleDeclaration") {
      scope = { parent: scope, bindings: new Map() };
      varScope = scope;
    } else if (
      node.type === "BlockStatement" ||
      node.type === "CatchClause" ||
      node.type === "SwitchStatement" ||
      node.type === "ForStatement" ||
      node.type === "ForOfStatement" ||
      node.type === "ForInStatement"
    ) {
      scope = { parent: scope, bindings: new Map() };
      if (node.type === "BlockStatement" && parent && isFunction(parent)) varScope = scope;
      if (node.type === "CatchClause" && node.param) bindDeclaration(scope, node.param);
    }
    if (node.type === "Identifier") scopes.set(node, scope);
    if (node.type === "ImportDeclaration" && node.importKind !== "type") {
      for (const spec of node.specifiers) {
        if (spec.type === "ImportSpecifier" && spec.importKind === "type") continue;
        bind(scope, spec.local, spec);
        imports.set(spec, node.source.value);
      }
    }
    if (node.type === "VariableDeclaration") {
      const target = node.kind === "var" ? varScope : scope;
      for (const declaration of node.declarations) {
        bindDeclaration(target, declaration.id, declaration.init ?? undefined);
      }
    }
    if (node.type === "VariableDeclarator") owner = node.id;
    if (node.type === "AssignmentExpression") visitTargets(node.left, write, node.right);
    if (node.type === "ForOfStatement" || node.type === "ForInStatement")
      visitTargets(node.left, write);
    if (node.type === "UpdateExpression") visitTargets(node.argument, write);
    if (node.type === "Property") owner = node.key;
    if (node.type === "CallExpression") calls.push({ call: node, owner: owner ?? node.callee });
    for (const child of children(node)) index(child, scope, owner, varScope, node);
  }

  function bindingOf(id: Identifier) {
    for (let scope = scopes.get(id); scope; scope = scope.parent) {
      const binding = scope.bindings.get(id.name);
      if (binding) return binding;
    }
  }

  function resolveConstant(node: Node, seen = new Set<Node>()): Node {
    if (seen.has(node)) return node;
    seen.add(node);
    const inner = wrappedExpression(node);
    if (inner) return resolveConstant(inner, seen);
    if (node.type === "Identifier") {
      const binding = bindingOf(node);
      const value = binding?.values[0];
      if (binding?.constant && value) return resolveConstant(value, seen);
    }
    return node;
  }

  function resolveBuilders(node: Node, seen = new Set<Node>()): Node[] {
    if (seen.has(node)) return [];
    const active = new Set(seen).add(node);
    const follow = (value: Node) => resolveBuilders(value, active);
    const inner = wrappedExpression(node);
    if (inner) return follow(inner);
    if (node.type === "Identifier") {
      const binding = bindingOf(node);
      if (binding)
        return binding.values.flatMap((value) => (value === node ? [node] : follow(value)));
    }
    if (node.type !== "MemberExpression") return [node];
    const name = staticName(node.property, node.computed);
    if (name === undefined) return [node];
    const values: Node[] = [];
    for (const object of follow(node.object)) {
      values.push(...(properties.get(object)?.get(name) ?? []));
      if (object.type !== "ObjectExpression") continue;
      for (const property of [...object.properties].reverse()) {
        if (property.type === "SpreadElement") break;
        const key = staticName(property.key, property.computed);
        if (key === undefined) break;
        if (key !== name) continue;
        if (property.kind === "init") values.push(property.value);
        break;
      }
    }
    return [node, ...values.flatMap(follow)];
  }

  index(tree, { bindings: new Map() });
  for (const { target, value } of writes) {
    if (target.type !== "Identifier") continue;
    const binding = bindingOf(target);
    if (!binding) continue;
    binding.constant = false;
    if (value) binding.values.push(value);
  }
  for (const { target, value } of writes) {
    if (target.type !== "MemberExpression" || !value) continue;
    const name = staticName(target.property, target.computed);
    if (name === undefined) continue;
    for (const object of resolveBuilders(target.object)) {
      const members = properties.get(object) ?? new Map<string, Node[]>();
      members.set(name, [...(members.get(name) ?? []), value]);
      properties.set(object, members);
    }
  }
  return { resolveConstant, resolveBuilders, bindingOf, imports, calls };
}

type Outcome = "recorded" | "throw" | "missing" | "next";

function either(left: Outcome, right: Outcome): Outcome {
  if (left === "missing" || right === "missing") return "missing";
  if (left === "next" || right === "next") return "next";
  return left === "throw" ? right : left;
}

interface Jumps {
  readonly onBreak: Outcome;
  readonly onContinue: Outcome;
}

function handlerOutcome(body: Node, records: (node: Node, returned?: boolean) => boolean): Outcome {
  function sequence(statements: readonly Node[], next: Outcome, jumps: Jumps) {
    return statements.reduceRight<Outcome>(
      (rest, statement) => outcome(statement, rest, jumps),
      next,
    );
  }

  function outcome(node: Node, next: Outcome, jumps: Jumps): Outcome {
    switch (node.type) {
      case "BlockStatement":
        return sequence(node.body, next, jumps);
      case "ThrowStatement":
        return "throw";
      case "ReturnStatement":
        return node.argument && records(node.argument, true) ? "recorded" : "missing";
      case "BreakStatement":
        return node.label ? "missing" : jumps.onBreak;
      case "ContinueStatement":
        return node.label ? "missing" : jumps.onContinue;
      case "IfStatement": {
        if (records(node.test)) return "recorded";
        const yes = outcome(node.consequent, next, jumps);
        const no = node.alternate ? outcome(node.alternate, next, jumps) : next;
        if (node.test.type === "Literal" && typeof node.test.value === "boolean") {
          return node.test.value ? yes : no;
        }
        return either(yes, no);
      }
      case "TryStatement": {
        if (node.finalizer) {
          const final = outcome(node.finalizer, "next", jumps);
          if (final !== "next") return final;
        }
        const attempt = outcome(node.block, next, jumps);
        return node.handler ? either(attempt, outcome(node.handler.body, next, jumps)) : attempt;
      }
      case "SwitchStatement": {
        if (records(node.discriminant)) return "recorded";
        let result: Outcome = node.cases.some((arm) => arm.test === null) ? "throw" : next;
        let fallthrough = next;
        for (const arm of [...node.cases].reverse()) {
          fallthrough = sequence(arm.consequent, fallthrough, { ...jumps, onBreak: next });
          result = either(result, fallthrough);
        }
        return result;
      }
      case "ForStatement":
      case "WhileStatement":
      case "DoWhileStatement":
      case "ForOfStatement":
      case "ForInStatement": {
        const loop = outcome(node.body, next, { onBreak: next, onContinue: next });
        if (node.type === "DoWhileStatement") return loop;
        if ("test" in node && node.test?.type === "Literal" && node.test.value === false)
          return next;
        return either(loop, next);
      }
      case "LabeledStatement":
        return outcome(node.body, next, jumps);
      case "VariableDeclaration":
      case "ExpressionStatement":
        return records(node) ? "recorded" : next;
      default:
        return next;
    }
  }

  if (body.type !== "BlockStatement") return records(body, true) ? "recorded" : "missing";
  return outcome(body, "next", { onBreak: "missing", onContinue: "missing" });
}

export function inspectMutations(file: string, source: string): MutationInspection {
  const parsed = parseSync(file, source);
  if (parsed.errors.length)
    throw new Error(`${file}: ${parsed.errors.map((error) => error.message).join(", ")}`);
  const { resolveConstant, resolveBuilders, bindingOf, imports, calls } = localBindings(
    parsed.program,
  );
  const checked: string[] = [];
  const violations: string[] = [];

  function importedName(node: Node, sources: (object: Node) => Node[]) {
    if (node.type === "ImportSpecifier")
      return node.imported.type === "Identifier" ? node.imported.name : node.imported.value;
    if (node.type === "Identifier" && !bindingOf(node)) return node.name;
    if (
      node.type === "MemberExpression" &&
      sources(node.object).some((source) => source.type === "ImportNamespaceSpecifier")
    )
      return staticName(node.property, node.computed);
  }

  function isAfterMutation(node: Node) {
    const binding = node.type === "MemberExpression" ? resolveConstant(node.object) : node;
    if (importedName(node, () => [binding]) !== "afterMutation") return false;
    const spec = imports.get(binding);
    if (!spec?.startsWith(".")) return false;
    return posix.join(posix.dirname(file), spec).replace(/\.ts$/, "") === "api/after-mutation";
  }

  function isSpace(expression: Node, seen = new Set<Node>()): boolean {
    return resolveBuilders(expression).some((node) => spaceValue(node, seen));
  }

  function spaceValue(node: Node, seen: Set<Node>): boolean {
    if (seen.has(node)) return false;
    seen.add(node);
    const name = importedName(node, resolveBuilders);
    if (name === "spaceProcedure" || name === "rowScoped") return true;
    if (node.type === "MemberExpression") return isSpace(node.object, seen);
    if (node.type === "CallExpression") {
      if (isSpace(node.callee, seen)) return true;
      return (
        resolveBuilders(node.callee).some(functionBody) &&
        node.arguments.some((argument) => isSpace(argument, seen))
      );
    }
    if (node.type === "LogicalExpression")
      return isSpace(node.left, seen) || isSpace(node.right, seen);
    if (node.type === "ConditionalExpression")
      return isSpace(node.consequent, seen) || isSpace(node.alternate, seen);
    const body = functionBody(node);
    if (!body) return false;
    if (body.type !== "BlockStatement") return isSpace(body, seen);
    return returnsSpace(body, seen);
  }

  function returnsSpace(node: Node, seen: Set<Node>): boolean {
    if (isFunction(node)) return false;
    if (node.type === "ReturnStatement")
      return node.argument !== null && isSpace(node.argument, seen);
    return children(node).some((child) => returnsSpace(child, seen));
  }

  function invokes(expression: Node, observed: boolean, seen = new Set<Node>()): boolean {
    const node = resolveConstant(expression);
    if (isAfterMutation(node)) return true;
    if (isFunction(node) && node.async && !observed) return false;
    const body = functionBody(node);
    if (!body || seen.has(node)) return false;
    const active = new Set(seen).add(node);
    const result = handlerOutcome(body, (child, returned) =>
      records(child, active, observed && returned),
    );
    return result === "recorded" || result === "throw";
  }

  function records(node: Node, seen: Set<Node>, observed = false): boolean {
    const inner = wrappedExpression(node);
    if (inner) return records(inner, seen, observed);
    if (node.type === "AwaitExpression") return records(node.argument, seen, true);
    if (
      node.type === "ChainExpression" ||
      node.type === "AssignmentPattern" ||
      ((node.type === "CallExpression" || node.type === "MemberExpression") && node.optional)
    )
      return false;
    if (node.type === "ConditionalExpression") {
      return (
        records(node.test, seen) ||
        (records(node.consequent, seen) && records(node.alternate, seen))
      );
    }
    if (node.type === "CallExpression" && invokes(node.callee, observed, seen)) return true;
    if (
      node.type === "LogicalExpression" ||
      (node.type === "AssignmentExpression" && ["&&=", "||=", "??="].includes(node.operator))
    ) {
      return records(node.left, seen);
    }
    if (isFunction(node) || node.type === "ClassExpression" || node.type === "ClassDeclaration")
      return false;
    return children(node).some((child) => records(child, seen));
  }

  for (const { call, owner } of calls) {
    const mutation = resolveBuilders(call.callee).some(
      (callee) =>
        callee.type === "MemberExpression" &&
        staticName(callee.property, callee.computed) === "mutation" &&
        isSpace(callee.object),
    );
    if (!mutation) continue;
    const door = `${file}:${source.slice(owner.start, owner.end)}`;
    checked.push(door);
    const handler = call.arguments[0];
    if (!handler || !invokes(handler, true)) violations.push(door);
  }
  return { checked, violations };
}
