import * as ts from "typescript/unstable/ast";
import { z } from "zod";
import { rowCells, section } from "./markdown";
import {
  analyzedSources,
  binding,
  codeSource,
  type GateReport,
  imports,
  memberSyntax,
  productionSource,
  referenceSyntax,
  resolveImport,
  type SourceAnalysis,
  type Sources,
  walk,
} from "./source";

type Runtime = "api" | "dashboard" | "website" | "docs" | "jobs" | "ci" | "local";
interface Read {
  readonly path: string;
  readonly name: string;
  readonly runtime: Runtime;
}
const RUNTIMES: readonly Runtime[] = ["api", "dashboard", "website", "docs", "jobs", "ci", "local"];
const SECTION: Readonly<Record<Runtime, number>> = {
  api: 1,
  dashboard: 2,
  website: 2,
  docs: 2,
  jobs: 3,
  ci: 4,
  local: 5,
};
const PLATFORM = /^(?:FLY_|VERCEL_|GITHUB_|CI$)/;
const COMMON_FORBIDDEN =
  /^(?:TRIGGER_ENVIRONMENT|REDIS_QUEUE_URL|DATABASE_PRIMARY(?:_POOLER)?_URL|OPENAI_API_KEY|GOOGLE_GENERATIVE_AI_API_KEY|MISTRAL_API_KEY|GOCARDLESS_.*)$/;
const VERCEL_FORBIDDEN =
  /^(?:DATABASE_.*|SUPABASE_SECRET_KEY|NECH_ENCRYPTION_KEY|SALTEDGE_.*|PLAID_.*|RESEND_.*|AI_GATEWAY_API_KEY|ANTHROPIC_API_KEY)$/;
const TRIGGER_FORBIDDEN =
  /^(?:SUPABASE_SECRET_KEY|NECH_ENCRYPTION_KEY|TRIGGER_SECRET_KEY|SALTEDGE_.*|PLAID_.*|RESEND_.*|NECH_EMAIL_LINK_SECRET|NECH_VAPID_PRIVATE_KEY|STRIPE_.*|EODHD_API_TOKEN|POSTHOG_PERSONAL_API_KEY)$/;

function names(text: string): readonly string[] {
  return [...text.matchAll(/`([A-Za-z_][A-Za-z0-9_]*\*?)`/g)].flatMap((match) => match[1] ?? []);
}
function matches(name: string, pattern: string): boolean {
  return pattern.endsWith("*") ? name.startsWith(pattern.slice(0, -1)) : name === pattern;
}

function initializedBinding(
  node: ts.Node,
): { readonly name: ts.BindingName; readonly initializer: ts.Expression } | undefined {
  if (
    (ts.isVariableDeclaration(node) ||
      ts.isParameterDeclaration(node) ||
      ts.isBindingElement(node)) &&
    node.name &&
    node.initializer
  )
    return { name: node.name, initializer: node.initializer };
  return undefined;
}

function environmentPath(parts: readonly string[]): boolean {
  return (
    (parts.length === 2 && (parts[0] === "process" || parts[0] === "Bun") && parts[1] === "env") ||
    (parts.length === 3 &&
      parts[0] === "globalThis" &&
      (parts[1] === "process" || parts[1] === "Bun") &&
      parts[2] === "env")
  );
}

export function environmentReads(file: ts.SourceFile, analysis: SourceAnalysis): readonly string[] {
  const found = new Set<string>();
  const key = (identifier: ts.Identifier): string => {
    const origin = binding(identifier, analysis);
    return origin.kind === "unbound" ? `ambient:${identifier.text}` : `binding:${origin.id}`;
  };
  const aliases = new Set<string>();
  walk(file, (node) => {
    if (ts.isIdentifier(node) && ["env", "source"].includes(node.text)) aliases.add(key(node));
  });
  const exactAliases = new Set<string>();
  const unsupportedAliases = new Set<string>();
  const receiver = (expression: ts.Expression): string | undefined => {
    const target = referenceSyntax(expression);
    if (!target) return undefined;
    if (target.path.length === 1) return key(target.root);
    return binding(target.root, analysis).kind === "unbound" && environmentPath(target.path)
      ? target.path.join(".")
      : undefined;
  };
  const environmentReceiver = (value: string | undefined): boolean =>
    value !== undefined &&
    (environmentPath(value.split(".")) || exactAliases.has(value) || unsupportedAliases.has(value));
  let changed = true;
  while (changed) {
    changed = false;
    walk(file, (node) => {
      const input = initializedBinding(node);
      if (input && ts.isIdentifier(input.name)) {
        const value = receiver(input.initializer);
        if (value && (environmentReceiver(value) || aliases.has(value))) {
          if (!aliases.has(key(input.name))) {
            aliases.add(key(input.name));
            changed = true;
          }
          if (environmentReceiver(value)) {
            const target = referenceSyntax(input.initializer);
            const destination =
              target?.kind === "unsupported" || unsupportedAliases.has(value)
                ? unsupportedAliases
                : exactAliases;
            if (!destination.has(key(input.name))) {
              destination.add(key(input.name));
              changed = true;
            }
          }
        }
      }
    });
  }
  walk(file, (node) => {
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      node.operatorToken.kind <= ts.SyntaxKind.LastAssignment &&
      environmentReceiver(receiver(node.right))
    )
      found.add("<dynamic>");
    const target = referenceSyntax(node);
    const parts = target?.path;
    const propertyKey = parts?.at(-1);
    const directEnvironment = parts !== undefined && environmentPath(parts.slice(0, -1));
    if (
      parts &&
      propertyKey !== undefined &&
      (directEnvironment ||
        (parts.length === 2 &&
          ((target &&
            (exactAliases.has(key(target.root)) || unsupportedAliases.has(key(target.root)))) ||
            (/^[A-Z][A-Z0-9_]+$/.test(propertyKey) && target && aliases.has(key(target.root))))))
    )
      found.add(
        target && (target.kind === "unsupported" || unsupportedAliases.has(key(target.root)))
          ? "<dynamic>"
          : target && directEnvironment && binding(target.root, analysis).kind !== "unbound"
            ? "<dynamic>"
            : propertyKey,
      );
    if (
      memberSyntax(node)?.kind === "unsupported" &&
      (ts.isElementAccessExpression(node) || ts.isPropertyAccessExpression(node)) &&
      !ts.isDeleteExpression(node.parent)
    ) {
      const target = receiver(node.expression);
      if (environmentReceiver(target)) found.add("<dynamic>");
    }
    const input = initializedBinding(node);
    if (
      input &&
      ts.isObjectBindingPattern(input.name) &&
      environmentReceiver(receiver(input.initializer))
    ) {
      const value = receiver(input.initializer);
      if (
        referenceSyntax(input.initializer)?.kind === "unsupported" ||
        (value && unsupportedAliases.has(value))
      ) {
        found.add("<dynamic>");
        return;
      }
      for (const binding of input.name.elements) {
        const name = binding.propertyName ?? binding.name;
        if (binding.dotDotDotToken) found.add("<dynamic>");
        else if (name && (ts.isIdentifier(name) || ts.isStringLiteralLikeNode(name)))
          found.add(name.text);
        else found.add("<dynamic>");
      }
    }
  });
  return [...found].sort();
}

function object(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

interface DockerDocument {
  readonly marker: string;
  readonly tabs: boolean;
}

function dockerWords(
  text: string,
  escapeCharacter: string,
): { words: string[]; documents: DockerDocument[]; complete: boolean } {
  const words: string[] = [];
  const documents: DockerDocument[] = [];
  let word = "";
  let quote: "'" | '"' | undefined;
  let escaped = false;
  let active = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (char === undefined) break;
    if (escaped) {
      word += char;
      escaped = false;
      active = true;
      continue;
    }
    if (char === escapeCharacter && quote !== "'") {
      escaped = true;
      active = true;
      continue;
    }
    if (quote) {
      if (char === quote) quote = undefined;
      else word += char;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      active = true;
      continue;
    }
    if (char === "<" && text[index + 1] === "<") {
      const match = /^<<(-?)(?:"([^"]+)"|'([^']+)'|([A-Za-z_][A-Za-z0-9_]*))/.exec(
        text.slice(index),
      );
      const marker = match?.[2] ?? match?.[3] ?? match?.[4];
      if (match && marker) {
        documents.push({ marker, tabs: match[1] === "-" });
        word += match[0];
        active = true;
        index += match[0].length - 1;
        continue;
      }
    }
    if (/\s/.test(char)) {
      if (active) {
        words.push(word);
        word = "";
        active = false;
      }
    } else {
      word += char;
      active = true;
    }
  }
  if (active) words.push(word);
  return { words, documents, complete: quote === undefined && !escaped };
}

function dockerEnvironmentNames(text: string): readonly string[] {
  const escapeCharacter = /^\s*#\s*escape\s*=\s*([\\`])/m.exec(text)?.[1] ?? "\\";
  const found = new Set<string>();
  const documents: DockerDocument[] = [];
  let continued = "";
  for (const raw of text.split(/\r?\n/)) {
    const document = documents[0];
    if (document) {
      if ((document.tabs ? raw.replace(/^\t+/, "") : raw) === document.marker) documents.shift();
      continue;
    }
    if (/^\s*#/.test(raw) || raw.trim() === "") continue;
    const line = raw.trimEnd();
    continued += line.endsWith(escapeCharacter) ? line.slice(0, -1) : line;
    if (line.endsWith(escapeCharacter)) continue;
    const instruction = /^\s*([A-Za-z]+)\s+([\s\S]*)$/.exec(continued);
    continued = "";
    if (!instruction?.[1] || instruction[2] === undefined) continue;
    const kind = instruction[1].toUpperCase();
    const parsed = dockerWords(instruction[2], escapeCharacter);
    if (["RUN", "COPY", "ADD"].includes(kind)) documents.push(...parsed.documents);
    if (kind !== "ENV" && kind !== "ARG") continue;
    const first = parsed.words[0];
    if (!parsed.complete || !first) {
      found.add("<dynamic>");
      continue;
    }
    if (kind === "ARG" || !first.includes("=")) found.add(first.split("=")[0] ?? "<dynamic>");
    else
      for (const word of parsed.words)
        found.add(word.includes("=") ? word.slice(0, word.indexOf("=")) : "<dynamic>");
  }
  if (continued !== "") found.add("<dynamic>");
  return [...found];
}

function configurationReads(path: string, text: string): readonly string[] {
  const found = new Set<string>();
  const collect = (value: unknown, parents: readonly string[] = []) => {
    if (typeof value === "string") {
      const direct = /^env\(([A-Z][A-Z0-9_]+)\)$/.exec(value)?.[1];
      if (direct) found.add(direct);
      for (const match of value.matchAll(/\$\{\{\s*(?:secrets|vars)\.([A-Z][A-Z0-9_]+)/g))
        if (match[1]) found.add(match[1]);
    } else if (Array.isArray(value)) {
      for (const element of value) collect(element, parents);
    } else if (object(value)) {
      for (const [name, child] of Object.entries(value)) {
        if (parents.at(-1) === "env" && /^[A-Z][A-Z0-9_]+$/.test(name)) found.add(name);
        if (name === "globalEnv" && Array.isArray(child))
          for (const item of child) if (typeof item === "string") found.add(item);
        collect(child, [...parents, name]);
      }
    }
  };
  if (/\.toml(?:\.template)?$/.test(path))
    collect(Bun.TOML.parse(text.replace(/\{\{[a-z_]+\}\}/g, "1")));
  else if (/\.json$/.test(path)) collect(z.record(z.string(), z.unknown()).parse(JSON.parse(text)));
  else if (/\.ya?ml$/.test(path)) collect(Bun.YAML.parse(text));
  else if (/Dockerfile$/.test(path))
    for (const name of dockerEnvironmentNames(text)) found.add(name);
  return [...found];
}

export async function checkEnvironment(sources: Sources): Promise<GateReport> {
  const inventory = sources.get("docs/DEPLOYMENT.md");
  if (!inventory)
    return { diagnostics: ["env-inventory: missing docs/DEPLOYMENT.md"], pending: [] };
  const analysis = await analyzedSources(sources, [...sources.keys()].filter(productionSource));
  const parsed = analysis.files;
  const reads: Read[] = [];
  const diagnostics: string[] = [...analysis.diagnostics];
  const pending: string[] = [];
  for (const runtime of RUNTIMES) {
    const queue = [...sources.keys()].filter(
      (path) =>
        productionSource(path) &&
        (runtime === "local"
          ? path.startsWith("tooling/")
          : runtime === "ci"
            ? false
            : path.startsWith(`apps/${runtime}/`)),
    );
    const visited = new Set<string>();
    while (queue.length !== 0) {
      const path = queue.shift();
      if (!path || visited.has(path)) continue;
      visited.add(path);
      const file = parsed.get(path);
      if (!file) continue;
      for (const name of environmentReads(file, analysis)) reads.push({ path, name, runtime });
      for (const imported of imports(file, "runtime")) {
        const resolution = resolveImport(
          path,
          imported,
          sources,
          ["dashboard", "website", "docs"].includes(runtime)
            ? "next"
            : runtime === "jobs"
              ? "bundled"
              : "bun",
        );
        if (resolution.kind === "ambiguous") {
          diagnostics.push(`${path}: import graph: ambiguous module resolution`);
          continue;
        }
        const target = resolution.path;
        if (codeSource(target) && sources.has(target)) queue.push(target);
      }
    }
  }
  for (const [path, text] of sources) {
    if (
      !/^(?:apps\/[^/]+\/(?:Dockerfile|fly[^/]*\.toml|vercel\.(?:json|ts)|trigger\.config\.ts)|\.github\/workflows\/[^/]+\.ya?ml|packages\/supabase\/supabase\/config\.toml(?:\.template)?|turbo\.json)$/.test(
        path,
      )
    )
      continue;
    const app = /^apps\/([^/]+)\//.exec(path)?.[1];
    const runtime: Runtime =
      app === "api"
        ? "api"
        : app === "dashboard"
          ? "dashboard"
          : app === "website"
            ? "website"
            : app === "docs"
              ? "docs"
              : app === "jobs"
                ? "jobs"
                : path.startsWith(".github/")
                  ? "ci"
                  : "local";
    for (const name of configurationReads(path, text)) reads.push({ path, name, runtime });
    const file = parsed.get(path);
    if (file && /(?:trigger\.config|vercel)\.ts$/.test(path))
      walk(file, (node) => {
        if (ts.isPropertyAssignment(node)) {
          const name = node.name.getText(file).replace(/["']/g, "");
          if (/^[A-Z][A-Z0-9_]+$/.test(name)) reads.push({ path, name, runtime });
        }
        if (
          ts.isStringLiteralLikeNode(node) &&
          /^(?:SUPABASE_SECRET_KEY|NECH_ENCRYPTION_KEY|TRIGGER_SECRET_KEY|RESEND_[A-Z_]+)$/.test(
            node.text,
          )
        )
          reads.push({ path, name: node.text, runtime });
      });
  }
  for (const runtime of RUNTIMES) {
    const lines = section(
      inventory,
      new RegExp(`^### 5\\.${SECTION[runtime]} `),
      "environment inventory",
    );
    const rows = lines
      .map(rowCells)
      .filter((row): row is string[] => row?.[0]?.startsWith("`") === true);
    const forbiddenAt = lines.findIndex((line) => line.startsWith("**Forbidden"));
    const declaredForbidden =
      forbiddenAt < 0
        ? []
        : names(
            lines
              .slice(forbiddenAt)
              .map((line) => (line.startsWith("- ") ? (line.split(":")[0] ?? line) : line))
              .join("\n"),
          );
    const neverSet = section(inventory, /^### 5\.6 /, "environment refusals").flatMap((line) => {
      const cells = rowCells(line);
      return cells && !/platform-provided/.test(cells[1] ?? "") ? names(cells[0] ?? "") : [];
    });
    const owned = reads.filter((read) => read.runtime === runtime);
    const listed = rows.flatMap((row) => names(row[0] ?? ""));
    for (const read of owned) {
      if (
        COMMON_FORBIDDEN.test(read.name) ||
        [...declaredForbidden, ...neverSet].some((pattern) => matches(read.name, pattern)) ||
        (["dashboard", "website", "docs"].includes(runtime) && VERCEL_FORBIDDEN.test(read.name)) ||
        (runtime === "jobs" && TRIGGER_FORBIDDEN.test(read.name)) ||
        (runtime === "api" && /^NEXT_PUBLIC_|^ANTHROPIC_API_KEY$/.test(read.name))
      ) {
        diagnostics.push(`${read.path}: ${runtime}: forbidden environment name ${read.name}`);
      } else if (
        !PLATFORM.test(read.name) &&
        !listed.some((pattern) => matches(read.name, pattern))
      )
        diagnostics.push(`${read.path}: ${runtime}: unlisted environment name ${read.name}`);
    }
    for (const row of rows)
      for (const name of names(row[0] ?? "")) {
        if (owned.some((read) => matches(read.name, name)) || PLATFORM.test(name)) continue;
        const landing = row.at(-1) ?? "local configuration";
        const blocks = [...landing.matchAll(/\bB\d{2}[a-z]?\b/g)].flatMap((match) => match[0]);
        const complete =
          blocks.length !== 0 &&
          blocks.some((block) => {
            const brief = sources.get(`docs/product/blocks/${block}.md`) ?? "";
            return brief.includes("- [x]") && !brief.includes("- [ ]");
          });
        if (
          complete &&
          [...sources.keys()].some(
            (path) => productionSource(path) && path.startsWith(`apps/${runtime}/`),
          )
        )
          diagnostics.push(`DEPLOYMENT.md: ${runtime}: unused environment row ${name}`);
        else pending.push(`${runtime}: unreached planned row ${name} (${landing})`);
      }
  }
  return { diagnostics: [...new Set(diagnostics)], pending };
}
