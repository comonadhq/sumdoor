import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseEnv as loadEnv } from "node:util";

import {
  appPorts,
  configOnlyPorts,
  type Lane,
  laneProjectId,
  LANES,
  overlaps,
  reservedBlocks,
  type StackBases,
  supabasePorts,
} from "./lanes";

export type Rendered =
  | { readonly ok: true; readonly text: string }
  | { readonly ok: false; readonly problems: readonly string[] };

export interface AuthOrigins {
  readonly siteUrl: string;
  readonly redirectUrls: readonly string[];
}

const PLACEHOLDER = /\{\{([a-z_]+)\}\}/g;
const ENV_LINE = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/;
const LANE_KEY = "SUMDOOR_STACK_LANE";
const ENCRYPTION_KEY = "SUMDOOR_ENCRYPTION_KEY";
const DASHBOARD_OFFSET = appPorts(0).dashboard;
const RAW_LOCALHOST = /^http:\/\/localhost:(\d+)$/;
const SHARED_STACK_ALIAS = /\/\/(?:[a-z]+\.)?sumdoor\.localhost\b/;
const PORT_NUMBER = /(?<![\w.])\d{4,5}(?![\w.])/g;

export function configValues(
  projectId: string,
  bases: StackBases,
  auth: AuthOrigins,
  seedPaths: readonly string[],
): ReadonlyMap<string, string> {
  const supabase = supabasePorts(bases.supabase);
  const reserved = configOnlyPorts(bases.supabase);
  return new Map([
    ["project_id", projectId],
    ["shadow_port", String(supabase.shadow)],
    ["api_port", String(supabase.api)],
    ["db_port", String(supabase.db)],
    ["studio_port", String(supabase.studio)],
    ["mailpit_port", String(supabase.mailpit)],
    ["smtp_port", String(supabase.smtp)],
    ["inspector_port", String(reserved.inspector)],
    ["analytics_port", String(supabase.analytics)],
    ["pooler_port", String(reserved.pooler)],
    ["site_url", auth.siteUrl],
    ["redirect_urls", JSON.stringify(auth.redirectUrls)],
    ["seed_paths", JSON.stringify(seedPaths)],
  ]);
}

export const SEED_PATHS: readonly string[] = [
  "./seed.sql",
  ...LANES.map((lane) => `./seed/lanes/${lane}.sql`).sort(),
  "./seed/screenshots.sql",
];

export function laneOrigin(bases: StackBases): string {
  return `http://localhost:${appPorts(bases.app).dashboard}`;
}

export function laneConfigValues(lane: Lane, bases: StackBases): ReadonlyMap<string, string> {
  const origin = laneOrigin(bases);
  return configValues(
    laneProjectId(lane),
    bases,
    { siteUrl: origin, redirectUrls: [`${origin}/**`] },
    SEED_PATHS,
  );
}

export function renderConfig(template: string, values: ReadonlyMap<string, string>): Rendered {
  const used = new Set<string>();
  const unknown = new Set<string>();
  const text = template.replace(PLACEHOLDER, (whole, name: string) => {
    const value = values.get(name);
    if (value === undefined) {
      unknown.add(name);
      return whole;
    }
    used.add(name);
    return value;
  });
  const problems = [
    ...[...unknown].map((name) => `config.toml.template names {{${name}}}, which has no value`),
    ...[...values.keys()]
      .filter((name) => !used.has(name))
      .map((name) => `{{${name}}} is never used`),
  ];
  return problems.length === 0 ? { ok: true, text } : { ok: false, problems };
}

function isTable(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function renderedBases(config: string): StackBases | undefined {
  const parsed: unknown = Bun.TOML.parse(config);
  if (!isTable(parsed) || !isTable(parsed.db) || !isTable(parsed.auth)) return undefined;
  const shadow = parsed.db.shadow_port;
  const site = parsed.auth.site_url;
  if (typeof shadow !== "number" || typeof site !== "string") return undefined;
  const dashboard = RAW_LOCALHOST.exec(site)?.[1];
  if (dashboard === undefined) return undefined;
  return { supabase: shadow, app: Number(dashboard) - DASHBOARD_OFFSET };
}

function seedFiles(config: string): readonly string[] | undefined {
  const parsed: unknown = Bun.TOML.parse(config);
  if (!isTable(parsed) || !isTable(parsed.db) || !isTable(parsed.db.seed)) return undefined;
  const paths: unknown = parsed.db.seed.sql_paths;
  if (!Array.isArray(paths)) return undefined;
  const files = paths.filter((path): path is string => typeof path === "string");
  return files.length === paths.length ? files : undefined;
}

export function parseEnv(text: string): ReadonlyMap<string, string> {
  const entries = new Map<string, string>();
  for (const line of text.split("\n")) {
    const match = ENV_LINE.exec(line);
    if (match === null) continue;
    const [, key = "", raw = ""] = match;
    entries.set(key, raw.startsWith('"') && raw.endsWith('"') ? raw.slice(1, -1) : raw);
  }
  return entries;
}

export function setEnv(text: string, entries: ReadonlyMap<string, string>): string {
  const seen = new Set<string>();
  const lines = text.split("\n").map((line) => {
    const key = ENV_LINE.exec(line)?.[1];
    const value = key === undefined ? undefined : entries.get(key);
    if (key === undefined || value === undefined) return line;
    seen.add(key);
    return `${key}=${value}`;
  });
  if (lines.at(-1) === "") lines.pop();
  const appended = [...entries].filter(([key]) => !seen.has(key));
  return `${[...lines, ...appended.map(([key, value]) => `${key}=${value}`)].join("\n")}\n`;
}

export function laneEnv(bases: StackBases): ReadonlyMap<string, string> {
  const app = appPorts(bases.app);
  const { db, smtp } = supabasePorts(bases.supabase);
  return new Map([
    ["PORT", String(app.api)],
    ["DATABASE_URL", `postgresql://sumdoor_api:sumdoor_api@127.0.0.1:${db}/postgres`],
    ["SUMDOOR_CORS_ORIGINS", laneOrigin(bases)],
    ["SUMDOOR_WEBSITE_PORT", String(app.website)],
    ["SUMDOOR_DASHBOARD_PORT", String(app.dashboard)],
    ["SUMDOOR_DOCS_PORT", String(app.docs)],
    ["NEXT_PUBLIC_API_URL", `http://localhost:${app.api}`],
    ["SMTP_URL", `smtp://127.0.0.1:${smtp}`],
    ["SUMDOOR_APP_URL", laneOrigin(bases)],
    ["SUMDOOR_API_URL", `http://localhost:${app.api}`],
  ]);
}

function foreignPorts(lane: Lane, key: string, value: string): string[] {
  const reserved = reservedBlocks(lane);
  return [...value.matchAll(PORT_NUMBER)].flatMap(([digits]) => {
    const port = Number(digits);
    const owner = reserved.find(({ block }) => overlaps(block, { first: port, last: port }));
    return owner === undefined
      ? []
      : [
          `${key} in .env.example names port ${port}, in ${owner.owner}; stack:new does not render it for a lane`,
        ];
  });
}

export function generateEncryptionKey(): string {
  return randomBytes(32).toString("hex");
}

export function renderEnv(
  example: string,
  lane: Lane,
  bases: StackBases,
  generateKey: () => string = generateEncryptionKey,
): Rendered {
  const entries = new Map([
    ...laneEnv(bases),
    ["SUMDOOR_EMAIL_LINK_SECRET", generateKey()],
    [ENCRYPTION_KEY, generateKey()],
  ]);
  const problems = [...parseEnv(example)]
    .filter(([key]) => !entries.has(key))
    .flatMap(([key, value]) => [
      ...(SHARED_STACK_ALIAS.test(value)
        ? [
            `${key} in .env.example names the shared default stack (${value}); stack:new does not render it for a lane`,
          ]
        : []),
      ...foreignPorts(lane, key, value),
    ]);
  if (problems.length > 0) return { ok: false, problems };
  return { ok: true, text: `${LANE_KEY}=${lane}\n${setEnv(example, entries)}` };
}

export type Minted =
  | { readonly ok: true; readonly entries: ReadonlyMap<string, string> }
  | { readonly ok: false; readonly missing: readonly string[] };

export function mintedEnv(status: ReadonlyMap<string, string>): Minted {
  const api = status.get("API_URL");
  const publishable = status.get("PUBLISHABLE_KEY");
  const secret = status.get("SECRET_KEY");
  if (api === undefined || publishable === undefined || secret === undefined) {
    const missing = ["API_URL", "PUBLISHABLE_KEY", "SECRET_KEY"].filter((key) => !status.has(key));
    return { ok: false, missing };
  }
  return {
    ok: true,
    entries: new Map([
      ["SUPABASE_URL", api],
      ["NEXT_PUBLIC_SUPABASE_URL", api],
      ["NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", publishable],
      ["SUPABASE_SECRET_KEY", secret],
    ]),
  };
}

export function bootstrapEntries(
  current: string,
  minted: ReadonlyMap<string, string>,
  generateKey: () => string,
): ReadonlyMap<string, string> {
  if ((loadEnv(current)[ENCRYPTION_KEY] ?? "").trim() !== "") return minted;
  return new Map([...minted, [ENCRYPTION_KEY, generateKey()]]);
}

export function portMap(lane: Lane, bases: StackBases): string {
  const app = appPorts(bases.app);
  const supabase = supabasePorts(bases.supabase);
  const rows: [string, string][] = [
    ["website", `http://localhost:${app.website}`],
    ["dashboard", `http://localhost:${app.dashboard}`],
    ["api", `http://localhost:${app.api}`],
    ["docs", `http://localhost:${app.docs}`],
    ["supabase", `http://127.0.0.1:${supabase.api}`],
    ["db", `127.0.0.1:${supabase.db}`],
    ["studio", `http://127.0.0.1:${supabase.studio}`],
    ["mailpit", `http://127.0.0.1:${supabase.mailpit}`],
  ];
  const lines = rows.map(([name, url]) => `  ${name.padEnd(10)} ${url}`);
  return `${[`lane ${lane} · project ${laneProjectId(lane)}`, ...lines].join("\n")}\n`;
}

const USAGE = [
  "usage: supabase status -o env | bun tooling/stack/render.ts bootstrap-env",
  "       bun tooling/stack/render.ts seed-files <config.toml>",
  "",
].join("\n");

async function bootstrapEnv(): Promise<number> {
  const minted = mintedEnv(parseEnv(await Bun.stdin.text()));
  if (!minted.ok) {
    process.stderr.write(
      `dev-bootstrap: supabase status printed no ${minted.missing.join(", ")}\n`,
    );
    return 1;
  }
  const hasEnv = existsSync(".env");
  const current = readFileSync(hasEnv ? ".env" : ".env.example", "utf8");
  const old = parseEnv(current);
  if (hasEnv && [...minted.entries].some(([key, value]) => old.get(key) !== value)) {
    renameSync(".env", `.env.bak-${new Date().toISOString()}`);
  }
  const appended = [...bootstrapEntries(current, minted.entries, generateEncryptionKey)]
    .filter(([key]) => !minted.entries.has(key))
    .map(([key, value]) => `${key}=${value}\n`);
  writeFileSync(".env", [setEnv(current, minted.entries), ...appended].join(""));
  return 0;
}

function printSeedFiles(config: string): number {
  const files = existsSync(config) ? seedFiles(readFileSync(config, "utf8")) : undefined;
  if (files === undefined) {
    process.stderr.write(`seed: ${config} names no db.seed.sql_paths\n`);
    return 1;
  }
  process.stdout.write(files.map((file) => `${join(dirname(config), file)}\n`).join(""));
  return 0;
}

if (import.meta.main) {
  const [command, config, ...rest] = process.argv.slice(2);
  if (command === "bootstrap-env" && config === undefined) process.exit(await bootstrapEnv());
  if (command === "seed-files" && config !== undefined && rest.length === 0) {
    process.exit(printSeedFiles(config));
  }
  process.stderr.write(USAGE);
  process.exit(2);
}
