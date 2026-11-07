import * as ts from "typescript/unstable/ast";
import {
  access,
  analyzedSources,
  binding,
  environmentPath,
  functionScope,
  type GateReport,
  imports,
  memberSyntax,
  mutationTargets,
  normalize,
  productionSource,
  referenceSyntax,
  type SourceAnalysis,
  type Sources,
  sameBinding,
  walk,
} from "./source";

const MODEL_DEFAULTS: ReadonlySet<string> = new Set([
  "anthropic/claude-haiku-5.5",
  "anthropic/claude-sonnet-5.5",
]);

function staticKeyText(
  input: ts.Expression,
  analysis: SourceAnalysis,
  seen: ReadonlySet<ts.Expression> = new Set(),
): string | undefined {
  const expression = normalize(input);
  if (ts.isStringLiteralLikeNode(expression)) return expression.text;
  if (!ts.isIdentifier(expression)) return undefined;
  const origin = binding(expression, analysis);
  if (origin.kind !== "constant" || seen.has(origin.value)) return undefined;
  return staticKeyText(origin.value, analysis, new Set([...seen, origin.value]));
}

function propertyText(name: ts.PropertyName, analysis: SourceAnalysis): string | undefined {
  return ts.isComputedPropertyName(name)
    ? staticKeyText(name.expression, analysis)
    : ts.isIdentifier(name) || ts.isStringLiteralLikeNode(name)
      ? name.text
      : undefined;
}

function discoveryExpression(input: ts.Expression): ts.Expression;
function discoveryExpression(input: ts.Node): ts.Node;
function discoveryExpression(input: ts.Node): ts.Node {
  let expression = normalize(input);
  while (ts.isNonNullExpression(expression)) expression = normalize(expression.expression);
  return expression;
}

function targetName(input: ts.Expression, analysis: SourceAnalysis): string | undefined {
  const expression = discoveryExpression(input);
  if (ts.isIdentifier(expression)) return expression.text;
  return (
    memberSyntax(expression)?.name ??
    (ts.isElementAccessExpression(expression) && expression.argumentExpression
      ? staticKeyText(expression.argumentExpression, analysis)
      : undefined)
  );
}

function isAssignment(node: ts.Node): node is ts.BinaryExpression {
  return (
    ts.isBinaryExpression(node) &&
    node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
    node.operatorToken.kind <= ts.SyntaxKind.LastAssignment
  );
}

function insideGatewayHelper(node: ts.Node): boolean {
  let parent: ts.Node | undefined = node.parent;
  while (parent) {
    if (ts.isFunctionDeclaration(parent) && parent.name?.text === "gatewayOptions") return true;
    if (ts.isArrowFunction(parent) || ts.isFunctionExpression(parent)) {
      let declaration: ts.Node = parent.parent;
      while (normalize(declaration) !== declaration) declaration = declaration.parent;
      return (
        ts.isVariableDeclaration(declaration) &&
        ts.isIdentifier(declaration.name) &&
        declaration.name.text === "gatewayOptions" &&
        declaration.initializer !== undefined &&
        normalize(declaration.initializer) === parent
      );
    }
    if (functionScope(parent) || ts.isSourceFile(parent)) return false;
    parent = parent.parent;
  }
  return false;
}
function literalProperties(value: ts.Expression): readonly ts.PropertyAssignment[] | undefined {
  const expression = normalize(value);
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
function constrainedGateway(body: ts.Node, analysis: SourceAnalysis): boolean {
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
    const gateways = outer?.filter(
      (property) => propertyText(property.name, analysis) === "gateway",
    );
    const gateway = gateways?.length === 1 ? gateways[0] : undefined;
    if (!gateway) return false;
    const properties = literalProperties(gateway.initializer);
    if (!properties) return false;
    const privacy = properties.filter(
      (property) => propertyText(property.name, analysis) === "zeroDataRetention",
    );
    const providers = properties.filter(
      (property) => propertyText(property.name, analysis) === "only",
    );
    const only =
      providers.length === 1 && providers[0] ? normalize(providers[0].initializer) : undefined;
    return (
      privacy.length === 1 &&
      privacy[0] !== undefined &&
      normalize(privacy[0].initializer).kind === ts.SyntaxKind.TrueKeyword &&
      only !== undefined &&
      ts.isArrayLiteralExpression(only) &&
      only.elements.length !== 0 &&
      only.elements.every((element) => {
        const route = normalize(element);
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

function modelSource(path: string): boolean {
  return /^(apps|packages)\//.test(path);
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
  const roots = [...files.keys()].filter((path) => productionSource(path) && modelSource(path));
  const analysis = await analyzedSources(files, roots);
  diagnostics.push(...analysis.diagnostics);
  for (const [path, file] of analysis.files) {
    if (!modelSource(path)) continue;
    const fail = (reason: string) => diagnostics.push(`${path}: ${reason}`);
    const gatewayNames = new Set(["gateway"]);
    const helperNames: ts.Identifier[] = [];
    walk(file, (node) => {
      if (ts.isImportSpecifier(node) && (node.propertyName?.text ?? node.name.text) === "gateway")
        gatewayNames.add(node.name.text);
      if (ts.isFunctionDeclaration(node) && node.name?.text === "gatewayOptions")
        helperNames.push(node.name);
      if (
        ts.isVariableDeclaration(node) &&
        ts.isIdentifier(node.name) &&
        node.name.text === "gatewayOptions"
      )
        helperNames.push(node.name);
    });
    for (const target of mutationTargets(file)) {
      const assigned = referenceSyntax(target);
      if (
        assigned?.path.length === 1 &&
        helperNames.some((name) => sameBinding(name, assigned.root, analysis))
      )
        fail("gatewayOptions must not be reassigned");
    }
    const environmentReceiver = (
      input: ts.Expression,
      seen: ReadonlySet<ts.Expression> = new Set(),
    ): boolean => {
      const expression = normalize(input);
      const path = access(expression);
      if (path && environmentPath(path)) {
        let root = expression;
        while (ts.isPropertyAccessExpression(root) || ts.isElementAccessExpression(root))
          root = normalize(root.expression);
        return ts.isIdentifier(root) && binding(root, analysis).kind === "unbound";
      }
      if (ts.isIdentifier(expression)) {
        const origin = binding(expression, analysis);
        if (origin.kind !== "constant" || seen.has(origin.value)) return false;
        return environmentReceiver(origin.value, new Set([...seen, origin.value]));
      }
      return false;
    };
    const governed = (
      input: ts.Expression,
      seen: ReadonlySet<ts.Expression> = new Set(),
      allowDefault = false,
    ): boolean => {
      const expression = normalize(input);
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
        const origin = binding(expression, analysis);
        if (origin.kind !== "constant" || seen.has(origin.value)) return false;
        return governed(origin.value, new Set([...seen, origin.value]), allowDefault);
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
          while (normalize(parent) !== parent) parent = parent.parent;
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
        const components = referenceSyntax(node.expression)?.path ?? [];
        const factory = components.length === 1 ? components[0] : undefined;
        if (
          factory !== undefined &&
          gatewayNames.has(factory) &&
          (!node.arguments[0] || !governed(node.arguments[0]))
        )
          fail("model selection must use NECH_MODEL_FAST or NECH_MODEL_SMART");
        let callee = normalize(node.expression);
        while (ts.isNonNullExpression(callee)) callee = normalize(callee.expression);
        const tail = memberSyntax(callee);
        let receiver = tail && normalize(tail.receiver);
        while (receiver && ts.isNonNullExpression(receiver))
          receiver = normalize(receiver.expression);
        const family = receiver ? memberSyntax(receiver)?.name : undefined;
        const operation = tail?.name;
        if (
          (family === "files" || family === "batches") &&
          operation !== undefined &&
          ["create", "upload", "retrieve", "list", "delete"].includes(operation)
        )
          fail(
            `refused model API ${components.length === 0 ? `<unknown>.${family}.${operation}` : components.join(".")}`,
          );
      }
      const member =
        (ts.isPropertyAssignment(node) ||
          ts.isShorthandPropertyAssignment(node) ||
          ts.isMethodDeclaration(node) ||
          ts.isGetAccessorDeclaration(node) ||
          ts.isSetAccessorDeclaration(node)) &&
        ts.isObjectLiteralExpression(node.parent)
          ? node
          : undefined;
      const memberName = member ? propertyText(member.name, analysis) : undefined;
      if (member && ts.isComputedPropertyName(member.name) && memberName === undefined) {
        let owner: ts.Node = member.parent.parent;
        while (discoveryExpression(owner) !== owner) owner = owner.parent;
        const containerName =
          ts.isVariableDeclaration(owner) && ts.isIdentifier(owner.name)
            ? owner.name.text
            : ts.isPropertyAssignment(owner)
              ? propertyText(owner.name, analysis)
              : isAssignment(owner)
                ? targetName(owner.left, analysis)
                : undefined;
        if (containerName === "providerOptions")
          fail("providerOptions must use statically known string keys");
      }
      if (member && memberName === "gateway" && !insideGatewayHelper(member)) {
        const value = ts.isPropertyAssignment(member) ? member.initializer : undefined;
        if (
          !(
            value &&
            ts.isCallExpression(value) &&
            value.expression.getText(file) === "gatewayOptions"
          )
        )
          fail("providerOptions.gateway must call gatewayOptions()");
      }
      if (isAssignment(node)) {
        const target = discoveryExpression(node.left);
        if (
          (ts.isPropertyAccessExpression(target) || ts.isElementAccessExpression(target)) &&
          targetName(target.expression, analysis) === "providerOptions"
        ) {
          const key = targetName(target, analysis);
          if (key === undefined && ts.isElementAccessExpression(target))
            fail("providerOptions must use statically known string keys");
          if (
            key === "gateway" &&
            !(
              ts.isCallExpression(node.right) &&
              node.right.expression.getText(file) === "gatewayOptions"
            )
          )
            fail("providerOptions.gateway must call gatewayOptions()");
        }
      }
      if (
        ts.isFunctionDeclaration(node) &&
        node.name?.text === "gatewayOptions" &&
        (!node.body || !constrainedGateway(node.body, analysis))
      )
        fail("gatewayOptions must require zeroDataRetention and permitted Anthropic routes");
      if (
        ts.isVariableDeclaration(node) &&
        ts.isIdentifier(node.name) &&
        node.name.text === "gatewayOptions"
      ) {
        const initializer = node.initializer && normalize(node.initializer);
        if (
          !initializer ||
          !(ts.isArrowFunction(initializer) || ts.isFunctionExpression(initializer)) ||
          !constrainedGateway(initializer.body, analysis)
        )
          fail("gatewayOptions must require zeroDataRetention and permitted Anthropic routes");
      }
      const parts = access(node);
      const key = parts?.at(-1);
      if (key?.startsWith("NECH_MODEL_") && key !== "NECH_MODEL_FAST" && key !== "NECH_MODEL_SMART")
        fail(`unsupported model environment name ${key}`);
    });
  }
  return { diagnostics: [...new Set(diagnostics)], pending: [] };
}
