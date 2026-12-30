import { readFileSync } from "node:fs";

import { CliError, EXIT_CODES } from "./errors";

export type DoorFlag = Readonly<{
  readonly field: string;
  readonly flag: string;
  readonly description: string;
  readonly takes: "text" | "text_list" | "boolean" | "text_or_null" | "integer";
  readonly parse?: (value: string) => unknown;
  readonly within?: string;
}>;

export type DoorUsage = Readonly<{
  readonly description: string;
  readonly flags: readonly DoorFlag[];
}>;

type FlagSpec = Readonly<{
  readonly description: string;
  readonly takes: DoorFlag["takes"];
  readonly flag?: string;
  readonly within?: string;
}>;

export const kebab = (field: string) =>
  field.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);

const flagsOf = (specs: Readonly<Record<string, FlagSpec>>): readonly DoorFlag[] =>
  Object.entries(specs).map(([field, { flag, ...rest }]) => ({
    field,
    flag: flag ?? kebab(field),
    ...rest,
  }));

const text = (field: string, flag: string, description: string): DoorFlag => ({
  field,
  flag,
  description,
  takes: "text",
});

const orNull = (flag: DoorFlag): DoorFlag => ({ ...flag, takes: "text_or_null" });

const reportFlags = [
  text("period", "period", "month, this_month, quarter, year or custom"),
  text("from", "from", "First date or calendar period anchor"),
  text("to", "to", "Last date, inclusive"),
  text("basis", "basis", "accrual or cash"),
];

const ACCOUNT_ID = text("id", "id", "Account id");
const KIND = text("kind", "kind", "Account kind, for example checking, savings or cash");
const CLASSIFICATION = text("classification", "classification", "asset or liability");

const csvFile: DoorFlag = {
  ...text("file", "file", "Path to the CSV file"),
  parse(path) {
    try {
      return readFileSync(path).toString("base64");
    } catch {
      throw new CliError(EXIT_CODES.USAGE, "Cannot read the CSV file");
    }
  },
};
function importJson(field: string, description: string): DoorFlag {
  return {
    ...text(field, field, description),
    parse(value) {
      try {
        return JSON.parse(value);
      } catch {
        throw new CliError(EXIT_CODES.USAGE, `Provide valid JSON for --${field}`);
      }
    },
  };
}
const csvMapping = importJson("mapping", "JSON column mapping");
const csvSignage = text("signage", "signage", "outflow_negative or outflow_positive");
const importId = text("id", "id", "Import batch id");
const csvBatch = [importId, csvMapping, csvSignage];

const ruleDetails: DoorFlag[] = [
  text("name", "name", "Rule name"),
  { field: "priority", flag: "priority", takes: "integer", description: "Evaluation order" },
  text("effectiveFrom", "effective-from", "First Effective date"),
  importJson("conditions", "Matching conditions in JSON"),
  importJson("actions", "Changes in JSON"),
  { field: "active", flag: "active", takes: "boolean", description: "Enable this Rule" },
];
const targets: DoorFlag[] = [
  text("ruleId", "rule-id", "Saved Rule id"),
  importJson("draft", "Draft Rule in JSON"),
  {
    field: "transactionIds",
    flag: "transaction-ids",
    takes: "text_list",
    description: "Selected Transaction IDs",
  },
];
const CATEGORY_ID = text("id", "id", "Category id");
const CATEGORY_NAME = text("name", "name", "Category name");
const CATEGORY_DETAILS = [
  text("parentId", "parent-id", "Category to put this one under"),
  text("icon", "icon", "Name of a lucide icon, for example paw-print"),
  text("colour", "colour", "Colour from chart-1 to chart-8"),
  text(
    "flowTypeDefault",
    "flow-type-default",
    "Flow type of its outflows: essential_regular, discretionary_irregular, fees_interest or loan_principal",
  ),
];

export const GROUP_DESCRIPTIONS: ReadonlyMap<string, string> = new Map([
  ["transfers", "List, review and link Transfers"],
  ["rules", "Manage, preview and apply Rules"],
  ["inbox", "Upload and read Inbox items"],
  ["merchants", "Find, correct, submit and review Merchants"],
  ["accounts", "Read, create and update your Accounts"],
  ["wallets", "List, create and rename your Wallets"],
  ["reports", "Read reports about your Space"],
  ["notifications", "Read notices and manage their delivery"],
  ["reconcile", "Compare statements with Account balances"],
  ["duplicates", "Review statement overlaps and other open suggestions"],
  ["import", "List and undo imports or load a CSV"],
  ["categories", "List the Category tree and change your own Categories"],
  ["tx", "Read, search and change your Transactions"],
  ["export", "Export Transactions to a zip"],
  ["job", "Read the status of a job"],
  ["tags", "List the Tags of your Space"],
  ["search", "Search Transactions, Accounts and Merchants"],
  ["activities", "Undo changes in your Space"],
]);

const textFlag = (description: string, flag?: string): FlagSpec => ({
  description,
  takes: "text",
  flag,
});

const textOrNullFlag = (description: string, flag?: string): FlagSpec => ({
  description,
  takes: "text_or_null",
  flag,
});

const anyOf = (description: string, flag?: string): FlagSpec => ({
  description: `${description}; repeat the flag for more than one`,
  takes: "text_list",
  flag,
});

const wholeNumber = (description: string): FlagSpec => ({
  description,
  takes: "integer",
});

const manualTransaction = {
  accountId: textFlag("Manual Account id"),
  amountMinor: wholeNumber("Signed amount in minor units"),
  currency: textFlag("Account currency"),
  bookedDate: textFlag("Booked date, YYYY-MM-DD"),
  description: textFlag("Description"),
  categoryId: textFlag("Category id"),
  notes: textFlag("Notes"),
};

const booleanFlag = (description: string): FlagSpec => ({
  description,
  takes: "boolean",
});

const TRANSACTION_FILTER_FLAGS: Readonly<Record<string, FlagSpec>> = {
  dateFrom: textFlag("First effective date, YYYY-MM-DD", "from"),
  dateTo: textFlag("Last effective date, YYYY-MM-DD", "to"),
  accountId: anyOf("Account id"),
  currency: anyOf("ISO 4217 currency code"),
  status: anyOf("Status, for example posted or pending"),
  kind: anyOf("Kind, for example standard or refund"),
  flowType: anyOf("Flow type, for example income"),
  categoryId: anyOf("Category id on the Transaction or a Split"),
  tagId: anyOf("Tag id"),
  importBatchId: textFlag("Import batch id"),
  transfer: booleanFlag("true for linked Transactions, false for unlinked Transactions"),
  synthetic: booleanFlag("true for only rows added by Sumdoor, false for all other rows"),
  amountMinMinor: wholeNumber("Lowest amount in minor units"),
  amountMaxMinor: wholeNumber("Highest amount in minor units"),
  cursor: textFlag("nextCursor of the page before"),
  limit: wholeNumber("Rows to a page, from 1 to 200; 50 when left out"),
};

const { cursor: _cursor, limit: _limit, ...exportFilters } = TRANSACTION_FILTER_FLAGS;

export const DOOR_USAGE: ReadonlyMap<string, DoorUsage> = new Map([
  ["accounts.list", { description: "List every Account of the Space", flags: [] }],
  ["accounts.get", { description: "Read one Account", flags: [ACCOUNT_ID] }],
  [
    "accounts.createManual",
    {
      description: "Create an Account that no Connection feeds",
      flags: [
        text("name", "name", "Account name"),
        KIND,
        text("currency", "currency", "ISO 4217 currency code; it never changes afterwards"),
        CLASSIFICATION,
        text("walletId", "wallet-id", "Wallet that groups the Account"),
        text("openedAt", "opened-at", "Opening date, YYYY-MM-DD"),
        {
          field: "manual",
          flag: "manual",
          description: "Whether you keep the Account by hand",
          takes: "boolean",
        },
      ],
    },
  ],
  [
    "accounts.update",
    {
      description: "Change the fields given and leave the others as they are",
      flags: [
        ACCOUNT_ID,
        text("name", "name", "Account name"),
        orNull(text("walletId", "wallet-id", "Wallet that groups the Account")),
        KIND,
        CLASSIFICATION,
        {
          field: "enabled",
          flag: "enabled",
          description: "Whether the Account is in use",
          takes: "boolean",
        },
      ],
    },
  ],
  [
    "accounts.kinds",
    { description: "List the kinds an Account can be, with their names", flags: [] },
  ],
  [
    "accounts.balances",
    {
      description: "Read the balance of each enabled Account at the end of a day",
      flags: [text("date", "date", "Day to read, YYYY-MM-DD; today when left out")],
    },
  ],
  [
    "accounts.history",
    {
      description: "Read the Daily balances of one Account over a range of days",
      flags: [
        ACCOUNT_ID,
        text("from", "from", "First day, YYYY-MM-DD; one year before the last when left out"),
        text("to", "to", "Last day, YYYY-MM-DD; today when left out"),
      ],
    },
  ],
  [
    "accounts.valuations",
    { description: "List the Valuations of one Account, latest first", flags: [ACCOUNT_ID] },
  ],
  [
    "accounts.setValuation",
    {
      description: "State the balance of one Account at the end of a day",
      flags: [
        ACCOUNT_ID,
        text("date", "date", "Day of the Valuation, YYYY-MM-DD"),
        {
          field: "amountMinor",
          flag: "amount-minor",
          description: "Balance in minor units of the Account currency; an amount owed is positive",
          takes: "integer",
          within: "value",
        },
        {
          field: "currency",
          flag: "currency",
          description: "Currency of the Account",
          takes: "text",
          within: "value",
        },
        text("kind", "kind", "current_anchor, opening_anchor or reconciliation"),
        text("note", "note", "Note to keep with the Valuation"),
      ],
    },
  ],
  ["wallets.list", { description: "List every Wallet of the Space", flags: [] }],
  [
    "wallets.upsert",
    {
      description: "Create a Wallet, or rename the one whose id is given",
      flags: [text("id", "id", "Wallet id to rename"), text("name", "name", "Wallet name")],
    },
  ],
  [
    "reports.sankey",
    {
      description: "Read money flow in the Base currency",
      flags: [
        ...reportFlags,
        text("drill", "drill", "Link key from this report, requires transactions.read"),
      ],
    },
  ],
  [
    "reports.cashFlow",
    { description: "Compare cash flow in the Base currency", flags: reportFlags },
  ],
  [
    "reports.spendingByCategory",
    { description: "Compare spending by Category in the Base currency", flags: reportFlags },
  ],
  [
    "reports.fixedVsVariable",
    { description: "Read fixed and variable spending", flags: reportFlags },
  ],
  ["reports.savingsRate", { description: "Read the savings rate", flags: reportFlags }],
  ["reports.feesAndInterest", { description: "Read fees and interest", flags: reportFlags }],
  [
    "reports.netWorth",
    {
      description: "Read current net worth and dated balances by Wrapper in the Base currency",
      flags: [text("range", "range", "1M, 3M, 1Y or All (default 1Y)")],
    },
  ],
  [
    "transactions.list",
    {
      description: "List the Transactions of the Space, newest first",
      flags: flagsOf(TRANSACTION_FILTER_FLAGS),
    },
  ],
  [
    "transactions.search",
    {
      description: "Search the Transactions of the Space by text, newest first",
      flags: flagsOf({
        query: textFlag("Search text across description, Nice name and counterparty"),
        ...TRANSACTION_FILTER_FLAGS,
      }),
    },
  ],
  [
    "transactions.get",
    { description: "Read one Transaction", flags: [text("id", "id", "Transaction id")] },
  ],
  [
    "transactions.split",
    {
      description: "Replace the Splits of a Transaction with the splits array in JSON via --stdin",
      flags: flagsOf({ id: textFlag("Transaction id") }),
    },
  ],
  [
    "merchants.reviewQueue",
    {
      description: "Review Merchant submissions, the directory or the private decision log",
      flags: flagsOf({ view: textFlag("submissions (default), directory, audit or access") }),
    },
  ],
  [
    "merchants.approve",
    {
      description: "Publish a Merchant name and global alias",
      flags: flagsOf({
        submissionId: textFlag("Submission ID"),
        canonicalName: textFlag("Public name written by the reviewer"),
        domain: textOrNullFlag("Reviewed domain or --no-domain to clear it"),
        aliasKind: textFlag("exact, normalized, regex, prefix or provider_entity"),
        pattern: textFlag("Reviewed pattern"),
      }),
    },
  ],
  [
    "merchants.reject",
    {
      description: "Decline a Merchant submission",
      flags: flagsOf({ submissionId: textFlag("Submission ID") }),
    },
  ],
  [
    "merchants.update",
    {
      description: "Update a public name, domain or licensed logo",
      flags: flagsOf({
        merchantId: textFlag("Merchant ID"),
        canonicalName: textFlag("Public name"),
        domain: textOrNullFlag("Reviewed domain or --no-domain to clear it"),
        file: textFlag(
          "Base64 PNG, JPEG or WebP up to 1 MiB and 2048 px per side, or use --upload-path",
        ),
        uploadPath: textFlag("Temporary Vault path"),
        permission: textFlag("brand_kit or written_permission"),
        sourceUrl: textFlag("Source URL"),
        termsUrl: textFlag("Terms URL"),
      }),
    },
  ],
  [
    "merchants.retire",
    {
      description: "Retire an invalid Merchant or erase its public details",
      flags: flagsOf({
        merchantId: textFlag("Merchant ID"),
        reason: textFlag("invalid or erasure"),
      }),
    },
  ],
  [
    "merchants.merge",
    {
      description: "Merge two approved Merchants",
      flags: flagsOf({
        loserId: textFlag("Merchant ID to retire"),
        winnerId: textFlag("Merchant ID to keep"),
      }),
    },
  ],
  [
    "merchants.takedown",
    {
      description: "Hide Merchant logos or lift a takedown",
      flags: flagsOf({
        merchantId: textFlag("Merchant ID"),
        lifted: booleanFlag("true to lift the takedown, false to hide all logos"),
      }),
    },
  ],
  [
    "merchants.search",
    {
      description: "Find approved Merchants by name or domain",
      flags: flagsOf({ query: textFlag("Public name, private name or domain") }),
    },
  ],
  [
    "merchants.get",
    {
      description: "Read an approved Merchant with your private name and logo",
      flags: flagsOf({ id: textFlag("Merchant ID") }),
    },
  ],
  [
    "merchants.assign",
    {
      description: "Correct the Merchant and remember the match in your Space",
      flags: flagsOf({
        transactionId: textFlag("Transaction ID"),
        merchantId: textFlag("Merchant ID"),
        applyToSimilar: booleanFlag("Update similar unlocked Transactions"),
      }),
    },
  ],
  [
    "merchants.override",
    {
      description: "Save a private Nice name or logo for this Merchant",
      flags: flagsOf({
        merchantId: textFlag("Merchant ID"),
        displayName: textFlag("Private Nice name"),
        file: textFlag(
          "Base64 PNG, JPEG or WebP up to 1 MiB and 2048 px per side, or use --upload-path",
        ),
        uploadPath: textFlag("Vault upload path in your Space"),
      }),
    },
  ],
  [
    "merchants.submit",
    {
      description: "Submit the normalised bank description, name and optional website for review",
      flags: flagsOf({
        transactionId: textFlag("Transaction ID"),
        proposedName: textFlag("Plain name of up to 80 characters without a URL"),
        domain: textFlag("Website domain without a scheme or path"),
        merchantId: textFlag("Merchant to correct"),
        consent: booleanFlag("Agree to review and permanent publication if approved"),
        wikidataId: textFlag("Wikidata QID for matching only"),
        nsiId: textFlag("NSI ID for matching only"),
        country: textFlag("Country code for matching only"),
      }),
    },
  ],
  [
    "transactions.attach",
    {
      description: "Attach a file to a Transaction with either --file or --upload-path",
      flags: flagsOf({
        id: textFlag("Transaction id"),
        uploadPath: textFlag("Vault upload path"),
        file: textFlag(
          "Base64 PDF, PNG, JPEG or WebP up to 10 MiB. Use JSON via --stdin for large files",
        ),
        kind: textFlag("receipt, invoice or statement"),
      }),
    },
  ],
  [
    "transactions.create",
    {
      description: "Add a Transaction by hand",
      flags: flagsOf({
        ...manualTransaction,
      }),
    },
  ],
  [
    "transactions.detach",
    {
      description: "Remove an Attachment from a Transaction",
      flags: flagsOf({ id: textFlag("Transaction id"), attachmentId: textFlag("Attachment id") }),
    },
  ],
  [
    "transactions.update",
    {
      description: "Change the given fields of a Transaction",
      flags: flagsOf({
        id: textFlag("Transaction id"),
        categoryId: textOrNullFlag("Category id to assign or --no-category-id to clear"),
        flowTypeOverride: textOrNullFlag("Flow type or --no-flow-type-override to derive it"),
        tags: anyOf("Replace all Tags by name. Pass an empty array on --stdin to clear", "tag"),
        notes: textOrNullFlag("Notes or --no-notes to clear"),
      }),
    },
  ],
  [
    "transactions.updateBulk",
    {
      description: "Update Category and Tags on one or more Transactions",
      flags: flagsOf({
        ids: anyOf("Transaction id", "id"),
        categoryId: textOrNullFlag("Category id to assign; use --no-category-id to clear"),
        addTags: anyOf("Tag name to attach", "add-tag"),
        removeTags: anyOf("Tag name to detach", "remove-tag"),
      }),
    },
  ],
  [
    "transactions.exclude",
    {
      description: "Leave out posted Transactions or restore them to posted",
      flags: flagsOf({
        ids: anyOf("Transaction id", "id"),
        excluded: booleanFlag("true to leave out posted rows, false to restore them to posted"),
      }),
    },
  ],
  [
    "transactions.delete",
    {
      description: "Remove manual or imported Transactions",
      flags: flagsOf({
        ids: anyOf("Transaction id", "id"),
      }),
    },
  ],
  [
    "search.global",
    {
      description: "Search Transactions, Accounts and Merchants",
      flags: flagsOf({
        query: textFlag("Text to find"),
        limit: wholeNumber("Hits per kind, from 1 to 20, default 5"),
      }),
    },
  ],
  [
    "activities.undo",
    {
      description: "Undo a change after confirmation",
      flags: flagsOf({ id: textFlag("Activity id") }),
    },
  ],
  [
    "tags.list",
    {
      description: "List every Tag of the Space",
      flags: flagsOf({
        search: textFlag("Case-insensitive text to match in the Tag name"),
        afterId: textFlag("Resume after the Tag with this id"),
        limit: wholeNumber("Tags to return, from 1 to 500; all matching Tags when left out"),
      }),
    },
  ],
  [
    "transactions.markTransfer",
    {
      description: "Pair a Transaction or add its manual counterpart",
      flags: flagsOf({
        id: textFlag("Transaction id"),
        counterpartId: textFlag("Other Transaction id"),
        feeTxnIds: anyOf("Fee Transaction id"),
        accountId: textFlag("Manual Account id"),
        amountMinor: wholeNumber("Signed counterpart in minor units"),
      }),
    },
  ],
  [
    "transfers.list",
    {
      description: "List both legs, fees and FX estimates in Transfer ID order",
      flags: flagsOf({
        id: textFlag("Transfer id"),
        accountId: textFlag("Account id of either leg"),
        kind: textFlag("Transfer Kind"),
        status: textFlag("auto or confirmed"),
        afterId: textFlag("Use nextAfterId from the previous page"),
        limit: wholeNumber("Transfers per page, from 1 to 200"),
      }),
    },
  ],
  ["transfers.suggestions", { description: "Review suggested Transfers", flags: [] }],
  [
    "transfers.linkPair",
    {
      description: "Link a suggestion or two Transactions",
      flags: flagsOf({
        suggestionId: textFlag("Suggestion id"),
        outflowId: textFlag("Outflow id"),
        inflowId: textFlag("Inflow id"),
        feeTxnIds: anyOf("Fee Transaction id"),
      }),
    },
  ],
  [
    "transfers.unlink",
    { description: "Unlink a Transfer", flags: flagsOf({ id: textFlag("Transfer id") }) },
  ],
  [
    "transfers.reject",
    {
      description: "Reject a pair or a suggestion",
      flags: flagsOf({
        transferId: textFlag("Transfer id"),
        suggestionId: textFlag("Suggestion id"),
        reason: textFlag("Reason for rejection"),
      }),
    },
  ],
  [
    "rules.list",
    { description: "List Rules and read a run", flags: [text("runId", "run-id", "Rule run id")] },
  ],
  ["rules.create", { description: "Save a Rule", flags: ruleDetails }],
  [
    "rules.update",
    { description: "Edit a Rule", flags: [text("id", "id", "Rule id"), ...ruleDetails] },
  ],
  [
    "rules.delete",
    { description: "Delete a Rule and keep its run history", flags: [text("id", "id", "Rule id")] },
  ],
  [
    "rules.preview",
    {
      description: "Preview a saved Rule or draft",
      flags: [
        ...targets,
        text(
          "similarToTransactionId",
          "similar-to-transaction-id",
          "Find Transactions similar to this Transaction id",
        ),
      ],
    },
  ],
  [
    "rules.applyRule",
    {
      description: "Apply a saved Rule or draft",
      flags: [
        ...targets,
        text("previewRevision", "preview-revision", "Approved preview"),
        text("mutationId", "mutation-id", "Request id"),
      ],
    },
  ],
  [
    "duplicates.find",
    {
      description: "Review open cards and counts",
      flags: flagsOf({
        limit: wholeNumber("Cards per page, from 1 to 200"),
        offset: wholeNumber("Use nextOffset from the previous page"),
      }),
    },
  ],
  [
    "duplicates.merge",
    {
      description: "Preview and confirm a merge",
      flags: [
        text("candidateId", "candidate-id", "Duplicate candidate id"),
        text("choice", "choice", "Preferred Transaction id"),
        importJson(
          "selection",
          "JSON array of candidateId, version and choice from duplicates find",
        ),
      ],
    },
  ],
  [
    "duplicates.dismiss",
    {
      description: "Remember that two Transactions differ",
      flags: [
        text("candidateId", "candidate-id", "Duplicate candidate id"),
        importJson("selection", "JSON array of candidateId and version from duplicates find"),
      ],
    },
  ],
  ["notifications.list", { description: "List grouped notices and the unread count", flags: [] }],
  [
    "notifications.markRead",
    {
      description: "Mark notices as read",
      flags: [{ ...importJson("activityIds", "JSON array of Activity IDs"), flag: "activity-ids" }],
    },
  ],
  ["notifications.settingsGet", { description: "Show effective notification settings", flags: [] }],
  [
    "notifications.settingsUpdate",
    {
      description: "Change notification settings",
      flags: [
        importJson("cells", "JSON array of type, channel and enabled choices"),
        importJson("preferences", "JSON object of local notification preferences"),
      ],
    },
  ],
  ["duplicates.summary", { description: "Count all open review cards", flags: [] }],
  [
    "reconcile.start",
    {
      description: "Compare a statement with the Ledger",
      flags: flagsOf({
        accountId: textFlag("Account id"),
        statementDate: textFlag("Statement date (YYYY-MM-DD)"),
        currency: textFlag("Account currency"),
        statementBalanceMinor: wholeNumber("Closing balance in minor units, positive for debt"),
        inboxItemId: textFlag("Statement Inbox item id"),
        requestId: textFlag("Reuse a UUID for retries or change it for a fresh check"),
      }),
    },
  ],
  [
    "reconcile.status",
    { description: "Read a statement comparison", flags: [text("id", "id", "Reconciliation id")] },
  ],
  ["imports.list", { description: "List Import batches", flags: [] }],
  ["imports.undo", { description: "Undo a completed Import batch", flags: [importId] }],
  [
    "imports.proposeMapping",
    { description: "Check a CSV mapping and currencies", flags: [csvFile, csvMapping] },
  ],
  [
    "imports.create",
    {
      description: "Upload a CSV and preview each batch",
      flags: [
        csvFile,
        csvMapping,
        csvSignage,
        importJson("targets", "JSON array of currency and accountId pairs"),
      ],
    },
  ],
  [
    "imports.preview",
    {
      description:
        "Preview an Import batch and statement overlaps by line. A custom mapping also requires accounts.read.",
      flags: csvBatch,
    },
  ],
  ["imports.confirm", { description: "Confirm an Import batch", flags: csvBatch }],
  [
    "categories.list",
    {
      description: "List the Categories of the Space, each after its parent",
      flags: [
        {
          field: "seeded",
          flag: "seeded",
          description: "true for only the seeded Categories, false for only your own",
          takes: "boolean",
        },
      ],
    },
  ],
  [
    "categories.create",
    { description: "Create a Category", flags: [CATEGORY_NAME, ...CATEGORY_DETAILS] },
  ],
  [
    "categories.update",
    {
      description: "Change the fields given and leave the others as they are",
      flags: [CATEGORY_ID, CATEGORY_NAME, ...CATEGORY_DETAILS.map(orNull)],
    },
  ],
  [
    "categories.delete",
    { description: "Delete a Category that nothing uses", flags: [CATEGORY_ID] },
  ],
  [
    "export.transactions",
    {
      description:
        "Export selected Transactions or pass an empty filter through --stdin for all rows",
      flags: [
        ...flagsOf({
          ids: { ...anyOf("Transaction id"), flag: "id" },
          delimiter: textFlag("comma, semicolon or tab"),
        }),
        ...flagsOf({ ...exportFilters, query: textFlag("Search text") }).map((flag) => ({
          ...flag,
          within: "filter",
        })),
      ],
    },
  ],
  [
    "job.status",
    {
      description: "Read the status of one job",
      flags: [
        text("id", "id", "Job id"),
        text("kind", "kind", "export, import, recompute or rule_run"),
      ],
    },
  ],
  /* lane: C */
  [
    "inbox.delete",
    {
      description: "Delete an unmatched Inbox item and its files",
      flags: [text("id", "id", "Inbox item ID")],
    },
  ],
  [
    "documents.list",
    {
      description: "List documents, newest first",
      flags: flagsOf({
        limit: wholeNumber("Rows to a page, from 1 to 200"),
        after: textFlag("Last ID on the previous page"),
      }),
    },
  ],
  [
    "documents.get",
    { description: "Read document details", flags: [text("id", "id", "Inbox item ID")] },
  ],
  [
    "documents.download",
    { description: "Get a short-lived download URL", flags: [text("id", "id", "Inbox item ID")] },
  ],
  ["inbox.address", { description: "Read the current Inbox address", flags: [] }],
  [
    "inbox.rotateAddress",
    { description: "Permanently replace the current Inbox address", flags: [] },
  ],
  [
    "inbox.createTransaction",
    {
      description: "Create a manual Transaction and link the Inbox original",
      flags: flagsOf({ id: textFlag("Inbox item ID"), ...manualTransaction }),
    },
  ],
  [
    "inbox.setSenderBlock",
    {
      description: "Block or allow a sender",
      flags: flagsOf({
        senderPattern: textFlag("Email address or @domain"),
        blocked: booleanFlag("Block this sender"),
        reason: textFlag("Reason for blocking"),
      }),
    },
  ],
  [
    "inbox.list",
    {
      description: "List Inbox items and blocked senders",
      flags: flagsOf({
        status: anyOf("Inbox status"),
        source: textFlag("Arrival channel"),
        limit: wholeNumber("Rows to a page, from 1 to 200"),
        after: textFlag("Last ID on the previous page"),
      }),
    },
  ],
  [
    "inbox.upload",
    {
      description: "Upload a document with either --file or --upload-path",
      flags: flagsOf({
        file: textFlag("Base64 PDF, PNG, JPEG or WebP up to 10 MiB"),
        uploadPath: textFlag("Vault upload path"),
      }),
    },
  ],
  ["inbox.get", { description: "Read one Inbox item", flags: [text("id", "id", "Inbox item ID")] }],
  [
    "inbox.match",
    { description: "Find matches", flags: flagsOf({ id: textFlag("Inbox item ID") }) },
  ],
  [
    "inbox.confirmMatch",
    {
      description: "Confirm a match",
      flags: flagsOf({ id: textFlag("Inbox item ID"), suggestionId: textFlag("Suggestion ID") }),
    },
  ],
  [
    "inbox.declineMatch",
    {
      description: "Decline a match",
      flags: flagsOf({
        id: textFlag("Inbox item ID"),
        suggestionId: textFlag("Suggestion ID"),
        reason: textFlag("Reason for declining"),
      }),
    },
  ],
  [
    "inbox.unmatch",
    { description: "Remove a match", flags: flagsOf({ id: textFlag("Inbox item ID") }) },
  ],
  ["onboarding.get", { description: "Read onboarding progress", flags: [] }],
]);
