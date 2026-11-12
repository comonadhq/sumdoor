import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { checkBriefShape } from "../../tooling/docs-check/briefs";
import { type Docs, readTree } from "../../tooling/docs-check/read";
import { londonDate } from "../../tooling/forecast/calendar";
import { parseBriefSessions } from "../../tooling/forecast/graph";

const root = resolve(import.meta.dir, "../..");
const blocks: readonly string[] = ["B14", "B15", "B16", "B17", "B18", "B19"];
const packageSetupContracts = [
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
    for (const section of sessionSection.split(/^### /m).slice(1)) {
      const handle = /^(S\d+[a-z]?) — /.exec(section)?.[1];
      const files = section.split("\n").find((line) => line.startsWith("- **Files:**")) ?? "";
      const paths = [...files.matchAll(/`([^`]+)`/g)].flatMap((match) => match[1] ?? []);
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
          !/\/e2e\/|\/__tests__\/|\.test\./.test(path),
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
    }
  }
  if (new Set(allIssues).size !== allIssues.length) problems.push("Session issues are duplicated");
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
