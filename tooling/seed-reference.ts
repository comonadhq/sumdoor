import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { parseCadenceHint, parsePayeeHints, treeLevels } from "@sumdoor/categories";
import {
  ACCOUNT_KINDS,
  CATEGORY_FLOW_TYPE_DEFAULTS,
  CATEGORY_MAPPING_MATCHES,
  CATEGORY_MAPPING_PROVIDERS,
  TAX_RULE_KINDS,
  WRAPPER_LIQUIDITIES,
} from "@sumdoor/db/vocabularies";
import { z } from "zod";

import { type Lane, parseLane } from "./stack/lanes";

export type Json =
  string | number | boolean | null | readonly Json[] | { readonly [key: string]: Json };

export type ColumnType =
  "text" | "bigint" | "boolean" | "date" | "jsonb" | "text[]" | "global_category";

export type SeedTable = {
  readonly table: string;
  readonly columns: Readonly<Record<string, ColumnType>>;
  readonly key: readonly string[];
  readonly keyFilter?: string;
  readonly rows: readonly Readonly<Record<string, Json>>[];
};

/** Rows for `seed/markets/<scope>.sql`: a country code, or null for `_global.sql`. */
export type SeedPart = { readonly scope: string | null; readonly tables: readonly SeedTable[] };

export type ReferenceInput = {
  readonly texts: ReadonlyMap<string, string>;
  readonly locales: { readonly source: string; readonly tags: readonly string[] };
  readonly codeLists: ReadonlyMap<string, ReadonlySet<string>>;
};

export type Reading = {
  readonly parts: readonly SeedPart[];
  readonly skipped: readonly string[];
  readonly problems: readonly string[];
};

export type ReferenceSource = {
  readonly file: string;
  readonly read: (input: ReferenceInput) => Reading;
};

export type Generated =
  | {
      readonly ok: true;
      readonly files: ReadonlyMap<string, readonly string[]>;
      readonly parts: readonly SeedPart[];
      readonly skipped: readonly string[];
    }
  | { readonly ok: false; readonly problems: readonly string[] };

type Records<T> = {
  readonly records: readonly T[];
  readonly skipped: readonly string[];
  readonly problems: readonly string[];
};

// Source: docs/product/programme.md §3 rule 8 (migration minute decades).
export const LANE_MINUTES: Readonly<Record<Lane, number>> = { ops: 0, a: 1, b: 2, c: 3 };

const message = (error: unknown): string => (error instanceof Error ? error.message : `${error}`);

function yaml(file: string, input: ReferenceInput): { value: unknown; problems: string[] } {
  const text = input.texts.get(file);
  if (text === undefined) return { value: undefined, problems: [`${file}: is missing`] };
  try {
    return { value: Bun.YAML.parse(text), problems: [] };
  } catch (error) {
    return { value: undefined, problems: [`${file}: is not readable: ${message(error)}`] };
  }
}

const issues = (where: string, error: z.ZodError): string[] =>
  error.issues.map(({ path, message: text }) => `${where}: ${[...path, text].join(": ")}`);

const MARK = { verified: z.boolean().optional(), note: z.string().min(1).optional() };

function marked<T extends { verified?: boolean | undefined; note?: string | undefined }>(
  schema: z.ZodType<T>,
): z.ZodType<T> {
  return schema.refine(({ verified, note }) => (verified === false) === (note !== undefined), {
    message: "a record carries a note when, and only when, it is `verified: false`",
  });
}

function readRecords<T extends { verified?: boolean | undefined }>(
  file: string,
  value: unknown,
  schema: z.ZodType<T>,
  keyOf: (record: T) => string,
): Records<T> {
  if (!Array.isArray(value)) {
    return { records: [], skipped: [], problems: [`${file}: is not a list of records`] };
  }
  const records: T[] = [];
  const skipped: string[] = [];
  const problems: string[] = [];
  value.forEach((item: unknown, index) => {
    const named = z.looseObject({ key: z.string().optional(), code: z.string().optional() });
    const names = named.safeParse(item).data;
    const parsed = schema.safeParse(item);
    if (!parsed.success) {
      const name = names?.key ?? names?.code ?? `record ${index + 1}`;
      problems.push(...issues(`${file}: ${name}`, parsed.error));
    } else if (parsed.data.verified === false) {
      skipped.push(`${file}: ${keyOf(parsed.data)}`);
    } else {
      records.push(parsed.data);
    }
  });
  return { records, skipped, problems };
}

const COUNTRY = z.string().regex(/^[A-Z]{2}$/, "is not a country code");
const SLUG = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "is not a Category key");
const CODE = z.string().regex(/^[a-z]{2}(?:\.[a-z0-9-]+)+$/, "is not a dotted lower-case code");

const labelsSchema = ({ source, tags }: ReferenceInput["locales"]) =>
  z
    .record(z.string(), z.string().trim().min(1))
    .refine((labels) => labels[source] !== undefined, `has no name under ${source}`)
    .refine(
      (labels) => Object.keys(labels).every((tag) => tags.includes(tag)),
      `names a locale that is not one of ${tags.join(", ")}`,
    );

const CATEGORIES = "categories.yaml";
const NO_DEFAULT = "none";

const categorySchema = (locales: ReferenceInput["locales"]) =>
  marked(
    z.strictObject({
      key: SLUG,
      parent: SLUG.optional(),
      labels: labelsSchema(locales),
      icon: SLUG.optional(),
      flow_type_default: z.enum([...CATEGORY_FLOW_TYPE_DEFAULTS, NO_DEFAULT]),
      system: z.boolean().default(false),
      country_codes: z.array(COUNTRY).default([]),
      cadence_hint: z
        .unknown()
        .optional()
        .transform((hint, context) => {
          if (hint === undefined) return null;
          const parsed = parseCadenceHint(hint);
          if (parsed.ok) return parsed.value;
          context.addIssue(parsed.problem);
          return z.NEVER;
        }),
      amount_agnostic: z.boolean().default(false),
      payee_hints: z
        .unknown()
        .optional()
        .transform((hints, context) => {
          const parsed = parsePayeeHints(hints ?? []);
          if (parsed.ok) return parsed.value;
          context.addIssue(parsed.problem);
          return z.NEVER;
        }),
      ...MARK,
    }),
  );

function readCategories(input: ReferenceInput) {
  const { value, problems } = yaml(CATEGORIES, input);
  if (problems.length > 0) return { records: [], skipped: [], problems };
  return readRecords(CATEGORIES, value, categorySchema(input.locales), ({ key }) => key);
}

const categories: ReferenceSource = {
  file: CATEGORIES,
  read(input) {
    const { records, skipped, problems } = readCategories(input);
    const tree = treeLevels(
      records.map((record) => ({ ...record, slug: record.key, parent: record.parent ?? null })),
    );
    if (!tree.ok) {
      return {
        parts: [],
        skipped,
        problems: [...problems, `${CATEGORIES}: ${JSON.stringify(tree.problem)}`],
      };
    }
    const tables = tree.levels.map((level): SeedTable => ({
      table: "categories",
      columns: {
        slug: "text",
        parent_id: "global_category",
        labels: "jsonb",
        icon: "text",
        flow_type_default: "text",
        system: "boolean",
        country_codes: "text[]",
        cadence_hint: "jsonb",
        amount_agnostic: "boolean",
        payee_hints: "text[]",
      },
      key: ["slug"],
      keyFilter: "space_id is null",
      rows: level.map((record) => ({
        slug: record.slug,
        parent_id: record.parent,
        labels: record.labels,
        icon: record.icon ?? null,
        flow_type_default:
          record.flow_type_default === NO_DEFAULT ? null : record.flow_type_default,
        system: record.system,
        country_codes: record.country_codes,
        cadence_hint: record.cadence_hint,
        amount_agnostic: record.amount_agnostic,
        payee_hints: record.payee_hints,
      })),
    }));
    return { parts: [{ scope: null, tables }], skipped, problems };
  },
};

const CATEGORY_MAP = "provider_category_map.csv";
const EVERY_MARKET = "*";
const CATEGORY_MAP_HEADER = ["provider", "provider_code", "country", "category", "match"] as const;

const mappingSchema = z.strictObject({
  provider: z.enum(CATEGORY_MAPPING_PROVIDERS),
  provider_code: z.string().min(1),
  country: z.union([z.literal(EVERY_MARKET), COUNTRY]),
  category: SLUG,
  match: z.enum(CATEGORY_MAPPING_MATCHES),
});

const categoryMappings: ReferenceSource = {
  file: CATEGORY_MAP,
  read(input) {
    const [header, ...lines] = (input.texts.get(CATEGORY_MAP) ?? "").trimEnd().split("\n");
    if (header !== CATEGORY_MAP_HEADER.join(",")) {
      const problem = `${CATEGORY_MAP}: its first line is not ${CATEGORY_MAP_HEADER.join(",")}`;
      return { parts: [], skipped: [], problems: [problem] };
    }
    const tree = new Map(readCategories(input).records.map((record) => [record.key, record]));
    const problems: string[] = [];
    const rows: SeedTable["rows"][number][] = [];
    lines.forEach((line, index) => {
      const where = `${CATEGORY_MAP}: line ${index + 2}`;
      const cells = line.split(",");
      if (cells.length !== CATEGORY_MAP_HEADER.length) {
        problems.push(`${where}: does not hold ${CATEGORY_MAP_HEADER.length} cells`);
        return;
      }
      const parsed = mappingSchema.safeParse(
        Object.fromEntries(CATEGORY_MAP_HEADER.map((name, cell) => [name, cells[cell]])),
      );
      if (!parsed.success) {
        problems.push(...issues(where, parsed.error));
        return;
      }
      const { provider, provider_code, country, category, match } = parsed.data;
      const target = tree.get(category);
      if (target === undefined) {
        problems.push(`${where}: ${category} is not a Category that ${CATEGORIES} generates`);
        return;
      }
      if (match === "exact" && target.country_codes.length > 0) {
        problems.push(`${where}: ${category} is a country commitment, which no code maps exactly`);
      }
      if (input.codeLists.get(provider)?.has(provider_code) === false) {
        problems.push(`${where}: ${provider_code} is not in the ${provider} code list`);
      }
      rows.push({
        provider,
        provider_code,
        country: country === EVERY_MARKET ? null : country,
        category_id: category,
        match,
      });
    });
    const table: SeedTable = {
      table: "category_mappings",
      columns: {
        provider: "text",
        provider_code: "text",
        country: "text",
        category_id: "global_category",
        match: "text",
      },
      key: ["provider", "provider_code", "country"],
      rows,
    };
    return { parts: [{ scope: null, tables: [table] }], skipped: [], problems };
  },
};

const COUNTRY_PROFILES = "country_profiles.yaml";

function isCanonicalLocale(tag: string): boolean {
  try {
    return Intl.getCanonicalLocales(tag)[0] === tag;
  } catch {
    return false;
  }
}

function isTimeZone(zone: string): boolean {
  try {
    return new Intl.DateTimeFormat(undefined, { timeZone: zone }).resolvedOptions().timeZone !== "";
  } catch {
    return false;
  }
}

function profileSchemas(locales: ReferenceInput["locales"]) {
  const labels = labelsSchema(locales);
  const accountKind = z.enum(ACCOUNT_KINDS);
  return {
    kinds: z.record(accountKind, labels),
    country: marked(
      z.strictObject({
        code: COUNTRY,
        currency_default: z.string().regex(/^[A-Z]{3}$/, "is not a currency code"),
        locale_default: z.string().refine(isCanonicalLocale, "is not a canonical BCP 47 tag"),
        timezone_default: z.string().refine(isTimeZone, "is not a time zone"),
        tax_year_start: z.strictObject({
          month: z.int().min(1).max(12),
          day: z.int().min(1).max(31),
        }),
        account_kinds: z.partialRecord(accountKind, labels).default({}),
        subdivisions: z
          .record(
            z.string().regex(/^[A-Z]{2}-[A-Z0-9]{1,3}$/, "is not a subdivision code"),
            z.strictObject({ replace: z.record(SLUG, SLUG) }),
          )
          .default({}),
        ...MARK,
      }),
    ),
  };
}

const countryProfiles: ReferenceSource = {
  file: COUNTRY_PROFILES,
  read(input) {
    const schemas = profileSchemas(input.locales);
    const { value, problems } = yaml(COUNTRY_PROFILES, input);
    if (problems.length > 0) return { parts: [], skipped: [], problems };
    const file = z
      .strictObject({ account_kinds: schemas.kinds, countries: z.unknown() })
      .safeParse(value);
    if (!file.success) {
      return { parts: [], skipped: [], problems: issues(COUNTRY_PROFILES, file.error) };
    }
    const { account_kinds: everyMarket, countries } = file.data;
    const read = readRecords(COUNTRY_PROFILES, countries, schemas.country, ({ code }) => code);
    const tree = new Set(readCategories(input).records.map(({ key }) => key));
    const unknownKeys = read.records.flatMap(({ code, subdivisions }) =>
      Object.values(subdivisions)
        .flatMap(({ replace }) => Object.entries(replace).flat())
        .filter((key) => !tree.has(key))
        .map((key) => `${COUNTRY_PROFILES}: ${code}: ${key} is not a Category of ${CATEGORIES}`),
    );
    const parts = read.records.map((record): SeedPart => ({
      scope: record.code,
      tables: [
        {
          table: "country_profiles",
          columns: {
            code: "text",
            currency_default: "text",
            locale_default: "text",
            timezone_default: "text",
            tax_year_start: "jsonb",
          },
          key: ["code"],
          rows: [
            {
              code: record.code,
              currency_default: record.currency_default,
              locale_default: record.locale_default,
              timezone_default: record.timezone_default,
              tax_year_start: record.tax_year_start,
            },
          ],
        },
        {
          table: "account_kind_labels",
          columns: { country_code: "text", kind: "text", labels: "jsonb" },
          key: ["country_code", "kind"],
          rows: ACCOUNT_KINDS.map((kind) => ({
            country_code: record.code,
            kind,
            labels: record.account_kinds[kind] ?? everyMarket[kind],
          })),
        },
      ],
    }));
    return { parts, skipped: read.skipped, problems: [...read.problems, ...unknownKeys] };
  },
};

const ACCOUNT_WRAPPERS = "account_wrappers.yaml";
const REPORTABLE_KINDS: readonly string[] = ["investment", "pension"];

const wrapperSchema = (locales: ReferenceInput["locales"]) =>
  marked(
    z.strictObject({
      code: CODE,
      country: COUNTRY,
      kind: z.enum(ACCOUNT_KINDS),
      net_worth_group: z.enum(ACCOUNT_KINDS),
      liquidity: z.enum(WRAPPER_LIQUIDITIES),
      tax: z.strictObject({
        in: z.enum(["pre_tax", "post_tax"]).optional(),
        growth: z.enum(["exempt", "deferred", "taxable"]).optional(),
        out: z.enum(["exempt", "taxable"]).optional(),
      }),
      tax_source: z.url(),
      allowance_group: CODE.optional(),
      available_from: z.iso.date().optional(),
      available_to: z.iso.date().optional(),
      provider_subtypes: z.record(z.string(), z.array(z.string().min(1)).min(1)).default({}),
      labels: labelsSchema(locales),
      ...MARK,
    }),
  )
    .refine(({ code, country }) => code.startsWith(`${country.toLowerCase()}.`), {
      message: "its code does not start with its country",
    })
    .refine(
      ({ kind, tax, verified }) =>
        verified === false || tax.growth !== undefined || !REPORTABLE_KINDS.includes(kind),
      { message: "an investment or pension wrapper states tax.growth or is `verified: false`" },
    );

function readWrappers(input: ReferenceInput) {
  const { value, problems } = yaml(ACCOUNT_WRAPPERS, input);
  if (problems.length > 0) return { records: [], skipped: [], problems };
  return readRecords(ACCOUNT_WRAPPERS, value, wrapperSchema(input.locales), ({ code }) => code);
}

const accountWrappers: ReferenceSource = {
  file: ACCOUNT_WRAPPERS,
  read(input) {
    const { records, skipped, problems } = readWrappers(input);
    const parts = byCountry(records, (rows) => ({
      table: "account_wrappers",
      columns: {
        code: "text",
        country_code: "text",
        kind: "text",
        net_worth_group: "text",
        liquidity: "text",
        tax: "jsonb",
        allowance_group: "text",
        available_from: "date",
        available_to: "date",
        provider_subtypes: "jsonb",
        labels: "jsonb",
      },
      key: ["code"],
      rows: rows.map((record) => ({
        code: record.code,
        country_code: record.country,
        kind: record.kind,
        net_worth_group: record.net_worth_group,
        liquidity: record.liquidity,
        tax: present(record.tax),
        allowance_group: record.allowance_group ?? null,
        available_from: record.available_from ?? null,
        available_to: record.available_to ?? null,
        provider_subtypes: record.provider_subtypes,
        labels: record.labels,
      })),
    }));
    return { parts, skipped, problems };
  },
};

const TAX_RULES = "tax_rules.yaml";
const [ALLOWANCE, ATTRIBUTION] = TAX_RULE_KINDS;

const ruleSchema = marked(
  z
    .strictObject({
      code: CODE,
      country: COUNTRY,
      kind: z.enum(TAX_RULE_KINDS),
      group: CODE,
      limit_minor: z.int().positive().optional(),
      currency: z
        .string()
        .regex(/^[A-Z]{3}$/, "is not a currency code")
        .optional(),
      condition: z
        .strictObject({
          age_lt: z.int().positive().optional(),
          age_gte: z.int().positive().optional(),
          // Source: docs/product/domain/model.md §2, external_flows (transfers never count).
          flow_kinds: z
            .array(
              z.enum(["contribution", "withdrawal", "employer", "tax_relief", "government_bonus"]),
            )
            .min(1)
            .optional(),
          wrapper_codes: z.array(CODE).min(1).optional(),
        })
        .default({}),
      attribution: z
        .union([
          z.literal("return_due_date_excl_extensions"),
          z.strictObject({
            day_of_next_year: z.int().min(1).max(366),
            weekend: z.literal("next_business_day"),
          }),
        ])
        .optional(),
      effective_from: z.iso.date(),
      effective_to: z.iso.date().optional(),
      source_url: z.url(),
      ...MARK,
    })
    .refine(
      ({ kind, limit_minor, currency, attribution }) =>
        (limit_minor !== undefined) === (kind === ALLOWANCE) &&
        (currency !== undefined) === (kind === ALLOWANCE) &&
        (attribution !== undefined) === (kind === ATTRIBUTION),
      {
        message:
          "an allowance states limit_minor and currency, and an attribution rule only attribution",
      },
    )
    .refine(({ code, group }) => code === group || code.startsWith(`${group}.`), {
      message: "its code is neither its group nor under it",
    })
    .refine(({ country, group }) => group.startsWith(`${country.toLowerCase()}.`), {
      message: "its group does not start with its country",
    }),
);

const taxRules: ReferenceSource = {
  file: TAX_RULES,
  read(input) {
    const { value, problems } = yaml(TAX_RULES, input);
    if (problems.length > 0) return { parts: [], skipped: [], problems };
    const read = readRecords(TAX_RULES, value, ruleSchema, ({ code }) => code);
    const wrappers = readWrappers(input).records;
    const ungrouped = read.records.flatMap(({ code, country, group, condition }) => {
      const grouped = wrappers
        .filter((wrapper) => wrapper.country === country && wrapper.allowance_group === group)
        .map((wrapper) => wrapper.code);
      if (grouped.length === 0) {
        return [`${TAX_RULES}: ${code}: ${group} is the allowance_group of no ${country} wrapper`];
      }
      return (condition.wrapper_codes ?? [])
        .filter((wrapper) => !grouped.includes(wrapper))
        .map((wrapper) => `${TAX_RULES}: ${code}: ${wrapper} is not a wrapper of ${group}`);
    });
    const parts = byCountry(read.records, (rows) => ({
      table: "tax_rules",
      columns: {
        code: "text",
        country_code: "text",
        kind: "text",
        group: "text",
        limit_minor: "bigint",
        currency: "text",
        condition: "jsonb",
        attribution: "jsonb",
        effective_from: "date",
        effective_to: "date",
        source_url: "text",
      },
      key: ["code", "effective_from"],
      rows: rows.map((record) => ({
        code: record.code,
        country_code: record.country,
        kind: record.kind,
        group: record.group,
        limit_minor: record.limit_minor ?? null,
        currency: record.currency ?? null,
        condition: present(record.condition),
        attribution: record.attribution ?? null,
        effective_from: record.effective_from,
        effective_to: record.effective_to ?? null,
        source_url: record.source_url,
      })),
    }));
    return { parts, skipped: read.skipped, problems: [...read.problems, ...ungrouped] };
  },
};

/** The reference files `seed:generate` reads, in the order a seed file holds their rows (ADR 0012 D1). */
export const REFERENCE_SOURCES: readonly ReferenceSource[] = [
  categories,
  categoryMappings,
  countryProfiles,
  accountWrappers,
  taxRules,
];

function present(record: Readonly<Record<string, Json | undefined>>): Json {
  const entries: [string, Json][] = [];
  for (const [key, value] of Object.entries(record)) {
    if (value !== undefined) entries.push([key, value]);
  }
  return Object.fromEntries(entries);
}

function byCountry<T extends { readonly country: string }>(
  records: readonly T[],
  table: (rows: readonly T[]) => SeedTable,
): SeedPart[] {
  return [...new Set(records.map(({ country }) => country))].map((scope) => ({
    scope,
    tables: [table(records.filter(({ country }) => country === scope))],
  }));
}

const quoted = (text: string): string => `'${text.replaceAll("'", "''")}'`;

function literal(type: ColumnType, value: Json): string {
  if (value === null) return "null";
  switch (type) {
    case "text":
    case "date":
      return quoted(String(value));
    case "bigint":
    case "boolean":
      return String(value);
    case "jsonb":
      return quoted(JSON.stringify(value));
    case "text[]":
      return Array.isArray(value) && value.length > 0
        ? `array[${value.map((element) => quoted(String(element))).join(", ")}]`
        : "'{}'";
    case "global_category":
      return `(select c.id from public.categories c where c.space_id is null and c.slug = ${quoted(String(value))})`;
    default: {
      const unknown: never = type;
      return unknown;
    }
  }
}

const SQL_RESERVED: readonly string[] = ["group"];

const identifier = (name: string): string => (SQL_RESERVED.includes(name) ? `"${name}"` : name);

function statement({ table, columns, key, keyFilter, rows }: SeedTable): string {
  const names = Object.keys(columns);
  const changing = names.filter((name) => !key.includes(name)).map(identifier);
  const values = rows.map(
    (row) =>
      `  (${Object.entries(columns)
        .map(([name, type]) => literal(type, row[name] ?? null))
        .join(", ")})`,
  );
  return [
    `insert into public.${table} (${names.map(identifier).join(", ")}) values`,
    values.join(",\n"),
    `on conflict (${key.join(", ")})${keyFilter === undefined ? "" : ` where ${keyFilter}`} do update set`,
    changing.map((name) => `  ${name} = excluded.${name}`).join(",\n"),
    `where (${changing.map((name) => `${table}.${name}`).join(", ")})`,
    `  is distinct from (${changing.map((name) => `excluded.${name}`).join(", ")});`,
  ].join("\n");
}

function repeatedKeys(parts: readonly SeedPart[]): string[] {
  const seen = new Set<string>();
  const problems: string[] = [];
  for (const { table, key, rows } of parts.flatMap(({ tables }) => tables)) {
    for (const row of rows) {
      const name = `${table} (${key.map((column) => String(row[column])).join(", ")})`;
      if (seen.has(name)) problems.push(`${name}: two records have this key`);
      seen.add(name);
    }
  }
  return problems;
}

/** The statements of every seed file, or every reason why the reference files give none. */
export function generate(
  input: ReferenceInput,
  sources: readonly ReferenceSource[] = REFERENCE_SOURCES,
): Generated {
  const readings = sources.map(({ read }) => read(input));
  const parts = readings.flatMap((reading) => reading.parts);
  const problems = [...readings.flatMap((reading) => reading.problems), ...repeatedKeys(parts)];
  if (problems.length > 0) return { ok: false, problems };
  const files = new Map<string, string[]>();
  for (const { scope, tables } of parts) {
    const file = scope === null ? "_global.sql" : `${scope.toLowerCase()}.sql`;
    const statements = tables.filter(({ rows }) => rows.length > 0).map(statement);
    files.set(file, [...(files.get(file) ?? []), ...statements]);
  }
  return {
    ok: true,
    files: new Map([...files].sort(([a], [b]) => (a < b ? -1 : 1))),
    parts,
    skipped: readings.flatMap((reading) => reading.skipped),
  };
}

const SUPABASE = "packages/supabase/supabase";
export const REFERENCE_DIR = `${SUPABASE}/seed/reference`;
export const MARKETS_DIR = `${SUPABASE}/seed/markets`;
export const MIGRATIONS_DIR = `${SUPABASE}/migrations`;
const SEED_MIGRATION = /^(\d{14})_seed_[a-z0-9_]+\.sql$/;
const SEED_FILE_HEADER = `-- Source: ${REFERENCE_DIR}, written by \`bun run seed:generate\`\n\n`;

const CODE_LISTS = {
  plaid_pfc_v2: "packages/categories/fixtures/plaid-pfc-v2-detailed.txt",
  saltedge_v6: "packages/categories/fixtures/saltedge-v6-personal.txt",
} as const;

const localesSchema = z.object({
  source: z.string(),
  locales: z.array(z.object({ tag: z.string() })),
});

export function codesOf(list: string): ReadonlySet<string> {
  return new Set(list.split("\n").filter((line) => line !== "" && !line.startsWith("#")));
}

export function readReference(root: string): ReferenceInput {
  const text = (path: string) => readFileSync(join(root, path), "utf8");
  const { source, locales } = localesSchema.parse(JSON.parse(text("packages/i18n/locales.json")));
  return {
    texts: new Map(
      readdirSync(join(root, REFERENCE_DIR)).map((file) => [
        file,
        text(`${REFERENCE_DIR}/${file}`),
      ]),
    ),
    locales: { source, tags: locales.map(({ tag }) => tag) },
    codeLists: new Map(
      Object.entries(CODE_LISTS).map(([provider, path]) => [provider, codesOf(text(path))]),
    ),
  };
}

const sqlFiles = (dir: string): string[] =>
  (existsSync(dir) ? readdirSync(dir) : []).filter((name) => name.endsWith(".sql")).sort();

const joined = (statements: Iterable<string>): string => `${[...statements].join("\n\n")}\n`;

const seedFileText = (statements: readonly string[]): string =>
  SEED_FILE_HEADER + joined(statements);

const migrationBody = (files: ReadonlyMap<string, readonly string[]>): string =>
  joined([...files.values()].flat());

export function newestSeedMigration(names: readonly string[]): string | undefined {
  return names
    .filter((name) => SEED_MIGRATION.test(name))
    .sort()
    .at(-1);
}

const withoutHeader = (sql: string): string => sql.replace(/^(?:--[^\n]*\n)+\n/, "");

/** Every way the committed seed files and the newest seed migration differ from the reference files. */
export function seedDrift(root: string, files: ReadonlyMap<string, readonly string[]>): string[] {
  const read = (path: string) => readFileSync(join(root, path), "utf8");
  const committed = sqlFiles(join(root, MARKETS_DIR));
  const problems = [
    ...committed.filter((name) => !files.has(name)).map((name) => `${name}: nothing generates it`),
    ...[...files].flatMap(([name, statements]) =>
      !committed.includes(name)
        ? [`${name}: is not written`]
        : read(`${MARKETS_DIR}/${name}`) === seedFileText(statements)
          ? []
          : [`${name}: is not what the reference files generate`],
    ),
  ];
  const newest = newestSeedMigration(sqlFiles(join(root, MIGRATIONS_DIR)));
  if (newest === undefined) return [...problems, "no generated seed migration"];
  return withoutHeader(read(`${MIGRATIONS_DIR}/${newest}`)) === migrationBody(files)
    ? problems
    : [
        ...problems,
        `${newest}: the newest seed migration is not what the reference files generate`,
      ];
}

/** The first free version of the lane's minute decade, from `now`, above every seed migration. */
export function nextVersion(lane: Lane, now: Date, migrations: readonly string[]): string {
  const used = new Set(migrations.map((name) => name.slice(0, 14)));
  const newest = newestSeedMigration(migrations)?.slice(0, 14) ?? "";
  for (let hour = now.getTime(); ; hour += 3_600_000) {
    const prefix = new Date(hour).toISOString().slice(0, 13).replace(/\D/g, "");
    for (let minute = 0; minute < 10; minute += 1) {
      const version = `${prefix}${LANE_MINUTES[lane]}${minute}00`;
      if (version > newest && !used.has(version)) return version;
    }
  }
}

export type SeedIdentity = {
  readonly slug: string;
  readonly block: string;
  readonly band: string;
  readonly lane: Lane;
};

export type Written =
  | { readonly kind: "unchanged"; readonly migration: string }
  | { readonly kind: "written"; readonly migration: string }
  | { readonly kind: "identity_needed" };

/** Writes the seed files, and one migration of the lane when the newest one does not hold the rows. */
export function writeSeed(
  root: string,
  files: ReadonlyMap<string, readonly string[]>,
  identity: SeedIdentity | undefined,
  now: Date,
): Written {
  const marketsDir = join(root, MARKETS_DIR);
  const migrationsDir = join(root, MIGRATIONS_DIR);
  const migrations = sqlFiles(migrationsDir);
  const newest = newestSeedMigration(migrations);
  const body = migrationBody(files);
  const holder =
    newest !== undefined &&
    withoutHeader(readFileSync(join(migrationsDir, newest), "utf8")) === body
      ? newest
      : undefined;
  if (holder === undefined && identity === undefined) return { kind: "identity_needed" };

  mkdirSync(marketsDir, { recursive: true });
  for (const name of sqlFiles(marketsDir)) {
    if (!files.has(name)) rmSync(join(marketsDir, name));
  }
  for (const [name, statements] of files) {
    writeFileSync(join(marketsDir, name), seedFileText(statements));
  }
  if (holder !== undefined) return { kind: "unchanged", migration: holder };
  if (identity === undefined) return { kind: "identity_needed" };
  const { slug, block, band, lane } = identity;
  const migration = `${nextVersion(lane, now, migrations)}_seed_${slug}.sql`;
  const header = `-- stack lane: ${lane}\n-- Context: Enrichment · Platform · Block: ${block} · Band: ${band}\n\n`;
  writeFileSync(join(migrationsDir, migration), header + body);
  return { kind: "written", migration };
}

const USAGE =
  "usage: bun run seed:generate [<slug> <B<nn>/S<n>> <NN–NN>], in a worktree whose .env names its stack lane";

const argsSchema = z.tuple([
  z.string().regex(/^[a-z0-9_]+$/),
  z.string().regex(/^B\d{2}[a-z]?\/S\d+[a-z]?$/),
  z.string().regex(/^\d{2}–\d{2}$/),
]);

function identityOf(argv: readonly string[]): SeedIdentity | undefined {
  const args = argsSchema.safeParse(argv);
  const lane = parseLane(process.env.SUMDOOR_STACK_LANE ?? "");
  if (!args.success || !lane.ok) return undefined;
  const [slug, block, band] = args.data;
  return { slug, block, band, lane: lane.lane };
}

function main(argv: readonly string[]): number {
  const root = resolve(import.meta.dir, "..");
  const identity = identityOf(argv);
  if (argv.length > 0 && identity === undefined) {
    console.error(USAGE);
    return 1;
  }
  const generated = generate(readReference(root));
  if (!generated.ok) {
    for (const problem of generated.problems) console.error(`seed:generate: ${problem}`);
    return 1;
  }
  const written = writeSeed(root, generated.files, identity, new Date());
  switch (written.kind) {
    case "identity_needed":
      console.error(`seed:generate: the rows changed, so a new migration is due\n${USAGE}`);
      return 1;
    case "unchanged":
      console.log(`seed:generate: ${written.migration} already holds these rows`);
      break;
    case "written":
      console.log(`seed:generate: wrote ${MIGRATIONS_DIR}/${written.migration}`);
      break;
    default: {
      const unknown: never = written;
      return unknown;
    }
  }
  for (const record of generated.skipped) {
    console.log(`seed:generate: not verified, no row: ${record}`);
  }
  return 0;
}

if (import.meta.main) process.exit(main(process.argv.slice(2)));
