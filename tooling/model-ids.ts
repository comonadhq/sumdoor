import { lstatSync, readFileSync } from "node:fs";
import { extname, join } from "node:path";

import { parseSync } from "oxc-parser";

import { listFiles, REPO_ROOT } from "./never-name";

export type Source = { readonly path: string; readonly text: string };
export type ModelIdsReport = {
  readonly calls: readonly string[];
  readonly problems: readonly string[];
};

type AstNode = { readonly type: string; readonly start: number; readonly [key: string]: unknown };
type Finding = { readonly at: number; readonly message: string };
type Bindings = {
  readonly sdkNames: ReadonlyMap<string, string>;
  readonly sdkNamespaces: ReadonlySet<string>;
  readonly seamNames: ReadonlySet<string>;
  readonly anthropicNames: ReadonlyMap<string, string | null>;
};

// Source: D36 and docs/DEPLOYMENT.md §1, in the spelling of the Gateway.
export const GATEWAY_MODEL_IDS: ReadonlySet<string> = new Set([
  "anthropic/claude-haiku-5.5",
  "anthropic/claude-sonnet-5.5",
]);

export const MODEL_CALLS: ReadonlySet<string> = new Set([
  "Experimental_Agent",
  "ToolLoopAgent",
  "embed",
  "embedMany",
  "experimental_decide",
  "experimental_evaluate",
  "experimental_extract",
  "experimental_generateSpeech",
  "experimental_generateVideo",
  "experimental_startVideo",
  "experimental_streamLanguageModelCall",
  "experimental_streamSpeech",
  "experimental_streamTextLowMemory",
  "experimental_streamTranscribe",
  "experimental_streamTranslate",
  "experimental_transcribe",
  "extractSummary",
  "generateImage",
  "generateObject",
  "generateSpeech",
  "generateText",
  "rerank",
  "streamObject",
  "streamSpeechTranslation",
  "streamText",
  "streamTranscription",
  "transcribe",
]);

export const REFUSED_SDK_NAMES: ReadonlyMap<string, string> = new Map([
  ["createGateway", "reaches the Gateway provider outside @sumdoor/llm/gateway (DS-179)"],
  ["gateway", "reaches the Gateway provider outside @sumdoor/llm/gateway (DS-179)"],
  ["Experimental_AbstractRealtimeSession", "takes no gatewayOptions() (DS-179)"],
  ["experimental_connectRealtime", "takes no gatewayOptions() (DS-179)"],
  ["experimental_cancelBatch", "uses Batches (DZ-81)"],
  ["experimental_getBatchResults", "uses Batches (DZ-81)"],
  ["experimental_getBatchStatus", "uses Batches (DZ-81)"],
  ["experimental_listBatches", "uses Batches (DZ-81)"],
  ["experimental_startBatch", "uses Batches (DZ-81)"],
  ["uploadFile", "uses the Files API (DZ-81)"],
  ["uploadSkill", "uses the Files API (DZ-81)"],
]);

const AGENT_NAMES: ReadonlySet<string> = new Set(["Agent", "Experimental_Agent", "ToolLoopAgent"]);

const AGENT_METHODS: ReadonlySet<string> = new Set(["generate", "stream"]);

const CHANGES_OPTIONS = "can change the options of a call outside @sumdoor/llm/gateway (DS-179)";

export const SEAM_ONLY_SDK_NAMES: ReadonlySet<string> = new Set([
  "createProviderRegistry",
  "experimental_createProviderRegistry",
  "wrapEmbeddingModel",
  "wrapImageModel",
  "wrapLanguageModel",
  "wrapProvider",
]);

const SDK_PACKAGES_WITHOUT_MODELS: ReadonlySet<string> = new Set([
  "@ai-sdk/mcp",
  "@ai-sdk/provider",
  "@ai-sdk/provider-utils",
  "@ai-sdk/react",
]);

type RefusedPattern = readonly [RegExp, string];

const ANTHROPIC_FILES_PATH: RefusedPattern = [/\bv1\/files\b/g, "uses the Files API (DZ-81)"];

const MODEL_HOSTS: RefusedPattern = [
  /\bai-gateway\.vercel\.sh\b|\bapi\.anthropic\.com\b/g,
  "is a model host: call it through @sumdoor/llm/gateway (DS-179)",
];

const REFUSED_TEXT: readonly RefusedPattern[] = [
  [/\bmessages\/batches\b|\bmessage-batches-\d{4}/g, "uses Batches (DZ-81)"],
  [/\bfiles-api-\d{4}/g, "uses the Files API (DZ-81)"],
  [/\bcode[-_]execution[-_]\d{4,}|\bcodeExecution_\d{4,}/g, "uses code execution (DZ-81)"],
];

const NAMES_ANTHROPIC_BASE =
  /anthropic\.com|anthropic\w*(?:url|base|host|origin)|anthropic[^\s"'`]*\/v1\/files/i;

const PROVIDER_OUTSIDE_AI_SDK_SCOPE = /^@(?:anthropic-ai|openrouter)\/|ai-sdk-provider/;

const MODEL_ID =
  /\banthropic\/claude-[a-z0-9._@:-]+|(?:[a-z0-9]+[./])?claude-(?:v?\d|instant|haiku|sonnet|opus|fable|mythos|[a-z0-9-]*-\d{8})[a-z0-9._@:-]*/gi;

const GATEWAY_SDK = "@ai-sdk/gateway";
const ANTHROPIC_SDK = "@ai-sdk/anthropic";
const GATEWAY_MODULE = "packages/llm/src/gateway.ts";
const OPTIONS_MODULE = "packages/llm/src/gateway-options.ts";
const LLM_PACKAGE = "packages/llm/";
const LLM_SOURCE = "packages/llm/src/";
const SELF: ReadonlySet<string> = new Set(["tooling/model-ids.ts", "tooling/model-ids.test.ts"]);
const UNREAD_ROOTS = ["docs/", "formal/", ".astack/", ".claude/"] as const;
const UNREAD_EXTENSIONS: ReadonlySet<string> = new Set([".lock", ".md", ".mdx"]);
const CODE = /\.(?:[cm]?[jt]s|[jt]sx)$/;
const TEST_FILE = /\.(?:test|spec)\.(?:[cm]?[jt]s|[jt]sx)$/;
const MENTIONS_MODEL_CODE =
  /["'`]ai(?:\/[^"'`]*)?["'`]|@ai-sdk\/|@anthropic-ai\/|@openrouter\/|ai-sdk-provider|zeroDataRetention|providerOptions|doGenerate|doStream/;

const isNode = (value: unknown): value is AstNode =>
  typeof value === "object" && value !== null && "type" in value && typeof value.type === "string";

const nodes = (value: unknown): readonly AstNode[] =>
  Array.isArray(value) ? value.filter(isNode) : [];

const packageOf = (source: string): string =>
  source
    .split("/")
    .slice(0, source.startsWith("@") ? 2 : 1)
    .join("/");

const matches = (source: string, name: string): boolean =>
  source === name || source.startsWith(`${name}/`);

const TS_VALUE_WRAPPERS: ReadonlySet<string> = new Set([
  "TSAsExpression",
  "TSInstantiationExpression",
  "TSNonNullExpression",
  "TSSatisfiesExpression",
  "TSTypeAssertion",
  "ParenthesizedExpression",
  "ChainExpression",
]);

const KEYED_MEMBERS: ReadonlySet<string> = new Set([
  "AccessorProperty",
  "MethodDefinition",
  "Property",
  "PropertyDefinition",
]);

function unwrap(value: unknown): AstNode | null {
  let node = isNode(value) ? value : null;
  while (node !== null && TS_VALUE_WRAPPERS.has(node.type)) {
    node = isNode(node.expression) ? node.expression : null;
  }
  return node;
}

function nameOf(value: unknown): string | null {
  const node = unwrap(value);
  return node?.type === "Identifier" && typeof node.name === "string" ? node.name : null;
}

function textOf(value: unknown): string | null {
  const node = unwrap(value);
  if (node?.type === "Literal" && typeof node.value === "string") return node.value;
  if (node?.type !== "TemplateLiteral" || nodes(node.expressions).length > 0) return null;
  const quasi = nodes(node.quasis)[0]?.value;
  return typeof quasi === "object" && quasi !== null && "cooked" in quasi
    ? String(quasi.cooked)
    : null;
}

const keyOf = (node: AstNode, key: "key" | "property"): string | null =>
  node.computed === true ? textOf(node[key]) : (nameOf(node[key]) ?? textOf(node[key]));

function walk(
  value: unknown,
  visit: (node: AstNode, parent: AstNode | null, key: string) => void,
  parent: AstNode | null = null,
  parentKey = "",
): void {
  if (Array.isArray(value)) {
    for (const item of value) walk(item, visit, parent, parentKey);
    return;
  }
  if (!isNode(value)) return;
  visit(value, parent, parentKey);
  for (const [key, child] of Object.entries(value)) walk(child, visit, value, key);
}

function importBindings(path: string, program: unknown): Bindings {
  const sdkNames = new Map<string, string>();
  const sdkNamespaces = new Set<string>();
  const seamNames = new Set<string>();
  const anthropicNames = new Map<string, string | null>();
  walk(program, (node) => {
    if (node.type !== "ImportDeclaration" || node.importKind === "type") return;
    const from = textOf(node.source) ?? "";
    const isSeam =
      from === "@sumdoor/llm" || (path.startsWith(LLM_SOURCE) && from === "./gateway-options");
    for (const specifier of nodes(node.specifiers)) {
      const local = nameOf(specifier.local);
      if (local === null || specifier.importKind === "type") continue;
      const imported = nameOf(specifier.imported) ?? textOf(specifier.imported);
      if (matches(from, "ai")) {
        if (imported === null) sdkNamespaces.add(local);
        else sdkNames.set(local, imported);
      }
      if (matches(from, ANTHROPIC_SDK)) anthropicNames.set(local, imported);
      if (isSeam && imported === "gatewayOptions") seamNames.add(local);
    }
  });
  return { sdkNames, sdkNamespaces, seamNames, anthropicNames };
}

function canCallAgent(text: string, statements: unknown): boolean {
  return (
    /\bproviderOptions\b/.test(text) ||
    nodes(statements)
      .filter(
        ({ type, source }) => type === "ImportDeclaration" && matches(textOf(source) ?? "", "ai"),
      )
      .flatMap(({ specifiers }) => nodes(specifiers))
      .some(({ imported }) => {
        const name = nameOf(imported) ?? textOf(imported);
        return name === null || AGENT_NAMES.has(name);
      })
  );
}

function isSeamCall(value: unknown, { seamNames }: Bindings): boolean {
  const node = unwrap(value);
  return node?.type === "CallExpression" && seamNames.has(nameOf(node.callee) ?? "");
}

function isSeamGateway(value: unknown, bindings: Bindings): boolean {
  const node = unwrap(value);
  return (
    node?.type === "MemberExpression" &&
    keyOf(node, "property") === "gateway" &&
    isSeamCall(node.object, bindings)
  );
}

function branches(value: unknown): readonly (AstNode | null)[] {
  const node = unwrap(value);
  if (node?.type === "ConditionalExpression") {
    return [...branches(node.consequent), ...branches(node.alternate)];
  }
  if (node?.type === "LogicalExpression") return [...branches(node.left), ...branches(node.right)];
  return [node];
}

function takesSeamGateway(providerOptions: unknown, bindings: Bindings): boolean {
  if (isSeamCall(providerOptions, bindings)) return true;
  const node = unwrap(providerOptions);
  if (node?.type !== "ObjectExpression") return false;
  return nodes(node.properties).reduce((taken, property) => {
    if (property.type === "SpreadElement") return isSeamCall(property.argument, bindings);
    const key = keyOf(property, "key");
    if (key === "gateway") return isSeamGateway(property.value, bindings);
    return key === null ? false : taken;
  }, false);
}

function returnedValues(body: unknown): readonly unknown[] {
  if (Array.isArray(body)) return body.flatMap(returnedValues);
  if (!isNode(body) || /Function|^Class/.test(body.type)) return [];
  if (body.type === "ReturnStatement") return [body.argument];
  return Object.values(body).flatMap(returnedValues);
}

function hookResults(fn: AstNode): readonly (AstNode | null)[] {
  const returned = fn.expression === true ? [fn.body] : returnedValues(fn.body);
  return returned.flatMap(branches);
}

function ownInputNames(fn: AstNode): ReadonlySet<string> {
  const input = nodes(fn.params)[0];
  const rest =
    input?.type === "ObjectPattern"
      ? nodes(input.properties).filter(({ type }) => type === "RestElement")
      : [];
  const names = [nameOf(input), ...rest.map(({ argument }) => nameOf(argument))];
  return new Set(names.filter((name) => name !== null));
}

function hookKeepsSeamGateway(hook: unknown, merges: boolean, bindings: Bindings): boolean {
  const fn = unwrap(hook);
  if (fn?.type !== "ArrowFunctionExpression" && fn?.type !== "FunctionExpression") return false;
  const spreadable = merges ? new Set<string>() : ownInputNames(fn);
  return hookResults(fn).every((value) => {
    if (value === null || nameOf(value) === "undefined") return true;
    return (
      value.type === "ObjectExpression" &&
      optionsKeepSeamGateway(value, { initial: merges, spreadable }, bindings)
    );
  });
}

type OptionRules = { readonly initial: boolean; readonly spreadable: ReadonlySet<string> };

function optionsKeepSeamGateway(
  options: AstNode,
  { initial, spreadable }: OptionRules,
  bindings: Bindings,
): boolean {
  let kept = initial;
  for (const property of nodes(options.properties)) {
    if (property.type === "SpreadElement") {
      if (!spreadable.has(nameOf(property.argument) ?? "")) return false;
      kept = initial;
      continue;
    }
    const key = keyOf(property, "key");
    if (key === null) return false;
    if (key === "providerOptions") kept = takesSeamGateway(property.value, bindings);
    const isHook = key === "prepareCall" || key === "prepareStep";
    if (isHook && !hookKeepsSeamGateway(property.value, key === "prepareStep", bindings)) {
      return false;
    }
  }
  return kept;
}

function callTakesSeamGateway(call: AstNode, bindings: Bindings): boolean {
  const options = unwrap(nodes(call.arguments)[0]);
  const rules: OptionRules = { initial: false, spreadable: new Set() };
  return options?.type === "ObjectExpression" && optionsKeepSeamGateway(options, rules, bindings);
}

function modelValues(options: AstNode | null): readonly unknown[] {
  if (options?.type !== "ObjectExpression") return [];
  return nodes(options.properties).flatMap((property) => {
    const key = keyOf(property, "key");
    if (key === "model") return [property.value];
    const hook = key === "prepareCall" || key === "prepareStep" ? unwrap(property.value) : null;
    return hook === null ? [] : hookResults(hook).flatMap(modelValues);
  });
}

const isTextOrEnv = (node: AstNode | null): boolean =>
  textOf(node) !== null ||
  node?.type === "TemplateLiteral" ||
  node?.type === "BinaryExpression" ||
  (node?.type === "MemberExpression" && assignedName(node.object) === "env");

const takesModelAsText = (call: AstNode): boolean =>
  modelValues(unwrap(nodes(call.arguments)[0]))
    .flatMap(branches)
    .some(isTextOrEnv);

function agentCallKeepsSeamGateway(call: AstNode, bindings: Bindings): boolean {
  const [first] = nodes(call.arguments);
  if (first === undefined) return true;
  const options = unwrap(first);
  const rules: OptionRules = { initial: true, spreadable: new Set() };
  return options?.type === "ObjectExpression" && optionsKeepSeamGateway(options, rules, bindings);
}

const isCallee = (parent: AstNode | null, key: string): boolean =>
  key === "callee" && (parent?.type === "CallExpression" || parent?.type === "NewExpression");

const isTypePosition = (parent: AstNode | null): boolean =>
  parent !== null && parent.type.startsWith("TS") && !TS_VALUE_WRAPPERS.has(parent.type);

function isReference(parent: AstNode | null, key: string): boolean {
  if (parent === null || isTypePosition(parent)) return false;
  if (parent.type.startsWith("Import") && parent.type !== "ImportExpression") return false;
  if (parent.type === "MemberExpression" && key === "property") return parent.computed === true;
  if (KEYED_MEMBERS.has(parent.type) && key === "key") return parent.computed === true;
  return true;
}

function moduleFindings(path: string, node: AstNode): readonly Finding[] {
  const isRequire = node.type === "CallExpression" && nameOf(node.callee) === "require";
  const isStatic = node.type === "ImportDeclaration";
  const isExport = node.type === "ExportNamedDeclaration" || node.type === "ExportAllDeclaration";
  const isDynamic = node.type === "ImportExpression" || isRequire;
  const isTypeImport = node.type === "TSImportType";
  if (!isStatic && !isExport && !isDynamic && !isTypeImport) return [];
  const from = textOf(isRequire ? nodes(node.arguments)[0] : node.source);
  if (from === null) return [];
  if (matches(from, GATEWAY_SDK) && path !== GATEWAY_MODULE) {
    return [
      { at: node.start, message: `imports ${GATEWAY_SDK} outside @sumdoor/llm/gateway (DS-179)` },
    ];
  }
  const sdkPackage = packageOf(from);
  const skipsGateway =
    PROVIDER_OUTSIDE_AI_SDK_SCOPE.test(sdkPackage) ||
    (sdkPackage === ANTHROPIC_SDK
      ? !isStatic
      : sdkPackage.startsWith("@ai-sdk/") &&
        sdkPackage !== GATEWAY_SDK &&
        !SDK_PACKAGES_WITHOUT_MODELS.has(sdkPackage));
  if (skipsGateway) {
    return [{ at: node.start, message: `imports ${sdkPackage}, which skips the Gateway (D36)` }];
  }
  const specifiers = nodes(node.specifiers);
  const exportsTypesOnly =
    node.exportKind === "type" ||
    (specifiers.length > 0 && specifiers.every(({ exportKind }) => exportKind === "type"));
  if (matches(from, "ai") && (isDynamic || (isExport && !exportsTypesOnly))) {
    return [{ at: node.start, message: 'hides the calls of "ai": use a static import (DS-179)' }];
  }
  return [];
}

function sdkNameFindings(
  name: string,
  at: number,
  call: AstNode | null,
  bindings: Bindings,
): readonly Finding[] {
  const refused = REFUSED_SDK_NAMES.get(name);
  if (refused !== undefined) return [{ at, message: `${name} ${refused}` }];
  if (!MODEL_CALLS.has(name)) return [];
  if (call === null) {
    return [{ at, message: `${name} is passed as a value: call it directly (DS-179)` }];
  }
  const messages = [
    ...(callTakesSeamGateway(call, bindings)
      ? []
      : [`${name} takes no gateway key from gatewayOptions() (DS-179)`]),
    ...(takesModelAsText(call)
      ? [`${name} takes a model id as text: use the handle of gatewayModel() (DS-179)`]
      : []),
  ];
  return messages.map((message) => ({ at, message }));
}

function assignedName(target: unknown): string | null {
  const node = unwrap(target);
  return node?.type === "MemberExpression" ? keyOf(node, "property") : nameOf(node);
}

function namedValue(node: AstNode): { readonly name: string | null; readonly value: unknown } {
  if (KEYED_MEMBERS.has(node.type)) return { name: keyOf(node, "key"), value: node.value };
  if (node.type === "VariableDeclarator") return { name: nameOf(node.id), value: node.init };
  if (node.type === "AssignmentPattern") return { name: nameOf(node.left), value: node.right };
  if (node.type === "AssignmentExpression") {
    return { name: assignedName(node.left), value: node.right };
  }
  return { name: null, value: null };
}

function gatewayProperties(value: unknown): readonly AstNode[] {
  return branches(value).flatMap((node) =>
    node?.type !== "ObjectExpression"
      ? []
      : nodes(node.properties).flatMap((property) => {
          if (property.type === "SpreadElement") return gatewayProperties(property.argument);
          return keyOf(property, "key") === "gateway" ? [property] : [];
        }),
  );
}

function literalFindings(node: AstNode, bindings: Bindings): readonly Finding[] {
  const literalAt = ({ start }: AstNode): Finding => ({
    at: start,
    message: "writes a gateway literal: use gatewayOptions() (DZ-81)",
  });
  const { name, value } = namedValue(node);
  if (name === "zeroDataRetention") return [literalAt(node)];
  if (name === "providerOptions") {
    return gatewayProperties(value)
      .filter((property) => !isSeamGateway(property.value, bindings))
      .map(literalAt);
  }
  const target = node.type === "AssignmentExpression" ? unwrap(node.left) : null;
  const assignsGateway =
    name === "gateway" &&
    target?.type === "MemberExpression" &&
    assignedName(target.object) === "providerOptions";
  return assignsGateway && !isSeamGateway(value, bindings) ? [literalAt(node)] : [];
}

function codeFindings({ path, text }: Source) {
  const parsed = parseSync(path, text, { sourceType: "module" });
  if (parsed.errors.length > 0) {
    return { calls: [], findings: [{ at: 0, message: "does not parse, so no call is checked" }] };
  }
  const bindings = importBindings(path, parsed.program);
  const callsAgent = canCallAgent(text, parsed.program.body);
  const calls: number[] = [];
  const findings: Finding[] = [];
  const readName = (name: string, node: AstNode, call: AstNode | null) => {
    if (SEAM_ONLY_SDK_NAMES.has(name) && path !== GATEWAY_MODULE) {
      findings.push({ at: node.start, message: `${name} ${CHANGES_OPTIONS}` });
    }
    if (call !== null && MODEL_CALLS.has(name)) calls.push(node.start);
    findings.push(...sdkNameFindings(name, node.start, call, bindings));
  };
  walk(parsed.program, (node, parent, key) => {
    findings.push(...moduleFindings(path, node));
    if (path !== OPTIONS_MODULE && !TEST_FILE.test(path)) {
      findings.push(...literalFindings(node, bindings));
    }
    const call = isCallee(parent, key) ? parent : null;
    if (node.type === "MemberExpression") {
      const member = keyOf(node, "property");
      if (call !== null && (member === "doGenerate" || member === "doStream")) {
        findings.push({ at: node.start, message: `${member} skips gatewayOptions() (DS-179)` });
      }
      const isAgentCall = callsAgent && member !== null && AGENT_METHODS.has(member);
      if (call !== null && isAgentCall && !agentCallKeepsSeamGateway(call, bindings)) {
        findings.push({
          at: node.start,
          message: `${member} takes options that can drop the gateway key of its agent (DS-179)`,
        });
      }
      if (bindings.sdkNamespaces.has(nameOf(node.object) ?? "")) {
        if (member !== null) readName(member, node, call);
        else findings.push({ at: node.start, message: 'reads "ai" by a computed name (DS-179)' });
      }
      return;
    }
    const name = node.type === "Identifier" ? nameOf(node) : null;
    if (name === null || !isReference(parent, key)) return;
    const readsTools =
      parent?.type === "MemberExpression" &&
      key === "object" &&
      keyOf(parent, "property") === "tools" &&
      bindings.anthropicNames.get(name) === "anthropic";
    if (bindings.anthropicNames.has(name) && !readsTools) {
      findings.push({
        at: node.start,
        message: `${ANTHROPIC_SDK} gives tools only: its models skip the Gateway (D36)`,
      });
    }
    const imported = bindings.sdkNames.get(name);
    if (imported !== undefined) readName(imported, node, call);
    if (bindings.sdkNamespaces.has(name) && !(parent?.type === "MemberExpression")) {
      findings.push({ at: node.start, message: 'passes the "ai" namespace as a value (DS-179)' });
    }
  });
  return { calls, findings };
}

function modelIdMessage(id: string): string | null {
  if (GATEWAY_MODEL_IDS.has(id)) return null;
  if (/claude-(?:fable|mythos)/i.test(id)) return `${id} is a Covered Model (DZ-81)`;
  if (/\d{8}/.test(id)) return `${id} has a date suffix (D36)`;
  return `${id} is retired or is not a Gateway id of D36`;
}

function textFindings({ path, text }: Source): readonly Finding[] {
  const ids = [...text.matchAll(MODEL_ID)].flatMap((match) => {
    const message = modelIdMessage(match[0].replace(/[.:/@-]+$/, ""));
    return message === null ? [] : [{ at: match.index, message }];
  });
  const patterns = [
    ...REFUSED_TEXT,
    ...(NAMES_ANTHROPIC_BASE.test(text) ? [ANTHROPIC_FILES_PATH] : []),
    ...(path.startsWith(LLM_PACKAGE) ? [] : [MODEL_HOSTS]),
  ];
  const refused = patterns.flatMap(([pattern, reason]) =>
    [...text.matchAll(pattern)].map((match) => ({
      at: match.index,
      message: `${match[0]} ${reason}`,
    })),
  );
  return [...ids, ...refused];
}

export function checkModelIds(sources: readonly Source[]): ModelIdsReport {
  const calls: string[] = [];
  const problems: string[] = [];
  for (const source of sources) {
    const lineOf = (at: number) => source.text.slice(0, at).split("\n").length;
    const code =
      CODE.test(source.path) && MENTIONS_MODEL_CODE.test(source.text)
        ? codeFindings(source)
        : { calls: [], findings: [] };
    calls.push(...code.calls.map((at) => `${source.path}:${lineOf(at)}`));
    const found = [...textFindings(source), ...code.findings].sort((a, b) => a.at - b.at);
    problems.push(...found.map(({ at, message }) => `${source.path}:${lineOf(at)}: ${message}`));
  }
  return { calls, problems };
}

export function isChecked(path: string): boolean {
  return (
    !SELF.has(path) &&
    !UNREAD_ROOTS.some((root) => path.startsWith(root)) &&
    !UNREAD_EXTENSIONS.has(extname(path))
  );
}

export function repositorySources(root = REPO_ROOT): readonly Source[] {
  return [...new Set(listFiles(root))].filter(isChecked).flatMap((path) => {
    const stat = lstatSync(join(root, path), { throwIfNoEntry: false });
    if (stat?.isFile() !== true) return [];
    const bytes = readFileSync(join(root, path));
    return bytes.includes(0) ? [] : [{ path, text: bytes.toString("utf8") }];
  });
}
