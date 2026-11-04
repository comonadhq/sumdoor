import * as ts from "typescript/unstable/ast";
import { access, type GateReport, imports, parsedSources, type Sources, walk } from "./source";

function constrainedGateway(body: ts.Node): boolean {
  const returned: ts.Expression[] = [];
  if (ts.isBlock(body))
    walk(body, (node) => {
      if (ts.isReturnStatement(node) && node.expression) returned.push(node.expression);
    });
  else if (ts.isExpression(body)) returned.push(body);
  return (
    returned.length !== 0 &&
    returned.every((value) => {
      let expression = value;
      while (ts.isParenthesizedExpression(expression)) expression = expression.expression;
      if (!ts.isObjectLiteralExpression(expression)) return false;
      const properties = expression.properties.filter(ts.isPropertyAssignment);
      const privacy = properties.find(
        (property) => property.name.getText().replace(/["']/g, "") === "zeroDataRetention",
      );
      const providers = properties.find(
        (property) => property.name.getText().replace(/["']/g, "") === "only",
      );
      return (
        privacy?.initializer.kind === ts.SyntaxKind.TrueKeyword &&
        providers !== undefined &&
        ts.isArrayLiteralExpression(providers.initializer) &&
        providers.initializer.elements.length === 1 &&
        providers.initializer.elements.every(
          (element) => ts.isStringLiteralLikeNode(element) && element.text === "anthropic",
        )
      );
    })
  );
}

export async function checkModels(files: Sources): Promise<GateReport> {
  const diagnostics: string[] = [];
  const parsed = await parsedSources(
    new Map([...files].filter(([path]) => /^(apps|packages)\//.test(path))),
  );
  for (const [path, file] of parsed) {
    const fail = (reason: string) => diagnostics.push(`${path}: ${reason}`);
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
          const permitted = ["anthropic/claude-haiku-5.5", "anthropic/claude-sonnet-5.5"].includes(
            value,
          );
          const context = node.parent.getText(file);
          if (!permitted || !/NECH_MODEL_(FAST|SMART)/.test(context))
            fail(`model id must come from governed environment defaults: ${value}`);
        }
        if (
          /\/v1\/(?:files|messages\/batches)\b|^(?:code_execution|programmatic_tool_calling)(?:_|$)/.test(
            value,
          )
        )
          fail(`refused model API or tool ${value}`);
      }
      if (ts.isCallExpression(node)) {
        const target = access(node.expression)?.join(".") ?? "";
        if (/(?:^|\.)(?:files|batches)\.(?:create|upload|retrieve|list|delete)$/.test(target))
          fail(`refused model API ${target}`);
      }
      if (
        ts.isPropertyAssignment(node) &&
        node.name.getText(file).replace(/["']/g, "") === "gateway"
      ) {
        const parent = node.parent.parent;
        if (
          ts.isPropertyAssignment(parent) &&
          parent.name.getText(file) === "providerOptions" &&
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
        fail("gatewayOptions must require zeroDataRetention and only Anthropic");
      if (
        ts.isVariableDeclaration(node) &&
        ts.isIdentifier(node.name) &&
        node.name.text === "gatewayOptions" &&
        node.initializer &&
        (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer)) &&
        !constrainedGateway(node.initializer.body)
      )
        fail("gatewayOptions must require zeroDataRetention and only Anthropic");
      const parts = access(node);
      const key = parts?.at(-1);
      if (key?.startsWith("NECH_MODEL_") && key !== "NECH_MODEL_FAST" && key !== "NECH_MODEL_SMART")
        fail(`unsupported model environment name ${key}`);
    });
  }
  return { diagnostics: [...new Set(diagnostics)], pending: [] };
}
