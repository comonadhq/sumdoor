// The closed value sets that SQL CHECK constraints enforce, as typed tuples (programme §3 rule 2).
// Append-only shared file (programme §3 rule 5): one block-comment section per lane; a lane appends
// inside its own section in its lane PR and never re-orders; any other edit is a spine PR.
//
// Every tuple is declared through `vocabulary(values, ...columns)`, naming each `schema.table.column`
// whose CHECK it mirrors. `vocabularies.test.ts` reads every CHECK in `public` and `private` from
// pg_constraint and fails when a registered tuple and its CHECK differ, and when a column's CHECK
// lists text values (`= ANY (ARRAY[…])`, `<@ ARRAY[…]` or `= '…'`) that no tuple registers — so a
// value added on one side only is red. The tuple's order is the CHECK's order. A vocabulary column is
// `text`, `varchar(n)`, `text[]` or `varchar(n)[]`: the test reads the list as Postgres prints it for
// text and for varchar, the derivation refuses a tuple on any other type (an array of arrays,
// `text[][]`, among them), and a list Postgres prints with no quoted value (`n in (1, 2)`) is not a
// vocabulary.

export type VocabularyColumn = `${string}.${string}.${string}`;

const registered = new Map<VocabularyColumn, readonly string[]>();

/** The columns each tuple mirrors, keyed `schema.table.column`; read by `vocabularies.test.ts`. */
export const VOCABULARY_COLUMNS: ReadonlyMap<VocabularyColumn, readonly string[]> = registered;

function vocabulary<const T extends readonly [string, ...string[]]>(
  values: T,
  ...columns: [VocabularyColumn, ...VocabularyColumn[]]
): T {
  for (const column of columns) {
    if (registered.has(column)) throw new Error(`vocabularies: ${column} is registered twice`);
    registered.set(column, values);
  }
  return values;
}

/* ═══ Spine (stack lane ops) — Access · Platform; B01–B06, B34 and spine PRs ═══════════════════ */

/** A Space's entitlement set, read by requirePlan (DZ-79, ADR 0020 D4; glossary "Plan"). */
export const SPACE_PLANS = vocabulary(
  ["beta", "trial", "core", "connected", "comp", "lapsed"],
  "public.spaces.plan",
);
export type SpacePlan = (typeof SPACE_PLANS)[number];

/** The User's answer on dashboard analytics (DZ-81; glossary "Analytics consent"). */
export const ANALYTICS_CONSENTS = vocabulary(
  ["granted", "denied"],
  "public.users.analytics_consent",
);
export type AnalyticsConsent = (typeof ANALYTICS_CONSENTS)[number];

/**
 * A Platform Admin's capabilities (D34, ADR 0009 D6). On `platform_admin.capabilities text[]` the
 * CHECK reads the elements: every one is in this tuple, none is NULL and the array is not empty. It
 * does not read the array's shape: a repeated element and an array of two dimensions both pass
 * (measured on the local stack), so this tuple types an element and promises neither.
 */
export const PLATFORM_CAPABILITIES = vocabulary(
  ["governance", "support"],
  "private.platform_admin.capabilities",
  "private.platform_audit.capability",
);
export type PlatformCapability = (typeof PLATFORM_CAPABILITIES)[number];

/** How an OAuth client registered (ADR 0011). */
export const OAUTH_REGISTRATION_KINDS = vocabulary(
  ["dcr", "cimd", "static"],
  "private.oauth_clients.registration_kind",
);
export type OAuthRegistrationKind = (typeof OAUTH_REGISTRATION_KINDS)[number];

/** PKCE challenge methods Sumdoor accepts: S256 only (ADR 0011). */
export const OAUTH_CODE_CHALLENGE_METHODS = vocabulary(
  ["S256"],
  "private.oauth_codes.code_challenge_method",
);
export type OAuthCodeChallengeMethod = (typeof OAUTH_CODE_CHALLENGE_METHODS)[number];

/** The Providers whose tokens Sumdoor stores: a subset of the Provider vocabulary (B13; D26). */
export const CREDENTIAL_PROVIDERS = vocabulary(
  ["saltedge", "plaid"],
  "private.provider_credentials.provider",
);
export type CredentialProvider = (typeof CREDENTIAL_PROVIDERS)[number];

/** Rate source provenance on public.fx_rates (ADR 0003 D3, ADR 0012 D4). */
export const FX_RATE_PROVIDERS = vocabulary(["ecb", "ecb-carry"], "public.fx_rates.provider");
export type FxRateProvider = (typeof FX_RATE_PROVIDERS)[number];

/** Activity types emitted by Access, Agentic and the spine PRs (ADR 0019 D1, DS-86). */
export const SPINE_ACTIVITY_TYPES = [
  "space_created",
  "space_onboarded",
  "home_country_changed",
  "base_currency_changed",
  "profile_updated",
  "api_key_created",
  "api_key_revoked",
  "oauth_client_authorised",
  "oauth_token_revoked",
] as const;
export type SpineActivityType = (typeof SPINE_ACTIVITY_TYPES)[number];

/* ═══ Lane A — ledger & rhythm ═══════════════════════════════════════════════════════════════ */

/** Financial account kinds (ADR 0012 D7, ADR 0014 D1). */
export const ACCOUNT_KINDS = vocabulary(
  [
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
  ],
  "public.accounts.kind",
);
export type AccountKind = (typeof ACCOUNT_KINDS)[number];

/** Balance-sheet side of an Account (ADR 0003 D1). */
export const ACCOUNT_CLASSIFICATIONS = vocabulary(
  ["asset", "liability"],
  "public.accounts.classification",
);
export type AccountClassification = (typeof ACCOUNT_CLASSIFICATIONS)[number];

/** Per-Account tax lot cost-basis method options (ADR 0021 D1). */
export const COST_BASIS_METHODS = vocabulary(
  ["section_104", "fifo", "average", "specific_id"],
  "public.accounts.cost_basis_method",
);
export type CostBasisMethod = (typeof COST_BASIS_METHODS)[number];

/** Provenance of an end-of-day balance row (ADR 0003 D1). */
export const ACCOUNT_BALANCE_SOURCES = vocabulary(
  ["provider", "derived", "reverse_derived", "valuation", "adjustment"],
  "public.account_balances_daily.source",
);
export type AccountBalanceSource = (typeof ACCOUNT_BALANCE_SOURCES)[number];

/** Manual Account value anchor kinds (ADR 0003 D1). */
export const VALUATION_KINDS = vocabulary(
  ["reconciliation", "opening_anchor", "current_anchor"],
  "public.valuations.kind",
);
export type ValuationKind = (typeof VALUATION_KINDS)[number];

/** Transaction lifecycle statuses (ADR 0003 D1, ADR 0014 D4). */
export const TRANSACTION_STATUSES = vocabulary(
  ["pending", "posted", "excluded", "needs_review"],
  "public.transactions.status",
);
export type TransactionStatus = (typeof TRANSACTION_STATUSES)[number];

/** Structural kinds of a Transaction (ADR 0013 D4, ADR 0015 D1, ADR 0016). */
export const TRANSACTION_KINDS = vocabulary(
  [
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
  ],
  "public.transactions.kind",
);
export type TransactionKind = (typeof TRANSACTION_KINDS)[number];

/** Sankey flow-type bands derived or overridden on a Transaction (ADR 0013 D3, D4). */
export const FLOW_TYPES = vocabulary(
  [
    "income",
    "essential_regular",
    "discretionary_irregular",
    "fees_interest",
    "savings_investment",
    "loan_principal",
    "refund",
    "transfer",
    "uncategorised",
  ],
  "public.transactions.flow_type",
  "public.transactions.flow_type_override",
);
export type FlowType = (typeof FLOW_TYPES)[number];

export const ROLLUP_BASES = vocabulary(["accrual", "cash"], "public.rollups_monthly.basis");
vocabulary(FLOW_TYPES, "public.rollups_monthly.flow_type");

/** Normalised payment methods on a Transaction (ADR 0015). */
export const TRANSACTION_METHODS = vocabulary(
  [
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
  ],
  "public.transactions.method",
);
export type TransactionMethod = (typeof TRANSACTION_METHODS)[number];

/** Provider mode signal on a Transaction (ADR 0013 D4, ADR 0015). */
export const TRANSACTION_PROVIDER_MODES = vocabulary(
  ["normal", "fee", "transfer"],
  "public.transactions.provider_mode",
);
export type TransactionProviderMode = (typeof TRANSACTION_PROVIDER_MODES)[number];

/** Country precedence steps that resolved transactions.country_code (D33). */
export const TRANSACTION_COUNTRY_SOURCES = vocabulary(
  ["provider_location", "merchant", "original_currency", "mcc"],
  "public.transactions.country_source",
);
export type TransactionCountrySource = (typeof TRANSACTION_COUNTRY_SOURCES)[number];

vocabulary(FLOW_TYPES, "public.transaction_splits.flow_type");

/** Document kinds for Transaction attachments (ADR 0022 D2). */
export const ATTACHMENT_KINDS = vocabulary(
  ["receipt", "invoice", "statement"],
  "public.attachments.kind",
);
export type AttachmentKind = (typeof ATTACHMENT_KINDS)[number];

/** Import source formats accepted on public.import_batches (ADR 0014 D5). */
export const IMPORT_BATCH_SOURCES = vocabulary(
  ["csv", "ofx", "qif", "preset"],
  "public.import_batches.source",
);
export type ImportBatchSource = (typeof IMPORT_BATCH_SOURCES)[number];

/** Sign conventions for imported file amounts (ADR 0003 D1). */
export const IMPORT_BATCH_SIGNAGES = vocabulary(
  ["outflow_negative", "outflow_positive"],
  "public.import_batches.signage",
);
export type ImportBatchSignage = (typeof IMPORT_BATCH_SIGNAGES)[number];

/** Lifecycle statuses for public.import_batches (ADR 0005 D1, ADR 0014 D5). */
export const IMPORT_BATCH_STATUSES = vocabulary(
  ["pending", "running", "completed", "failed"],
  "public.import_batches.status",
);
export type ImportBatchStatus = (typeof IMPORT_BATCH_STATUSES)[number];

/** Activity channels separating user notices from append-only audit rows (ADR 0019 D1). */
export const ACTIVITY_BANDS = vocabulary(["notify", "audit"], "public.activities.band");
export type ActivityBand = (typeof ACTIVITY_BANDS)[number];

/** Principal classes that may produce an Activity row (ADR 0009 D6). */
export const ACTIVITY_ACTOR_KINDS = vocabulary(
  ["user", "agent", "platform", "system"],
  "public.activities.actor_kind",
);
export type ActivityActorKind = (typeof ACTIVITY_ACTOR_KINDS)[number];

/** Entry doors recorded on an Activity row (ADR 0006, ADR 0019 D1). */
export const ACTIVITY_DOORS = vocabulary(
  ["trpc", "rest", "mcp", "cli", "job", "chat", "email"],
  "public.activities.door",
);
export type ActivityDoor = (typeof ACTIVITY_DOORS)[number];

/** Read statuses carried on notify-band Activity rows (ADR 0019 D1). */
export const ACTIVITY_STATUSES = vocabulary(["unread", "read"], "public.activities.status");
export type ActivityStatus = (typeof ACTIVITY_STATUSES)[number];

/** Activity types emitted by Lane A blocks (ADR 0019 D1, DS-86). */
export const LANE_A_ACTIVITY_TYPES = [
  "account_created",
  "account_updated",
  "wallet_created",
  "wallet_updated",
  "tag_created",
  "transaction_updated",
  "valuation_anchored",
  "balances_snapshotted",
  "transactions_posted",
  "transfer_linked",
  "transfer_suggested",
  "transfer_rejected",
  "transfer_unlinked",
  "activity_undone",
  "rule_created",
  "rule_updated",
  "rule_apply_requested",
  "rule_applied",
  "rule_deleted",
  "rule_restored",
  "rollup_rebuilt",
  "series_detected",
  "series_matured",
  "series_confirmed",
  "series_muted",
  "series_tombstoned",
  "bill_due",
  "invoice_due",
  "series_amount_changed",
  "series_account_changed",
  "series_missed",

  "bill_paid",
] as const;
export type LaneAActivityType = (typeof LANE_A_ACTIVITY_TYPES)[number];

export const RULE_FAILURE_CODES = vocabulary(
  ["dispatch_failed", "stale_preview", "execution_failed", "cancelled", "aborted"],
  "public.rule_runs.failure_code",
);
export const RULE_RUN_STATUSES = vocabulary(
  ["pending", "running", "completed", "failed"],
  "public.rule_runs.status",
);
export type RuleRunStatus = (typeof RULE_RUN_STATUSES)[number];

export const TRANSFER_KINDS = vocabulary(
  ["transfer", "cc_payment", "cash_advance", "balance_transfer", "loan_payment", "cash_withdrawal"],
  "public.transfers.kind",
  "public.transfer_suggestions.kind",
);
export type TransferKind = (typeof TRANSFER_KINDS)[number];

export const TRANSFER_STATUSES = vocabulary(["auto", "confirmed"], "public.transfers.status");
export type TransferStatus = (typeof TRANSFER_STATUSES)[number];

export const TRANSFER_SUGGESTION_STATUSES = vocabulary(
  ["open", "accepted", "rejected"],
  "public.transfer_suggestions.status",
);
export type TransferSuggestionStatus = (typeof TRANSFER_SUGGESTION_STATUSES)[number];

export const IMPORTANCES = vocabulary(
  ["essential", "subscription", "income", "transfer", "other"] as const,
  "public.recurring_series.importance",
);
export type Importance = (typeof IMPORTANCES)[number];

vocabulary(FLOW_TYPES, "public.recurring_series.flow_type_override");
export const SERIES_DIRECTIONS = vocabulary(
  ["inflow", "outflow"],
  "public.recurring_series.direction",
  "public.recurring_rejections.direction",
);
export const SERIES_CADENCES = vocabulary(
  ["weekly", "biweekly", "semi_monthly", "monthly", "quarterly", "annual", "irregular"],
  "public.recurring_series.cadence",
  "public.bill_occurrences.cadence",
);
export const SERIES_STATUSES = vocabulary(
  ["early_detection", "mature", "tombstoned", "muted"],
  "public.recurring_series.status",
);
export const SERIES_SOURCES = vocabulary(["own", "plaid"], "public.recurring_series.source");
export const SERIES_EVENT_KINDS = vocabulary(
  ["amount_changed", "account_changed", "missed", "resumed", "matured", "tombstoned"],
  "public.recurring_events.kind",
);
export const BILL_SOURCES = vocabulary(
  ["series", "invoice", "manual", "card_due", "loan_payment"],
  "public.bill_occurrences.source",
);
export const BILL_STATUSES = vocabulary(
  ["expected", "overdue", "paid", "paid_different", "late", "missed", "skipped"],
  "public.bill_occurrences.status",
);

/* ═══ Lane B — connections & budgets ═════════════════════════════════════════════════════════ */

/** Activity types emitted by Lane B blocks (ADR 0019 D1, DS-86). */
export const LANE_B_ACTIVITY_TYPES = [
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
] as const;
export type LaneBActivityType = (typeof LANE_B_ACTIVITY_TYPES)[number];

export const DUPLICATE_PROPOSAL_TIERS = [3, 4, 5] as const;
export const DUPLICATE_CANDIDATE_STATUSES = vocabulary(
  ["open", "merged", "dismissed"],
  "public.duplicate_candidates.status",
);
export type DuplicateCandidateStatus = (typeof DUPLICATE_CANDIDATE_STATUSES)[number];

export const RECONCILIATION_STATUSES = vocabulary(
  ["agreed", "mismatch", "not_available"],
  "public.reconciliations.status",
);
export const RECONCILIATION_REASONS = vocabulary(
  ["history_shallow", "no_balance", "needs_review"],
  "public.reconciliations.reason",
);

/** Outflow Flow type defaults a Category may carry (ADR 0013 D3). */
export const CATEGORY_FLOW_TYPE_DEFAULTS = vocabulary(
  ["essential_regular", "discretionary_irregular", "fees_interest", "loan_principal"],
  "public.categories.flow_type_default",
);
export type CategoryFlowTypeDefault = (typeof CATEGORY_FLOW_TYPE_DEFAULTS)[number];

/** Palette token names a Category may choose; null derives from slug (ADR 0007 D1). */
export const CATEGORY_COLOURS = vocabulary(
  ["chart-1", "chart-2", "chart-3", "chart-4", "chart-5", "chart-6", "chart-7", "chart-8"],
  "public.categories.colour",
);
export type CategoryColour = (typeof CATEGORY_COLOURS)[number];

/** Provider and importer category taxonomies mapped by public.category_mappings (ADR 0012 D1). */
export const CATEGORY_MAPPING_PROVIDERS = vocabulary(
  ["plaid_pfc_v2", "saltedge_v6", "mcc", "ofx", "monarch", "lunchmoney", "ynab"],
  "public.category_mappings.provider",
);
export type CategoryMappingProvider = (typeof CATEGORY_MAPPING_PROVIDERS)[number];

/** Match precision for a public.category_mappings row (ADR 0012 D1). */
export const CATEGORY_MAPPING_MATCHES = vocabulary(
  ["exact", "parent_only"],
  "public.category_mappings.match",
);
export type CategoryMappingMatch = (typeof CATEGORY_MAPPING_MATCHES)[number];

/** Access liquidity tier of an Account wrapper (ADR 0012 D7). */
export const WRAPPER_LIQUIDITIES = vocabulary(
  ["instant", "notice", "locked"],
  "public.account_wrappers.liquidity",
);
export type WrapperLiquidity = (typeof WRAPPER_LIQUIDITIES)[number];

/** Statutory rule classes in public.tax_rules (ADR 0012 D8). */
export const TAX_RULE_KINDS = vocabulary(["allowance", "attribution"], "public.tax_rules.kind");
export type TaxRuleKind = (typeof TAX_RULE_KINDS)[number];

export const IMPORT_PRESET_DATE_FORMATS = vocabulary(
  ["dmy", "mdy", "ymd"],
  "public.import_presets.date_format",
);
export type ImportPresetDateFormat = (typeof IMPORT_PRESET_DATE_FORMATS)[number];

export const IMPORT_PRESET_DECIMAL_SEPARATORS = vocabulary(
  ["point", "comma"],
  "public.import_presets.decimal_separator",
);
export type ImportPresetDecimalSeparator = (typeof IMPORT_PRESET_DECIMAL_SEPARATORS)[number];

export const IMPORT_PRESET_TARGETS = vocabulary(
  ["transactions", "trades"],
  "public.import_presets.target",
);
export type ImportPresetTarget = (typeof IMPORT_PRESET_TARGETS)[number];

vocabulary(IMPORT_BATCH_SIGNAGES, "public.import_presets.signage");

export const NOTIFICATION_CHANNELS = vocabulary(
  ["email", "push"],
  "public.notification_settings.channel",
  "public.notification_deliveries.channel",
);
export type NotificationChannel = (typeof NOTIFICATION_CHANNELS)[number];

export const DELIVERY_STATUSES = vocabulary(
  ["pending", "held", "sending", "combined", "sent", "skipped", "failed"],
  "public.notification_deliveries.status",
);
export type DeliveryStatus = (typeof DELIVERY_STATUSES)[number];

export const DELIVERY_REASONS = vocabulary(
  [
    "quiet_hours",
    "combine_wait",
    "setting_off",
    "paused",
    "cap",
    "resolved",
    "suppressed",
    "no_device",
    "push_gone",
    "idempotency_conflict",
    "stale",
    "provider_4xx",
    "provider_5xx",
  ],
  "public.notification_deliveries.reason",
);
export type DeliveryReason = (typeof DELIVERY_REASONS)[number];

export const DELIVERY_DETAILS = vocabulary(
  ["minimal", "full"],
  "public.notification_deliveries.detail",
);
export type DeliveryDetail = (typeof DELIVERY_DETAILS)[number];

/* ═══ Lane C — FX, merchants, inbox & agentic ═══════════════════════════════════════════════ */

/** States of a base-currency recompute run (ADR 0012 D2). */
export const BASE_CURRENCY_RUN_STATUSES = vocabulary(
  ["running", "completed", "failed"],
  "public.base_currency_runs.status",
);
export type BaseCurrencyRunStatus = (typeof BASE_CURRENCY_RUN_STATUSES)[number];

/** Activity types emitted by Lane C blocks (ADR 0019 D1, DS-86). */
export const LANE_C_ACTIVITY_TYPES = [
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
] as const;
export type LaneCActivityType = (typeof LANE_C_ACTIVITY_TYPES)[number];

export const EXPORT_KINDS = vocabulary(["transactions", "space"], "public.exports.kind");
export type ExportKind = (typeof EXPORT_KINDS)[number];
export const EXPORT_DELIMITERS = vocabulary(
  ["comma", "semicolon", "tab"],
  "public.exports.delimiter",
);
export type ExportDelimiter = (typeof EXPORT_DELIMITERS)[number];
vocabulary(IMPORT_BATCH_STATUSES, "public.exports.status");

export const MERCHANT_STATUSES = vocabulary(
  ["pending", "approved", "rejected", "retired"],
  "public.merchants.status",
);
export type MerchantStatus = (typeof MERCHANT_STATUSES)[number];

export const MERCHANT_LOGO_SOURCES = vocabulary(
  ["admin", "logodev"],
  "public.merchants.logo_source",
);
export type MerchantLogoSource = (typeof MERCHANT_LOGO_SOURCES)[number];

export const MERCHANT_ALIAS_KINDS = vocabulary(
  ["exact", "normalized", "regex", "prefix", "provider_entity"],
  "public.merchant_aliases.kind",
);
export type MerchantAliasKind = (typeof MERCHANT_ALIAS_KINDS)[number];

export const MERCHANT_ALIAS_PROVIDERS = vocabulary(
  ["saltedge", "plaid", "csv", "manual"],
  "public.merchant_aliases.provider",
);
export type MerchantAliasProvider = (typeof MERCHANT_ALIAS_PROVIDERS)[number];

export const MERCHANT_ALIAS_SCOPES = vocabulary(
  ["global", "space"],
  "public.merchant_aliases.scope",
);
export type MerchantAliasScope = (typeof MERCHANT_ALIAS_SCOPES)[number];

export const MERCHANT_ALIAS_STATUSES = vocabulary(
  ["active", "rejected"],
  "public.merchant_aliases.status",
);
export type MerchantAliasStatus = (typeof MERCHANT_ALIAS_STATUSES)[number];

export const MERCHANT_SUBMISSION_KINDS = vocabulary(
  ["new", "correction"],
  "public.merchant_submissions.kind",
);
export type MerchantSubmissionKind = (typeof MERCHANT_SUBMISSION_KINDS)[number];

export const MERCHANT_SUBMISSION_STATUSES = vocabulary(
  ["open", "approved", "rejected"],
  "public.merchant_submissions.status",
);
export type MerchantSubmissionStatus = (typeof MERCHANT_SUBMISSION_STATUSES)[number];

export const TRANSACTION_MERCHANT_SOURCES = vocabulary(
  [...MERCHANT_ALIAS_KINDS, "trigram", "model", "descriptor", "user"],
  "public.transactions.merchant_source",
);
export type TransactionMerchantSource = (typeof TRANSACTION_MERCHANT_SOURCES)[number];

export const INBOX_SOURCES = vocabulary(
  ["email", "upload", "chat", "mcp"],
  "public.inbox_items.source",
);
export type InboxSource = (typeof INBOX_SOURCES)[number];

export const INBOX_TYPES = vocabulary(
  ["receipt", "invoice", "statement", "other"],
  "public.inbox_items.type",
);
export type InboxType = (typeof INBOX_TYPES)[number];

export const INBOX_STATUSES = vocabulary(
  ["processing", "archived", "pending", "suggested", "matched", "no_match"],
  "public.inbox_items.status",
);
export type InboxStatus = (typeof INBOX_STATUSES)[number];

export const MATCH_TYPES = vocabulary(
  ["suggested", "high_confidence"],
  "public.match_suggestions.match_type",
);
export type MatchType = (typeof MATCH_TYPES)[number];

export const MATCH_SUGGESTION_STATUSES = vocabulary(
  ["open", "confirmed", "declined", "expired"],
  "public.match_suggestions.status",
);
export type MatchSuggestionStatus = (typeof MATCH_SUGGESTION_STATUSES)[number];

/* spine */
export const PROVIDER_WEBHOOK_SENDERS = vocabulary(
  ["saltedge", "plaid", "resend"],
  "private.provider_webhooks.provider",
);
export type ProviderWebhookSender = (typeof PROVIDER_WEBHOOK_SENDERS)[number];
