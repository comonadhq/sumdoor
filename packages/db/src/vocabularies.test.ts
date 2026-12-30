import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type postgres from "postgres";

import type {
  accountBalancesDaily,
  accounts,
  accountWrappers,
  activities,
  attachments,
  baseCurrencyRuns,
  billOccurrences,
  categories,
  categoryMappings,
  duplicateCandidates,
  exports,
  fxRates,
  importBatches,
  importPresets,
  inboxItems,
  matchSuggestions,
  merchantAliases,
  merchants,
  merchantSubmissions,
  notificationDeliveries,
  notificationSettings,
  oauthClientsInPrivate,
  oauthCodesInPrivate,
  platformAdminInPrivate,
  platformAuditInPrivate,
  providerCredentialsInPrivate,
  providerWebhooksInPrivate,
  reconciliations,
  recurringEvents,
  recurringRejections,
  recurringSeries,
  rollupsMonthly,
  spaces,
  taxRules,
  transactions,
  transactionSplits,
  transfers,
  transferSuggestions,
  users,
  valuations,
} from "./schema";
import { connect } from "./test/database";
import { deriveOwnerDatabaseUrl } from "./test/owner";
import {
  type ACCOUNT_BALANCE_SOURCES,
  type ACCOUNT_CLASSIFICATIONS,
  type ACCOUNT_KINDS,
  type AccountBalanceSource,
  type AccountClassification,
  type AccountKind,
  type ACTIVITY_ACTOR_KINDS,
  type ACTIVITY_BANDS,
  type ACTIVITY_DOORS,
  type ACTIVITY_STATUSES,
  type ActivityActorKind,
  type ActivityBand,
  type ActivityDoor,
  type ActivityStatus,
  type ANALYTICS_CONSENTS,
  type AnalyticsConsent,
  type ATTACHMENT_KINDS,
  type AttachmentKind,
  type BASE_CURRENCY_RUN_STATUSES,
  type BaseCurrencyRunStatus,
  type BILL_SOURCES,
  type BILL_STATUSES,
  type CATEGORY_COLOURS,
  type CATEGORY_FLOW_TYPE_DEFAULTS,
  type CATEGORY_MAPPING_MATCHES,
  type CATEGORY_MAPPING_PROVIDERS,
  type CategoryColour,
  type CategoryFlowTypeDefault,
  type CategoryMappingMatch,
  type CategoryMappingProvider,
  type COST_BASIS_METHODS,
  type CostBasisMethod,
  type CREDENTIAL_PROVIDERS,
  type CredentialProvider,
  type DeliveryDetail,
  type DeliveryReason,
  type DeliveryStatus,
  type DUPLICATE_CANDIDATE_STATUSES,
  type DUPLICATE_PROPOSAL_TIERS,
  type DuplicateCandidateStatus,
  type EXPORT_DELIMITERS,
  type EXPORT_KINDS,
  type ExportDelimiter,
  type ExportKind,
  FLOW_TYPES,
  type FlowType,
  type FX_RATE_PROVIDERS,
  type FxRateProvider,
  IMPORT_BATCH_SIGNAGES,
  type IMPORT_BATCH_SOURCES,
  type IMPORT_BATCH_STATUSES,
  type IMPORT_PRESET_DATE_FORMATS,
  type IMPORT_PRESET_DECIMAL_SEPARATORS,
  type IMPORT_PRESET_TARGETS,
  type Importance,
  IMPORTANCES,
  type ImportBatchSignage,
  type ImportBatchSource,
  type ImportBatchStatus,
  type ImportPresetDateFormat,
  type ImportPresetDecimalSeparator,
  type ImportPresetTarget,
  type INBOX_SOURCES,
  type INBOX_STATUSES,
  type INBOX_TYPES,
  type InboxSource,
  type InboxStatus,
  type InboxType,
  LANE_A_ACTIVITY_TYPES,
  LANE_B_ACTIVITY_TYPES,
  type LANE_C_ACTIVITY_TYPES,
  type MATCH_SUGGESTION_STATUSES,
  type MATCH_TYPES,
  type MatchSuggestionStatus,
  type MatchType,
  type MERCHANT_ALIAS_KINDS,
  type MERCHANT_ALIAS_PROVIDERS,
  type MERCHANT_ALIAS_SCOPES,
  type MERCHANT_ALIAS_STATUSES,
  type MERCHANT_LOGO_SOURCES,
  type MERCHANT_STATUSES,
  type MERCHANT_SUBMISSION_KINDS,
  type MERCHANT_SUBMISSION_STATUSES,
  type MerchantAliasKind,
  type MerchantAliasProvider,
  type MerchantAliasScope,
  type MerchantAliasStatus,
  type MerchantLogoSource,
  type MerchantStatus,
  type MerchantSubmissionKind,
  type MerchantSubmissionStatus,
  type NotificationChannel,
  type OAUTH_CODE_CHALLENGE_METHODS,
  type OAUTH_REGISTRATION_KINDS,
  type OAuthCodeChallengeMethod,
  type OAuthRegistrationKind,
  type PLATFORM_CAPABILITIES,
  type PlatformCapability,
  type PROVIDER_WEBHOOK_SENDERS,
  type ProviderWebhookSender,
  type RECONCILIATION_REASONS,
  type RECONCILIATION_STATUSES,
  type SERIES_CADENCES,
  type SERIES_DIRECTIONS,
  type SERIES_EVENT_KINDS,
  type SERIES_SOURCES,
  type SERIES_STATUSES,
  type SPACE_PLANS,
  type SpacePlan,
  type TAX_RULE_KINDS,
  type TaxRuleKind,
  type TRANSACTION_COUNTRY_SOURCES,
  TRANSACTION_KINDS,
  type TRANSACTION_MERCHANT_SOURCES,
  type TRANSACTION_METHODS,
  type TRANSACTION_PROVIDER_MODES,
  type TRANSACTION_STATUSES,
  type TransactionCountrySource,
  type TransactionKind,
  type TransactionMerchantSource,
  type TransactionMethod,
  type TransactionProviderMode,
  type TransactionStatus,
  TRANSFER_KINDS,
  type TRANSFER_STATUSES,
  type TRANSFER_SUGGESTION_STATUSES,
  type TransferKind,
  type TransferStatus,
  type TransferSuggestionStatus,
  type VALUATION_KINDS,
  type ValuationKind,
  VOCABULARY_COLUMNS,
  type VocabularyColumn,
  type WRAPPER_LIQUIDITIES,
  type WrapperLiquidity,
} from "./vocabularies";

type Constraint = { schema: string; table: string; name: string; definition: string };

const LITERAL = /'((?:[^']|'')*)'::[a-z ]+(?:\[\])?/g;
// The shapes of a value list the walk reads, as pg_get_constraintdef prints them:
// `col = ANY (ARRAY[…])`, `col <@ ARRAY[…]` and `col = '…'::type`.
const LISTS = [/\b(\w+) = ANY \(ARRAY\[([^\]]*)\]\)/g, /\b(\w+) <@ ARRAY\[([^\]]*)\]/g];
const SINGLE = /\b(\w+) = ('(?:[^']|'')*'::[a-z ]+)/g;

/**
 * The casts a varchar column's CHECK is printed with — `(col)::text = …`, `(col)::text[] <@ …` and
 * `(ARRAY['a'::character varying, …])::text[]` — are reduced to the shapes above, so a varchar
 * column's list is read as a text column's is (derive-schema.ts types both with their tuple). A cast
 * inside an expression (`lower((col)::text) = …`) is left as it is.
 */
const plain = (definition: string) =>
  definition
    .replace(/\((\w+)\)::text(?:\[\])?(?= (?:=|<@) )/g, "$1")
    .replace(/\((ARRAY\[[^\]]*\])\)::text\[\]/g, "$1");

const literals = (text: string) =>
  [...text.matchAll(LITERAL)].map((m) => (m[1] ?? "").replace(/''/g, "'"));

type Checked = { values: Set<string>; lists: string[][] };

/**
 * What each column's CHECKs name, keyed `schema.table.column`: every value, and each list as written
 * (`= ANY (ARRAY[…])`, `<@ ARRAY[…]`), whose order a tuple follows. A single `col = '…'` adds its
 * value and no order of its own: it may be the whole vocabulary (`code_challenge_method = 'S256'`) or
 * one arm of a rule about another column (`client_metadata_url is null or registration_kind = 'cimd'`).
 * A list that holds no quoted value (`n = ANY (ARRAY[1, 2])`) is not a vocabulary: a tuple holds text
 * values, so none could mirror it.
 */
function checkedValues(constraints: Constraint[]): Map<string, Checked> {
  const out = new Map<string, Checked>();
  const at = (key: string) => {
    const entry = out.get(key) ?? { values: new Set<string>(), lists: [] };
    out.set(key, entry);
    return entry;
  };
  for (const c of constraints) {
    const definition = plain(c.definition);
    for (const pattern of LISTS) {
      for (const m of definition.matchAll(pattern)) {
        const list = literals(m[2] ?? "");
        if (list.length === 0) continue;
        const entry = at(`${c.schema}.${c.table}.${m[1]}`);
        entry.lists.push(list);
        for (const v of list) entry.values.add(v);
      }
    }
    for (const m of definition.matchAll(SINGLE)) {
      const entry = at(`${c.schema}.${c.table}.${m[1]}`);
      for (const v of literals(m[2] ?? "")) entry.values.add(v);
    }
  }
  return out;
}

/** Every disagreement between the registered tuples and the CHECKs; [] when they agree. */
function vocabularyDrift(
  constraints: Constraint[],
  registry: ReadonlyMap<string, readonly string[]>,
): string[] {
  const checked = checkedValues(constraints);
  const out: string[] = [];
  for (const [column, { values }] of [...checked].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const tuple = registry.get(column);
    if (!tuple) {
      out.push(
        `${column}: a CHECK lists [${[...values].join(", ")}] but vocabularies.ts registers no tuple`,
      );
    } else {
      for (const v of values) {
        if (!tuple.includes(v)) out.push(`${column}: the CHECK allows "${v}", the tuple does not`);
      }
    }
  }
  for (const [column, tuple] of registry) {
    const entry = checked.get(column);
    if (!entry) {
      out.push(`${column}: vocabularies.ts registers a tuple but no CHECK lists its values`);
      continue;
    }
    for (const v of tuple) {
      if (!entry.values.has(v)) {
        out.push(`${column}: the tuple has "${v}", the CHECK does not allow it`);
      }
    }
    for (const list of entry.lists) {
      const inTupleOrder = tuple.filter((v) => list.includes(v));
      if (inTupleOrder.length === list.length && inTupleOrder.join("\n") !== list.join("\n")) {
        out.push(
          `${column}: the tuple's order [${inTupleOrder.join(", ")}] is not the CHECK's [${list.join(", ")}]`,
        );
      }
    }
  }
  return out;
}

let sql: postgres.Sql;
let constraints: Constraint[];

beforeAll(async () => {
  sql = await connect(deriveOwnerDatabaseUrl());
  constraints = await sql<Constraint[]>`
    select n.nspname as schema, c.relname as table, con.conname as name,
           pg_get_constraintdef(con.oid) as definition
    from pg_constraint con
    join pg_class c on c.oid = con.conrelid
    join pg_namespace n on n.oid = c.relnamespace
    where con.contype = 'c' and n.nspname in ('public', 'private')
    order by 1, 2, 3
  `;
});

afterAll(async () => {
  await sql?.end({ timeout: 5 });
});

test("lane B registers the email settings audit type once", () => {
  expect(
    LANE_B_ACTIVITY_TYPES.filter((type) => type === "notification_settings_changed"),
  ).toHaveLength(1);
});

describe("[control:B10-VOCABULARIES] vocabularies.ts and the CHECKs agree", () => {
  test("every registered tuple equals its columns' CHECK values, and every value list the walk reads is registered", () => {
    expect(vocabularyDrift(constraints, VOCABULARY_COLUMNS)).toEqual([]);
  });

  test("the v0 vocabularies are registered (positive control: the walk sees them)", () => {
    const checked = checkedValues(constraints);
    expect([...(checked.get("public.spaces.plan")?.values ?? [])]).toEqual([
      "beta",
      "trial",
      "core",
      "connected",
      "comp",
      "lapsed",
    ]);
    for (const column of VOCABULARY_COLUMNS.keys()) expect(checked.has(column)).toBe(true);
  });
});

describe("planted controls", () => {
  const plan = (values: string[]): Constraint => ({
    schema: "public",
    table: "spaces",
    name: "spaces_plan_check",
    definition: `CHECK ((plan = ANY (ARRAY[${values.map((v) => `'${v}'::text`).join(", ")}])))`,
  });
  const registry = new Map<VocabularyColumn, readonly string[]>([
    ["public.spaces.plan", ["beta", "trial"]],
  ]);

  test("preset signage shares the batch tuple and a target added only in code fails", () => {
    expect(VOCABULARY_COLUMNS.get("public.import_presets.signage")).toBe(IMPORT_BATCH_SIGNAGES);
    const extra = new Map(VOCABULARY_COLUMNS);
    extra.set("public.import_presets.target", ["transactions", "trades", "other"]);
    expect(vocabularyDrift(constraints, extra)).toEqual([
      'public.import_presets.target: the tuple has "other", the CHECK does not allow it',
    ]);
  });

  test("a value added to the CHECK only is red", () => {
    expect(vocabularyDrift([plan(["beta", "trial", "gold"])], registry)).toEqual([
      'public.spaces.plan: the CHECK allows "gold", the tuple does not',
    ]);
  });

  test("a value added to the tuple only is red", () => {
    expect(vocabularyDrift([plan(["beta"])], registry)).toEqual([
      'public.spaces.plan: the tuple has "trial", the CHECK does not allow it',
    ]);
  });

  test("the same values in another order are red", () => {
    expect(vocabularyDrift([plan(["trial", "beta"])], registry)).toEqual([
      "public.spaces.plan: the tuple's order [beta, trial] is not the CHECK's [trial, beta]",
    ]);
    expect(vocabularyDrift([plan(["beta", "trial"])], registry)).toEqual([]);
  });

  test("a single-value comparison on a listed column adds no order of its own", () => {
    // oauth_clients: `registration_kind in (…)` beside `… or registration_kind = 'cimd'`, whose
    // constraint sorts first by name.
    const planted: Constraint[] = [
      {
        schema: "private",
        table: "c",
        name: "a_rule_about_another_column",
        definition: "CHECK (((url IS NULL) OR (kind = 'cimd'::text)))",
      },
      {
        schema: "private",
        table: "c",
        name: "kind_check",
        definition: "CHECK ((kind = ANY (ARRAY['dcr'::text, 'cimd'::text, 'static'::text])))",
      },
    ];
    expect(
      vocabularyDrift(planted, new Map([["private.c.kind", ["dcr", "cimd", "static"]]])),
    ).toEqual([]);
    expect(
      vocabularyDrift(planted, new Map([["private.c.kind", ["cimd", "dcr", "static"]]])),
    ).toEqual([
      "private.c.kind: the tuple's order [cimd, dcr, static] is not the CHECK's [dcr, cimd, static]",
    ]);
  });

  test("a tuple registered on a column with no value-listing CHECK is red", () => {
    expect(vocabularyDrift([], registry)).toEqual([
      "public.spaces.plan: vocabularies.ts registers a tuple but no CHECK lists its values",
    ]);
  });

  test("a value holding a quote or a space is read whole, in a text list and in a varchar list with its casts", () => {
    // As Postgres prints them: a text column's list, and a varchar column's with its casts.
    const planted: Constraint[] = [
      {
        schema: "public",
        table: "t",
        name: "a",
        definition: "CHECK ((kind = ANY (ARRAY['it''s'::text, 'two words'::text])))",
      },
      {
        schema: "public",
        table: "t",
        name: "b",
        definition:
          "CHECK (((code)::text = ANY ((ARRAY['it''s'::character varying, 'two words'::character varying])::text[])))",
      },
    ];
    const tuple = ["it's", "two words"];
    expect(
      vocabularyDrift(
        planted,
        new Map([
          ["public.t.kind", tuple],
          ["public.t.code", tuple],
        ]),
      ),
    ).toEqual([]);
  });

  test("a varchar column's list is read with its casts: unregistered it is red, registered it is green", () => {
    // What Postgres prints for `kind varchar(12) check (kind in ('dcr', 'cimd'))`,
    // `one varchar(12) check (one = 'S256')` and `tags varchar(12)[] check (tags::text[] <@ array['p'])`.
    const planted: Constraint[] = [
      {
        schema: "public",
        table: "t",
        name: "a",
        definition:
          "CHECK (((kind)::text = ANY ((ARRAY['dcr'::character varying, 'cimd'::character varying])::text[])))",
      },
      {
        schema: "public",
        table: "t",
        name: "b",
        definition: "CHECK (((one)::text = 'S256'::text))",
      },
      {
        schema: "public",
        table: "t",
        name: "c",
        definition: "CHECK (((tags)::text[] <@ ARRAY['p'::text]))",
      },
    ];
    expect(vocabularyDrift(planted, new Map())).toEqual([
      "public.t.kind: a CHECK lists [dcr, cimd] but vocabularies.ts registers no tuple",
      "public.t.one: a CHECK lists [S256] but vocabularies.ts registers no tuple",
      "public.t.tags: a CHECK lists [p] but vocabularies.ts registers no tuple",
    ]);
    const registered = new Map<string, readonly string[]>([
      ["public.t.kind", ["dcr", "cimd"]],
      ["public.t.one", ["S256"]],
      ["public.t.tags", ["p"]],
    ]);
    expect(vocabularyDrift(planted, registered)).toEqual([]);
    expect(
      vocabularyDrift(planted, new Map([...registered, ["public.t.kind", ["cimd", "dcr"]]])),
    ).toEqual(["public.t.kind: the tuple's order [cimd, dcr] is not the CHECK's [dcr, cimd]"]);
  });

  test("a list with no quoted value is not a vocabulary, and a cast inside an expression names no column", () => {
    const planted: Constraint[] = [
      { schema: "public", table: "t", name: "a", definition: "CHECK ((n = ANY (ARRAY[1, 2])))" },
      { schema: "public", table: "t", name: "b", definition: "CHECK ((n1 = 1))" },
      {
        schema: "public",
        table: "t",
        name: "c",
        definition: "CHECK ((lower((kind)::text) = 'a'::text))",
      },
    ];
    expect(vocabularyDrift(planted, new Map())).toEqual([]);
    // Nothing can be registered on it either: a tuple needs a CHECK that lists its text values.
    expect(vocabularyDrift(planted, new Map([["public.t.n", ["1", "2"]]]))).toEqual([
      "public.t.n: vocabularies.ts registers a tuple but no CHECK lists its values",
    ]);
  });

  test("a value list on an unregistered column is red, in each of the three shapes", () => {
    const planted: Constraint[] = [
      {
        schema: "public",
        table: "t",
        name: "a",
        definition: "CHECK ((kind = ANY (ARRAY['x'::text, 'y'::text])))",
      },
      { schema: "public", table: "t", name: "b", definition: "CHECK ((tags <@ ARRAY['p'::text]))" },
      { schema: "private", table: "u", name: "c", definition: "CHECK ((method = 'S256'::text))" },
    ];
    expect(vocabularyDrift(planted, new Map())).toEqual([
      "private.u.method: a CHECK lists [S256] but vocabularies.ts registers no tuple",
      "public.t.kind: a CHECK lists [x, y] but vocabularies.ts registers no tuple",
      "public.t.tags: a CHECK lists [p] but vocabularies.ts registers no tuple",
    ]);
  });

  test("a CHECK that compares with <> or ~ lists no values", () => {
    const planted: Constraint[] = [
      {
        schema: "public",
        table: "t",
        name: "a",
        definition: "CHECK ((base_currency <> 'XXX'::bpchar))",
      },
      {
        schema: "public",
        table: "t",
        name: "b",
        definition: "CHECK ((code ~ '^[A-Z]{3}$'::text))",
      },
    ];
    expect(vocabularyDrift(planted, new Map())).toEqual([]);
  });
});

// The planted definitions above are texts; these are what the stack's Postgres prints today, read
// from a temporary table on this connection, so a Postgres that prints another shape is red here.
describe("what Postgres prints for a value list", () => {
  test("a list on a text, varchar or char column, an array's `<@` and a single value are each read to their column", async () => {
    await sql`
      create temp table vocabulary_probe (
        t text check (t in ('a', 'b')),
        t_one text check (t_one = 'a'),
        t_array text[] check (t_array <@ array['a', 'b']),
        v varchar(20) check (v in ('a', 'b')),
        v_any varchar(20) check (v_any = any (array['a', 'b'])),
        v_one varchar(20) check (v_one = 'a'),
        v_array varchar(20)[] check (v_array <@ array['a', 'b']::varchar[]),
        v_array_as_text varchar(20)[] check (v_array_as_text::text[] <@ array['a', 'b']),
        c char(1) check (c in ('a', 'b')),
        n integer check (n in (1, 2)),
        n_one integer check (n_one = 1),
        in_an_expression varchar(20) check (lower(in_an_expression) = 'a')
      )
    `;
    const printed = await sql<Constraint[]>`
      select 'pg_temp' as schema, 'vocabulary_probe' as table, conname as name,
             pg_get_constraintdef(oid) as definition
      from pg_constraint
      where conrelid = 'vocabulary_probe'::regclass and contype = 'c'
      order by conname
    `;
    // The varchar shapes the walk reduces, as printed: the control is on the cast forms.
    const definitionOf = (name: string) => printed.find((c) => c.name === name)?.definition;
    expect(definitionOf("vocabulary_probe_v_check")).toBe(
      "CHECK (((v)::text = ANY ((ARRAY['a'::character varying, 'b'::character varying])::text[])))",
    );
    expect(definitionOf("vocabulary_probe_v_one_check")).toBe(
      "CHECK (((v_one)::text = 'a'::text))",
    );
    expect(definitionOf("vocabulary_probe_v_array_as_text_check")).toBe(
      "CHECK (((v_array_as_text)::text[] <@ ARRAY['a'::text, 'b'::text]))",
    );
    const read = Object.fromEntries(
      [...checkedValues(printed)].map(([column, { values, lists }]) => [
        column.replace("pg_temp.vocabulary_probe.", ""),
        { values: [...values], lists },
      ]),
    );
    const list = { values: ["a", "b"], lists: [["a", "b"]] };
    const one = { values: ["a"], lists: [] };
    expect(read).toEqual({
      t: list,
      t_one: one,
      t_array: list,
      v: list,
      v_any: list,
      v_one: one,
      v_array: list,
      v_array_as_text: list,
      c: list,
    });
  });
});

/** `true` only when the two types are the same type; `string` is not a union of literals. */
type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
/** Compiles only for `true`: a line below whose two types differ is a compile error on that line. */
type Held<T extends true> = T;

type Plans = "beta" | "trial" | "core" | "connected" | "comp" | "lapsed";
type Capabilities = "governance" | "support";
type CategoryFlowTypeDefaults =
  "essential_regular" | "discretionary_irregular" | "fees_interest" | "loan_principal";
type CategoryColours =
  "chart-1" | "chart-2" | "chart-3" | "chart-4" | "chart-5" | "chart-6" | "chart-7" | "chart-8";
type AccountKinds =
  | "checking"
  | "savings"
  | "credit_card"
  | "loan"
  | "mortgage"
  | "investment"
  | "crypto"
  | "ewallet"
  | "cash"
  | "property"
  | "vehicle"
  | "pension"
  | "other";
type CostBasisMethods = "section_104" | "fifo" | "average" | "specific_id";
type AccountBalanceSources =
  "provider" | "derived" | "reverse_derived" | "valuation" | "adjustment";
type ValuationKinds = "reconciliation" | "opening_anchor" | "current_anchor";
type TransactionStatuses = "pending" | "posted" | "excluded" | "needs_review";
type TransactionKinds =
  | "standard"
  | "transfer"
  | "cc_payment"
  | "cash_advance"
  | "balance_transfer"
  | "loan_payment"
  | "loan_interest"
  | "refund"
  | "adjustment"
  | "cash_withdrawal";
type FlowTypes =
  | "income"
  | "essential_regular"
  | "discretionary_irregular"
  | "fees_interest"
  | "savings_investment"
  | "loan_principal"
  | "refund"
  | "transfer"
  | "uncategorised";
type TransactionMethods =
  | "payment"
  | "card_purchase"
  | "card_atm"
  | "transfer"
  | "ach"
  | "wire"
  | "deposit"
  | "interest"
  | "fee"
  | "other"
  | "unknown";
type TransactionProviderModes = "normal" | "fee" | "transfer";
type TransactionCountrySources = "provider_location" | "merchant" | "original_currency" | "mcc";
type AttachmentKinds = "receipt" | "invoice" | "statement";
type ImportBatchSources = "csv" | "ofx" | "qif" | "preset";
type ImportBatchSignages = "outflow_negative" | "outflow_positive";
type ImportBatchStatuses = "pending" | "running" | "completed" | "failed";
type ActivityBands = "notify" | "audit";
type ActivityActorKinds = "user" | "agent" | "platform" | "system";
type ActivityDoors = "trpc" | "rest" | "mcp" | "cli" | "job" | "chat" | "email";
type ActivityStatuses = "unread" | "read";
type CategoryMappingProviders =
  "plaid_pfc_v2" | "saltedge_v6" | "mcc" | "ofx" | "monarch" | "lunchmoney" | "ynab";

type ActivityTypesByLane = [
  Held<
    Equal<
      typeof LANE_B_ACTIVITY_TYPES,
      readonly [
        "category_created",
        "category_updated",
        "category_deleted",
        "import_created",
        "import_requested",
        "import_completed",
        "import_undone",
        "import_restored",
        "notification_settings_changed",
        "duplicate_found",
        "duplicate_merged",
        "duplicate_dismissed",
        "reconciliation_started",
        "transaction_canonical_moved",
        "transaction_needs_review",
        "notification_marked_read",
        "notification_preferences_changed",
      ]
    >
  >,
  Held<
    Equal<
      typeof LANE_C_ACTIVITY_TYPES,
      readonly [
        "base_currency_recomputed",
        "export_requested",
        "export_completed",
        "transactions_enriched",
        "merchant_submitted",
        "merchant_assigned",
        "merchant_approved",
        "merchant_rejected",
        "merchant_retired",
        "merchant_merged",
        "merchant_updated",
        "inbox_received",
        "receipt_extracted",
        "receipt_match_suggested",
        "receipt_matched",
        "receipt_match_declined",
        "receipt_unmatched",
        "receipt_match_expired",
        "inbox_transaction_created",
        "inbox_sender_block_changed",
        "inbox_address_rotated",
        "inbox_deleted",
        "inbox_no_match",
        "api_key_tools_updated",
      ]
    >
  >,
];

/**
 * The types, checked when this file is compiled (`bun run typecheck`) and not when it runs. A tuple,
 * a union or a derived column that widened to `string` — the `const` dropped from
 * `vocabulary<const T …>`, a column rendered without its `enum` — fails `Held` on its line.
 */
type Static = [
  Held<
    Equal<typeof IMPORTANCES, readonly ["essential", "subscription", "income", "transfer", "other"]>
  >,
  Held<Equal<Importance, (typeof IMPORTANCES)[number]>>,
  Held<
    Equal<(typeof billOccurrences.$inferSelect)["cadence"], (typeof SERIES_CADENCES)[number] | null>
  >,
  Held<Equal<(typeof billOccurrences.$inferSelect)["source"], (typeof BILL_SOURCES)[number]>>,
  Held<Equal<(typeof billOccurrences.$inferSelect)["status"], (typeof BILL_STATUSES)[number]>>,
  Held<Equal<(typeof recurringEvents.$inferSelect)["kind"], (typeof SERIES_EVENT_KINDS)[number]>>,
  Held<
    Equal<
      (typeof recurringRejections.$inferSelect)["direction"],
      (typeof SERIES_DIRECTIONS)[number]
    >
  >,
  Held<Equal<(typeof recurringSeries.$inferSelect)["cadence"], (typeof SERIES_CADENCES)[number]>>,
  Held<
    Equal<(typeof recurringSeries.$inferSelect)["direction"], (typeof SERIES_DIRECTIONS)[number]>
  >,
  Held<Equal<(typeof recurringSeries.$inferSelect)["flowTypeOverride"], FlowType | null>>,
  Held<Equal<(typeof recurringSeries.$inferSelect)["importance"], Importance>>,
  Held<Equal<(typeof recurringSeries.$inferSelect)["source"], (typeof SERIES_SOURCES)[number]>>,
  Held<Equal<(typeof recurringSeries.$inferSelect)["status"], (typeof SERIES_STATUSES)[number]>>,
  // each tuple: its literal values, in order, read-only
  Held<
    Equal<typeof SPACE_PLANS, readonly ["beta", "trial", "core", "connected", "comp", "lapsed"]>
  >,
  Held<Equal<typeof ANALYTICS_CONSENTS, readonly ["granted", "denied"]>>,
  Held<Equal<typeof PLATFORM_CAPABILITIES, readonly ["governance", "support"]>>,
  Held<Equal<typeof OAUTH_REGISTRATION_KINDS, readonly ["dcr", "cimd", "static"]>>,
  Held<Equal<typeof OAUTH_CODE_CHALLENGE_METHODS, readonly ["S256"]>>,
  Held<Equal<typeof CREDENTIAL_PROVIDERS, readonly ["saltedge", "plaid"]>>,
  Held<Equal<typeof PROVIDER_WEBHOOK_SENDERS, readonly ["saltedge", "plaid", "resend"]>>,
  Held<Equal<typeof FX_RATE_PROVIDERS, readonly ["ecb", "ecb-carry"]>>,
  Held<
    Equal<
      typeof ACCOUNT_KINDS,
      readonly [
        "checking",
        "savings",
        "credit_card",
        "loan",
        "mortgage",
        "investment",
        "crypto",
        "ewallet",
        "cash",
        "property",
        "vehicle",
        "pension",
        "other",
      ]
    >
  >,
  Held<Equal<typeof ACCOUNT_CLASSIFICATIONS, readonly ["asset", "liability"]>>,
  Held<
    Equal<typeof COST_BASIS_METHODS, readonly ["section_104", "fifo", "average", "specific_id"]>
  >,
  Held<
    Equal<
      typeof ACCOUNT_BALANCE_SOURCES,
      readonly ["provider", "derived", "reverse_derived", "valuation", "adjustment"]
    >
  >,
  Held<
    Equal<typeof VALUATION_KINDS, readonly ["reconciliation", "opening_anchor", "current_anchor"]>
  >,
  Held<
    Equal<typeof TRANSACTION_STATUSES, readonly ["pending", "posted", "excluded", "needs_review"]>
  >,
  Held<
    Equal<
      typeof TRANSACTION_KINDS,
      readonly [
        "standard",
        "transfer",
        "cc_payment",
        "cash_advance",
        "balance_transfer",
        "loan_payment",
        "loan_interest",
        "refund",
        "adjustment",
        "cash_withdrawal",
      ]
    >
  >,
  Held<
    Equal<
      typeof FLOW_TYPES,
      readonly [
        "income",
        "essential_regular",
        "discretionary_irregular",
        "fees_interest",
        "savings_investment",
        "loan_principal",
        "refund",
        "transfer",
        "uncategorised",
      ]
    >
  >,
  Held<
    Equal<
      typeof TRANSACTION_METHODS,
      readonly [
        "payment",
        "card_purchase",
        "card_atm",
        "transfer",
        "ach",
        "wire",
        "deposit",
        "interest",
        "fee",
        "other",
        "unknown",
      ]
    >
  >,
  Held<Equal<typeof TRANSACTION_PROVIDER_MODES, readonly ["normal", "fee", "transfer"]>>,
  Held<
    Equal<
      typeof TRANSACTION_COUNTRY_SOURCES,
      readonly ["provider_location", "merchant", "original_currency", "mcc"]
    >
  >,
  Held<Equal<typeof ATTACHMENT_KINDS, readonly ["receipt", "invoice", "statement"]>>,
  Held<Equal<typeof IMPORT_BATCH_SOURCES, readonly ["csv", "ofx", "qif", "preset"]>>,
  Held<Equal<typeof IMPORT_BATCH_SIGNAGES, readonly ["outflow_negative", "outflow_positive"]>>,
  Held<Equal<typeof IMPORT_BATCH_STATUSES, readonly ["pending", "running", "completed", "failed"]>>,
  ActivityTypesByLane,
  Held<Equal<typeof ACTIVITY_BANDS, readonly ["notify", "audit"]>>,
  Held<Equal<typeof ACTIVITY_ACTOR_KINDS, readonly ["user", "agent", "platform", "system"]>>,
  Held<
    Equal<typeof ACTIVITY_DOORS, readonly ["trpc", "rest", "mcp", "cli", "job", "chat", "email"]>
  >,
  Held<Equal<typeof ACTIVITY_STATUSES, readonly ["unread", "read"]>>,
  Held<
    Equal<
      typeof CATEGORY_FLOW_TYPE_DEFAULTS,
      readonly ["essential_regular", "discretionary_irregular", "fees_interest", "loan_principal"]
    >
  >,
  Held<
    Equal<
      typeof CATEGORY_COLOURS,
      readonly [
        "chart-1",
        "chart-2",
        "chart-3",
        "chart-4",
        "chart-5",
        "chart-6",
        "chart-7",
        "chart-8",
      ]
    >
  >,
  Held<
    Equal<
      typeof CATEGORY_MAPPING_PROVIDERS,
      readonly ["plaid_pfc_v2", "saltedge_v6", "mcc", "ofx", "monarch", "lunchmoney", "ynab"]
    >
  >,
  Held<Equal<typeof CATEGORY_MAPPING_MATCHES, readonly ["exact", "parent_only"]>>,
  Held<Equal<typeof WRAPPER_LIQUIDITIES, readonly ["instant", "notice", "locked"]>>,
  Held<Equal<typeof TAX_RULE_KINDS, readonly ["allowance", "attribution"]>>,
  Held<Equal<typeof IMPORT_PRESET_DATE_FORMATS, readonly ["dmy", "mdy", "ymd"]>>,
  Held<Equal<typeof IMPORT_PRESET_DECIMAL_SEPARATORS, readonly ["point", "comma"]>>,
  Held<Equal<typeof IMPORT_PRESET_TARGETS, readonly ["transactions", "trades"]>>,
  Held<Equal<ImportPresetDateFormat, "dmy" | "mdy" | "ymd">>,
  Held<Equal<ImportPresetDecimalSeparator, "point" | "comma">>,
  Held<Equal<ImportPresetTarget, "transactions" | "trades">>,
  Held<Equal<typeof EXPORT_KINDS, readonly ["transactions", "space"]>>,
  Held<Equal<typeof EXPORT_DELIMITERS, readonly ["comma", "semicolon", "tab"]>>,
  Held<Equal<ExportKind, "transactions" | "space">>,
  Held<Equal<ExportDelimiter, "comma" | "semicolon" | "tab">>,
  Held<Equal<typeof BASE_CURRENCY_RUN_STATUSES, readonly ["running", "completed", "failed"]>>,
  Held<
    Equal<
      typeof MERCHANT_ALIAS_KINDS,
      readonly ["exact", "normalized", "regex", "prefix", "provider_entity"]
    >
  >,
  Held<Equal<typeof INBOX_SOURCES, readonly ["email", "upload", "chat", "mcp"]>>,
  Held<Equal<(typeof inboxItems.$inferSelect)["source"], InboxSource>>,
  Held<Equal<typeof INBOX_TYPES, readonly ["receipt", "invoice", "statement", "other"]>>,
  Held<Equal<(typeof inboxItems.$inferSelect)["type"], InboxType | null>>,
  Held<
    Equal<
      typeof INBOX_STATUSES,
      readonly ["processing", "archived", "pending", "suggested", "matched", "no_match"]
    >
  >,
  Held<Equal<(typeof inboxItems.$inferSelect)["status"], InboxStatus>>,
  Held<Equal<typeof MATCH_TYPES, readonly ["suggested", "high_confidence"]>>,
  Held<Equal<(typeof matchSuggestions.$inferSelect)["matchType"], MatchType>>,
  Held<
    Equal<typeof MATCH_SUGGESTION_STATUSES, readonly ["open", "confirmed", "declined", "expired"]>
  >,
  Held<Equal<(typeof matchSuggestions.$inferSelect)["status"], MatchSuggestionStatus>>,
  Held<Equal<typeof MERCHANT_ALIAS_PROVIDERS, readonly ["saltedge", "plaid", "csv", "manual"]>>,
  Held<Equal<typeof MERCHANT_ALIAS_SCOPES, readonly ["global", "space"]>>,
  Held<Equal<typeof MERCHANT_ALIAS_STATUSES, readonly ["active", "rejected"]>>,
  Held<Equal<typeof MERCHANT_LOGO_SOURCES, readonly ["admin", "logodev"]>>,
  Held<Equal<typeof MERCHANT_STATUSES, readonly ["pending", "approved", "rejected", "retired"]>>,
  Held<Equal<typeof MERCHANT_SUBMISSION_KINDS, readonly ["new", "correction"]>>,
  Held<Equal<typeof MERCHANT_SUBMISSION_STATUSES, readonly ["open", "approved", "rejected"]>>,
  Held<
    Equal<
      typeof TRANSACTION_MERCHANT_SOURCES,
      readonly [
        "exact",
        "normalized",
        "regex",
        "prefix",
        "provider_entity",
        "trigram",
        "model",
        "descriptor",
        "user",
      ]
    >
  >,
  // each exported union: those values
  Held<Equal<SpacePlan, Plans>>,
  Held<Equal<AnalyticsConsent, "granted" | "denied">>,
  Held<Equal<PlatformCapability, Capabilities>>,
  Held<Equal<OAuthRegistrationKind, "dcr" | "cimd" | "static">>,
  Held<Equal<OAuthCodeChallengeMethod, "S256">>,
  Held<Equal<CredentialProvider, "saltedge" | "plaid">>,
  Held<Equal<ProviderWebhookSender, "saltedge" | "plaid" | "resend">>,
  Held<Equal<FxRateProvider, "ecb" | "ecb-carry">>,
  Held<Equal<AccountKind, AccountKinds>>,
  Held<Equal<AccountClassification, "asset" | "liability">>,
  Held<Equal<CostBasisMethod, CostBasisMethods>>,
  Held<Equal<AccountBalanceSource, AccountBalanceSources>>,
  Held<Equal<ValuationKind, ValuationKinds>>,
  Held<Equal<TransactionStatus, TransactionStatuses>>,
  Held<Equal<TransactionKind, TransactionKinds>>,
  Held<Equal<FlowType, FlowTypes>>,
  Held<Equal<TransactionMethod, TransactionMethods>>,
  Held<Equal<TransactionProviderMode, TransactionProviderModes>>,
  Held<Equal<TransactionCountrySource, TransactionCountrySources>>,
  Held<Equal<AttachmentKind, AttachmentKinds>>,
  Held<Equal<ImportBatchSource, ImportBatchSources>>,
  Held<Equal<ImportBatchSignage, ImportBatchSignages>>,
  Held<Equal<ImportBatchStatus, ImportBatchStatuses>>,
  Held<Equal<ActivityBand, ActivityBands>>,
  Held<Equal<ActivityActorKind, ActivityActorKinds>>,
  Held<Equal<ActivityDoor, ActivityDoors>>,
  Held<Equal<ActivityStatus, ActivityStatuses>>,
  Held<Equal<CategoryFlowTypeDefault, CategoryFlowTypeDefaults>>,
  Held<Equal<CategoryColour, CategoryColours>>,
  Held<Equal<CategoryMappingProvider, CategoryMappingProviders>>,
  Held<Equal<CategoryMappingMatch, "exact" | "parent_only">>,
  Held<Equal<WrapperLiquidity, "instant" | "notice" | "locked">>,
  Held<Equal<TaxRuleKind, "allowance" | "attribution">>,
  Held<Equal<BaseCurrencyRunStatus, "running" | "completed" | "failed">>,
  Held<Equal<MerchantAliasKind, "exact" | "normalized" | "regex" | "prefix" | "provider_entity">>,
  Held<Equal<MerchantAliasProvider, "saltedge" | "plaid" | "csv" | "manual">>,
  Held<Equal<MerchantAliasScope, "global" | "space">>,
  Held<Equal<MerchantAliasStatus, "active" | "rejected">>,
  Held<Equal<MerchantLogoSource, "admin" | "logodev">>,
  Held<Equal<MerchantStatus, "pending" | "approved" | "rejected" | "retired">>,
  Held<Equal<MerchantSubmissionKind, "new" | "correction">>,
  Held<Equal<MerchantSubmissionStatus, "open" | "approved" | "rejected">>,
  Held<
    Equal<
      TransactionMerchantSource,
      | "exact"
      | "normalized"
      | "regex"
      | "prefix"
      | "provider_entity"
      | "trigram"
      | "model"
      | "descriptor"
      | "user"
    >
  >,
  // each derived column typed with a tuple: that union, with the column's nullability and shape
  Held<Equal<(typeof merchantAliases.$inferSelect)["kind"], MerchantAliasKind>>,
  Held<Equal<(typeof merchantAliases.$inferSelect)["provider"], MerchantAliasProvider | null>>,
  Held<Equal<(typeof merchantAliases.$inferSelect)["scope"], MerchantAliasScope>>,
  Held<Equal<(typeof merchantAliases.$inferSelect)["status"], MerchantAliasStatus>>,
  Held<Equal<(typeof merchants.$inferSelect)["logoSource"], MerchantLogoSource | null>>,
  Held<Equal<(typeof merchants.$inferSelect)["status"], MerchantStatus>>,
  Held<Equal<(typeof merchantSubmissions.$inferSelect)["kind"], MerchantSubmissionKind>>,
  Held<Equal<(typeof merchantSubmissions.$inferSelect)["status"], MerchantSubmissionStatus>>,
  Held<
    Equal<(typeof transactions.$inferSelect)["merchantSource"], TransactionMerchantSource | null>
  >,
  Held<Equal<(typeof spaces.$inferSelect)["plan"], Plans>>,
  Held<Equal<(typeof users.$inferSelect)["analyticsConsent"], "granted" | "denied" | null>>,
  Held<Equal<(typeof platformAdminInPrivate.$inferSelect)["capabilities"], Capabilities[]>>,
  Held<Equal<(typeof platformAuditInPrivate.$inferSelect)["capability"], Capabilities | null>>,
  Held<
    Equal<
      (typeof oauthClientsInPrivate.$inferSelect)["registrationKind"],
      "dcr" | "cimd" | "static"
    >
  >,
  Held<Equal<(typeof oauthCodesInPrivate.$inferSelect)["codeChallengeMethod"], "S256">>,
  Held<Equal<(typeof providerCredentialsInPrivate.$inferSelect)["provider"], "saltedge" | "plaid">>,
  Held<Equal<(typeof providerWebhooksInPrivate.$inferSelect)["provider"], ProviderWebhookSender>>,
  Held<Equal<(typeof fxRates.$inferSelect)["provider"], "ecb" | "ecb-carry">>,
  Held<Equal<(typeof accounts.$inferSelect)["kind"], AccountKinds>>,
  Held<Equal<(typeof accounts.$inferSelect)["classification"], "asset" | "liability">>,
  Held<Equal<(typeof accounts.$inferSelect)["costBasisMethod"], CostBasisMethods | null>>,
  Held<Equal<(typeof accountBalancesDaily.$inferSelect)["source"], AccountBalanceSources>>,
  Held<Equal<(typeof valuations.$inferSelect)["kind"], ValuationKinds>>,
  Held<
    Equal<
      typeof TRANSFER_KINDS,
      readonly [
        "transfer",
        "cc_payment",
        "cash_advance",
        "balance_transfer",
        "loan_payment",
        "cash_withdrawal",
      ]
    >
  >,
  Held<
    Equal<
      TransferKind,
      Exclude<TransactionKind, "standard" | "loan_interest" | "refund" | "adjustment">
    >
  >,
  Held<Equal<typeof DUPLICATE_PROPOSAL_TIERS, readonly [3, 4, 5]>>,
  Held<Equal<typeof DUPLICATE_CANDIDATE_STATUSES, readonly ["open", "merged", "dismissed"]>>,
  Held<Equal<(typeof duplicateCandidates.$inferSelect)["status"], DuplicateCandidateStatus>>,
  Held<Equal<typeof RECONCILIATION_STATUSES, readonly ["agreed", "mismatch", "not_available"]>>,
  Held<
    Equal<typeof RECONCILIATION_REASONS, readonly ["history_shallow", "no_balance", "needs_review"]>
  >,
  Held<
    Equal<(typeof reconciliations.$inferSelect)["status"], (typeof RECONCILIATION_STATUSES)[number]>
  >,
  Held<
    Equal<
      (typeof reconciliations.$inferSelect)["reason"],
      (typeof RECONCILIATION_REASONS)[number] | null
    >
  >,
  Held<Equal<typeof TRANSFER_STATUSES, readonly ["auto", "confirmed"]>>,
  Held<Equal<TransferStatus, "auto" | "confirmed">>,
  Held<Equal<typeof TRANSFER_SUGGESTION_STATUSES, readonly ["open", "accepted", "rejected"]>>,
  Held<Equal<TransferSuggestionStatus, "open" | "accepted" | "rejected">>,
  Held<Equal<(typeof transfers.$inferSelect)["kind"], TransferKind>>,
  Held<Equal<(typeof transfers.$inferSelect)["status"], TransferStatus>>,
  Held<Equal<(typeof transferSuggestions.$inferSelect)["kind"], TransferKind>>,
  Held<Equal<(typeof transferSuggestions.$inferSelect)["status"], TransferSuggestionStatus>>,
  Held<Equal<(typeof transactions.$inferSelect)["status"], TransactionStatuses>>,
  Held<Equal<(typeof transactions.$inferSelect)["kind"], TransactionKinds>>,
  Held<Equal<(typeof transactions.$inferSelect)["flowType"], FlowTypes>>,
  Held<Equal<(typeof transactions.$inferSelect)["flowTypeOverride"], FlowTypes | null>>,
  Held<Equal<(typeof transactions.$inferSelect)["method"], TransactionMethods | null>>,
  Held<Equal<(typeof transactions.$inferSelect)["providerMode"], TransactionProviderModes | null>>,
  Held<
    Equal<(typeof transactions.$inferSelect)["countrySource"], TransactionCountrySources | null>
  >,
  Held<Equal<(typeof rollupsMonthly.$inferSelect)["basis"], "accrual" | "cash">>,
  Held<Equal<(typeof rollupsMonthly.$inferSelect)["flowType"], FlowTypes>>,
  Held<Equal<(typeof transactionSplits.$inferSelect)["flowType"], FlowTypes | null>>,
  Held<Equal<(typeof attachments.$inferSelect)["kind"], AttachmentKinds>>,
  Held<Equal<(typeof importBatches.$inferSelect)["source"], ImportBatchSources>>,
  Held<Equal<(typeof importBatches.$inferSelect)["signage"], ImportBatchSignages>>,
  Held<Equal<(typeof importBatches.$inferSelect)["status"], ImportBatchStatuses>>,
  Held<Equal<(typeof importPresets.$inferSelect)["signage"], ImportBatchSignages>>,
  Held<Equal<(typeof importPresets.$inferSelect)["dateFormat"], ImportPresetDateFormat>>,
  Held<
    Equal<(typeof importPresets.$inferSelect)["decimalSeparator"], ImportPresetDecimalSeparator>
  >,
  Held<Equal<(typeof notificationSettings.$inferSelect)["channel"], NotificationChannel>>,
  Held<Equal<(typeof notificationDeliveries.$inferSelect)["channel"], NotificationChannel>>,
  Held<Equal<(typeof notificationDeliveries.$inferSelect)["status"], DeliveryStatus>>,
  Held<Equal<(typeof notificationDeliveries.$inferSelect)["reason"], DeliveryReason | null>>,
  Held<Equal<(typeof notificationDeliveries.$inferSelect)["detail"], DeliveryDetail>>,
  Held<Equal<(typeof importPresets.$inferSelect)["target"], ImportPresetTarget>>,
  Held<Equal<(typeof activities.$inferSelect)["band"], ActivityBands>>,
  Held<Equal<(typeof activities.$inferSelect)["actorKind"], ActivityActorKinds>>,
  Held<Equal<(typeof activities.$inferSelect)["door"], ActivityDoors | null>>,
  Held<Equal<(typeof activities.$inferSelect)["status"], ActivityStatuses | null>>,
  Held<Equal<(typeof categories.$inferSelect)["flowTypeDefault"], CategoryFlowTypeDefaults | null>>,
  Held<Equal<(typeof categories.$inferSelect)["colour"], CategoryColours | null>>,
  Held<Equal<(typeof categoryMappings.$inferSelect)["provider"], CategoryMappingProviders>>,
  Held<Equal<(typeof categoryMappings.$inferSelect)["match"], "exact" | "parent_only">>,
  Held<Equal<(typeof accountWrappers.$inferSelect)["liquidity"], "instant" | "notice" | "locked">>,
  Held<Equal<(typeof taxRules.$inferSelect)["kind"], "allowance" | "attribution">>,
  Held<Equal<(typeof exports.$inferSelect)["kind"], ExportKind>>,
  Held<Equal<(typeof exports.$inferSelect)["delimiter"], ExportDelimiter>>,
  Held<Equal<(typeof exports.$inferSelect)["status"], ImportBatchStatuses>>,
  Held<Equal<(typeof baseCurrencyRuns.$inferSelect)["status"], "running" | "completed" | "failed">>,
];
/** Positive control: `Equal` tells a widened type from the union, so these two are `false`. */
type Widened = [Equal<string, Plans>, Equal<readonly string[], typeof SPACE_PLANS>];

describe("[control:B07-VOCABULARIES] vocabularies.ts as types", () => {
  test("the compiler holds every tuple, union and derived vocabulary column: one column line per registered column", () => {
    // Both constants are typed by the lists above, so each also fails to compile if a list changes.
    const held: Static["length"] = 197;
    const widened: Widened = [false, false];
    expect([held, widened]).toEqual([197, [false, false]]);
    expect([...VOCABULARY_COLUMNS.keys()].sort()).toEqual([
      "private.oauth_clients.registration_kind",
      "private.oauth_codes.code_challenge_method",
      "private.platform_admin.capabilities",
      "private.platform_audit.capability",
      "private.provider_credentials.provider",
      "private.provider_webhooks.provider",
      "public.account_balances_daily.source",
      "public.account_wrappers.liquidity",
      "public.accounts.classification",
      "public.accounts.cost_basis_method",
      "public.accounts.kind",
      "public.activities.actor_kind",
      "public.activities.band",
      "public.activities.door",
      "public.activities.status",
      "public.attachments.kind",
      "public.base_currency_runs.status",
      "public.bill_occurrences.cadence",
      "public.bill_occurrences.source",
      "public.bill_occurrences.status",
      "public.categories.colour",
      "public.categories.flow_type_default",
      "public.category_mappings.match",
      "public.category_mappings.provider",
      "public.duplicate_candidates.status",
      "public.exports.delimiter",
      "public.exports.kind",
      "public.exports.status",
      "public.fx_rates.provider",
      "public.import_batches.signage",
      "public.import_batches.source",
      "public.import_batches.status",
      "public.import_presets.date_format",
      "public.import_presets.decimal_separator",
      "public.import_presets.signage",
      "public.import_presets.target",
      "public.inbox_items.source",
      "public.inbox_items.status",
      "public.inbox_items.type",
      "public.match_suggestions.match_type",
      "public.match_suggestions.status",
      "public.merchant_aliases.kind",
      "public.merchant_aliases.provider",
      "public.merchant_aliases.scope",
      "public.merchant_aliases.status",
      "public.merchant_submissions.kind",
      "public.merchant_submissions.status",
      "public.merchants.logo_source",
      "public.merchants.status",
      "public.notification_deliveries.channel",
      "public.notification_deliveries.detail",
      "public.notification_deliveries.reason",
      "public.notification_deliveries.status",
      "public.notification_settings.channel",
      "public.reconciliations.reason",
      "public.reconciliations.status",
      "public.recurring_events.kind",
      "public.recurring_rejections.direction",
      "public.recurring_series.cadence",
      "public.recurring_series.direction",
      "public.recurring_series.flow_type_override",
      "public.recurring_series.importance",
      "public.recurring_series.source",
      "public.recurring_series.status",
      "public.rollups_monthly.basis",
      "public.rollups_monthly.flow_type",
      "public.rule_runs.failure_code",
      "public.rule_runs.status",
      "public.spaces.plan",
      "public.tax_rules.kind",
      "public.transaction_splits.flow_type",
      "public.transactions.country_source",
      "public.transactions.flow_type",
      "public.transactions.flow_type_override",
      "public.transactions.kind",
      "public.transactions.merchant_source",
      "public.transactions.method",
      "public.transactions.provider_mode",
      "public.transactions.status",
      "public.transfer_suggestions.kind",
      "public.transfer_suggestions.status",
      "public.transfers.kind",
      "public.transfers.status",
      "public.users.analytics_consent",
      "public.valuations.kind",
    ]);
  });

  test("pairs and suggestions use the same six Transfer Kinds", () => {
    expect(VOCABULARY_COLUMNS.get("public.transfers.kind")).toBe(TRANSFER_KINDS);
    expect(VOCABULARY_COLUMNS.get("public.transfer_suggestions.kind")).toBe(TRANSFER_KINDS);
  });

  test("Monthly groups use the Transaction bands and publish a rebuild Activity", () => {
    expect(VOCABULARY_COLUMNS.get("public.rollups_monthly.flow_type")).toBe(FLOW_TYPES);
    expect(LANE_A_ACTIVITY_TYPES).toContain("rollup_rebuilt");
  });

  test("[control:B07-S2-VOCABULARIES] FLOW_TYPES and TRANSACTION_KINDS share single canonical tuples on transactions", () => {
    expect(VOCABULARY_COLUMNS.get("public.transactions.flow_type")).toBe(FLOW_TYPES);
    expect(VOCABULARY_COLUMNS.get("public.transactions.flow_type_override")).toBe(FLOW_TYPES);
    expect(VOCABULARY_COLUMNS.get("public.transactions.kind")).toBe(TRANSACTION_KINDS);
  });

  test("[control:B07-S3-VOCABULARIES] transaction_splits.flow_type shares FLOW_TYPES without a second export", () => {
    expect(VOCABULARY_COLUMNS.get("public.transaction_splits.flow_type")).toBe(FLOW_TYPES);
  });
});

describe("vocabularies.ts as a file", () => {
  const source = readFileSync(join(import.meta.dir, "vocabularies.ts"), "utf8");

  test("planted: a column registered by two tuples is refused when the module loads", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sumdoor-vocabularies-"));
    try {
      // Both copies are written before either is imported: on macOS bun 1.4.2 does not resolve a
      // module written into a directory after another was imported from it (on Linux it does).
      const clean = join(dir, "clean.ts");
      const twice = join(dir, "twice.ts");
      writeFileSync(clean, source);
      writeFileSync(
        twice,
        `${source}\nexport const TWICE = vocabulary(["beta"], "public.spaces.plan");\n`,
      );
      // Positive control: the copy loads as long as nothing is registered twice.
      expect(Object.keys(await import(clean))).toContain("SPACE_PLANS");
      let message = "";
      try {
        await import(twice);
      } catch (e) {
        message = e instanceof Error ? e.message : String(e);
      }
      expect(message).toBe("vocabularies: public.spaces.plan is registered twice");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

test("Lane A has one audit type for each Rule change", () => {
  expect(LANE_A_ACTIVITY_TYPES.filter((type) => type.startsWith("rule_"))).toEqual([
    "rule_created",
    "rule_updated",
    "rule_apply_requested",
    "rule_applied",
    "rule_deleted",
    "rule_restored",
  ]);
});

test("[control:B20-IMPORTANCE] only the canonical tuple supplies the SQL vocabulary", () => {
  expect(VOCABULARY_COLUMNS.get("public.recurring_series.importance")).toBe(IMPORTANCES);
  expect(IMPORTANCES).not.toContain("essential_regular");
});
