import * as ts from "typescript/unstable/ast";
import { parseGraph } from "./forecast/graph";
import { section } from "./markdown";
import {
  type GateReport,
  importPath,
  imports,
  parsedSources,
  productionSource,
  type Sources,
  walk,
} from "./source";
import { LANES as STACK_LANES } from "./stack/lanes";

const PURE = /packages\/(ledger|finance-math|recurring|matching|merchants|geo)\//;
const DB = /^(?:pg|postgres|drizzle-orm|@nech\/db)(?:\/|$)/;
const PROVIDER = /^(?:plaid|saltedge)(?:\/|$)/;
const IMPLEMENTED = new Set([
  "packages-never-import-apps",
  "api-never-imports-apps",
  "dashboard-never-imports-db",
  "provider-vocabulary-stays-in-adapters",
  "shared-kernel-is-spine",
  "ui-never-imports-services",
  "jobs-wrap-services-only",
  "routers-are-thin",
  "descriptors-from-registry-only",
  "private-schema-only-privileged",
  "cross-context-via-contracts-only",
  "money-through-minor-units",
  "events-are-catalogued",
  "globals-written-by-platform-or-jobs",
  "pure-packages-have-no-io",
]);

function laneSection(
  text: string,
  lane: string,
): { readonly begin: number; readonly end: number } | undefined {
  const markers = [
    ...text.matchAll(/\/\*\s*(?:═+\s*Lane\s+|─+\s*lane\s+)([ABCabc])\b[\s\S]*?\*\//g),
  ];
  const own = markers.find((marker) => marker[1]?.toLowerCase() === lane);
  if (!own || own.index === undefined) return undefined;
  const begin = own.index + own[0].length;
  return {
    begin,
    end: markers.find((marker) => (marker.index ?? 0) > begin)?.index ?? text.length,
  };
}

export function sharedLane(
  branch: string,
  sources: Sources,
  declared?: string,
): string | undefined {
  if (/^alex\/s0-/.test(branch)) return "spine";
  const session = /^alex\/b(\d{2}[a-z]?)-s(\d+[a-z]?)-/.exec(branch);
  const programme = sources.get("docs/product/programme.md");
  if (session && programme) {
    const briefs = new Map<string, string>();
    for (const [path, text] of sources) {
      const block = /^docs\/product\/blocks\/(B\d{2}[a-z]?)\.md$/.exec(path)?.[1];
      if (block) briefs.set(block, text);
    }
    return parseGraph(programme, briefs)
      .sessions.find((row) => row.id === `B${session[1]}/S${session[2]}`)
      ?.lane.toLowerCase();
  }
  if (/^alex\/b0[1-6]-/.test(branch)) return "spine";
  const known = STACK_LANES.find((lane) => lane === declared);
  return known === "ops" ? "spine" : known;
}

export async function catalogueEditAllowed(
  path: string,
  lane: string,
  sources: Sources,
): Promise<boolean> {
  if (lane === "spine") return path.startsWith("packages/i18n/messages/");
  const encoded = /^packages\/i18n\/messages\/[^/]+\/[^/]+\/(a|b|c|spine)(?:\.meta)?\.json$/.exec(
    path,
  )?.[1];
  if (encoded) return encoded === lane;
  const namespace = /^packages\/i18n\/messages\/[^/]+\/([^/]+?)(?:\.meta)?\.json$/.exec(path)?.[1];
  const registryPath = "packages/i18n/src/namespaces.ts";
  const text = sources.get(registryPath);
  if (!namespace || text === undefined) return false;
  const own = laneSection(text, lane);
  if (!own) return false;
  const file = (await parsedSources(new Map([[registryPath, text]]))).get(registryPath);
  if (!file) return false;
  let seen = false;
  let foreign = false;
  walk(file, (node) => {
    if (
      !ts.isStringLiteralLikeNode(node) ||
      !(
        node.text === namespace ||
        node.text.endsWith(`/${namespace}.json`) ||
        node.text.endsWith(`/${namespace}.meta.json`)
      )
    )
      return;
    seen = true;
    const at = node.getStart(file);
    if (at < own.begin || at >= own.end) foreign = true;
  });
  return seen && !foreign;
}

export function sharedEditAllowed(before: string, after: string, lane: string): boolean {
  if (lane === "spine" || before === after) return true;
  const own = laneSection(before, lane);
  if (!own) return false;
  const prefix = before.slice(0, own.begin);
  const suffix = before.slice(own.end);
  if (!after.startsWith(prefix) || !after.endsWith(suffix)) return false;
  const previous = before.slice(own.begin, own.end).split("\n");
  const current = after
    .slice(own.begin, suffix.length === 0 ? undefined : -suffix.length)
    .split("\n");
  let position = 0;
  for (const line of current) if (line === previous[position]) position += 1;
  return position === previous.length;
}

export async function checkBoundaries(files: Sources, contract: string): Promise<GateReport> {
  return boundaryReport(files, await parsedSources(files), contract);
}

export function boundaryReport(
  files: Sources,
  parsed: ReadonlyMap<string, ts.SourceFile>,
  contract: string,
): GateReport {
  const diagnostics: string[] = [];
  const pending: string[] = [];
  const ids = section(contract, /^## 5\. Boundary rules/, "context map").flatMap(
    (line) => /^\| `([^`]+)`/.exec(line)?.[1] ?? [],
  );
  for (const id of ids)
    if (!IMPLEMENTED.has(id)) diagnostics.push(`context-map: unimplemented boundary rule ${id}`);
  const globalRow =
    contract
      .split("\n")
      .find((line) => line.startsWith("| `globals-written-by-platform-or-jobs`")) ?? "";
  const globalNames = [...globalRow.matchAll(/`([a-z_][a-z0-9_*]*)`/g)].flatMap(
    (match) => match[1] ?? [],
  );
  const globalTarget = (name: string) =>
    globalNames.some((pattern) => {
      const snake = name.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
      return pattern.endsWith("*") ? snake.startsWith(pattern.slice(0, -1)) : snake === pattern;
    });
  const activated = new Set<string>(
    [...ids].filter((id) =>
      [
        "packages-never-import-apps",
        "api-never-imports-apps",
        "dashboard-never-imports-db",
        "provider-vocabulary-stays-in-adapters",
        "shared-kernel-is-spine",
      ].includes(id),
    ),
  );
  for (const [path, text] of files) {
    if (!productionSource(path) || !/^(?:apps|packages)\//.test(path)) continue;
    const file = parsed.get(path);
    if (!file) throw new Error(`missing parsed source ${path}`);
    const fail = (id: string, reason: string) => {
      activated.add(id);
      diagnostics.push(`${path}: ${id}: ${reason}`);
    };
    const ui = path.startsWith("apps/dashboard/");
    const api = path.startsWith("apps/api/");
    const jobs = path.startsWith("apps/jobs/");
    const service = /^apps\/api\/src\/services\/([^/]+)\//.exec(path)?.[1];
    const router = /^apps\/api\/src\/trpc\/routers\/(?!_app)[^/]+\.ts$/.test(path);
    if (ui) activated.add("ui-never-imports-services");
    if (jobs) activated.add("jobs-wrap-services-only");
    if (router) activated.add("routers-are-thin");
    if (service) activated.add("cross-context-via-contracts-only");
    if (PURE.test(path)) activated.add("pure-packages-have-no-io");
    for (const specifier of imports(file)) {
      if (specifier === "<dynamic>") {
        diagnostics.push(`${path}: import graph: dynamic module source is not static`);
        continue;
      }
      const target = importPath(path, specifier, files);
      if (path.startsWith("packages/") && target.startsWith("apps/"))
        fail("packages-never-import-apps", specifier);
      if (api && /^apps\/(jobs|dashboard)\//.test(target))
        fail("api-never-imports-apps", specifier);
      if (ui && (DB.test(specifier) || target.startsWith("packages/db/")))
        fail("dashboard-never-imports-db", specifier);
      if (
        ui &&
        (/\/services\/|\/providers\//.test(target) ||
          PROVIDER.test(specifier) ||
          (specifier.startsWith("@nech/") &&
            !/^@nech\/(trpc|ui|i18n|supabase)(?:\/|$)/.test(specifier)))
      )
        fail("ui-never-imports-services", specifier);
      if (
        jobs &&
        (/\/trpc\/routers\//.test(target) ||
          DB.test(specifier) ||
          target.startsWith("packages/db/"))
      )
        fail("jobs-wrap-services-only", specifier);
      if (
        router &&
        /drizzle|postgres|\/db\/|\/services\//.test(target) &&
        !target.includes(`/services/${path.split("/").at(-1)?.replace(/\.ts$/, "")}/`)
      )
        fail("routers-are-thin", specifier);
      if (service) {
        const other = /^apps\/api\/src\/services\/([^/]+)\/(.+)/.exec(target);
        if (other && other[1] !== service && !/^(read-contracts|events)\.ts$/.test(other[2] ?? ""))
          fail("cross-context-via-contracts-only", specifier);
      }
      if (
        PURE.test(path) &&
        (DB.test(specifier) ||
          /@nech\/supabase|node:(?:fs|https?|net)|(?:^|\/)fetch/.test(specifier) ||
          PROVIDER.test(specifier))
      )
        fail("pure-packages-have-no-io", specifier);
      if (!path.startsWith("packages/banking/src/providers/") && PROVIDER.test(specifier))
        fail("provider-vocabulary-stays-in-adapters", specifier);
    }
    walk(file, (node) => {
      if (
        ts.isTypeReferenceNode(node) &&
        ts.isIdentifier(node.typeName) &&
        /^(?:Item|requisition)$/.test(node.typeName.text) &&
        !path.startsWith("packages/banking/src/providers/")
      )
        fail("provider-vocabulary-stays-in-adapters", node.typeName.text);
      if (
        PURE.test(path) &&
        ts.isCallExpression(node) &&
        /^(fetch|Date\.now)$/.test(node.expression.getText(file))
      )
        fail("pure-packages-have-no-io", node.expression.getText(file));
      if (router && ts.isTaggedTemplateExpression(node) && node.tag.getText(file) === "sql")
        fail("routers-are-thin", "SQL in router");
      if (
        /packages\/db\/src\/schema\//.test(path) &&
        ts.isCallExpression(node) &&
        /^(?:parseFloat|Number)$/.test(node.expression.getText(file)) &&
        /amount|minor/.test(node.arguments.map((argument) => argument.getText(file)).join(" "))
      )
        fail("money-through-minor-units", node.getText(file));
      if (ts.isCallExpression(node) && node.expression.getText(file) === "emit") {
        activated.add("events-are-catalogued");
        const event = node.arguments[0];
        if (
          !event ||
          !ts.isStringLiteralLikeNode(event) ||
          !(files.get("docs/product/domain/events.md") ?? "").includes(event.text) ||
          !(files.get("packages/db/src/vocabularies.ts") ?? "").includes(event.text)
        )
          fail("events-are-catalogued", event?.getText(file) ?? "missing event");
      }
    });
    if (path.startsWith("packages/db/src/schema/"))
      walk(file, (node) => {
        if (!ts.isCallExpression(node) || node.expression.getText(file) !== "numeric") return;
        const options = node.arguments.find(ts.isObjectLiteralExpression);
        if (!options) return;
        const properties = options.properties.filter(ts.isPropertyAssignment);
        if (
          properties.some(
            (property) =>
              property.name.getText(file).replace(/["']/g, "") === "precision" &&
              property.initializer.getText(file) === "10",
          ) &&
          properties.some(
            (property) =>
              property.name.getText(file).replace(/["']/g, "") === "scale" &&
              property.initializer.getText(file) === "2",
          )
        )
          fail("money-through-minor-units", "decimal money type");
      });
    if (path.startsWith("packages/db/src/schema/")) activated.add("money-through-minor-units");
    if (router && file.getLineAndCharacterOfPosition(file.end).line > 100)
      fail("routers-are-thin", "router exceeds 100 lines");
    if (/^packages\/(mcp|cli)\//.test(path)) {
      activated.add("descriptors-from-registry-only");
      if (/inputSchema\s*:|registerTool\s*\(/.test(text) && !/registry/.test(text))
        fail("descriptors-from-registry-only", "hand-written descriptor without registry");
    }
    if (api || jobs) {
      activated.add("private-schema-only-privileged");
      if (
        /\bprivate\.[a-z_]+/.test(text) &&
        !/asService|privilegedProcedure|superAdminProcedure|internalProcedure|SuperAdminContext/.test(
          text,
        )
      )
        fail("private-schema-only-privileged", "private schema access without service authority");
    }
    if (service) {
      activated.add("globals-written-by-platform-or-jobs");
      if (service !== "platform")
        for (const match of text.matchAll(
          /\b(?:insert\s+into|update|delete\s+from)\s+(?:public\.)?([a-z_][a-z0-9_]*)/gi,
        )) {
          if (match[1] && globalTarget(match[1]))
            fail(
              "globals-written-by-platform-or-jobs",
              "global write outside Platform or job body",
            );
        }

      walk(file, (node) => {
        if (
          service === "platform" ||
          !ts.isCallExpression(node) ||
          !ts.isPropertyAccessExpression(node.expression) ||
          !["insert", "update", "delete"].includes(node.expression.name.text)
        )
          return;
        const target = node.arguments[0];
        if (target && ts.isIdentifier(target) && globalTarget(target.text))
          fail("globals-written-by-platform-or-jobs", "global write outside Platform or job body");
      });
    }
  }
  for (const id of ids) if (!activated.has(id)) pending.push(`${id}: guarded layer not built`);
  return { diagnostics, pending };
}
