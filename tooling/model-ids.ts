import * as ts from "typescript/unstable/ast";
import { access, type GateReport, imports, parsedSources, type Sources, walk } from "./source";

const MODEL_DEFAULTS: ReadonlySet<string> = new Set([
  "anthropic/claude-haiku-5.5",
  "anthropic/claude-sonnet-5.5",
]);
function unwrap(value: ts.Expression): ts.Expression {
  let result = value;
  while (
    ts.isParenthesizedExpression(result) ||
    ts.isAsExpression(result) ||
    ts.isSatisfiesExpression(result)
  )
    result = result.expression;
  return result;
}

type ModelBinding =
  | { readonly kind: "constant"; readonly value: ts.Expression }
  | { readonly kind: "opaque" };
function functionScope(node: ts.Node): boolean {
  return (
    ts.isFunctionDeclaration(node) ||
    ts.isFunctionExpression(node) ||
    ts.isArrowFunction(node) ||
    ts.isMethodDeclaration(node) ||
    ts.isConstructorDeclaration(node) ||
    ts.isGetAccessorDeclaration(node) ||
    ts.isSetAccessorDeclaration(node)
  );
}
function bindingNames(node: ts.Node | undefined): readonly string[] {
  if (!node) return [];
  if (ts.isIdentifier(node)) return [node.text];
  if (ts.isObjectBindingPattern(node) || ts.isArrayBindingPattern(node))
    return node.elements.flatMap((element) =>
      ts.isBindingElement(element) ? bindingNames(element.name) : [],
    );
  return [];
}
function modelBindings(
  file: ts.SourceFile,
): ReadonlyMap<ts.Node, ReadonlyMap<string, ModelBinding>> {
  const scopes = new Map<ts.Node, Map<string, ModelBinding>>();
  const save = (scope: ts.Node, names: readonly string[], value: ModelBinding) => {
    let values = scopes.get(scope);
    if (!values) {
      values = new Map();
      scopes.set(scope, values);
    }
    for (const name of names) values.set(name, value);
  };
  const owner = (node: ts.Node, lexical: boolean): ts.Node => {
    let scope: ts.Node | undefined = node.parent;
    while (scope) {
      if (
        ts.isSourceFile(scope) ||
        (lexical &&
          (ts.isBlock(scope) ||
            ts.isForStatement(scope) ||
            ts.isForOfStatement(scope) ||
            ts.isForInStatement(scope) ||
            ts.isCaseBlock(scope))) ||
        (!lexical && functionScope(scope))
      )
        return scope;
      scope = scope.parent;
    }
    return file;
  };
  walk(file, (node) => {
    if (ts.isImportClause(node) && node.name) save(file, [node.name.text], { kind: "opaque" });
    if (ts.isImportSpecifier(node) || ts.isNamespaceImport(node))
      save(file, [node.name.text], { kind: "opaque" });
    if (ts.isClassDeclaration(node) && node.name)
      save(owner(node, true), [node.name.text], { kind: "opaque" });
    if (ts.isParameterDeclaration(node))
      save(node.parent, bindingNames(node.name), { kind: "opaque" });
    if (ts.isVariableDeclaration(node)) {
      const list = node.parent;
      const lexical =
        ts.isVariableDeclarationList(list) &&
        (list.flags & (ts.NodeFlags.Const | ts.NodeFlags.Let)) !== 0;
      const scope = ts.isCatchClause(list) ? list : owner(node, lexical);
      const value: ModelBinding =
        ts.isVariableDeclarationList(list) &&
        (list.flags & ts.NodeFlags.Const) !== 0 &&
        ts.isIdentifier(node.name) &&
        node.initializer
          ? { kind: "constant", value: node.initializer }
          : { kind: "opaque" };
      save(scope, bindingNames(node.name), value);
    }
    if (ts.isFunctionDeclaration(node) && node.name)
      save(owner(node, true), [node.name.text], { kind: "opaque" });
    if (ts.isFunctionExpression(node) && node.name)
      save(node, [node.name.text], { kind: "opaque" });
  });
  return scopes;
}
function bindingAt(
  name: string,
  at: ts.Node,
  scopes: ReadonlyMap<ts.Node, ReadonlyMap<string, ModelBinding>>,
): ModelBinding | undefined {
  let scope: ts.Node | undefined = at;
  while (scope) {
    const value = scopes.get(scope)?.get(name);
    if (value || ts.isSourceFile(scope)) return value;
    scope = scope.parent;
  }
  return undefined;
}

function propertyText(name: ts.PropertyName): string | undefined {
  return ts.isIdentifier(name) || ts.isStringLiteralLikeNode(name) ? name.text : undefined;
}

function insideGatewayHelper(node: ts.Node): boolean {
  let parent: ts.Node | undefined = node.parent;
  while (parent) {
    if (ts.isFunctionDeclaration(parent) && parent.name?.text === "gatewayOptions") return true;
    if (
      (ts.isArrowFunction(parent) || ts.isFunctionExpression(parent)) &&
      ts.isVariableDeclaration(parent.parent) &&
      ts.isIdentifier(parent.parent.name) &&
      parent.parent.name.text === "gatewayOptions"
    )
      return true;
    if (functionScope(parent) || ts.isSourceFile(parent)) return false;
    parent = parent.parent;
  }
  return false;
}
function literalProperties(value: ts.Expression): readonly ts.PropertyAssignment[] | undefined {
  const expression = unwrap(value);
  if (
    !ts.isObjectLiteralExpression(expression) ||
    expression.properties.some(
      (property) =>
        ts.isSpreadAssignment(property) ||
        (property.name && ts.isComputedPropertyName(property.name)),
    )
  )
    return undefined;
  const properties = expression.properties.filter(ts.isPropertyAssignment);
  return properties.length === expression.properties.length ? properties : undefined;
}
function constrainedGateway(body: ts.Node): boolean {
  const owner = body.parent;
  if (
    (ts.isFunctionDeclaration(owner) ||
      ts.isFunctionExpression(owner) ||
      ts.isArrowFunction(owner)) &&
    (owner.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.AsyncKeyword) ||
      (!ts.isArrowFunction(owner) && owner.asteriskToken !== undefined))
  )
    return false;
  const constrained = (value: ts.Expression): boolean => {
    const outer = literalProperties(value);
    const gateways = outer?.filter((property) => propertyText(property.name) === "gateway");
    const gateway = gateways?.length === 1 ? gateways[0] : undefined;
    if (!gateway) return false;
    const properties = literalProperties(gateway.initializer);
    if (!properties) return false;
    const privacy = properties.filter(
      (property) => propertyText(property.name) === "zeroDataRetention",
    );
    const providers = properties.filter((property) => propertyText(property.name) === "only");
    const only =
      providers.length === 1 && providers[0] ? unwrap(providers[0].initializer) : undefined;
    return (
      privacy.length === 1 &&
      privacy[0] !== undefined &&
      unwrap(privacy[0].initializer).kind === ts.SyntaxKind.TrueKeyword &&
      only !== undefined &&
      ts.isArrayLiteralExpression(only) &&
      only.elements.length !== 0 &&
      only.elements.every((element) => {
        const route = unwrap(element);
        return (
          ts.isStringLiteralLikeNode(route) &&
          ["anthropic", "claudeaws"].some((allowed) => allowed === route.text)
        );
      })
    );
  };
  if (!ts.isBlock(body)) return ts.isExpression(body) && constrained(body);
  const completion = (
    statements: readonly ts.Statement[],
  ): { valid: boolean; falls: boolean; returns: boolean } => {
    let falls = true;
    let valid = true;
    let returns = false;
    for (const statement of statements) {
      if (!falls) break;
      if (ts.isReturnStatement(statement)) {
        valid = valid && statement.expression !== undefined && constrained(statement.expression);
        returns = true;
        falls = false;
      } else if (ts.isThrowStatement(statement)) falls = false;
      else if (ts.isIfStatement(statement)) {
        const yes = completion([statement.thenStatement]);
        const no = statement.elseStatement
          ? completion([statement.elseStatement])
          : { valid: true, falls: true, returns: false };
        valid = valid && yes.valid && no.valid;
        falls = yes.falls || no.falls;
        returns = returns || yes.returns || no.returns;
      } else if (ts.isBlock(statement)) {
        const nested = completion(statement.statements);
        valid = valid && nested.valid;
        falls = nested.falls;
        returns = returns || nested.returns;
      } else if (
        !ts.isVariableStatement(statement) &&
        !ts.isExpressionStatement(statement) &&
        !ts.isFunctionDeclaration(statement) &&
        !ts.isEmptyStatement(statement)
      )
        valid = false;
    }
    return { valid, falls, returns };
  };
  const result = completion(body.statements);
  return result.valid && !result.falls && result.returns;
}

export async function checkModels(files: Sources): Promise<GateReport> {
  const diagnostics: string[] = [];
  for (const [path, text] of files) {
    if (!/^(?:apps|packages|\.github)\//.test(path) || !/\.(toml|json|ya?ml)$/.test(path)) continue;
    const decoded: unknown = path.endsWith(".toml")
      ? Bun.TOML.parse(text)
      : path.endsWith(".json")
        ? JSON.parse(text)
        : Bun.YAML.parse(text);
    const inspect = (value: unknown) => {
      if (
        typeof value === "string" &&
        /claude-[a-z0-9-]*-\d{8}\b|claude-(?:fable|mythos)-|claude-(?:3|opus-4|sonnet-4|haiku-4)\b/.test(
          value,
        )
      )
        diagnostics.push(`${path}: refused model id ${value}`);
      else if (Array.isArray(value)) for (const item of value) inspect(item);
      else if (typeof value === "object" && value !== null)
        for (const item of Object.values(value)) inspect(item);
    };
    inspect(decoded);
  }
  const parsed = await parsedSources(
    new Map([...files].filter(([path]) => /^(apps|packages)\//.test(path))),
  );
  for (const [path, file] of parsed) {
    const fail = (reason: string) => diagnostics.push(`${path}: ${reason}`);
    const gatewayNames = new Set(["gateway"]);
    walk(file, (node) => {
      if (ts.isImportSpecifier(node) && (node.propertyName?.text ?? node.name.text) === "gateway")
        gatewayNames.add(node.name.text);
    });
    const bindings = modelBindings(file);
    const environmentReceiver = (
      input: ts.Expression,
      seen: ReadonlySet<ts.Expression> = new Set(),
    ): boolean => {
      const expression = unwrap(input);
      const path = access(expression);
      if (path && /^(?:(?:globalThis\.)?(?:process|Bun))\.env$/.test(path.join("."))) {
        const root = path[0];
        return root !== undefined && bindingAt(root, expression, bindings) === undefined;
      }
      if (ts.isIdentifier(expression)) {
        const binding = bindingAt(expression.text, expression, bindings);
        if (binding?.kind !== "constant" || seen.has(binding.value)) return false;
        return environmentReceiver(binding.value, new Set([...seen, binding.value]));
      }
      return false;
    };
    const governed = (
      input: ts.Expression,
      seen: ReadonlySet<ts.Expression> = new Set(),
      allowDefault = false,
    ): boolean => {
      const expression = unwrap(input);
      if (
        allowDefault &&
        ts.isStringLiteralLikeNode(expression) &&
        MODEL_DEFAULTS.has(expression.text)
      )
        return true;
      const path = access(expression);
      if (
        path &&
        /^NECH_MODEL_(FAST|SMART)$/.test(path.at(-1) ?? "") &&
        (ts.isPropertyAccessExpression(expression) || ts.isElementAccessExpression(expression)) &&
        environmentReceiver(expression.expression)
      )
        return true;
      if (
        ts.isBinaryExpression(expression) &&
        expression.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken
      )
        return (
          governed(expression.left, seen, allowDefault) && governed(expression.right, seen, true)
        );
      if (ts.isIdentifier(expression)) {
        const binding = bindingAt(expression.text, expression, bindings);
        if (!binding || binding.kind === "opaque" || seen.has(binding.value)) return false;
        return governed(binding.value, new Set([...seen, binding.value]), allowDefault);
      }
      return false;
    };
    for (const name of imports(file))
      if (/^(?:@anthropic-ai\/sdk|@ai-sdk\/(?:anthropic|openai|google|mistral))$/.test(name))
        fail(`direct model provider ${name}`);
    walk(file, (node) => {
      if (ts.isStringLiteralLikeNode(node)) {
        const value = node.text;
        if (
          /claude-[a-z0-9-]*-\d{8}\b|claude-(?:fable|mythos)-|claude-(?:3|opus-4|sonnet-4|haiku-4)\b/.test(
            value,
          )
        )
          fail(`refused model id ${value}`);
        else if (/^(?:anthropic\/)?claude-/.test(value)) {
          const permitted = MODEL_DEFAULTS.has(value);
          let parent = node.parent;
          while (
            ts.isParenthesizedExpression(parent) ||
            ts.isAsExpression(parent) ||
            ts.isSatisfiesExpression(parent)
          )
            parent = parent.parent;
          const context = parent.getText(file);
          if (!permitted || !/NECH_MODEL_(FAST|SMART)/.test(context))
            fail(`model id must come from governed environment defaults: ${value}`);
        }
        if (
          /\/v1\/(?:files|messages\/batches)\b|(?:^|_)(?:code_execution|programmatic_tool_calling)(?:_|$)/.test(
            value,
          )
        )
          fail(`refused model API or tool ${value}`);
      }
      if (ts.isCallExpression(node)) {
        const target = access(node.expression)?.join(".") ?? "";
        if (gatewayNames.has(target) && (!node.arguments[0] || !governed(node.arguments[0])))
          fail("model selection must use NECH_MODEL_FAST or NECH_MODEL_SMART");
        if (/(?:^|\.)(?:files|batches)\.(?:create|upload|retrieve|list|delete)$/.test(target))
          fail(`refused model API ${target}`);
      }
      if (
        ts.isPropertyAssignment(node) &&
        propertyText(node.name) === "gateway" &&
        !insideGatewayHelper(node)
      ) {
        if (
          !(
            ts.isCallExpression(node.initializer) &&
            node.initializer.expression.getText(file) === "gatewayOptions"
          )
        )
          fail("providerOptions.gateway must call gatewayOptions()");
      }
      if (
        ts.isBinaryExpression(node) &&
        access(node.left)?.slice(-2).join(".") === "providerOptions.gateway" &&
        !(
          ts.isCallExpression(node.right) &&
          node.right.expression.getText(file) === "gatewayOptions"
        )
      )
        fail("providerOptions.gateway must call gatewayOptions()");
      if (
        ts.isFunctionDeclaration(node) &&
        node.name?.text === "gatewayOptions" &&
        (!node.body || !constrainedGateway(node.body))
      )
        fail("gatewayOptions must require zeroDataRetention and permitted Anthropic routes");
      if (
        ts.isVariableDeclaration(node) &&
        ts.isIdentifier(node.name) &&
        node.name.text === "gatewayOptions" &&
        node.initializer &&
        (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer)) &&
        !constrainedGateway(node.initializer.body)
      )
        fail("gatewayOptions must require zeroDataRetention and permitted Anthropic routes");
      const parts = access(node);
      const key = parts?.at(-1);
      if (key?.startsWith("NECH_MODEL_") && key !== "NECH_MODEL_FAST" && key !== "NECH_MODEL_SMART")
        fail(`unsupported model environment name ${key}`);
    });
  }
  return { diagnostics: [...new Set(diagnostics)], pending: [] };
}
