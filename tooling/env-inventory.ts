import * as ts from "typescript/unstable/ast";
import { z } from "zod";
import { rowCells, section } from "./markdown";
import {
  access,
  type GateReport,
  importPath,
  imports,
  parsedSources,
  productionSource,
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

export function environmentReads(file: ts.SourceFile): readonly string[] {
  const found = new Set<string>();
  const aliases = new Set(["env", "source"]);
  const exactAliases = new Set<string>();
  let changed = true;
  while (changed) {
    changed = false;
    walk(file, (node) => {
      if (
        (ts.isVariableDeclaration(node) || ts.isParameterDeclaration(node)) &&
        node.name &&
        ts.isIdentifier(node.name) &&
        node.initializer
      ) {
        const value = node.initializer.getText(file);
        if (/^(?:globalThis\.)?(process|Bun)\.env$/.test(value) || aliases.has(value)) {
          if (!aliases.has(node.name.text)) {
            aliases.add(node.name.text);
            changed = true;
          }
          if (
            (/^(?:globalThis\.)?(process|Bun)\.env$/.test(value) || exactAliases.has(value)) &&
            !exactAliases.has(node.name.text)
          ) {
            exactAliases.add(node.name.text);
            changed = true;
          }
        }
      }
    });
  }
  walk(file, (node) => {
    if (
      ts.isVariableDeclaration(node) &&
      node.initializer &&
      /^(?:globalThis\.)?(process|Bun)\.env$/.test(node.initializer.getText(file)) &&
      ts.isIdentifier(node.name)
    )
      aliases.add(node.name.text);
    const parts = access(node);
    const key = parts?.at(-1);
    if (
      parts &&
      key &&
      (/^(?:globalThis\.)?(?:process|Bun)\.env\.[A-Za-z_][A-Za-z0-9_]*$/.test(parts.join(".")) ||
        (parts.length === 2 &&
          (exactAliases.has(parts[0] ?? "") ||
            (/^[A-Z][A-Z0-9_]+$/.test(key) && aliases.has(parts[0] ?? "")))))
    )
      found.add(key);
    if (
      ts.isElementAccessExpression(node) &&
      !access(node) &&
      !ts.isDeleteExpression(node.parent)
    ) {
      const target = access(node.expression)?.join(".");
      if (
        target &&
        (/^(?:globalThis\.)?(process|Bun)\.env$/.test(target) || exactAliases.has(target))
      )
        found.add("<dynamic>");
    }
    if (
      ts.isVariableDeclaration(node) &&
      ts.isObjectBindingPattern(node.name) &&
      node.initializer &&
      /^(?:globalThis\.)?(process|Bun)\.env$/.test(node.initializer.getText(file))
    ) {
      for (const binding of node.name.elements) {
        const name = binding.propertyName ?? binding.name;
        if (name && (ts.isIdentifier(name) || ts.isStringLiteralLikeNode(name)))
          found.add(name.text);
      }
    }
  });
  return [...found].sort();
}

function object(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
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
    for (const match of text.matchAll(/^\s*(?:ENV|ARG)\s+([A-Z][A-Z0-9_]+)/gm))
      if (match[1]) found.add(match[1]);
  return [...found];
}

export async function checkEnvironment(sources: Sources): Promise<GateReport> {
  const inventory = sources.get("docs/DEPLOYMENT.md");
  if (!inventory)
    return { diagnostics: ["env-inventory: missing docs/DEPLOYMENT.md"], pending: [] };
  const parsed = await parsedSources(sources);
  const reads: Read[] = [];
  const diagnostics: string[] = [];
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
      for (const name of environmentReads(file)) reads.push({ path, name, runtime });
      for (const imported of imports(file)) {
        const target = importPath(path, imported, sources);
        if (productionSource(target) && sources.has(target)) queue.push(target);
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
