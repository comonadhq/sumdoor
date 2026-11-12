import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { checkBriefShape } from "../../tooling/docs-check/briefs";
import { type Docs, readTree } from "../../tooling/docs-check/read";
import { londonDate } from "../../tooling/forecast/calendar";
import { parseBriefSessions, parseDependsOn } from "../../tooling/forecast/graph";
import { SEED_PATHS } from "../../tooling/stack/render";

for (const lane of ["a", "b", "c"])
  if (!SEED_PATHS.includes(`./seed/lanes/${lane}.sql`))
    throw new Error(`seed loader omits lane ${lane}`);
const root = resolve(import.meta.dir, "../..");
const blocks: readonly string[] = ["B14", "B15", "B16", "B17", "B18", "B19"];
const packageSetupContracts = [
  {
    block: "B14",
    handle: "S4",
    files: ["packages/ledger/package.json", "bun.lock"],
  },
  {
    block: "B14",
    handle: "S5",
    files: ["packages/categories/src/index.ts"],
  },
  {
    block: "B15",
    handle: "S5",
    files: ["NOTICE.md"],
  },
  {
    block: "B15",
    handle: "S7",
    files: ["packages/e2e/", "apps/dashboard/package.json", "bun.lock"],
  },
  {
    block: "B16",
    handle: "S1",
    files: [
      "packages/banking/src/providers/saltedge/swagger-v6.json",
      "packages/banking/src/providers/saltedge/api.generated.ts",
      "packages/banking/package.json",
      "bun.lock",
    ],
  },
  {
    block: "B16",
    handle: "S10",
    files: ["packages/email/package.json", "apps/api/package.json", "bun.lock"],
  },
  {
    block: "B18",
    handle: "S7",
    files: ["packages/merchants/package.json", "bun.lock", "NOTICE.md"],
  },
  {
    block: "B19",
    handle: "S4b",
    files: ["packages/documents/package.json", "bun.lock"],
  },
  {
    block: "B16",
    handle: "S9",
    files: [
      "packages/notifications/package.json",
      "packages/notifications/tsconfig.json",
      "apps/api/package.json",
      "bun.lock",
    ],
  },
  {
    block: "B18",
    handle: "S2",
    files: ["packages/merchants/package.json", "packages/merchants/tsconfig.json", "bun.lock"],
  },
  {
    block: "B18",
    handle: "S3",
    files: ["apps/api/package.json"],
  },
  {
    block: "B19",
    handle: "S4",
    files: [
      "packages/documents/package.json",
      "packages/documents/tsconfig.json",
      "apps/api/package.json",
      "bun.lock",
      "NOTICE.md",
    ],
  },
  {
    block: "B19",
    handle: "S5",
    files: [
      "packages/inbox/package.json",
      "packages/inbox/tsconfig.json",
      "tooling/package.json",
      "bun.lock",
    ],
  },
  {
    block: "B19",
    handle: "S5b",
    files: ["apps/api/package.json"],
  },
] as const;
const activityRegistrationSessions: readonly string[] = [
  "B14/S3",
  "B14/S4",
  "B14/S5",
  "B14/S6",
  "B14/S7",
  "B15/S2",
  "B16/S2",
  "B16/S3",
  "B16/S7",
  "B16/S8",
  "B16/S8b",
  "B16/S9",
  "B16/S10",
  "B16/S12",
  "B17/S2",
  "B17/S3",
  "B17/S4",
  "B17/S5",
  "B17/S6",
  "B17/S8",
  "B18/S3",
  "B18/S5",
  "B18/S6",
  "B18/S7",
  "B18/S9",
  "B19/S3",
  "B19/S4b",
  "B19/S5b",
  "B19/S6",
  "B19/S7",
];
const internalDoorContracts = [
  {
    block: "B16",
    handle: "S10",
    files: [
      "apps/api/src/trpc/routers/notifications.ts",
      "apps/api/src/trpc/routers/_app.ts",
      "packages/permissions/src/portal-only.ts",
      "apps/jobs/src/tasks/notifications/",
    ],
  },
  {
    block: "B17",
    handle: "S2",
    files: [
      "apps/api/src/trpc/routers/connections.ts",
      "apps/api/src/trpc/routers/_app.ts",
      "packages/permissions/src/portal-only.ts",
      "apps/jobs/src/tasks/connections/",
    ],
  },
] as const;
const widgetRegistry = "apps/dashboard/src/components/widgets/registry.ts";
const merchantExtension = "packages/supabase/supabase/schemas/17_transactions_merchants.sql";
const attachmentExtension = "packages/supabase/supabase/schemas/17_attachments_inbox.sql";
const inboxCreationFiles = [
  "apps/api/src/services/ledger/write-contracts.ts",
  "apps/api/src/services/ledger/__tests__/inbox-write-contracts.test.ts",
] as const;
const merchantSearchFiles = [
  "apps/api/src/services/ledger/search.ts",
  "apps/api/src/services/ledger/__tests__/search.test.ts",
  "apps/api/src/services/enrichment/read-contracts.ts",
  "apps/api/src/trpc/routers/search.ts",
  "apps/api/src/__snapshots__/openapi.json",
  "apps/api/src/mcp/tools.snapshot.json",
  "packages/cli/src/",
  "apps/dashboard/src/components/search/registry.ts",
  "apps/dashboard/e2e/merchants.spec.ts",
] as const;
const inheritedUpsert = "apps/api/src/services/ledger/upsert.ts";
const unsubscribeFiles = [
  "apps/api/src/routes/email-unsubscribe.ts",
  "apps/api/src/routes/email-unsubscribe.test.ts",
  "apps/api/src/app.ts",
] as const;
const activationFiles = [
  "packages/banking/src/providers/saltedge/env.ts",
  "packages/banking/src/providers/saltedge/index.ts",
] as const;
const pageRoots = {
  personal: "apps/dashboard/src/app/[locale]/(app)/(sidebar)/",
  gallery: "apps/dashboard/src/app/[locale]/(app)/design-system/",
  platform: "apps/dashboard/src/app/[locale]/(admin)/",
} as const;
const classPermissions = [
  [
    "exact listings",
    "- **Exact listings",
    "packages/supabase/supabase/tests/space_fk_cascade.test.sql",
  ],
  ["test homes", "- **Test homes", "DS-97 (5)"],
  ["seed rows", "- **Seed rows", "packages/supabase/supabase/seed/lanes/"],
  ["docs-of-record rows", "- **Docs-of-record rows", "docs/PRIVACY.md"],
  ["dependencies", "- **Dependencies", "bun.lock"],
  [
    "Door and surface registration",
    "- **Door and surface registration",
    "packages/permissions/src/portal-only.ts",
  ],
] as const;
const adrNamedTests = [
  { block: "B14", handle: "S2", path: "packages/ledger/transfers.test.ts" },
  { block: "B14", handle: "S8", path: "apps/api/src/services/ledger/no-synthetic-fees.test.ts" },
  { block: "B15", handle: "S1", path: "apps/api/src/services/insights/sankey.test.ts" },
  { block: "B15", handle: "S1", path: "apps/api/src/services/insights/basis.test.ts" },
  { block: "B16", handle: "S1", path: "packages/banking/src/providers/saltedge/signing.test.ts" },
  { block: "B16", handle: "S3", path: "packages/banking/src/providers/saltedge/connect.test.ts" },
  { block: "B16", handle: "S4", path: "packages/banking/src/providers/saltedge/transform.test.ts" },
  { block: "B16", handle: "S4", path: "packages/banking/src/providers/saltedge/__snapshots__/" },
  { block: "B16", handle: "S5", path: "apps/api/src/rest/routers/webhooks/saltedge.test.ts" },
  { block: "B16", handle: "S9", path: "packages/notifications/src/registry.test.ts" },
  { block: "B16", handle: "S6", path: "apps/jobs/src/gated-cron.test.ts" },
  {
    block: "B17",
    handle: "S4",
    path: "apps/api/src/services/connections/__tests__/pending-carry.test.ts",
  },
  { block: "B17", handle: "S5", path: "packages/ledger/relink-merge.test.ts" },
  { block: "B17", handle: "S6", path: "packages/ledger/relink-merge.test.ts" },
  {
    block: "B18",
    handle: "S8",
    path: "apps/api/src/services/enrichment/__tests__/governance-output.test.ts",
  },
  {
    block: "B18",
    handle: "S9",
    path: "apps/api/src/services/enrichment/__tests__/merge-repoint.test.ts",
  },
] as const;
const registrationFiles = [
  {
    block: "B14",
    handle: "S5",
    requires: [
      "apps/dashboard/src/lib/search-params/rules.ts",
      "apps/dashboard/src/components/rules/",
      "apps/dashboard/src/components/sheets/registry.ts",
    ],
    forbids: [],
  },
  {
    block: "B14",
    handle: "S6",
    requires: ["apps/api/src/trpc/routers/transactions.ts"],
    forbids: [],
  },
  {
    block: "B14",
    handle: "S7",
    requires: ["apps/api/src/trpc/routers/transactions.ts", "packages/i18n/messages/en-GB/"],
    forbids: [],
  },
  {
    block: "B15",
    handle: "S4",
    requires: [
      "apps/dashboard/src/lib/search-params/flow.ts",
      "apps/dashboard/src/lib/search-params/flow.test.ts",
    ],
    forbids: [],
  },
  {
    block: "B16",
    handle: "S2",
    requires: ["packages/permissions/src/portal-only.ts"],
    forbids: [],
  },
  {
    block: "B16",
    handle: "S3",
    requires: [
      "apps/api/src/trpc/routers/connections.ts",
      "packages/permissions/src/portal-only.ts",
    ],
    forbids: [],
  },
  {
    block: "B16",
    handle: "S5",
    requires: ["apps/api/src/rest/routers/webhooks/saltedge.ts"],
    forbids: ["apps/api/src/webhooks/saltedge.ts"],
  },
  {
    block: "B16",
    handle: "S8b",
    requires: ["packages/permissions/src/portal-only.ts"],
    forbids: [],
  },
  {
    block: "B16",
    handle: "S12",
    requires: ["apps/dashboard/src/components/notification-center/"],
    forbids: ["apps/dashboard/src/components/notifications/"],
  },
  {
    block: "B17",
    handle: "S7",
    requires: ["apps/dashboard/src/components/accounts/registry.ts"],
    forbids: [],
  },
  {
    block: "B17",
    handle: "S8",
    requires: ["apps/api/src/trpc/routers/connections.ts"],
    forbids: ["apps/api/src/trpc/routers/platform.ts"],
  },
  {
    block: "B18",
    handle: "S6",
    requires: ["apps/api/src/trpc/routers/merchants.ts"],
    forbids: ["apps/api/src/trpc/routers/superadmin.ts"],
  },
  {
    block: "B18",
    handle: "S7",
    requires: ["apps/api/src/trpc/routers/merchants.ts"],
    forbids: ["apps/api/src/trpc/routers/superadmin.ts"],
  },
  {
    block: "B18",
    handle: "S9",
    requires: ["apps/api/src/trpc/routers/merchants.ts", "packages/i18n/messages/en-GB/"],
    forbids: ["apps/api/src/trpc/routers/superadmin.ts"],
  },
  {
    block: "B19",
    handle: "S2",
    requires: ["apps/api/src/rest/routers/webhooks/resend-inbound.ts"],
    forbids: ["apps/api/src/webhooks/resend-inbound.ts"],
  },
  {
    block: "B19",
    handle: "S5b",
    requires: ["packages/notifications/src/registry.ts", "packages/i18n/messages/en-GB/"],
    forbids: [],
  },
  {
    block: "B19",
    handle: "S6",
    requires: [
      "apps/dashboard/src/components/sheets/registry.ts",
      "apps/dashboard/src/lib/search-params/inbox.ts",
    ],
    forbids: [],
  },
  {
    block: "B19",
    handle: "S7",
    requires: ["packages/notifications/src/registry.ts", "packages/i18n/messages/en-GB/"],
    forbids: [],
  },
] as const;
const recordedCrossings = [
  {
    block: "B14",
    handle: "S5",
    files: [
      "apps/api/src/services/ledger/read-contracts.ts",
      "apps/api/src/services/ledger/write-contracts.ts",
    ],
    marker: "B14/S5 publishes ruleCandidates",
  },
  {
    block: "B14",
    handle: "S6",
    files: ["apps/api/src/services/ledger/read-contracts.ts"],
    marker: "B14/S6 adds similarTransactions",
  },
  {
    block: "B16",
    handle: "S3",
    files: [
      "apps/api/src/services/ledger/write-contracts.ts",
      "apps/api/src/services/ledger/read-contracts.ts",
    ],
    marker: "B16/S3 publishes storeAccountIdentifiers",
  },
  {
    block: "B17",
    handle: "S2",
    files: ["apps/api/src/services/ledger/write-contracts.ts"],
    marker: null,
  },
  {
    block: "B18",
    handle: "S3",
    files: [
      "packages/db/src/queries/transactions.ts",
      "apps/api/src/services/ledger/write-contracts.ts",
    ],
    marker: "B18/S3 widens B07/S6's update path",
  },
  {
    block: "B18",
    handle: "S7",
    files: ["apps/api/src/services/enrichment/submissions.ts"],
    marker: null,
  },
  {
    block: "B19",
    handle: "S2",
    files: ["apps/api/src/services/access/read-contracts.ts"],
    marker: "B19/S2 adds spaceForInboxSlug",
  },
  {
    block: "B19",
    handle: "S5b",
    files: ["apps/api/src/services/ledger/read-contracts.ts"],
    marker: "B19/S5b publishes inboxMatchCandidates",
  },
] as const;
const retiredStatements = [
  ["docs/product/blocks/B14.md", "bulk confirm creates a Space alias or a Rule"],
  ["docs/product/blocks/B14.md", "The base-currency recompute invokes that same contract."],
  [
    "docs/product/blocks/B16.md",
    "is shown again when `eula_accepted_at` < `saltedge.live_granted_at`",
  ],
  ["docs/product/blocks/B14.md", "`packages/categories/src/flow-type.ts`"],
  [
    "docs/product/blocks/B17.md",
    "Fly reads the cursor, fetches and applies the complete normalized page",
  ],
  [
    "docs/product/blocks/B17.md",
    "Fly reads credentials, fetches/normalises the Provider page and commits apply-or-hold plus cursor.",
  ],
  ["docs/product/blocks/B18.md", "`packages/ui/src/logo-img.tsx`"],
  ["docs/product/domain/model.md", "`sender_pattern`, `reason` | decline memory |"],
  ["docs/product/domain/events.md", "`inbox_blocklist` pattern on repeated declines"],
  ["docs/adr/0027-inbox-addresses-remain-reserved-after-retirement.md", "transaction to D2."],
  ["docs/product/blocks/B14.md", ". D4 requires the stored derived spread"],
  ["docs/product/domain/events.md", "(preview → backfill) or on `transaction.posted`"],
  ["docs/product/blocks/B19.md", "HEIC → JPEG"],
  ["docs/product/blocks/B19.md", "HEIC converted to JPEG before upload"],
  ["docs/product/blocks/B19.md", "Prove HEIC conversion"],
  ["docs/product/blocks/B16.md", "an `internalProcedure` on the staging Fly API"],
  ["docs/product/blocks/B16.md", "T45 (#371)"],
  ["docs/product/blocks/B18.md", "T45 (#371)"],
  ["docs/product/programme.md", "T45 (#371)"],
  ["docs/product/decision-log.md", "names #371 as T45"],
  ["docs/product/blocks/B14.md", "S4 stores the refund's match."],
  ["docs/product/blocks/B14.md", "the stored match"],
  ["docs/product/decision-log.md", "B14/S4 stores the match of a refund to its purchase"],
  ["docs/product/blocks/B18.md", "the board confirms it before S3 is claimed"],
  ["docs/product/blocks/B19.md", "the owner's answer to B09 Open question 20"],
  ["docs/product/decision-log.md", "leaves PDF metadata to the owner (#313)"],
  ["docs/product/blocks/B16.md", "the Spine Access file that T37 writes"],
  ["docs/product/decision-log.md", "the Spine Access file that T37 writes"],
  ["docs/PRIVACY.md", "`failed`): P90D from `created_at`"],
  ["docs/product/blocks/B16.md", '"from":"created_at","where":{"status":["combined"'],
  ["docs/product/blocks/B19.md", "name the D3 rotation service"],
  [
    "docs/product/blocks/B17.md",
    "`apps/api/src/services/ledger/__tests__/write-contracts.test.ts`",
  ],
  ["docs/product/blocks/B19.md", "that contract's same-Space link"],
  [
    "docs/product/blocks/B17.md",
    "Fly writes the reported balance, available balance and credit limit",
  ],
  [
    "docs/product/blocks/B17.md",
    "It then commits the new cursor and next pageRef in that same transaction.",
  ],
  ["docs/product/blocks/B18.md", "Every Door this Block names, the governance Doors included"],
  [
    "docs/product/blocks/B18.md",
    "keep the ADR's path (DS-97 (5)), pending, rejected and retired Merchants",
  ],
  ["docs/product/blocks/B18.md", "the Trigger env schema reads both model names"],
  ["docs/product/blocks/B14.md", "B18/S3 consumes that widened path. It writes"],
  [
    "docs/product/blocks/B18.md",
    "each Transaction column that ledger.enrich and S5 write and the path lacks",
  ],
  ["docs/product/blocks/B14.md", "solely for predictable future classification"],
  ["docs/product/blocks/B14.md", "run, as a backfill"],
  ["docs/product/decision-log.md", "`rules_apply` with backfill"],
  ["docs/product/domain/events.md", "`rules.apply` (preview → backfill)"],
  ["formal/w2-briefs/contract.md", "the owner's backfill-only answer"],
  ["docs/product/blocks/B19.md", "the owner's recorded answer"],
  ["docs/product/decision-log.md", "Inbox documents only. This brief does not decide it."],
  [
    "formal/w2-briefs/contract.md",
    "No `DS` row cites an id that only an audit record outside the repository defines.",
  ],
  [
    "docs/product/blocks/B14.md",
    "for the refund rule and the Merchant Rule predicates and actions",
  ],
  ["docs/product/blocks/B16.md", "that `main` registers when S9 starts"],
  ["docs/product/decision-log.md", "that `main` registers when S9 starts"],
  ["docs/product/blocks/B18.md", "the board records whether that router may call both"],
  ["docs/product/blocks/B18.md", "service directories before S5 is claimed"],
  [
    "docs/product/decision-log.md",
    "and the Router home question stay open with their recorded defaults",
  ],
] as const;
const inheritedQuestions = [
  ["B14", "B12 Open question 15", "Settled by DS-196"],
  ["B14", "B08 Open question 9", "DS-197"],
  ["B14", "B13 Open question 23", "Default"],
  ["B16", "B07 Open question 28", "DS-198"],
  ["B17", "B07 Open question 51", "Default"],
  ["B17", "B07 Open question 23", "Default"],
  ["B17", "B09 Open question 21", "Default"],
  ["B17", "B11 Open question 32", "Default"],
  ["B17", "B13 Open question 23", "Default"],
  ["B17", "B13 Open question 48", "Default"],
  ["B18", "DS-173", "Settled by DS-200"],
  ["B18", "B10 Open question 21", "recorded default"],
  ["B18", "does `merchants.apply_merge` re-point a locked `merchant_id`?", "Default: no"],
  ["B19", "B09 Open question 20", "DS-201"],
] as const;
const namedPrerequisites = [
  ["B14", "T43 for S3"],
  ["B14", "B18/S1 before S4"],
  ["B15", "T43 for S2"],
  ["B16", "T45 for S8b"],
  ["B17", "T40 for S3–S6"],
  ["B17", "T44 for S8"],
  ["B18", "B14/S5 before S3"],
  ["B18", "T33 for S3"],
  ["B18", "T43 for S3"],
  ["B18", "T46 for S5"],
  ["B18", "T45 for S6"],
  ["B19", "T33 for S4"],
  ["B19", "T43 for S5b"],
  ["B19", "B11/S4 before S5b"],
  ["B19", "B16/S9 before S5b"],
  ["B19", "B16/S10 before S7"],
] as const;
type DutyScope = "section" | "gate" | "files";
const sessionDuties: readonly {
  readonly block: string;
  readonly handle: string;
  readonly scope: DutyScope;
  readonly anchor: string;
  readonly record: string;
}[] = [
  { block: "B14", handle: "S1", scope: "section", anchor: "DS-207", record: "ADR 0015 D1" },
  {
    block: "B14",
    handle: "S3",
    scope: "section",
    anchor: "I19_import_undo_scope",
    record: "ADR 0014 D6",
  },
  {
    block: "B14",
    handle: "S3",
    scope: "section",
    anchor: "base_currency.recomputed",
    record: "B12 Contracts",
  },
  {
    block: "B14",
    handle: "S3",
    scope: "section",
    anchor: "ledger.snapshot_balances",
    record: "B08 Contracts",
  },
  {
    block: "B14",
    handle: "S3",
    scope: "section",
    anchor: "T43's hook",
    record: "B07 Activity handler registry",
  },
  {
    block: "B14",
    handle: "S5",
    scope: "gate",
    anchor: "through the in-Block order after S4",
    record: "DS-96 (1)",
  },
  {
    block: "B14",
    handle: "S5",
    scope: "files",
    anchor: "`packages/db/src/queries/transactions.ts`",
    record: "B09 Contracts › Mutation Doors",
  },
  {
    block: "B14",
    handle: "S5",
    scope: "files",
    anchor: "`packages/db/src/queries/transactions-rules.test.ts`",
    record: "B09 Contracts › Mutation Doors",
  },
  {
    block: "B14",
    handle: "S6",
    scope: "section",
    anchor: "transfer glyph",
    record: "design-system section 7",
  },
  {
    block: "B15",
    handle: "S2",
    scope: "section",
    anchor: "import.restored",
    record: "B11 Contracts › Undo",
  },
  {
    block: "B15",
    handle: "S2",
    scope: "section",
    anchor: "base_currency.recomputed",
    record: "B12 Contracts",
  },
  {
    block: "B15",
    handle: "S2",
    scope: "section",
    anchor: "T43's hook",
    record: "B07 Activity handler registry",
  },
  {
    block: "B15",
    handle: "S4",
    scope: "section",
    anchor: "custom_sankey",
    record: "module-map section 7",
  },
  { block: "B15", handle: "S7", scope: "section", anchor: "Accepted · B15", record: "DS-98 (5)" },
  {
    block: "B16",
    handle: "S2",
    scope: "files",
    anchor: "packages/banking/src/providers/saltedge/customer.ts",
    record: "ADR 0008 D1",
  },
  {
    block: "B16",
    handle: "S2",
    scope: "gate",
    anchor: "email is unverified",
    record: "ADR 0008 D3",
  },
  { block: "B16", handle: "S7", scope: "section", anchor: "GB → saltedge", record: "ADR 0008 D8" },
  {
    block: "B16",
    handle: "S4",
    scope: "section",
    anchor: "provider_category_map.csv",
    record: "B10 Open question 39",
  },
  { block: "B16", handle: "S5", scope: "section", anchor: "revoke_reason", record: "DS-181" },
  {
    block: "B16",
    handle: "S5",
    scope: "section",
    anchor: "automatic_refresh",
    record: "ADR 0008 D2",
  },
  {
    block: "B16",
    handle: "S6",
    scope: "gate",
    anchor: "DS-206",
    record: "DEPLOYMENT.md section 2",
  },
  {
    block: "B16",
    handle: "S6",
    scope: "files",
    anchor: "`docs/DEPLOYMENT.md`",
    record: "DEPLOYMENT.md section 5.3",
  },
  {
    block: "B16",
    handle: "S6",
    scope: "files",
    anchor: "`apps/jobs/src/gated-cron.ts`",
    record: "ADR 0028 D1",
  },
  {
    block: "B16",
    handle: "S6",
    scope: "gate",
    anchor: "`NECH_CRONS_ALLOWLIST`",
    record: "ADR 0028 D1",
  },
  {
    block: "B16",
    handle: "S7",
    scope: "gate",
    anchor: "DS-208",
    record: "REVIEW.md Market routes",
  },
  {
    block: "B16",
    handle: "S7",
    scope: "files",
    anchor: "institution_extra_fields.sql",
    record: "B13 Contracts › institutions",
  },
  {
    block: "B16",
    handle: "S8",
    scope: "section",
    anchor: "connections.status",
    record: "B13 Open question 61",
  },
  {
    block: "B16",
    handle: "S8b",
    scope: "gate",
    anchor: "- **Gate:** T45 (#453) is on `main`, as Depends on states.",
    record: "DS-96 (6)",
  },
  {
    block: "B16",
    handle: "S8b",
    scope: "section",
    anchor: "client_status_refused",
    record: "ADR 0008 D3",
  },
  {
    block: "B16",
    handle: "S9",
    scope: "section",
    anchor: "export_completed",
    record: "B12 Open question 42",
  },
  {
    block: "B16",
    handle: "S9",
    scope: "section",
    anchor: "S9 registers that file in lane C's section of `packages/i18n/src/namespaces.ts`",
    record: "DS-192",
  },
  {
    block: "B16",
    handle: "S9",
    scope: "gate",
    anchor: "that `main` registers at S9's last merge of `main`",
    record: "B12 Open question 42",
  },
  {
    block: "B16",
    handle: "S9",
    scope: "section",
    anchor:
      "a CHECK holds `finished_at` null exactly when the status is `pending`, `held` or `sending`",
    record: "DF-48",
  },
  { block: "B16", handle: "S9", scope: "gate", anchor: "`finished_at` CHECK", record: "DF-48" },
  { block: "B16", handle: "S10", scope: "files", anchor: "consent-watch", record: "ADR 0005 D4" },
  {
    block: "B16",
    handle: "S10",
    scope: "gate",
    anchor: "expiresAt",
    record: "B13 Open question 12",
  },
  { block: "B17", handle: "S2", scope: "gate", anchor: "`syncing` arrow", record: "DS-181" },
  {
    block: "B17",
    handle: "S2",
    scope: "files",
    anchor: "`apps/api/src/services/ledger/__tests__/provider-balances-contracts.test.ts`",
    record: "DS-97 (5)",
  },
  {
    block: "B17",
    handle: "S3",
    scope: "files",
    anchor: "apps/api/src/services/connections/sync.ts",
    record: "B13/S3b Hand-off",
  },
  {
    block: "B17",
    handle: "S3",
    scope: "files",
    anchor: "apps/api/src/services/ledger/events.ts",
    record: "DS-97 (2)",
  },
  {
    block: "B17",
    handle: "S5",
    scope: "section",
    anchor: "overlapMerged",
    record: "B11 Contracts",
  },
  {
    block: "B17",
    handle: "S8",
    scope: "section",
    anchor: "reconnected_at",
    record: "B13 Open question 13",
  },
  {
    block: "B17",
    handle: "S8",
    scope: "section",
    anchor: "disableConnectionAccounts",
    record: "B13 Hand-off",
  },
  {
    block: "B17",
    handle: "S8",
    scope: "gate",
    anchor: "the `ledger.enrich` skip",
    record: "DEPLOYMENT.md section 5.3",
  },
  {
    block: "B17",
    handle: "S8",
    scope: "gate",
    anchor: "first sync",
    record: "events.md history backfill",
  },
  {
    block: "B17",
    handle: "S8",
    scope: "gate",
    anchor: "(*Depends on*: `T44 for S8`",
    record: "DS-96 (6)",
  },
  {
    block: "B17",
    handle: "S8",
    scope: "gate",
    anchor: "the kind `sync`",
    record: "B09 Contracts › Export Doors",
  },
  {
    block: "B17",
    handle: "S8",
    scope: "section",
    anchor: "connections_replay_callback",
    record: "ADR 0006",
  },
  {
    block: "B17",
    handle: "S8",
    scope: "section",
    anchor: "pending-semantics.ts",
    record: "B08 Open question 28",
  },
  {
    block: "B18",
    handle: "S2",
    scope: "section",
    anchor: "pure-packages-have-no-io",
    record: "DS-90 (2)",
  },
  {
    block: "B18",
    handle: "S3",
    scope: "section",
    anchor: "B17/S8 fan-out records that skip",
    record: "module-map section 8",
  },
  {
    block: "B18",
    handle: "S3",
    scope: "section",
    anchor: "(DS-209)",
    record: "DEPLOYMENT.md section 5.3",
  },
  {
    block: "B18",
    handle: "S3",
    scope: "section",
    anchor: "T43's hook",
    record: "B07 Activity handler registry",
  },
  {
    block: "B18",
    handle: "S5",
    scope: "gate",
    anchor: "T46 (#454) is on `main`",
    record: "DS-200",
  },
  {
    block: "B18",
    handle: "S6",
    scope: "gate",
    anchor: "- **Gate:** T45 (#453) is on `main`, as Depends on states.",
    record: "DS-96 (6)",
  },
  {
    block: "B18",
    handle: "S6",
    scope: "section",
    anchor: "merchant.approved",
    record: "events.md section 2.2",
  },
  {
    block: "B18",
    handle: "S9",
    scope: "gate",
    anchor: "a locked `merchant_id` on the loser",
    record: "B07 Locked fields",
  },
  {
    block: "B19",
    handle: "S3",
    scope: "gate",
    anchor: "the board has answered B09 Open question 20",
    record: "B09 Open question 20",
  },
  {
    block: "B19",
    handle: "S5b",
    scope: "section",
    anchor: "import.undone",
    record: "B11/S4 Hand-off",
  },
  {
    block: "B19",
    handle: "S5b",
    scope: "section",
    anchor: "transaction.posted",
    record: "ADR 0005 D4",
  },
  { block: "B19", handle: "S7", scope: "gate", anchor: "retired address", record: "ADR 0027 D3" },
  {
    block: "B17",
    handle: "S8",
    scope: "files",
    anchor: "`apps/api/src/__tests__/ladder.test.ts`",
    record: "DS-97 (1)",
  },
  {
    block: "B17",
    handle: "S8",
    scope: "gate",
    anchor: "Add the tRPC path `connections.replayCallback` with `support`.",
    record: "DS-97 (1)",
  },
  {
    block: "B16",
    handle: "S2",
    scope: "files",
    anchor: "a Partner customer reference, never `customer_id`",
    record: "ADR 0008 D1",
  },
  {
    block: "B17",
    handle: "S3",
    scope: "gate",
    anchor: "first sync",
    record: "events.md history backfill",
  },
  {
    block: "B19",
    handle: "S4b",
    scope: "files",
    anchor: "`docs/DEPLOYMENT.md` (§1, the `NECH_MODEL_SMART` text only)",
    record: "DEPLOYMENT.md section 1",
  },
];
const covers = (paths: readonly string[], file: string) =>
  paths.some((path) => path === file || (path.endsWith("/") && file.startsWith(path)));
const raw: unknown = JSON.parse(readFileSync(resolve(root, ".astack/proof.json"), "utf8"));
if (typeof raw !== "object" || raw === null || !("base" in raw) || typeof raw.base !== "string")
  throw new Error("proof base is missing");
const base = raw.base;
if (!/^[a-f0-9]{40}$/.test(base)) throw new Error("proof base is not a commit pin");
const git = (...args: string[]) =>
  execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" },
  });
const paths = git("ls-tree", "-r", "--name-only", base, "docs/product")
  .trim()
  .split("\n")
  .filter((path) => path.endsWith(".md"));
const original: Docs = new Map(paths.map((path) => [path, git("show", `${base}:${path}`)]));
const current = readTree(root).docs;
const today = londonDate(Date.now());

interface BoardInput {
  readonly current: Docs;
  readonly original: Docs;
  readonly date: string;
}
type Diagnostics = ReturnType<typeof checkBriefShape>;

function inspectBoard(input: BoardInput): Diagnostics {
  const { current: docs, original: before, date } = input;
  const problems = [...checkBriefShape(docs, date)];
  if (problems.length > 0) return problems;
  const allIssues: string[] = [];
  for (const block of blocks) {
    const path = `docs/product/blocks/${block}.md`;
    const text = docs.get(path);
    const old = before.get(path);
    if (text === undefined || old === undefined) {
      problems.push(`${block}: missing current or BASE brief`);
      continue;
    }
    const oldRow = old.split("\n").find((line) => line.startsWith(`| milestone \`${block}\``));
    const newRow = text.split("\n").find((line) => line.startsWith(`| milestone \`${block}\``));
    if (oldRow === undefined || newRow === undefined) {
      problems.push(`${block}: missing ledger row`);
      continue;
    }
    const beforeCells = oldRow.split(" | ");
    const currentCells = newRow.split(" | ");
    if ([3, 4, 7].some((index) => beforeCells[index] !== currentCells[index]))
      problems.push(`${block}: placement, estimate or completion changed`);
    for (const [adrPath, adr] of docs) {
      const number = /^docs\/adr\/(\d{4})-/.exec(adrPath)?.[1];
      if (number === undefined) continue;
      const status = adr.split("\n").find((line) => line.startsWith("- **Status:**")) ?? "";
      if (
        new RegExp(`\\b${block}\\b`).test(status) &&
        !(currentCells[1] ?? "").includes(`ADR ${number}`)
      )
        problems.push(`${block}: ADR ${number} lands in this Block and the brief does not cite it`);
    }
    if (/^- \[x\] /m.test(text)) problems.push(`${block}: a future checkpoint is marked complete`);
    const handles = parseBriefSessions(block, text);
    const oldHandles = parseBriefSessions(block, old);
    if (block === "B16" && !text.includes("S8b before S8"))
      problems.push("B16: the clock must precede health");
    if (JSON.stringify([...handles].sort()) !== JSON.stringify([...oldHandles].sort()))
      problems.push(`${block}: Session identities changed`);
    const issues = [...(currentCells[0] ?? "").matchAll(/\b(S\d+[a-z]?) #(\d+)\b/g)];
    if (JSON.stringify(issues.map((match) => match[1])) !== JSON.stringify(handles))
      problems.push(`${block}: Session issue bindings differ`);
    allIssues.push(...issues.flatMap((match) => match[2] ?? []));
    const sessionSection = text.split("## Sessions")[1]?.split("## Open questions")[0] ?? "";
    const classLines = (sessionSection.split(/^### /m)[0] ?? "").split("\n");
    for (const [name, anchor, record] of classPermissions)
      if (!classLines.some((line) => line.startsWith(anchor) && line.includes(record)))
        problems.push(`${block}: Session fences lack the ${name} class permission`);
    const programmeRow =
      docs
        .get("docs/product/programme.md")
        ?.split("\n")
        .find((line) => line.startsWith(`| [${block}](./blocks/${block}.md) |`)) ?? "";
    for (const [owner, token] of namedPrerequisites) {
      if (owner !== block) continue;
      if (!(currentCells[5] ?? "").includes(token))
        problems.push(`${block}: named prerequisite ${token} is missing from Depends on`);
      if (!programmeRow.includes(token))
        problems.push(`${block}: named prerequisite ${token} is missing from programme section 5`);
    }
    let previous: readonly [number, number] = [-1, 0];
    for (const clause of (programmeRow.split(" | ")[4] ?? "").split("; ").slice(1)) {
      const edges = parseDependsOn(block, clause, handles);
      if (!edges.every((edge) => edge.qualified)) continue;
      const first = Math.min(
        ...edges.flatMap((edge) => edge.gates.map((gate) => handles.indexOf(gate))),
      );
      const key = [first, edges.some((edge) => edge.kind === "ticket") ? 1 : 0] as const;
      if (key[0] < previous[0] || (key[0] === previous[0] && key[1] < previous[1]))
        problems.push(`${block}: Depends on breaks the DS-96 (2) order at "${clause}"`);
      previous = key;
    }
    for (const [owner, question, answer] of inheritedQuestions) {
      if (owner !== block) continue;
      if (!text.includes(question))
        problems.push(`${block}: inherited question ${question} is not carried`);
      else if (!text.split("\n").some((line) => line.includes(question) && line.includes(answer)))
        problems.push(
          `${block}: inherited question ${question} lacks its answer or default (${answer})`,
        );
    }
    const testHomeClass = classLines.some((line) => line.startsWith("- **Test homes"));
    const lane = /^W\d · ([ABC])\b/.exec(currentCells[3] ?? "")?.[1]?.toLowerCase();
    const laneSeed = `packages/supabase/supabase/seed/lanes/${lane}.sql`;
    for (const section of sessionSection.split(/^### /m).slice(1)) {
      const handle = /^(S\d+[a-z]?) — /.exec(section)?.[1];
      const files = section.split("\n").find((line) => line.startsWith("- **Files:**")) ?? "";
      const paths = [...files.matchAll(/`([^`]+)`/g)].flatMap((match) => match[1] ?? []);
      const repoPaths = paths.filter((path) =>
        /^(?:apps|packages|tooling|docs|formal)\/|^[A-Za-z0-9_.-]+\.[a-z]+$/.test(path),
      );
      for (const path of new Set(
        repoPaths.filter((path, index) => repoPaths.indexOf(path) !== index),
      ))
        problems.push(`${block}/${handle}: Files list ${path} twice`);
      if (
        block === "B17" &&
        (handle === "S3" || handle === "S4") &&
        !paths.includes(inheritedUpsert)
      )
        problems.push(`B17/${handle}: inherited Ledger upsert is outside the file fence`);
      if (block === "B14" && handle === "S1") {
        const inherited =
          text
            .split("\n")
            .find((line) => line.startsWith("| Inherited fields and Cash lookup |")) ?? "";
        if (
          /\btransfer_id\b/.test(inherited.split("S1 ")[0] ?? "") ||
          !inherited.includes("S1 creates transactions.transfer_id")
        )
          problems.push(
            "B14/S1: Transfer reference creation belongs to B14, not inherited B07 fields",
          );
      }
      if (
        block === "B16" &&
        handle === "S10" &&
        unsubscribeFiles.some((path) => !paths.includes(path))
      )
        problems.push(
          "B16/S10: Fly unsubscribe handler, mount and behavior test must stay inside the fence",
        );
      if (block === "B19" && handle === "S1" && !paths.includes(attachmentExtension))
        problems.push("B19/S1: inherited Ledger Attachment extension must stay inside the fence");
      if (
        block === "B16" &&
        handle === "S4" &&
        !paths.includes("apps/api/src/services/connections/__tests__/field-persistence.test.ts")
      )
        problems.push("B16/S4: Salt Edge acceptance requires the inherited field-persistence test");
      if (block === "B19" && handle === "S6") {
        if (inboxCreationFiles.some((file) => !paths.includes(file)))
          problems.push("B19/S6: Inbox creation requires its published Ledger contract and test");
        if (
          !docs
            .get("docs/product/domain/context-map.md")
            ?.includes("B19/S6 publishes createTransactionFromInbox")
        )
          problems.push("B19/S6: Inbox creation requires its recorded Ledger crossing");
      }
      if (block === "B18" && handle === "S8") {
        if (merchantSearchFiles.some((file) => !paths.includes(file)))
          problems.push("B18/S8: Merchant search requires its canonical global-search consumer");
        if (
          !docs
            .get("docs/product/domain/context-map.md")
            ?.includes("B18/S8 extends Ledger search_global")
        )
          problems.push("B18/S8: Merchant search requires its recorded Enrichment crossing");
      }
      const declaresHttpHandler = paths.some(
        (path) =>
          /^apps\/api\/src\/(?:routes|webhooks|rest\/routers\/webhooks)\//.test(path) &&
          !/\.test\.[cm]?[jt]sx?$/.test(path),
      );
      const mountRecord =
        docs
          .get("docs/product/decision-log.md")
          ?.split("\n")
          .find((line) => line.startsWith("| DS-190 |")) ?? "";
      const hasMountRecord = ["B16/S5", "B16/S10", "B19/S2", "apps/api/src/app.ts"].every((value) =>
        mountRecord.includes(value),
      );
      if (
        declaresHttpHandler &&
        (!paths.some(
          (path) =>
            path === "apps/api/src/app.ts" ||
            (path.endsWith("/") && "apps/api/src/app.ts".startsWith(path)),
        ) ||
          !hasMountRecord)
      )
        problems.push(
          `${block}/${handle}: declared HTTP handler requires its recorded explicit API composition root`,
        );
      if (block === "B18" && handle === "S1" && !paths.includes(merchantExtension))
        problems.push("B18/S1: inherited Ledger Merchant declaration must stay inside the fence");
      if (
        block === "B15" &&
        handle === "S5" &&
        !paths.some(
          (path) =>
            path === widgetRegistry || (path.endsWith("/") && widgetRegistry.startsWith(path)),
        )
      )
        problems.push("B15/S5: inherited Widget registry must stay inside the fence");
      if (block === "B14" && handle === "S3") {
        const lookup =
          text
            .split("\n")
            .find((line) => line.startsWith("| Inherited fields and Cash lookup |")) ?? "";
        if (!lookup.includes("S3 obtains Category Cash"))
          problems.push(
            "B14/S3: Cash Category lookup belongs to the API service, not the pure scorer Session",
          );
        if (!paths.includes("apps/api/src/services/enrichment/read-contracts.ts"))
          problems.push("B14/S3: Cash Category lookup requires its published Enrichment reader");
      }
      if (
        block === "B17" &&
        handle === "S8" &&
        [
          "apps/api/src/services/ledger/jobs/snapshot-balances.ts",
          "apps/api/src/services/ledger/__tests__/",
        ].some((file) => !paths.includes(file))
      )
        problems.push(
          "B17/S8: adjustment work requires the inherited snapshot body and affected Ledger tests",
        );
      if (
        paths.some((path) =>
          /^packages\/supabase\/supabase\/migrations\/.+_route\.sql$/.test(path),
        ) &&
        paths.some((path) => /(?:^|\/)(?:connect|link)\.ts$|\/(?:connect|callback)\/$/.test(path))
      )
        problems.push(
          `${block}/${handle}: a provider_routes row migration shares its fence with connect code`,
        );
      const installsHomeWidgets = block === "B15" && handle === "S5";
      if (installsHomeWidgets && !paths.includes("apps/dashboard/package.json"))
        problems.push("B15/S5: mandated Home dependencies require the dashboard manifest");
      const installsCodecs = block === "B18" && handle === "S4";
      if (installsCodecs && !paths.includes("apps/api/package.json"))
        problems.push("B18/S4: mandated logo codecs require the API dependency manifest");
      if (
        (installsCodecs ||
          installsHomeWidgets ||
          paths.some((path) => path === "package.json" || path.endsWith("/package.json"))) &&
        !paths.includes("bun.lock")
      )
        problems.push(
          `${block}/${handle}: declared dependency changes need permission for normal lock updates`,
        );
      const ownsNewNamespace = (block === "B14" || block === "B18") && handle === "S5";
      if (
        (ownsNewNamespace || paths.some((path) => path.startsWith("packages/i18n/messages/"))) &&
        !paths.includes("packages/i18n/src/namespaces.ts")
      )
        problems.push(
          `${block}/${handle}: catalogue work requires permission for its lane-owned typed namespace index`,
        );
      if (
        block === "B15" &&
        handle === "S4" &&
        [
          "apps/dashboard/src/lib/search-params/transactions.ts",
          "apps/dashboard/src/lib/search-params/transactions.test.ts",
          "apps/dashboard/src/components/transactions/",
          "apps/dashboard/src/app/[locale]/(app)/(sidebar)/transactions/page.tsx",
          "packages/db/src/queries/transactions.ts",
          "packages/db/src/queries/transactions.test.ts",
          "apps/api/src/services/ledger/transactions.ts",
          "apps/api/src/services/ledger/__tests__/",
          "apps/api/src/trpc/routers/transactions.ts",
        ].some((file) => !paths.includes(file))
      )
        problems.push(
          "B15/S4: Category drill-down requires its canonical Transaction parser and filter consumer chain",
        );
      const packageSetup = packageSetupContracts.find(
        (item) => item.block === block && item.handle === handle,
      );
      if (packageSetup?.files.some((file) => !paths.includes(file)))
        problems.push(
          `${block}/${handle}: package setup requires owned configuration and consumer declarations`,
        );
      const registersActivity = activityRegistrationSessions.includes(`${block}/${handle}`);
      if (registersActivity && !paths.includes("packages/db/src/vocabularies.ts"))
        problems.push(
          `${block}/${handle}: Activity registration requires the lane-owned type tuple`,
        );
      const internalDoorContract = internalDoorContracts.find(
        (item) => item.block === block && item.handle === handle,
      );
      if (
        internalDoorContract?.files.some(
          (required) =>
            !paths.some(
              (path) => path === required || (path.endsWith("/") && required.startsWith(path)),
            ),
        )
      )
        problems.push(
          `${block}/${handle}: declared internal Door requires its router, registration, exception and task composition`,
        );
      const renderedPages = paths.filter((path) =>
        /^apps\/dashboard\/src\/app\/(?:\((?:app|admin)\)\/|\[locale\]\/\((?:app|admin)\)\/)/.test(
          path,
        ),
      );
      if (
        renderedPages.some((path) => {
          if (path.includes("/(admin)/")) return !path.startsWith(pageRoots.platform);
          return !path.startsWith(pageRoots.personal) && !path.startsWith(pageRoots.gallery);
        })
      )
        problems.push(
          `${block}/${handle}: rendered page fence must use its inherited locale and layout`,
        );
      if (block === "B16" && handle === "S1") {
        for (const path of activationFiles)
          if (!paths.includes(path))
            problems.push(`B16/S1: inherited activation file is absent: ${path}`);
      }
      const checkpoints = [...section.matchAll(/^- \[[ x]\] (\d+)[a-z]? /gm)].map((match) =>
        Number(match[1]),
      );
      const required = new Set([9, 12]);
      if (internalDoorContract !== undefined) required.add(4);
      const schemas = paths.filter((path) =>
        path.startsWith("packages/supabase/supabase/schemas/"),
      );
      if (schemas.length > 0) {
        required.add(1);
        required.add(2);
        if (checkpoints.filter((step) => step === 1).length < schemas.length)
          problems.push(`${block}/${handle}: each schema file needs a Migration checkpoint`);
      }
      const hasDoor = paths.some((path) =>
        /\/trpc\/routers\/|packages\/cli\/|apps\/api\/src\/mcp\//.test(path),
      );
      const hasJob = paths.some((path) =>
        /packages\/jobs\/|apps\/jobs\/|\/services\/[^/]+\/jobs\//.test(path),
      );
      const hasUi = paths.some(
        (path) =>
          /^(apps\/dashboard\/|packages\/ui\/)/.test(path) &&
          !/\/e2e\/|\/__tests__\/|\.test\.|\/package\.json$/.test(path),
      );
      if (registersActivity) required.add(2);
      if (hasDoor) required.add(4);
      if (
        paths.some((path) => /\/events\.ts$|packages\/notifications\/src\/registry\.ts$/.test(path))
      )
        required.add(5);
      if (hasJob) required.add(6);
      if (hasUi) {
        required.add(7);
        required.add(10);
      }
      if (paths.some((path) => path.includes("/e2e/screens/"))) required.add(10);
      if (paths.some((path) => path.includes("/supabase/seed/"))) required.add(8);
      if (
        hasDoor ||
        hasJob ||
        hasUi ||
        schemas.length > 0 ||
        paths.some((path) => path.startsWith("apps/api/") || path.startsWith("apps/dashboard/e2e/"))
      )
        required.add(11);
      for (const step of [...required].sort((a, b) => a - b))
        if (!checkpoints.includes(step))
          problems.push(`${block}/${handle}: missing applicable checkpoint ${step}`);
      for (const path of paths) {
        const schema = /^packages\/supabase\/supabase\/schemas\/\d{2}_(.+\.sql)$/.exec(path)?.[1];
        if (schema === undefined) continue;
        if (
          !paths.some(
            (candidate) =>
              /^packages\/supabase\/supabase\/migrations\/(?:<lane-(?:a|b|c|ops)>|[0-9]{14})_(.+\.sql)$/.exec(
                candidate,
              )?.[1] === schema,
          )
        )
          problems.push(`${block}/${handle}: Files omit the migration for ${schema}`);
      }
      const explicitHome = (path: string) =>
        /(?:^|\/)__tests__\/|\.test\.[cm]?[jt]sx?$|^packages\/supabase\/supabase\/tests\/|\/goldens\/|\.spec\.ts$/.test(
          path,
        );
      const classHome = (path: string) =>
        /^apps\/api\/src\/services\/[^/]+\/|^packages\/[^/]+\/src\/.+\.tsx?$|^packages\/supabase\/supabase\/schemas\/|^apps\/dashboard\/src\/(?:app|components)\//.test(
          path,
        );
      if (
        checkpoints.includes(9) &&
        !paths.some(explicitHome) &&
        !(testHomeClass && paths.some(classHome))
      )
        problems.push(`${block}/${handle}: Gate tests have no test home inside the fence`);
      for (const path of paths)
        if (
          path.startsWith("packages/supabase/supabase/seed/") &&
          !/^packages\/supabase\/supabase\/seed\/(?:reference|markets)\//.test(path) &&
          path !== laneSeed
        )
          problems.push(
            `${block}/${handle}: seed rows must use the loaded lane fragment ${laneSeed}`,
          );
      for (const test of adrNamedTests)
        if (test.block === block && test.handle === handle && !covers(paths, test.path))
          problems.push(`${block}/${handle}: ADR-named test ${test.path} is outside the fence`);
      const registration = registrationFiles.find(
        (item) => item.block === block && item.handle === handle,
      );
      for (const file of registration?.requires ?? [])
        if (!covers(paths, file))
          problems.push(`${block}/${handle}: surface registration requires ${file}`);
      for (const file of registration?.forbids ?? [])
        if (paths.includes(file))
          problems.push(`${block}/${handle}: surface registration forbids ${file}`);
      const contractRow = text.split("\n").find((line) => line.startsWith(`| C-${handle} `)) ?? "";
      const gate = section.split("\n").find((line) => line.startsWith("- **Gate:**")) ?? "";
      const dutyText = { section: `${section}\n${contractRow}`, gate, files } as const;
      for (const duty of sessionDuties)
        if (
          duty.block === block &&
          duty.handle === handle &&
          !dutyText[duty.scope].includes(duty.anchor)
        )
          problems.push(
            `${block}/${handle}: inherited duty of ${duty.record} has no owner (${duty.anchor})`,
          );
      for (const crossing of recordedCrossings) {
        if (crossing.block !== block || crossing.handle !== handle) continue;
        for (const file of crossing.files)
          if (!covers(paths, file))
            problems.push(
              `${block}/${handle}: recorded crossing requires its published contract file ${file}`,
            );
        if (
          crossing.marker !== null &&
          !docs.get("docs/product/domain/context-map.md")?.includes(crossing.marker)
        )
          problems.push(`${block}/${handle}: published contract requires its recorded crossing`);
      }
    }
  }
  for (const [path, statement] of retiredStatements)
    if (docs.get(path)?.includes(statement))
      problems.push(`${path}: a contradicted statement remains: ${statement}`);
  if (new Set(allIssues).size !== allIssues.length) problems.push("Session issues are duplicated");
  const idBlocks = [
    ...(docs.get("docs/product/pending/README.md") ?? "").matchAll(
      /^\| \d{4}-\d{2}-\d{2} \| [^|]+ \| DS-(\d+)–DS-(\d+) \|/gm,
    ),
  ].map((match) => [Number(match[1]), Number(match[2])] as const);
  for (const match of (docs.get("docs/product/decision-log.md") ?? "").matchAll(
    /^\| DS-(\d+) \|/gm,
  )) {
    const id = Number(match[1]);
    if (!idBlocks.some(([low, high]) => id >= low && id <= high))
      problems.push(`DS-${id}: no id block of docs/product/pending/README.md holds this id`);
  }
  const dates = (text: string) =>
    text.split("\n").flatMap((line) => {
      const key = /^\| \*\*(M[0-6]|W[0-5])\b/.exec(line)?.[1];
      if (key === undefined) return [];
      const cells = line.split(" | ");
      return [[key, cells[key.startsWith("M") ? 2 : 1]]];
    });
  const originalDates = dates(before.get("docs/product/programme.md") ?? "");
  if (originalDates.length !== 13) throw new Error("BASE calendar projection is incomplete");
  if (
    JSON.stringify(dates(docs.get("docs/product/programme.md") ?? "")) !==
    JSON.stringify(originalDates)
  )
    problems.push("Wave dates or milestone commitments changed");
  const decisions = docs.get("docs/product/decision-log.md") ?? "";
  if (!/\| DS-187 \|[^\n]*independent review[^\n]*regression fail/.test(decisions))
    problems.push("reviewed eval policy is missing");
  if (!/\| DS-188 \|[^\n]*permanently unavailable[^\n]*no Space or email link/.test(decisions))
    problems.push("address retirement policy is missing");
  if (!/\| DS-189 \|[^\n]*first matching Rule[^\n]*locked fields preserved/.test(decisions))
    problems.push("first matching Rule policy is missing");
  for (const match of decisions.matchAll(/^\| (DS-\d+) \|[^\n]*\bA1\.\d+/gm))
    problems.push(`${match[1]}: a decision row cites an audit-internal id`);
  if (!/\| DS-198 \|[^\n]*§1 Envelope says otherwise/.test(decisions))
    problems.push("DS-198 lacks the events.md section 1 Envelope clause");
  if (!/^\| DS-192 \|.*\| [^|]*T37 \(#308\)[^|]* \|$/m.test(decisions))
    problems.push("DS-192: the Lands cell does not name T37 (#308)");
  if (
    !/^\| DS-192 \|[^\n]*registers it in lane C's section of `packages\/i18n\/src\/namespaces\.ts`/m.test(
      decisions,
    )
  )
    problems.push("DS-192 lacks the lane C fx namespace crossing");
  if (
    !/^\| DS-208 \|[^\n]*`enabled = false`[^\n]*`nech-ai\/nech#174`[^\n]*\| board \(owner\) \|/m.test(
      decisions,
    )
  )
    problems.push("DS-208 lacks the owner exemption of the disabled GB launch route");
  if (!/^\| DS-209 \|[^\n]*`inbox_create_transaction`[^\n]*leaves no record/m.test(decisions))
    problems.push("DS-209 lacks the sync-only scope of the ledger.enrich skip record");
  if (
    !/^\| DS-210 \|[^\n]*`apps\/api\/src\/services\/platform\/merchants\.ts`[^\n]*\| board \(owner-delegated\) \|/m.test(
      decisions,
    )
  )
    problems.push("DS-210 lacks the router merchants exception to DS-99 (1)");
  if (!/^\| DS-206 \|[^\n]*ADR 0028[^\n]*`NECH_CRONS_ALLOWLIST`/m.test(decisions))
    problems.push("DS-206 lacks the ADR 0028 cron allow-list");
  const cronAmendment = [...docs].find(([path]) => path.startsWith("docs/adr/0028-"))?.[1] ?? "";
  if (!cronAmendment.includes("- **Amends:** 0005 — ADR 0005 D4"))
    problems.push("ADR 0028 does not amend ADR 0005 D4");
  if (
    !docs
      .get(
        "docs/adr/0005-trigger-jobs-over-api-services-one-migration-runner-per-runtime-secrets.md",
      )
      ?.includes("- **Amended by:** 0028")
  )
    problems.push("ADR 0005 lacks its Amended by: 0028 line");
  const inbox = docs.get("docs/product/blocks/B19.md") ?? "";
  if (!inbox.includes("T42 for S6 and S7"))
    problems.push("B19: address allocator prerequisite is absent");
  for (const [path, prefix] of [
    ["docs/product/blocks/B19.md", "| C-S1 "],
    ["docs/PRIVACY.md", "| `inbox_items` |"],
  ] as const) {
    const retention = docs
      .get(path)
      ?.split("\n")
      .find((line) => line.startsWith(prefix));
    if (retention === undefined || !/`objects` = (?:the )?`file_paths`/.test(retention))
      problems.push(`${path}: Inbox retention objects must use file_paths`);
  }
  const contexts = docs.get("docs/product/domain/context-map.md") ?? "";
  const inboxContext = contexts
    .split("\n")
    .find((line) => line.startsWith("| **Inbox & Documents** |"));
  if (inboxContext === undefined || inboxContext.includes("`message_id` unique"))
    problems.push("Inbox identity: a message may contain several document items");
  const received = docs
    .get("docs/product/domain/events.md")
    ?.split("\n")
    .find((line) => line.startsWith("| `inbox.received` |"));
  if (received?.split(" | ").at(-1) !== "`inboxItemId` + `correlationId` |")
    problems.push("Inbox events: document delivery identity must include its item and correlation");
  for (const event of ["space.created", "inbox.address_rotated"]) {
    const payload = docs
      .get("docs/product/domain/events.md")
      ?.split("\n")
      .find((line) => line.startsWith(`| \`${event}\` |`))
      ?.split(" | ")[2];
    if (payload === undefined || /inboxSlug|oldSlugHash|newSlugHash/.test(payload))
      problems.push(`Inbox address privacy: ${event} payload must omit address values and hashes`);
  }
  return problems;
}

assert.deepEqual(inspectBoard({ current: current, original, date: today }), []);
console.log(
  "[control:w2-complete] current briefs preserve their ledger projections and real issue bindings",
);
const baseProblems = checkBriefShape(original, today).filter((problem) =>
  blocks.some((block) => problem.startsWith(`docs/product/blocks/${block}.md:`)),
);
assert.deepEqual(
  baseProblems.map((problem) => problem.split(":")[0]),
  blocks.map((block) => `docs/product/blocks/${block}.md`),
);
const firstPath = "docs/product/blocks/B14.md";
const first = current.get(firstPath);
if (first === undefined) throw new Error("B14 is absent");
const head = first.indexOf("### S1 — ");
const gateStart = first.indexOf("- **Gate:**", head);
const gateEnd = first.indexOf("\n", gateStart);
if (head < 0 || gateStart < 0 || gateEnd < 0) throw new Error("S1 control seam is absent");
const missingGate = new Map(current);
missingGate.set(firstPath, first.slice(0, gateStart) + first.slice(gateEnd + 1));
const line = first.slice(0, head).split("\n").length;
assert.deepEqual(inspectBoard({ current: missingGate, original, date: today }), [
  `${firstPath}:${line}: S1 has no "- **Gate:**" bullet`,
]);
const falseCompletion = new Map(current);
falseCompletion.set(firstPath, first.replace(/^- \[ \] (\d+[a-z]? [^\n]+)$/m, "- [x] $1"));
assert.deepEqual(inspectBoard({ current: falseCompletion, original, date: today }), [
  "B14: a future checkpoint is marked complete",
]);
console.log(
  "[control:w2-negative] BASE, missing-Gate and false-completion controls refuse for their declared reasons",
);
const missingPolicy = new Map(current);
missingPolicy.set(
  "docs/product/decision-log.md",
  (current.get("docs/product/decision-log.md") ?? "").replace(/^\| DS-188 \|.*\n/m, ""),
);
assert.deepEqual(inspectBoard({ current: missingPolicy, original, date: today }), [
  "address retirement policy is missing",
]);
assert.deepEqual(inspectBoard({ current: current, original, date: today }), []);
console.log("[control:w2-policies] required owner decisions survive and restored documents pass");
const singularObjects = new Map(current);
for (const path of ["docs/product/blocks/B19.md", "docs/PRIVACY.md"]) {
  const text = singularObjects.get(path);
  if (text === undefined) throw new Error(`${path}: document is absent`);
  singularObjects.set(path, text.replace(/(`objects` = (?:the )?)`file_paths`/, "$1`file_path`"));
}
assert.deepEqual(inspectBoard({ current: singularObjects, original, date: today }), [
  "docs/product/blocks/B19.md: Inbox retention objects must use file_paths",
  "docs/PRIVACY.md: Inbox retention objects must use file_paths",
]);
assert.deepEqual(inspectBoard({ current, original, date: today }), []);
console.log(
  "[control:w2-retention] plural object paths survive the original-plus-preview contract",
);
const messageEvents = new Map(current);
const eventsPath = "docs/product/domain/events.md";
const events = current.get(eventsPath);
if (events === undefined) throw new Error("event catalogue is absent");
messageEvents.set(
  eventsPath,
  events.replace(
    /^(\| `inbox\.received` \|.*)\| `inboxItemId` \+ `correlationId` \|$/m,
    "$1| `messageId` |",
  ),
);
assert.deepEqual(inspectBoard({ current: messageEvents, original, date: today }), [
  "Inbox events: document delivery identity must include its item and correlation",
]);
assert.deepEqual(inspectBoard({ current, original, date: today }), []);
console.log(
  "[control:w2-document-events] two documents in one callback retain distinct delivery keys",
);
const linkedReservation = new Map(current);
linkedReservation.set(
  eventsPath,
  events.replace(
    /^(\| `inbox\.address_rotated` \|[^\n]+? \| )`rotatedAt`( \|)/m,
    "$1`oldSlugHash`, `rotatedAt`$2",
  ),
);
assert.deepEqual(inspectBoard({ current: linkedReservation, original, date: today }), [
  "Inbox address privacy: inbox.address_rotated payload must omit address values and hashes",
]);
assert.deepEqual(inspectBoard({ current, original, date: today }), []);
console.log(
  "[control:w2-address-events] published creation and rotation payloads omit the declared address fields",
);
const missingMigration = new Map(current);
const merchantsPath = "docs/product/blocks/B18.md";
const merchants = current.get(merchantsPath);
if (merchants === undefined) throw new Error("B18 is absent");
missingMigration.set(
  merchantsPath,
  merchants.replace(", `packages/supabase/supabase/migrations/<lane-c>_merchants.sql`", ""),
);
assert.deepEqual(inspectBoard({ current: missingMigration, original, date: today }), [
  "B18/S1: Files omit the migration for merchants.sql",
]);
assert.deepEqual(inspectBoard({ current, original, date: today }), []);
console.log(
  "[control:w2-migrations] every declared schema file has its own replay migration in the fence",
);

const incompleteCheckpoints = new Map(current);
for (const [path, handle, omitted] of [
  ["docs/product/blocks/B14.md", "S3", [6]],
  ["docs/product/blocks/B14.md", "S5", [1, 2, 4, 5, 7, 8, 10, 11]],
  ["docs/product/blocks/B15.md", "S1", [9, 12]],
] as const) {
  const text = incompleteCheckpoints.get(path);
  if (text === undefined) throw new Error(`${path}: document is absent`);
  const start = text.indexOf(`### ${handle} — `);
  const next = text.indexOf("\n### ", start + 1);
  if (start < 0 || next < 0) throw new Error(`${path}: checkpoint control seam is absent`);
  const section = text
    .slice(start, next)
    .split("\n")
    .filter((line) => {
      const step = /^- \[ \] (\d+)/.exec(line)?.[1];
      return step === undefined || !omitted.some((value) => value === Number(step));
    })
    .join("\n");
  incompleteCheckpoints.set(path, text.slice(0, start) + section + text.slice(next));
}
assert.deepEqual(inspectBoard({ current: incompleteCheckpoints, original, date: today }), [
  "B14/S3: missing applicable checkpoint 6",
  "B14/S5: each schema file needs a Migration checkpoint",
  "B14/S5: missing applicable checkpoint 1",
  "B14/S5: missing applicable checkpoint 2",
  "B14/S5: missing applicable checkpoint 4",
  "B14/S5: missing applicable checkpoint 5",
  "B14/S5: missing applicable checkpoint 7",
  "B14/S5: missing applicable checkpoint 8",
  "B14/S5: missing applicable checkpoint 10",
  "B14/S5: missing applicable checkpoint 11",
  "B15/S1: missing applicable checkpoint 9",
  "B15/S1: missing applicable checkpoint 12",
]);
assert.deepEqual(inspectBoard({ current, original, date: today }), []);
console.log(
  "[control:w2-checkpoints] omitted source-derived checkpoints refuse in every required work class",
);

const missingOtherPolicies = new Map(current);
const decisionPath = "docs/product/decision-log.md";
const decisions = current.get(decisionPath);
if (decisions === undefined) throw new Error("decision log is absent");
missingOtherPolicies.set(decisionPath, decisions.replace(/^\| DS-(187|189) \|.*\n/gm, ""));
assert.deepEqual(inspectBoard({ current: missingOtherPolicies, original, date: today }), [
  "reviewed eval policy is missing",
  "first matching Rule policy is missing",
]);
assert.deepEqual(inspectBoard({ current, original, date: today }), []);
console.log(
  "[control:w2-other-policies] missing eval and Rule policies refuse independently of address policy",
);
const missingPrerequisite = new Map(current);
const inboxPath = "docs/product/blocks/B19.md";
const inbox = current.get(inboxPath);
if (inbox === undefined) throw new Error("B19 is absent");
missingPrerequisite.set(inboxPath, inbox.replace("T42 for S6 and S7", ""));
assert.deepEqual(inspectBoard({ current: missingPrerequisite, original, date: today }), [
  "B19: address allocator prerequisite is absent",
]);
assert.deepEqual(inspectBoard({ current, original, date: today }), []);
console.log(
  "[control:w2-prerequisites] removal of the allocator prerequisite refuses document admission",
);

const alteredRecords = new Map(current);
alteredRecords.set(
  firstPath,
  first
    .replace("| W2 · A | 8 sessions |", "| W2 · A | 9 sessions |")
    .replace("### S2 — ", "### S2b — ")
    .replace("S1 #393", "S1 #394"),
);
const clockPath = "docs/product/blocks/B16.md";
const clock = current.get(clockPath);
if (clock === undefined) throw new Error("B16 is absent");
alteredRecords.set(clockPath, clock.replaceAll("S8b before S8", "S8 before S8b"));
const programmePath = "docs/product/programme.md";
const programme = current.get(programmePath);
if (programme === undefined) throw new Error("programme is absent");
alteredRecords.set(programmePath, programme.replace("**2027-01-22**", "**2027-01-23**"));
const contextPath = "docs/product/domain/context-map.md";
const contexts = current.get(contextPath);
if (contexts === undefined) throw new Error("context map is absent");
alteredRecords.set(
  contextPath,
  contexts.replace("repeatable Provider `message_id`", "`message_id` unique"),
);
assert.deepEqual(inspectBoard({ current: alteredRecords, original, date: today }), [
  "B14: placement, estimate or completion changed",
  "B14: Session identities changed",
  "B14: Session issue bindings differ",
  "B16: the clock must precede health",
  "Session issues are duplicated",
  "Wave dates or milestone commitments changed",
  "Inbox identity: a message may contain several document items",
]);
assert.deepEqual(inspectBoard({ current, original, date: today }), []);
console.log(
  "[control:w2-record-preservation] changed ledger, Session, issue, date and message-identity records refuse admission",
);

const absentActivation = new Map(current);
const bankingPath = "docs/product/blocks/B16.md";
const banking = current.get(bankingPath);
if (banking === undefined) throw new Error("B16 is absent");
let absentFiles = banking;
for (const path of activationFiles) absentFiles = absentFiles.replace(`\`${path}\`, `, "");
absentActivation.set(bankingPath, absentFiles);
assert.deepEqual(inspectBoard({ current: absentActivation, original, date: today }), [
  "B16/S1: inherited activation file is absent: packages/banking/src/providers/saltedge/env.ts",
  "B16/S1: inherited activation file is absent: packages/banking/src/providers/saltedge/index.ts",
]);
assert.deepEqual(inspectBoard({ current, original, date: today }), []);
console.log(
  "[control:w2-adapter-fence] inherited optional facade activation files remain inside S1",
);

const misplacedPages = new Map(current);
const reportsPath = "docs/product/blocks/B15.md";
const reports = current.get(reportsPath);
if (reports === undefined) throw new Error("B15 is absent");
misplacedPages.set(
  reportsPath,
  reports
    .replace(
      "apps/dashboard/src/app/[locale]/(app)/(sidebar)/flow/",
      "apps/dashboard/src/app/[locale]/(app)/flow/",
    )
    .replace(
      "apps/dashboard/src/app/[locale]/(app)/(sidebar)/page.tsx",
      "apps/dashboard/src/app/(app)/page.tsx",
    ),
);
assert.deepEqual(inspectBoard({ current: misplacedPages, original, date: today }), [
  "B15/S4: rendered page fence must use its inherited locale and layout",
  "B15/S5: rendered page fence must use its inherited locale and layout",
]);
assert.deepEqual(inspectBoard({ current, original, date: today }), []);
console.log(
  "[control:w2-locale-fence] rendered pages retain the inherited locale, sidebar and gallery placement",
);

const absentUpsert = new Map(current);
const syncPath = "docs/product/blocks/B17.md";
const sync = current.get(syncPath);
if (sync === undefined) throw new Error("B17 is absent");
absentUpsert.set(syncPath, sync.replaceAll(`, \`${inheritedUpsert}\``, ""));
assert.deepEqual(inspectBoard({ current: absentUpsert, original, date: today }), [
  "B17/S3: inherited Ledger upsert is outside the file fence",
  "B17/S4: inherited Ledger upsert is outside the file fence",
]);
assert.deepEqual(inspectBoard({ current, original, date: today }), []);
console.log(
  "[control:w2-upsert-fence] both inherited extension Sessions retain the canonical Ledger implementation",
);

const gatedAdmin = new Map(current);
for (const path of ["docs/product/blocks/B16.md", "docs/product/blocks/B18.md"]) {
  const text = current.get(path);
  if (text === undefined) throw new Error(`${path}: brief is absent`);
  gatedAdmin.set(
    path,
    text.replaceAll(pageRoots.platform, "apps/dashboard/src/app/[locale]/(app)/(sidebar)/(admin)/"),
  );
}
assert.deepEqual(inspectBoard({ current: gatedAdmin, original, date: today }), [
  "B16/S8b: rendered page fence must use its inherited locale and layout",
  "B18/S6: rendered page fence must use its inherited locale and layout",
]);
assert.deepEqual(inspectBoard({ current, original, date: today }), []);
console.log(
  "[control:w2-admin-independence] Platform Admin layouts remain outside personal onboarding",
);

const wrongTransferOwner = new Map(current);
const transferBriefPath = "docs/product/blocks/B14.md";
const transferBrief = current.get(transferBriefPath);
if (transferBrief === undefined) throw new Error("B14 is absent");
wrongTransferOwner.set(
  transferBriefPath,
  transferBrief.replace("including kind, flow_type", "including transfer_id, kind, flow_type"),
);
assert.deepEqual(inspectBoard({ current: wrongTransferOwner, original, date: today }), [
  "B14/S1: Transfer reference creation belongs to B14, not inherited B07 fields",
]);
assert.deepEqual(inspectBoard({ current, original, date: today }), []);
console.log(
  "[control:w2-transfer-owner] the Transfer reference remains owned by its creating Session",
);

const missingUnsubscribeRoute = new Map(current);
const noticesPath = "docs/product/blocks/B16.md";
const notices = current.get(noticesPath);
if (notices === undefined) throw new Error("B16 is absent");
missingUnsubscribeRoute.set(noticesPath, notices.replace(`, \`${unsubscribeFiles[0]}\``, ""));
assert.deepEqual(inspectBoard({ current: missingUnsubscribeRoute, original, date: today }), [
  "B16/S10: Fly unsubscribe handler, mount and behavior test must stay inside the fence",
]);
assert.deepEqual(inspectBoard({ current, original, date: today }), []);
console.log(
  "[control:w2-unsubscribe-fence] the protocol handler and explicit mount retain their API owner",
);

const missingAttachmentExtension = new Map(current);
const inboxSchemaPath = "docs/product/blocks/B19.md";
const inboxSchema = current.get(inboxSchemaPath);
if (inboxSchema === undefined) throw new Error("B19 is absent");
missingAttachmentExtension.set(
  inboxSchemaPath,
  inboxSchema.replace(`\`${attachmentExtension}\`, `, ""),
);
assert.deepEqual(inspectBoard({ current: missingAttachmentExtension, original, date: today }), [
  "B19/S1: inherited Ledger Attachment extension must stay inside the fence",
]);
assert.deepEqual(inspectBoard({ current, original, date: today }), []);
console.log(
  "[control:w2-attachment-fence] inherited schema effects have a declaration before migration-pair checks",
);

const missingHttpMounts = new Map(current);
for (const [block, handle] of [
  ["B16", "S5"],
  ["B19", "S2"],
] as const) {
  const path = `docs/product/blocks/${block}.md`;
  const text = current.get(path);
  if (text === undefined) throw new Error(`${block} is absent`);
  missingHttpMounts.set(
    path,
    text.replace(
      new RegExp(
        `(### ${handle} [\\s\\S]*?- \\*\\*Files:\\*\\* )\\x60apps/api/src/app\\.ts\\x60, `,
      ),
      "$1",
    ),
  );
}
assert.deepEqual(inspectBoard({ current: missingHttpMounts, original, date: today }), [
  "B16/S5: declared HTTP handler requires its recorded explicit API composition root",
  "B19/S2: declared HTTP handler requires its recorded explicit API composition root",
]);
const missingMountRecord = new Map(current);
const decisionText = current.get(decisionPath);
if (decisionText === undefined) throw new Error("decision log is absent");
missingMountRecord.set(
  decisionPath,
  decisionText
    .split("\n")
    .filter((line) => !line.startsWith("| DS-190 |"))
    .join("\n"),
);
assert.deepEqual(inspectBoard({ current: missingMountRecord, original, date: today }), [
  "B16/S5: declared HTTP handler requires its recorded explicit API composition root",
  "B16/S10: declared HTTP handler requires its recorded explicit API composition root",
  "B19/S2: declared HTTP handler requires its recorded explicit API composition root",
]);
assert.deepEqual(inspectBoard({ current, original, date: today }), []);
console.log(
  "[control:w2-http-mounts] declared HTTP handlers retain the composition root and its governed crossing",
);

const missingMerchantColumns = new Map(current);
const merchantBriefPath = "docs/product/blocks/B18.md";
const merchantBrief = current.get(merchantBriefPath);
if (merchantBrief === undefined) throw new Error("B18 is absent");
missingMerchantColumns.set(
  merchantBriefPath,
  merchantBrief.replace(`\`${merchantExtension}\`, `, ""),
);
assert.deepEqual(inspectBoard({ current: missingMerchantColumns, original, date: today }), [
  "B18/S1: inherited Ledger Merchant declaration must stay inside the fence",
]);
assert.deepEqual(inspectBoard({ current, original, date: today }), []);
console.log(
  "[control:w2-merchant-columns] inherited Transaction provenance has its owning declaration before migration pairing",
);

const missingWidgetRegistry = new Map(current);
const homeBriefPath = "docs/product/blocks/B15.md";
const homeBrief = current.get(homeBriefPath);
if (homeBrief === undefined) throw new Error("B15 is absent");
missingWidgetRegistry.set(homeBriefPath, homeBrief.replace(`\`${widgetRegistry}\`, `, ""));
assert.deepEqual(inspectBoard({ current: missingWidgetRegistry, original, date: today }), [
  "B15/S5: inherited Widget registry must stay inside the fence",
]);
assert.deepEqual(inspectBoard({ current, original, date: today }), []);
console.log(
  "[control:w2-widget-registry] Home report registration retains the inherited lane-scoped registry",
);

const missingInternalComposition = new Map(current);
for (const contract of internalDoorContracts) {
  const path = `docs/product/blocks/${contract.block}.md`;
  const text = current.get(path);
  if (text === undefined) throw new Error(`${contract.block} is absent`);
  const sections = text.split(/^### /m);
  missingInternalComposition.set(
    path,
    sections
      .map((part) => {
        if (!part.startsWith(`${contract.handle} — `)) return part;
        return part
          .split("\n")
          .map((line) => {
            if (!line.startsWith("- **Files:**")) return line;
            return line.replace(/`([^`]+)`(?:,\s*)?/g, (match: string, item: string) =>
              contract.files.some((required) => required === item) ? "" : match,
            );
          })
          .filter((line) => !line.startsWith("- [ ] 4 Door"))
          .join("\n");
      })
      .join("### "),
  );
}
assert.deepEqual(inspectBoard({ current: missingInternalComposition, original, date: today }), [
  "B16/S10: declared internal Door requires its router, registration, exception and task composition",
  "B16/S10: missing applicable checkpoint 4",
  "B17/S2: declared internal Door requires its router, registration, exception and task composition",
  "B17/S2: missing applicable checkpoint 4",
]);
assert.deepEqual(inspectBoard({ current, original, date: today }), []);
console.log(
  "[control:w2-internal-composition] named internal contracts retain composition and a Door checkpoint independently of file-derived work",
);

const missingPackageSetup = new Map(current);
const notificationBriefPath = "docs/product/blocks/B16.md";
const notificationBrief = current.get(notificationBriefPath);
if (notificationBrief === undefined) throw new Error("B16 is absent");
missingPackageSetup.set(
  notificationBriefPath,
  notificationBrief.replace("`packages/notifications/tsconfig.json`, ", ""),
);
assert.deepEqual(inspectBoard({ current: missingPackageSetup, original, date: today }), [
  "B16/S9: package setup requires owned configuration and consumer declarations",
]);
const missingNotice = new Map(current);
const pslBriefPath = "docs/product/blocks/B18.md";
const pslBrief = current.get(pslBriefPath);
if (pslBrief === undefined) throw new Error("B18 is absent");
missingNotice.set(pslBriefPath, pslBrief.replace("`bun.lock`, `NOTICE.md`, ", "`bun.lock`, "));
assert.deepEqual(inspectBoard({ current: missingNotice, original, date: today }), [
  "B18/S7: package setup requires owned configuration and consumer declarations",
]);
const manifestOnlyUi = new Map(current);
const e2eBriefPath = "docs/product/blocks/B15.md";
const e2eBrief = current.get(e2eBriefPath);
if (e2eBrief === undefined) throw new Error("B15 is absent");
manifestOnlyUi.set(
  e2eBriefPath,
  e2eBrief.replace(
    "`packages/e2e/`, `apps/dashboard/package.json`, ",
    "`packages/e2e/`, `apps/dashboard/package.json`, `apps/dashboard/src/components/reports/`, ",
  ),
);
assert.deepEqual(inspectBoard({ current: manifestOnlyUi, original, date: today }), [
  "B15/S7: missing applicable checkpoint 7",
]);
assert.deepEqual(inspectBoard({ current, original, date: today }), []);
console.log(
  "[control:w2-package-setup] declared ownership and composition refuse incomplete records",
);

const missingActivityTypes = new Map(current);
const eulaBrief = current.get(notificationBriefPath);
if (eulaBrief === undefined) throw new Error("B16 is absent");
missingActivityTypes.set(
  notificationBriefPath,
  eulaBrief
    .split(/^### /m)
    .map((part) => {
      if (!part.startsWith("S2 — ")) return part;
      return part
        .replace("`packages/db/src/vocabularies.ts`, ", "")
        .split("\n")
        .filter((line) => !line.startsWith("- [ ] 2 Vocabulary"))
        .join("\n");
    })
    .join("### "),
);
assert.deepEqual(inspectBoard({ current: missingActivityTypes, original, date: today }), [
  "B16/S2: Activity registration requires the lane-owned type tuple",
  "B16/S2: missing applicable checkpoint 2",
]);
assert.deepEqual(inspectBoard({ current, original, date: today }), []);
console.log(
  "[control:w2-activity-types] declared ownership and composition refuse incomplete records",
);

const wrongCashOwner = new Map(current);
const cashLookupBriefPath = "docs/product/blocks/B14.md";
const cashLookupBrief = current.get(cashLookupBriefPath);
if (cashLookupBrief === undefined) throw new Error("B14 is absent");
wrongCashOwner.set(
  cashLookupBriefPath,
  cashLookupBrief.replace("S3 obtains Category Cash", "S2 obtains Category Cash"),
);
assert.deepEqual(inspectBoard({ current: wrongCashOwner, original, date: today }), [
  "B14/S3: Cash Category lookup belongs to the API service, not the pure scorer Session",
]);
const missingCashReader = new Map(current);
missingCashReader.set(
  cashLookupBriefPath,
  cashLookupBrief.replace("`apps/api/src/services/enrichment/read-contracts.ts`, ", ""),
);
assert.deepEqual(inspectBoard({ current: missingCashReader, original, date: today }), [
  "B14/S3: Cash Category lookup requires its published Enrichment reader",
]);
assert.deepEqual(inspectBoard({ current, original, date: today }), []);
console.log("[control:w2-cash-owner] declared ownership and composition refuse incomplete records");

const missingSnapshotBody = new Map(current);
const snapshotOwnerPath = "docs/product/blocks/B17.md";
const snapshotOwnerBrief = current.get(snapshotOwnerPath);
if (snapshotOwnerBrief === undefined) throw new Error("B17 is absent");
missingSnapshotBody.set(
  snapshotOwnerPath,
  snapshotOwnerBrief.replace("`apps/api/src/services/ledger/jobs/snapshot-balances.ts`, ", ""),
);
assert.deepEqual(inspectBoard({ current: missingSnapshotBody, original, date: today }), [
  "B17/S8: adjustment work requires the inherited snapshot body and affected Ledger tests",
]);
assert.deepEqual(inspectBoard({ current, original, date: today }), []);
console.log("[control:w2-snapshot-owner] incomplete declared composition refuses admission");

const missingCodecManifest = new Map(current);
const codecOwnerPath = "docs/product/blocks/B18.md";
const codecOwnerBrief = current.get(codecOwnerPath);
if (codecOwnerBrief === undefined) throw new Error("B18 is absent");
missingCodecManifest.set(
  codecOwnerPath,
  codecOwnerBrief
    .split(/^### /m)
    .map((part) =>
      part.startsWith("S4 — ")
        ? part.replace("`apps/api/package.json`, ", "").replace("`bun.lock`, ", "")
        : part,
    )
    .join("### "),
);
assert.deepEqual(inspectBoard({ current: missingCodecManifest, original, date: today }), [
  "B18/S4: mandated logo codecs require the API dependency manifest",
  "B18/S4: declared dependency changes need permission for normal lock updates",
]);
const missingRendererLock = new Map(current);
const rendererOwnerPath = "docs/product/blocks/B15.md";
const rendererOwnerBrief = current.get(rendererOwnerPath);
if (rendererOwnerBrief === undefined) throw new Error("B15 is absent");
missingRendererLock.set(
  rendererOwnerPath,
  rendererOwnerBrief
    .split(/^### /m)
    .map((part) => (part.startsWith("S3 — ") ? part.replace("`bun.lock`, ", "") : part))
    .join("### "),
);
assert.deepEqual(inspectBoard({ current: missingRendererLock, original, date: today }), [
  "B15/S3: declared dependency changes need permission for normal lock updates",
]);
assert.deepEqual(inspectBoard({ current, original, date: today }), []);
console.log("[control:w2-installation-inputs] incomplete declared composition refuses admission");

const missingTypedCopyIndex = new Map(current);
const copyOwnerPath = "docs/product/blocks/B14.md";
const copyOwnerBrief = current.get(copyOwnerPath);
if (copyOwnerBrief === undefined) throw new Error("B14 is absent");
missingTypedCopyIndex.set(
  copyOwnerPath,
  copyOwnerBrief
    .split(/^### /m)
    .map((part) =>
      part.startsWith("S5 — ")
        ? part
            .replace("`packages/i18n/src/namespaces.ts`, ", "")
            .replace("`packages/i18n/messages/en-GB/`, ", "")
        : part,
    )
    .join("### "),
);
assert.deepEqual(inspectBoard({ current: missingTypedCopyIndex, original, date: today }), [
  "B14/S5: catalogue work requires permission for its lane-owned typed namespace index",
]);
assert.deepEqual(inspectBoard({ current, original, date: today }), []);
console.log("[control:w2-copy-registration] incomplete declared composition refuses admission");

const missingCategoryConsumer = new Map(current);
const categoryOwnerPath = "docs/product/blocks/B15.md";
const categoryOwnerBrief = current.get(categoryOwnerPath);
if (categoryOwnerBrief === undefined) throw new Error("B15 is absent");
missingCategoryConsumer.set(
  categoryOwnerPath,
  categoryOwnerBrief.replace("`apps/dashboard/src/lib/search-params/transactions.ts`, ", ""),
);
assert.deepEqual(inspectBoard({ current: missingCategoryConsumer, original, date: today }), [
  "B15/S4: Category drill-down requires its canonical Transaction parser and filter consumer chain",
]);
assert.deepEqual(inspectBoard({ current, original, date: today }), []);
console.log(
  "[control:w2-category-consumer] declared consumer composition refuses incomplete permissions",
);

const missingHomeDependencies = new Map(current);
const homeDependencyPath = "docs/product/blocks/B15.md";
const homeDependencyBrief = current.get(homeDependencyPath);
if (homeDependencyBrief === undefined) throw new Error("B15 is absent");
missingHomeDependencies.set(
  homeDependencyPath,
  homeDependencyBrief
    .split(/^### /m)
    .map((part) =>
      part.startsWith("S5 — ")
        ? part.replace("`apps/dashboard/package.json`, ", "").replace("`bun.lock`, ", "")
        : part,
    )
    .join("### "),
);
assert.deepEqual(inspectBoard({ current: missingHomeDependencies, original, date: today }), [
  "B15/S5: mandated Home dependencies require the dashboard manifest",
  "B15/S5: declared dependency changes need permission for normal lock updates",
]);
assert.deepEqual(inspectBoard({ current, original, date: today }), []);
console.log(
  "[control:w2-home-dependencies] declared consumer composition refuses incomplete permissions",
);

const missingInboxCreation = new Map(current);
const inboxCreationPath = "docs/product/blocks/B19.md";
const inboxCreationBrief = current.get(inboxCreationPath);
if (inboxCreationBrief === undefined) throw new Error("B19 is absent");
missingInboxCreation.set(
  inboxCreationPath,
  inboxCreationBrief
    .split(/^### /m)
    .map((part) =>
      part.startsWith("S6 — ")
        ? part.replace("`apps/api/src/services/ledger/write-contracts.ts`, ", "")
        : part,
    )
    .join("### "),
);
assert.deepEqual(inspectBoard({ current: missingInboxCreation, original, date: today }), [
  "B19/S6: Inbox creation requires its published Ledger contract and test",
]);
const missingInboxCrossing = new Map(current);
const creationContextPath = "docs/product/domain/context-map.md";
const creationContext = current.get(creationContextPath);
if (creationContext === undefined) throw new Error("context map is absent");
missingInboxCrossing.set(
  creationContextPath,
  creationContext.replace("B19/S6 publishes createTransactionFromInbox", "Inbox creation"),
);
assert.deepEqual(inspectBoard({ current: missingInboxCrossing, original, date: today }), [
  "B19/S6: Inbox creation requires its recorded Ledger crossing",
]);
assert.deepEqual(inspectBoard({ current, original, date: today }), []);
console.log(
  "[control:w2-inbox-creation] the canonical Ledger writer and its crossing stay inside the declared Session",
);

const missingMerchantSearch = new Map(current);
const merchantSearchPath = "docs/product/blocks/B18.md";
const merchantSearchBrief = current.get(merchantSearchPath);
if (merchantSearchBrief === undefined) throw new Error("B18 is absent");
missingMerchantSearch.set(
  merchantSearchPath,
  merchantSearchBrief.replace("`apps/api/src/services/ledger/search.ts`, ", ""),
);
assert.deepEqual(inspectBoard({ current: missingMerchantSearch, original, date: today }), [
  "B18/S8: Merchant search requires its canonical global-search consumer",
]);
const missingMerchantSearchCrossing = new Map(current);
missingMerchantSearchCrossing.set(
  creationContextPath,
  creationContext.replace("B18/S8 extends Ledger search_global", "Merchant search"),
);
assert.deepEqual(inspectBoard({ current: missingMerchantSearchCrossing, original, date: today }), [
  "B18/S8: Merchant search requires its recorded Enrichment crossing",
]);
assert.deepEqual(inspectBoard({ current, original, date: today }), []);
console.log(
  "[control:w2-merchant-search] the inherited global-search consumer and its crossing retain an implementation owner",
);

const missingSaltEdgeAcceptance = new Map(current);
const saltEdgeAcceptancePath = "docs/product/blocks/B16.md";
const saltEdgeAcceptanceBrief = current.get(saltEdgeAcceptancePath);
if (saltEdgeAcceptanceBrief === undefined) throw new Error("B16 is absent");
missingSaltEdgeAcceptance.set(
  saltEdgeAcceptancePath,
  saltEdgeAcceptanceBrief.replace(
    "`apps/api/src/services/connections/__tests__/field-persistence.test.ts`, ",
    "",
  ),
);
assert.deepEqual(inspectBoard({ current: missingSaltEdgeAcceptance, original, date: today }), [
  "B16/S4: Salt Edge acceptance requires the inherited field-persistence test",
]);
assert.deepEqual(inspectBoard({ current, original, date: today }), []);
console.log(
  "[control:w2-saltedge-persistence] the adapter acceptance retains its inherited upsert-level test permission",
);

const withoutClasses = new Map(current);
for (const [path, anchor] of [
  ["docs/product/blocks/B14.md", "- **Exact listings"],
  ["docs/product/blocks/B15.md", "- **Test homes"],
  ["docs/product/blocks/B16.md", "- **Seed rows"],
  ["docs/product/blocks/B17.md", "- **Docs-of-record rows"],
  ["docs/product/blocks/B18.md", "- **Dependencies"],
  ["docs/product/blocks/B19.md", "- **Door and surface registration"],
] as const) {
  const text = withoutClasses.get(path);
  if (text === undefined) throw new Error(`${path}: brief is absent`);
  withoutClasses.set(
    path,
    text
      .split("\n")
      .filter((line) => !line.startsWith(anchor))
      .join("\n"),
  );
}
assert.deepEqual(inspectBoard({ current: withoutClasses, original, date: today }), [
  "B14: Session fences lack the exact listings class permission",
  "B15: Session fences lack the test homes class permission",
  "B15/S5: Gate tests have no test home inside the fence",
  "B15/S6: Gate tests have no test home inside the fence",
  "B16: Session fences lack the seed rows class permission",
  "B17: Session fences lack the docs-of-record rows class permission",
  "B18: Session fences lack the dependencies class permission",
  "B19: Session fences lack the Door and surface registration class permission",
]);
assert.deepEqual(inspectBoard({ current, original, date: today }), []);
console.log(
  "[control:w2-class-permissions] each governed file class keeps its fence permission in every brief",
);

const unloadedSeed = new Map(current);
const seedBriefPath = "docs/product/blocks/B14.md";
const seedBrief = current.get(seedBriefPath);
if (seedBrief === undefined) throw new Error("B14 is absent");
unloadedSeed.set(
  seedBriefPath,
  seedBrief.replace(
    "`packages/supabase/supabase/seed/lanes/a.sql`",
    "`packages/supabase/supabase/seed/a_b14_s1.sql`",
  ),
);
assert.deepEqual(inspectBoard({ current: unloadedSeed, original, date: today }), [
  "B14/S1: seed rows must use the loaded lane fragment packages/supabase/supabase/seed/lanes/a.sql",
]);
assert.deepEqual(inspectBoard({ current, original, date: today }), []);
console.log(
  "[control:w2-seed-lanes] seed fixtures use only the lane fragment that the loader reads",
);

const missingSnapshots = new Map(current);
const transformBriefPath = "docs/product/blocks/B16.md";
const transformBrief = current.get(transformBriefPath);
if (transformBrief === undefined) throw new Error("B16 is absent");
missingSnapshots.set(
  transformBriefPath,
  transformBrief.replace("`packages/banking/src/providers/saltedge/__snapshots__/`, ", ""),
);
assert.deepEqual(inspectBoard({ current: missingSnapshots, original, date: today }), [
  "B16/S4: ADR-named test packages/banking/src/providers/saltedge/__snapshots__/ is outside the fence",
]);
assert.deepEqual(inspectBoard({ current, original, date: today }), []);
console.log(
  "[control:w2-adr-tests] every audited ADR-named test keeps its path inside its Session fence",
);

const spineRouter = new Map(current);
const replayBriefPath = "docs/product/blocks/B17.md";
const replayBrief = current.get(replayBriefPath);
if (replayBrief === undefined) throw new Error("B17 is absent");
spineRouter.set(
  replayBriefPath,
  replayBrief.replace(
    "`apps/api/src/trpc/routers/accounts.ts`, `apps/api/src/trpc/routers/connections.ts`, ",
    "`apps/api/src/trpc/routers/accounts.ts`, `apps/api/src/trpc/routers/platform.ts`, ",
  ),
);
assert.deepEqual(inspectBoard({ current: spineRouter, original, date: today }), [
  "B17/S8: surface registration requires apps/api/src/trpc/routers/connections.ts",
  "B17/S8: surface registration forbids apps/api/src/trpc/routers/platform.ts",
]);
assert.deepEqual(inspectBoard({ current, original, date: today }), []);
console.log(
  "[control:w2-surface-registration] Doors, routes, registries and copy keys use their owning lane files",
);

const unrecordedCrossings = new Map(current);
const crossingMapPath = "docs/product/domain/context-map.md";
const crossingMap = current.get(crossingMapPath);
if (crossingMap === undefined) throw new Error("context map is absent");
unrecordedCrossings.set(
  crossingMapPath,
  crossingMap.replace("B19/S5b publishes inboxMatchCandidates", "Inbox candidates"),
);
const submissionBriefPath = "docs/product/blocks/B18.md";
const submissionBrief = current.get(submissionBriefPath);
if (submissionBrief === undefined) throw new Error("B18 is absent");
unrecordedCrossings.set(
  submissionBriefPath,
  submissionBrief.replace(
    "`packages/merchants/src/governance.ts`, `apps/api/src/services/enrichment/submissions.ts`, ",
    "`packages/merchants/src/governance.ts`, ",
  ),
);
assert.deepEqual(inspectBoard({ current: unrecordedCrossings, original, date: today }), [
  "B18/S7: recorded crossing requires its published contract file apps/api/src/services/enrichment/submissions.ts",
  "B19/S5b: published contract requires its recorded crossing",
]);
const unfencedReader = new Map(current);
const ruleBriefPath = "docs/product/blocks/B14.md";
const ruleBrief = current.get(ruleBriefPath);
if (ruleBrief === undefined) throw new Error("B14 is absent");
unfencedReader.set(
  ruleBriefPath,
  ruleBrief
    .split(/^### /m)
    .map((part) =>
      part.startsWith("S5 — ")
        ? part.replace("`apps/api/src/services/ledger/read-contracts.ts`, ", "")
        : part,
    )
    .join("### "),
);
assert.deepEqual(inspectBoard({ current: unfencedReader, original, date: today }), [
  "B14/S5: recorded crossing requires its published contract file apps/api/src/services/ledger/read-contracts.ts",
]);
assert.deepEqual(inspectBoard({ current, original, date: today }), []);
console.log(
  "[control:w2-recorded-crossings] each audited crossing keeps its published contract file and its recorded crossing",
);

const restoredStatements = new Map(current);
const aliasBriefPath = "docs/product/blocks/B14.md";
const aliasBrief = current.get(aliasBriefPath);
if (aliasBrief === undefined) throw new Error("B14 is absent");
restoredStatements.set(
  aliasBriefPath,
  aliasBrief.replace(
    "bulk confirm creates a Rule through the S5 preview and apply service",
    "bulk confirm creates a Space alias or a Rule",
  ),
);
assert.deepEqual(inspectBoard({ current: restoredStatements, original, date: today }), [
  "docs/product/blocks/B14.md: a contradicted statement remains: bulk confirm creates a Space alias or a Rule",
]);
const restoredRecompute = new Map(current);
restoredRecompute.set(
  aliasBriefPath,
  aliasBrief.replace(
    "After a Base currency switch, S3's consumer of `base_currency.recomputed` rebuilds it.",
    "The base-currency recompute invokes that same contract.",
  ),
);
assert.deepEqual(inspectBoard({ current: restoredRecompute, original, date: today }), [
  "docs/product/blocks/B14.md: a contradicted statement remains: The base-currency recompute invokes that same contract.",
]);
assert.deepEqual(inspectBoard({ current, original, date: today }), []);
const restoredRecords = new Map(current);
const logoBriefPath = "docs/product/blocks/B18.md";
const logoBrief = current.get(logoBriefPath);
if (logoBrief === undefined) throw new Error("B18 is absent");
restoredRecords.set(
  logoBriefPath,
  logoBrief.replace("`packages/ui/src/components/logo-img.tsx`", "`packages/ui/src/logo-img.tsx`"),
);
const blocklistModelPath = "docs/product/domain/model.md";
const blocklistModel = current.get(blocklistModelPath);
if (blocklistModel === undefined) throw new Error("model is absent");
restoredRecords.set(
  blocklistModelPath,
  blocklistModel.replace(
    /(\| `inbox_blocklist` \| `space_id`, `sender_pattern`, `reason` \| )[^|]+\|/,
    "$1decline memory |",
  ),
);
assert.deepEqual(inspectBoard({ current: restoredRecords, original, date: today }), [
  "docs/product/blocks/B18.md: a contradicted statement remains: `packages/ui/src/logo-img.tsx`",
  "docs/product/domain/model.md: a contradicted statement remains: `sender_pattern`, `reason` | decline memory |",
]);
const restoredColumnOwner = new Map(current);
restoredColumnOwner.set(
  logoBriefPath,
  logoBrief.replace(
    "S3 adds to that path and list only the country columns that ledger.enrich writes and the path lacks.",
    "S3 adds to B07/S6's one update path and its typed list of lockable columns in packages/db/src/queries/transactions.ts each Transaction column that ledger.enrich and S5 write and the path lacks: merchant_id, merchant_source, merchant_confidence, display_name and the country columns.",
  ),
);
assert.deepEqual(inspectBoard({ current: restoredColumnOwner, original, date: today }), [
  "docs/product/blocks/B18.md: a contradicted statement remains: each Transaction column that ledger.enrich and S5 write and the path lacks",
]);
assert.deepEqual(inspectBoard({ current, original, date: today }), []);
console.log(
  "[control:w2-retired-statements] statements that contradict governing records stay retired",
);

const unownedDuty = new Map(current);
const flagBriefPath = "docs/product/blocks/B15.md";
const flagBrief = current.get(flagBriefPath);
if (flagBrief === undefined) throw new Error("B15 is absent");
unownedDuty.set(flagBriefPath, flagBrief.replaceAll("custom_sankey", "renderer flag"));
const reviewBriefPath = "docs/product/blocks/B17.md";
const reviewBrief = current.get(reviewBriefPath);
if (reviewBrief === undefined) throw new Error("B17 is absent");
unownedDuty.set(
  reviewBriefPath,
  reviewBrief.replace(
    "`apps/api/src/services/connections/events.ts`, `apps/api/src/services/ledger/events.ts`, `apps/api/src/services/ledger/upsert.ts`",
    "`apps/api/src/services/connections/events.ts`, `apps/api/src/services/ledger/upsert.ts`",
  ),
);
assert.deepEqual(inspectBoard({ current: unownedDuty, original, date: today }), [
  "B15/S4: inherited duty of module-map section 7 has no owner (custom_sankey)",
  "B17/S3: inherited duty of DS-97 (2) has no owner (apps/api/src/services/ledger/events.ts)",
]);
const unownedBackfill = new Map(current);
unownedBackfill.set(
  reviewBriefPath,
  reviewBrief
    .split(/^### /m)
    .map((part) =>
      part.startsWith("S3 — ")
        ? part.replace(
            " Prove an unreconciled-currency row on a Connection's first sync raises no `transaction_needs_review` notice.",
            "",
          )
        : part,
    )
    .join("### "),
);
assert.deepEqual(inspectBoard({ current: unownedBackfill, original, date: today }), [
  "B17/S3: inherited duty of events.md history backfill has no owner (first sync)",
]);
assert.deepEqual(inspectBoard({ current, original, date: today }), []);
console.log(
  "[control:w2-session-duties] each inherited duty keeps its owning Session, Gate or fence",
);

const uncarriedQuestion = new Map(current);
const relinkBriefPath = "docs/product/blocks/B17.md";
const relinkBrief = current.get(relinkBriefPath);
if (relinkBrief === undefined) throw new Error("B17 is absent");
uncarriedQuestion.set(
  relinkBriefPath,
  relinkBrief.replaceAll("B13 Open question 48", "a B13 question"),
);
assert.deepEqual(inspectBoard({ current: uncarriedQuestion, original, date: today }), [
  "B17: inherited question B13 Open question 48 is not carried",
]);
const unansweredQuestion = new Map(current);
const overrideBriefPath = "docs/product/blocks/B18.md";
const overrideBrief = current.get(overrideBriefPath);
if (overrideBrief === undefined) throw new Error("B18 is absent");
unansweredQuestion.set(
  overrideBriefPath,
  overrideBrief
    .split("\n")
    .filter((line) => !line.startsWith("- Settled by DS-200 "))
    .join("\n"),
);
assert.deepEqual(inspectBoard({ current: unansweredQuestion, original, date: today }), [
  "B18: inherited question DS-173 lacks its answer or default (Settled by DS-200)",
]);
assert.deepEqual(inspectBoard({ current, original, date: today }), []);
console.log(
  "[control:w2-inherited-questions] each inherited open question due at this expansion stays carried with its answer or default",
);

const uncitedLanding = new Map(current);
const addressBriefPath = "docs/product/blocks/B19.md";
const addressBrief = current.get(addressBriefPath);
if (addressBrief === undefined) throw new Error("B19 is absent");
uncitedLanding.set(addressBriefPath, addressBrief.replace(", `ADR 0027` (lands B19) |", " |"));
assert.deepEqual(inspectBoard({ current: uncitedLanding, original, date: today }), [
  "B19: ADR 0027 lands in this Block and the brief does not cite it",
]);
assert.deepEqual(inspectBoard({ current, original, date: today }), []);
console.log(
  "[control:w2-landing-citations] each ADR that lands in a W2 Block is cited in that brief's ADRs cell",
);

const undeclaredPrerequisite = new Map(current);
const edgesBriefPath = "docs/product/blocks/B17.md";
const edgesBrief = current.get(edgesBriefPath);
if (edgesBrief === undefined) throw new Error("B17 is absent");
undeclaredPrerequisite.set(
  edgesBriefPath,
  edgesBrief.replace("; T40 for S3–S6; T44 for S8 |", "; T40 for S3–S6 |"),
);
const edgesProgrammePath = "docs/product/programme.md";
const edgesProgramme = current.get(edgesProgrammePath);
if (edgesProgramme === undefined) throw new Error("programme is absent");
undeclaredPrerequisite.set(
  edgesProgrammePath,
  edgesProgramme.replace("; T40 for S3–S6; T44 for S8 |", "; T40 for S3–S6 |"),
);
assert.deepEqual(inspectBoard({ current: undeclaredPrerequisite, original, date: today }), [
  "B17: named prerequisite T44 for S8 is missing from Depends on",
  "B17: named prerequisite T44 for S8 is missing from programme section 5",
]);
const misorderedPrerequisites = new Map(current);
misorderedPrerequisites.set(
  edgesProgrammePath,
  edgesProgramme.replace(
    "; T33 for S4; B11/S4 before S5b; B16/S9 before S5b; T43 for S5b; T42 for S6 and S7;",
    "; B11/S4 before S5b; B16/S9 before S5b; T43 for S5b; T42 for S6 and S7; T33 for S4;",
  ),
);
assert.deepEqual(inspectBoard({ current: misorderedPrerequisites, original, date: today }), [
  'B19: Depends on breaks the DS-96 (2) order at "T33 for S4"',
]);
assert.deepEqual(inspectBoard({ current, original, date: today }), []);
console.log(
  "[control:w2-named-prerequisites] each added ticket and Session edge stays declared in the brief and the programme",
);
