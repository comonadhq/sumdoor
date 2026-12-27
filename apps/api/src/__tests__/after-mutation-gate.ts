import ts from "../../../../node_modules/.bun/typescript@5.9.3/node_modules/typescript";

function localChecker(source: ts.SourceFile) {
  const options = { noLib: true, noResolve: true, types: [] };
  const program = ts.createProgram([source.fileName], options, {
    ...ts.createCompilerHost(options),
    getSourceFile: (name) => (name === source.fileName ? source : undefined),
  });
  return program.getTypeChecker();
}

function localBindings(source: ts.SourceFile) {
  let checker: ts.TypeChecker | undefined;

  function resolve(node: ts.Node, seen = new Set<ts.Node>()): ts.Node {
    if (seen.has(node)) return node;
    seen.add(node);
    if (
      ts.isParenthesizedExpression(node) ||
      ts.isAsExpression(node) ||
      ts.isSatisfiesExpression(node)
    ) {
      return resolve(node.expression, seen);
    }
    if (!ts.isIdentifier(node)) return node;
    checker ??= localChecker(source);
    const declaration = checker.getSymbolAtLocation(node)?.declarations?.[0];
    if (!declaration) return node;
    if (ts.isVariableDeclaration(declaration) && declaration.initializer) {
      return resolve(declaration.initializer, seen);
    }
    return declaration;
  }

  return resolve;
}

function functionBody(node: ts.Node) {
  if (ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isArrowFunction(node)) {
    return node.body;
  }
}

export function inspectMutations(file: string, source: string) {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const resolve = localBindings(tree);
  const checked: string[] = [];
  const violations: string[] = [];

  function importedName(node: ts.Node) {
    if (ts.isImportSpecifier(node)) return (node.propertyName ?? node.name).text;
    if (ts.isIdentifier(node)) return node.text;
    if (ts.isPropertyAccessExpression(node) && ts.isNamespaceImport(resolve(node.expression))) {
      return node.name.text;
    }
  }

  function isAfterMutation(node: ts.Node) {
    if (importedName(node) !== "afterMutation") return false;
    const binding = ts.isPropertyAccessExpression(node) ? resolve(node.expression) : node;
    const path = ts.findAncestor(binding, ts.isImportDeclaration)?.moduleSpecifier;
    return path && ts.isStringLiteral(path) && path.text.endsWith("/api/after-mutation");
  }

  function isSpace(expression: ts.Node, seen = new Set<ts.Node>()): boolean {
    const node = resolve(expression);
    if (seen.has(node)) return false;
    seen.add(node);
    const name = importedName(node);
    if (name === "spaceProcedure" || name === "rowScoped") return true;
    if (ts.isPropertyAccessExpression(node)) return isSpace(node.expression, seen);
    if (ts.isCallExpression(node)) {
      if (isSpace(node.expression, seen)) return true;
      return (
        functionBody(resolve(node.expression)) !== undefined &&
        node.arguments.some((argument) => isSpace(argument, seen))
      );
    }
    if (ts.isConditionalExpression(node)) {
      return isSpace(node.whenTrue, seen) || isSpace(node.whenFalse, seen);
    }
    const body = functionBody(node);
    if (!body) return false;
    if (!ts.isBlock(body)) return isSpace(body, seen);
    return body.statements.some(
      (statement) =>
        ts.isReturnStatement(statement) &&
        statement.expression &&
        isSpace(statement.expression, seen),
    );
  }

  function invokes(expression: ts.Node, seen = new Set<ts.Node>()): boolean {
    const node = resolve(expression);
    if (isAfterMutation(node)) return true;
    const body = functionBody(node);
    if (!body || seen.has(node)) return false;
    return outcome(body, new Set(seen).add(node)) === "recorded";
  }

  function outcome(node: ts.Node, seen: Set<ts.Node>): "next" | "exit" | "recorded" {
    if (ts.isBlock(node)) {
      for (const statement of node.statements) {
        const result = outcome(statement, seen);
        if (result !== "next") return result;
      }
      return "next";
    }
    if (ts.isIfStatement(node)) {
      const yes = outcome(node.thenStatement, seen);
      const no = node.elseStatement ? outcome(node.elseStatement, seen) : "next";
      if (node.expression.kind === ts.SyntaxKind.TrueKeyword) return yes;
      if (node.expression.kind === ts.SyntaxKind.FalseKeyword) return no;
      if (yes === "next" || no === "next") return "next";
      return yes === "exit" ? no : yes;
    }
    if (ts.isThrowStatement(node)) return "exit";
    if (ts.isReturnStatement(node)) {
      return node.expression && records(node.expression, seen) ? "recorded" : "exit";
    }
    if (ts.isStatement(node) && !ts.isExpressionStatement(node) && !ts.isVariableStatement(node)) {
      return "next";
    }
    return records(node, seen) ? "recorded" : "next";
  }

  function records(node: ts.Node, seen: Set<ts.Node>): boolean {
    if (ts.isConditionalExpression(node)) {
      return records(node.whenTrue, seen) && records(node.whenFalse, seen);
    }
    if (ts.isCallExpression(node) && invokes(node.expression, seen)) return true;
    if (ts.isFunctionLike(node) || ts.isClassLike(node) || ts.isBinaryExpression(node)) {
      return false;
    }
    return ts.forEachChild(node, (child) => records(child, seen)) ?? false;
  }

  function visit(node: ts.Node) {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === "mutation" &&
      isSpace(node.expression.expression)
    ) {
      const owner = ts.findAncestor(
        node,
        (parent) => ts.isPropertyAssignment(parent) || ts.isVariableDeclaration(parent),
      );
      const name = owner?.name.getText() ?? node.expression.getText();
      const door = `${file}:${name}`;
      checked.push(door);
      const handler = node.arguments[0];
      if (!handler || !invokes(handler)) violations.push(door);
    }
    ts.forEachChild(node, visit);
  }

  visit(tree);
  return { checked, violations };
}
