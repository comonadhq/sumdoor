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

function staticName(key: Node, computed: boolean): string | undefined {
  const inner = wrappedExpression(key);
  if (inner) return staticName(inner, computed);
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
const logicalAssignments = new Set(["&&=", "||=", "??="]);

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
      visitTargets(pattern.left, visit, value);
      visitTargets(pattern.left, visit, pattern.right);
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
    case "ArrayPattern": {
      const array = value && wrappedExpression(value);
      if (array) return visitTargets(pattern, visit, array);
      for (const [index, element] of pattern.elements.entries()) {
        if (!element) continue;
        const part = value?.type === "ArrayExpression" ? value.elements[index] : undefined;
        visitTargets(element, visit, part && part.type !== "SpreadElement" ? part : undefined);
      }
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

function returnedValues(fn: Node): Node[] {
  const body = functionBody(fn);
  if (!body) return [];
  if (body.type !== "BlockStatement") return [body];

  function collect(node: Node): Node[] {
    if (isFunction(node)) return [];
    if (node.type === "ReturnStatement") return node.argument ? [node.argument] : [];
    return children(node).flatMap(collect);
  }

  return collect(body);
}

function localBindings(tree: Node, file: string) {
  const scopes = new Map<Node, Scope>();
  const imports = new Map<Node, string>();
  const writes: { target: Target; value?: Expression }[] = [];
  const blockFunctions: { varScope: Scope; name: string }[] = [];
  const properties = new Map<Node | "api/after-mutation", Map<string | undefined, Set<Node>>>();
  const spreadMembers = new Map<Node, Map<string, Node>>();
  const calls: { call: CallExpression; owner: Node }[] = [];

  function write(target: Target, value?: Expression) {
    writes.push({ target, value });
  }

  function index(node: Node, scope: Scope, owner?: Node, varScope = scope, parent?: Node) {
    if (node.type === "FunctionDeclaration" && node.id) {
      bind(scope, node.id, node);
      if (scope !== varScope) blockFunctions.push({ varScope, name: node.id.name });
    }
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
    } else if (node.type === "ClassExpression" && node.id) {
      scope = { parent: scope, bindings: new Map() };
      bind(scope, node.id, node);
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
    if (node.type === "TSImportEqualsDeclaration" && node.importKind !== "type") {
      bind(scope, node.id, node);
      if (node.moduleReference.type === "TSExternalModuleReference")
        imports.set(node, node.moduleReference.expression.value);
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

  function resolveBuilders(root: Node): Node[] {
    const seen = new Map<Node, Node[]>();
    function follow(node: Node): Node[] {
      const known = seen.get(node);
      if (known) return known;
      seen.set(node, []);
      const values = [...new Set(builderValues(node, follow))];
      seen.set(node, values);
      return values;
    }
    return follow(root);
  }

  function builderValues(node: Node, follow: (value: Node) => Node[]): Node[] {
    const inner = wrappedExpression(node);
    if (inner) return follow(inner);
    if (node.type === "ChainExpression") return follow(node.expression);
    if (node.type === "ConditionalExpression")
      return [...follow(node.consequent), ...follow(node.alternate)];
    if (node.type === "LogicalExpression") return [...follow(node.left), ...follow(node.right)];
    if (node.type === "AssignmentExpression") {
      if (node.operator === "=") return follow(node.right);
      if (logicalAssignments.has(node.operator))
        return [...follow(node.left), ...follow(node.right)];
    }
    if (node.type === "SequenceExpression") {
      const last = node.expressions.at(-1);
      return last ? follow(last) : [];
    }
    if (node.type === "CallExpression") {
      const results = follow(node.callee).flatMap(returnedValues);
      return [node, ...results.flatMap(follow)];
    }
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
      values.push(...(properties.get(propertyOwner(object))?.get(name) ?? []));
      if (object.type !== "ObjectExpression") continue;
      for (const property of [...object.properties].reverse()) {
        if (property.type === "SpreadElement") {
          const members = spreadMembers.get(property) ?? new Map<string, Node>();
          const member = members.get(name) ?? { ...node, object: property.argument };
          members.set(name, member);
          spreadMembers.set(property, members);
          values.push(member);
          continue;
        }
        const key = staticName(property.key, property.computed);
        if (key !== name) continue;
        if (property.kind === "init") values.push(property.value);
        if (property.kind === "get") values.push(...returnedValues(property.value));
        break;
      }
    }
    return [node, ...values.flatMap(follow)];
  }

  function fromModule(node: Node, path: string) {
    const spec = imports.get(node);
    if (!spec?.startsWith("./") && !spec?.startsWith("../")) return false;
    return posix.join(posix.dirname(file), spec).replace(/\.(?:ts|js)$/, "") === path;
  }

  function propertyOwner(object: Node) {
    if (
      (object.type === "CallExpression" || object.type === "TSImportEqualsDeclaration") &&
      fromModule(object, "api/after-mutation")
    )
      return "api/after-mutation";
    return object;
  }

  function importedName(node: Node, path: "trpc/init" | "api/after-mutation") {
    if (node.type === "ImportSpecifier" && fromModule(node, path))
      return node.imported.type === "Identifier" ? node.imported.name : node.imported.value;
    if (path === "trpc/init" && node.type === "Identifier" && !bindingOf(node)) return node.name;
    if (node.type !== "MemberExpression") return;
    const name = staticName(node.property, node.computed);
    if (name === undefined) return;
    const audit = path === "api/after-mutation";
    const objects = audit ? [resolveConstant(node.object)] : resolveBuilders(node.object);
    for (const object of objects) {
      if (
        object.type !== "ImportNamespaceSpecifier" &&
        object.type !== "TSImportEqualsDeclaration" &&
        object.type !== "CallExpression"
      )
        continue;
      if (audit) {
        const members = properties.get(propertyOwner(object));
        if (members?.has(name) || members?.has(undefined)) continue;
      }
      if (fromModule(object, path)) return name;
    }
  }

  index(tree, { bindings: new Map() });
  for (const { varScope, name } of blockFunctions) {
    const binding = varScope.bindings.get(name);
    if (binding) binding.constant = false;
  }
  for (const { call } of calls) {
    const { callee, arguments: args } = call;
    if (
      callee.type !== "Identifier" ||
      callee.name !== "require" ||
      bindingOf(callee) ||
      call.optional ||
      args.length !== 1 ||
      !args[0]
    )
      continue;
    const spec = staticName(args[0], true);
    if (spec !== undefined) imports.set(call, spec);
  }
  for (const { target, value } of writes) {
    if (target.type !== "Identifier") continue;
    const binding = bindingOf(target);
    if (!binding) continue;
    binding.constant = false;
    if (value) binding.values.push(value);
  }
  let changed: boolean;
  do {
    changed = false;
    for (const { target, value } of writes) {
      if (target.type !== "MemberExpression") continue;
      const name = staticName(target.property, target.computed);
      for (const object of resolveBuilders(target.object)) {
        const owner = propertyOwner(object);
        const members = properties.get(owner) ?? new Map<string | undefined, Set<Node>>();
        const values = members.get(name) ?? new Set<Node>();
        if (value && !values.has(value)) {
          values.add(value);
          changed = true;
        }
        members.set(name, values);
        properties.set(owner, members);
      }
    }
  } while (changed);
  return { resolveConstant, resolveBuilders, importedName, calls };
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

function isContextRead(node: Node): boolean {
  if (node.type === "Identifier") return node.name === "ctx";
  return node.type === "MemberExpression" && !node.computed && isContextRead(node.object);
}

function isReadOnlyPreview(handler: Node, guard: Node | undefined): boolean {
  if (!isFunction(handler) || handler.params.length !== 1) return false;
  const param = handler.params[0];
  if (param?.type !== "ObjectPattern" || param.properties.length !== 1) return false;
  const ctx = param.properties[0];
  if (
    ctx?.type !== "Property" ||
    !ctx.shorthand ||
    ctx.value.type !== "Identifier" ||
    ctx.value.name !== "ctx"
  )
    return false;

  if (guard?.type !== "IfStatement" || guard.alternate) return false;
  const { test, consequent } = guard;
  if (
    test.type !== "MemberExpression" ||
    test.object.type !== "Identifier" ||
    test.object.name !== "ctx" ||
    staticName(test.property, test.computed) !== "dryRun"
  )
    return false;
  if (consequent.type !== "ReturnStatement" || consequent.argument?.type !== "ObjectExpression")
    return false;
  return consequent.argument.properties.every((property) =>
    property.type === "SpreadElement"
      ? isContextRead(property.argument)
      : !property.computed && (property.value.type === "Literal" || isContextRead(property.value)),
  );
}

function handlerOutcome(
  body: Node,
  records: (node: Node, returned?: boolean) => boolean,
  door?: Node,
): Outcome {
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
          const final = outcome(node.finalizer, "next", {
            onBreak: jumps.onBreak === "recorded" ? "recorded" : "missing",
            onContinue: jumps.onContinue === "recorded" ? "recorded" : "missing",
          });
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
  const statements = door && isReadOnlyPreview(door, body.body[0]) ? body.body.slice(1) : body.body;
  return sequence(statements, "next", { onBreak: "missing", onContinue: "missing" });
}

export function inspectMutations(file: string, source: string): MutationInspection {
  const parsed = parseSync(file, source);
  if (parsed.errors.length)
    throw new Error(`${file}: ${parsed.errors.map((error) => error.message).join(", ")}`);
  const { resolveConstant, resolveBuilders, importedName, calls } = localBindings(
    parsed.program,
    file,
  );
  const checked: string[] = [];
  const violations: string[] = [];

  function isSpace(expression: Node, seen = new Set<Node>()): boolean {
    return resolveBuilders(expression).some((node) => spaceValue(node, seen));
  }

  function spaceValue(node: Node, seen: Set<Node>): boolean {
    if (seen.has(node)) return false;
    seen.add(node);
    const name = importedName(node, "trpc/init");
    if (name === "spaceProcedure" || name === "rowScoped") return true;
    if (node.type === "MemberExpression") return isSpace(node.object, seen);
    if (node.type === "CallExpression") {
      if (isSpace(node.callee, seen)) return true;
      return (
        resolveBuilders(node.callee).some(functionBody) &&
        node.arguments.some((argument) => isSpace(argument, seen))
      );
    }
    return false;
  }

  function invokes(expression: Node, observed: boolean, seen = new Set<Node>()): boolean {
    const node = resolveConstant(expression);
    if (importedName(node, "api/after-mutation") === "afterMutation") return true;
    if (isFunction(node) && node.async && !observed) return false;
    const body = functionBody(node);
    if (!body || seen.has(node)) return false;
    const active = new Set(seen).add(node);
    const result = handlerOutcome(
      body,
      (child, returned) => records(child, active, observed && returned),
      seen.size === 0 ? node : undefined,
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
        (records(node.consequent, seen, observed) && records(node.alternate, seen, observed))
      );
    }
    if (node.type === "SequenceExpression") {
      return node.expressions.some((part, index) =>
        records(part, seen, observed && index === node.expressions.length - 1),
      );
    }
    if (node.type === "CallExpression" && invokes(node.callee, observed, seen)) return true;
    if (
      node.type === "LogicalExpression" ||
      (node.type === "AssignmentExpression" && logicalAssignments.has(node.operator))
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
