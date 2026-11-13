import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { dropParentheses } from "../../tooling/docs-check/briefs";
import { type Edge, parseBriefSessions, parseDependsOn } from "../../tooling/forecast/graph";
import { cell, findTable, sectionAt } from "../../tooling/markdown";

const BASE = "71e73e76335475fd6913a81ad2a0cd0486eb1cb8";
const ROOT = resolve(import.meta.dir, "../..");

const CONTROLS = {
  "records-adr-0027": "[control:records-adr-0027]",
  "records-adr-0028": "[control:records-adr-0028]",
  "records-amendment": "[control:records-amendment]",
  "records-decisions": "[control:records-decisions]",
  "records-tickets": "[control:records-tickets]",
  "records-edges": "[control:records-edges]",
  "records-address-rows": "[control:records-address-rows]",
  "records-preserve": "[control:records-preserve]",
} as const;

export type ControlId = keyof typeof CONTROLS;
export type Texts = ReadonlyMap<string, string>;
export type RecordInput = { readonly current: Texts; readonly base: Texts };
export type Finding = { readonly control: ControlId; readonly problem: string };
export type Diagnostics = readonly Finding[];

const ADR_0005 =
  "docs/adr/0005-trigger-jobs-over-api-services-one-migration-runner-per-runtime-secrets.md";
const ADR_0027 = "docs/adr/0027-inbox-addresses-remain-reserved-after-retirement.md";
const ADR_0028 =
  "docs/adr/0028-a-cron-also-runs-when-the-allowlist-names-it-and-staging-lists-only-the-nightly-fake-refresh.md";
const ADR_INDEX = "docs/adr/README.md";
const LOG = "docs/product/decision-log.md";
const PROGRAMME = "docs/product/programme.md";
const PRIVACY = "docs/PRIVACY.md";
const GLOSSARY = "docs/product/glossary.md";
const CONTEXT_MAP = "docs/product/domain/context-map.md";
const EVENTS = "docs/product/domain/events.md";
const SPACES_SQL = "packages/supabase/supabase/schemas/04_spaces.sql";
const PERSONAS_SQL = "packages/supabase/supabase/tests/personas.test.sql";
const DEPLOYMENT = "docs/DEPLOYMENT.md";
const B04 = "docs/product/blocks/B04.md";
const W2_BLOCKS = ["B14", "B15", "B16", "B17", "B18", "B19"] as const;
const briefPath = (block: string) => `docs/product/blocks/${block}.md`;

const ADR_FILE = /^docs\/adr\/\d{4}-[a-z0-9-]+\.md$/;

export const PATHS: readonly string[] = [
  ADR_0005,
  ADR_0027,
  ADR_0028,
  ADR_INDEX,
  LOG,
  PROGRAMME,
  PRIVACY,
  GLOSSARY,
  CONTEXT_MAP,
  EVENTS,
  SPACES_SQL,
  PERSONAS_SQL,
  DEPLOYMENT,
  B04,
  ...W2_BLOCKS.map(briefPath),
];

type CitedFact = { readonly path: string; readonly line: number; readonly token: string };

type AdrSpec = {
  readonly path: string;
  readonly status: string;
  readonly implementsIds: readonly string[];
  readonly decisionOpenings: readonly (readonly [string, string])[];
  readonly facts: readonly CitedFact[];
  readonly tests: readonly string[];
  readonly sentences: readonly string[];
  readonly indexRow: string;
};

const ADR_0027_SPEC: AdrSpec = {
  path: ADR_0027,
  status: "Proposed · lands B19",
  implementsIds: ["D68", "DZ-81", "DS-74", "DS-78", "DS-188"],
  decisionOpenings: [
    ["D1", "Implements DS-188 and D68."],
    ["D2", "Implements DS-78 and DS-188."],
    ["D3", "Implements DS-74 and DS-188."],
    ["D4", "Implements DS-188 under ADR 0010 D4."],
  ],
  facts: [
    { path: SPACES_SQL, line: 30, token: "spaces_inbox_slug_key unique (inbox_slug)" },
    { path: SPACES_SQL, line: 31, token: "^[0-9a-hjkmnp-tv-z]{10}$" },
    { path: SPACES_SQL, line: 124, token: "attempt >= 3" },
    { path: PERSONAS_SQL, line: 41, token: "DENY owner · spaces UPDATE inbox_slug" },
    { path: PERSONAS_SQL, line: 195, token: "a rotation draws a fresh slug" },
  ],
  tests: ["packages/supabase/supabase/tests/inbox-address-reservations.test.sql"],
  sentences: [
    "Its only column is `slug_hash`, a 32-byte SHA-256 digest and primary key.",
    "A reservation remains after retirement and Space erasure.",
    "Exhaustion raises `23505`.",
    "Published creation and rotation events and their retained Activities carry neither an Inbox address nor its hash.",
    "An Undo cannot reactivate a retired address.",
    "It also covers a sign-up slug that the table holds, a forced candidate collision, exhaustion with `23505` and rollback.",
    "The `space.created` and `inbox.address_rotated` rows of `docs/product/domain/events.md` hold these redacted payloads.",
  ],
  indexRow:
    "| [0027](./0027-inbox-addresses-remain-reserved-after-retirement.md) | Inbox addresses remain reserved after retirement without a Space or email link | Proposed | B19 | Access · Inbox & Documents |",
};

const ADR_0028_SPEC: AdrSpec = {
  path: ADR_0028,
  status: "Proposed · lands B16",
  implementsIds: ["D8", "DZ-93", "DS-192"],
  decisionOpenings: [["D1", "Implements D8, DZ-93 and DS-192, and amends ADR 0005 D4."]],
  facts: [
    { path: ADR_0005, line: 11, token: "- **Landed:** in part · B04" },
    {
      path: ADR_0005,
      line: 24,
      token: "Trigger.dev syncs a declarative `schedules.task` to every environment",
    },
    {
      path: ADR_0005,
      line: 71,
      token: "In production it runs only when `NECH_CRONS_ENABLED` is exactly `true`",
    },
    {
      path: ADR_0005,
      line: 115,
      token: "`TRIGGER_ENVIRONMENT` (the cron gate reads `NECH_CRONS_ENABLED`)",
    },
    { path: DEPLOYMENT, line: 74, token: "Trigger `staging` (`NECH_CRONS_ENABLED=false`)" },
    { path: DEPLOYMENT, line: 75, token: "Salt Edge Test client" },
    {
      path: DEPLOYMENT,
      line: 204,
      token: "- `TRIGGER_ENVIRONMENT`: crons are gated by `NECH_CRONS_ENABLED`",
    },
    {
      path: DEPLOYMENT,
      line: 231,
      token: "| `NECH_CRONS_ENABLED` | Yes (`true` in `prod`, `false` in `staging`)",
    },
    { path: LOG, line: 105, token: "| DZ-93 |" },
    { path: LOG, line: 243, token: "which refreshes one standing fake Connection" },
    {
      path: briefPath("B16"),
      line: 24,
      token:
        "fixtures on lane stacks and CI only, nothing enabled and no Test-access record in production",
    },
    { path: B04, line: 25, token: "`gatedCron` runs only when `NECH_CRONS_ENABLED === 'true'`" },
  ],
  tests: ["apps/jobs/src/gated-cron.test.ts", "tooling/env-inventory.test.ts"],
  sentences: [
    "- **Amends:** 0005 — ADR 0005 D4.",
    "A space, a change of case or a part of an id selects nothing.",
    "Every other rule of ADR 0005 D4 stands.",
    "So in production the run finds no standing fake Connection.",
    "It then calls no Provider, writes nothing, says so in the run log and ends green.",
    "**A second variable that only the nightly task reads.**",
    "**A check on the Trigger environment name.**",
  ],
  indexRow:
    "| [0028](./0028-a-cron-also-runs-when-the-allowlist-names-it-and-staging-lists-only-the-nightly-fake-refresh.md) | A cron also runs when `NECH_CRONS_ALLOWLIST` lists its id, and staging lists only the nightly fake Salt Edge refresh | Proposed | B16 | Platform · Connections |",
};

const FORBIDDEN_IN_ADR = [
  "formal/w2-briefs",
  "will be tested",
  "behavior",
  "T42 binds these redacted event contracts",
] as const;
const CONSEQUENCE_LABELS = [
  "Easier:",
  "Harder:",
  "Forbidden:",
  "Migrations:",
  "Tests that prove it:",
] as const;

function headerValue(text: string, name: string): string | undefined {
  const prefix = `- **${name}:** `;
  return text
    .split("\n")
    .find((line) => line.startsWith(prefix))
    ?.slice(prefix.length);
}

function sectionLines(text: string, heading: RegExp, where: string): readonly string[] | string {
  try {
    return sectionAt(text, heading, where).lines;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

function decisionBody(text: string, id: string, where: string): readonly string[] | string {
  return sectionLines(text, new RegExp(`^### ${id} — \\S`), where);
}

function citedRanges(where: string): readonly CitedFact[] {
  return [...where.matchAll(/`([^`:\s]+):(\d+)(?:-(\d+))?`/g)].flatMap((match) => {
    const path = match[1] ?? "";
    const first = Number(match[2]);
    const last = Number(match[3] ?? match[2]);
    return Array.from({ length: last - first + 1 }, (_, offset) => ({
      path,
      line: first + offset,
      token: "",
    }));
  });
}

function checkVerifiedToday(spec: AdrSpec, context: readonly string[], current: Texts): string[] {
  const where = `${spec.path} Context`;
  const problems: string[] = [];
  const opening = context.find((line) => line.trim() !== "") ?? "";
  for (const part of ["**What:**", "**Why:**", "**How:**"]) {
    if (!opening.includes(part)) problems.push(`${where}: the opening paragraph has no ${part}`);
  }
  if (!context.includes("Verified today:")) problems.push(`${where}: no "Verified today:" table`);
  let cited: CitedFact[] = [];
  try {
    const table = findTable([...context], ["Fact", "Where", "Consequence"], where);
    if (table.rows.length === 0) problems.push(`${where}: the Verified today table has no row`);
    for (const row of table.rows) {
      const ranges = citedRanges(cell(table, row, "Where", where));
      if (ranges.length === 0) problems.push(`${where}: "${row.text}" cites no file:line`);
      cited = [...cited, ...ranges];
    }
  } catch (error) {
    problems.push(error instanceof Error ? error.message : String(error));
  }
  for (const range of cited) {
    const text = current.get(range.path);
    if (text === undefined) {
      problems.push(`${where}: cites ${range.path}, which the control did not read`);
    } else if (text.split("\n").length < range.line) {
      problems.push(`${where}: cites ${range.path}:${range.line}, past the end of the file`);
    }
  }
  for (const fact of spec.facts) {
    const line = current.get(fact.path)?.split("\n")[fact.line - 1] ?? "";
    if (!line.includes(fact.token)) {
      problems.push(`${fact.path}:${fact.line} no longer holds "${fact.token}"`);
    }
    if (!cited.some((range) => range.path === fact.path && range.line === fact.line)) {
      problems.push(`${where}: no row cites ${fact.path}:${fact.line}`);
    }
  }
  return problems;
}

function checkAdr(spec: AdrSpec, current: Texts): string[] {
  const text = current.get(spec.path);
  if (text === undefined) return [`${spec.path} is missing`];
  const problems: string[] = [];
  if (headerValue(text, "Status") !== spec.status) {
    problems.push(`${spec.path}: Status is not "${spec.status}"`);
  }
  const implementsValue = headerValue(text, "Implements") ?? "";
  for (const id of spec.implementsIds) {
    if (!new RegExp(`(?<![\\w-])${id}(?![\\w-])`).test(implementsValue)) {
      problems.push(`${spec.path}: Implements does not name ${id}`);
    }
  }
  const context = sectionLines(text, /^## Context$/, spec.path);
  if (typeof context === "string") problems.push(context);
  else problems.push(...checkVerifiedToday(spec, context, current));
  for (const [id, opening] of spec.decisionOpenings) {
    const body = decisionBody(text, id, spec.path);
    if (typeof body === "string") problems.push(body);
    else if (!(body.find((line) => line.trim() !== "") ?? "").startsWith(opening)) {
      problems.push(`${spec.path} §${id} does not open with "${opening}"`);
    }
  }
  const consequences = sectionLines(text, /^## Consequences$/, spec.path);
  if (typeof consequences === "string") problems.push(consequences);
  else {
    for (const label of CONSEQUENCE_LABELS) {
      const bullet = consequences.find((line) => line.startsWith(`- ${label} `));
      if (bullet === undefined) problems.push(`${spec.path} Consequences: no "- ${label}" bullet`);
      else if (label === "Tests that prove it:") {
        for (const test of spec.tests) {
          if (!bullet.includes(`\`${test}\``)) {
            problems.push(`${spec.path} Consequences: the tests bullet does not name ${test}`);
          }
        }
      }
    }
  }
  const alternatives = sectionLines(text, /^## Alternatives considered$/, spec.path);
  if (typeof alternatives === "string") problems.push(alternatives);
  else if (!alternatives.some((line) => line.startsWith("- "))) {
    problems.push(`${spec.path}: Alternatives considered lists no alternative`);
  }
  for (const fragment of FORBIDDEN_IN_ADR) {
    if (text.includes(fragment)) problems.push(`${spec.path} holds "${fragment}"`);
  }
  for (const sentence of spec.sentences) {
    if (!text.includes(sentence)) problems.push(`${spec.path} lacks "${sentence}"`);
  }
  if (!(current.get(ADR_INDEX) ?? "").split("\n").includes(spec.indexRow)) {
    problems.push(`${ADR_INDEX} lacks the row ${spec.indexRow}`);
  }
  return problems;
}

function tableRow(text: string, key: string): readonly string[] | undefined {
  const line = text.split("\n").find((candidate) => candidate.startsWith(`| ${key} |`));
  return line === undefined
    ? undefined
    : line
        .slice(1, -1)
        .split(" | ")
        .map((part) => part.trim());
}

const AMENDED_BY = "- **Amended by:** 0028 (DZ-93) — §D4: ";
const LOG_HEADER_SENTENCES = [
  "The 93 settled decisions are in §1.",
  "DZ-93 is the owner's own decision of 2026-11-12.",
  "2026-11-03 for DZ-92, or 2026-11-12 for DZ-93.",
  "Row DZ-93, marked **owner**, was decided by the owner directly on 2026-11-12 and folded by the W2 board records PR.",
] as const;

function checkAmendment({ current }: RecordInput): string[] {
  const problems: string[] = [];
  const adr = (current.get(ADR_0005) ?? "").split("\n");
  const amendedBy = adr.flatMap((line, index) => (line.startsWith(AMENDED_BY) ? [index] : []));
  const previous = adr[(amendedBy[0] ?? 0) - 1] ?? "";
  if (amendedBy.length !== 1 || !previous.startsWith("- **Amended by:** 0022 (DZ-81)")) {
    problems.push(`${ADR_0005} needs one "${AMENDED_BY}" line after its Amended by line for 0022`);
  }
  const log = current.get(LOG) ?? "";
  const row = tableRow(log, "DZ-93");
  if (row === undefined) problems.push(`${LOG} §1 has no DZ-93 row`);
  else {
    const [, decision = "", date, decider, recorded = "", lands] = row;
    if (!decision.includes('the owner answered "Amend ADR 0005 D4"')) {
      problems.push("DZ-93 does not quote the owner's answer");
    }
    if (!decision.includes("ADR 0028 records the change under ADR 0010 D6")) {
      problems.push("DZ-93 does not say that ADR 0028 records the change under ADR 0010 D6");
    }
    if (date !== "2026-11-12" || decider !== "owner" || lands !== "B16/S6") {
      problems.push("DZ-93 needs date 2026-11-12, decider owner and Lands B16/S6");
    }
    for (const source of ["ADR 0028", "DS-192", "PR #450", "issue #391"]) {
      if (!recorded.includes(source)) problems.push(`DZ-93's Recorded in does not cite ${source}`);
    }
  }
  if (!/^\| DZ-92 \|.*\n\| DZ-93 \|/m.test(log)) problems.push("DZ-93 does not follow DZ-92");
  for (const sentence of LOG_HEADER_SENTENCES) {
    if (!log.includes(sentence)) problems.push(`${LOG} header lacks "${sentence}"`);
  }
  const index = current.get(ADR_INDEX) ?? "";
  for (const sentence of [
    "Reserved numbers: 0001–0028 are allocated.",
    "It also takes 0028 for DZ-93, which DS-192 applies.",
    "**0029 is the next free number**",
  ]) {
    if (!index.includes(sentence)) problems.push(`${ADR_INDEX} lacks "${sentence}"`);
  }
  return problems;
}

type DecisionSpec = {
  readonly id: string;
  readonly title: string;
  readonly date: string;
  readonly answers: readonly string[];
  readonly sentences: readonly string[];
  readonly sources: readonly string[];
  readonly lands: string;
};

const OWNER_DECISIONS: readonly DecisionSpec[] = [
  {
    id: "DS-187",
    title: "**Inbox evaluation profiles start from reviewed labelled goldens.**",
    date: "2026-11-11",
    answers: ["Freeze a reviewed baseline"],
    sentences: ["Every deterministic contract case must pass."],
    sources: [],
    lands: "B19/S4, S4b, S5, S5b",
  },
  {
    id: "DS-188",
    title: "**Retired Inbox addresses remain permanently unavailable.**",
    date: "2026-11-11",
    answers: ["Never reuse retired addresses"],
    sentences: ["ADR 0027 D1 to D4 hold the policy, purpose and retention."],
    sources: ["ADR 0027", "issue #392"],
    lands: "T42; B19/S6, S7",
  },
  {
    id: "DS-189",
    title: "**Only the first matching Rule applies.**",
    date: "2026-11-11",
    answers: ["Apply the first matching Rule"],
    sentences: ["Later matches do not combine actions with that Rule."],
    sources: [],
    lands: "B14/S5, S6",
  },
  {
    id: "DS-190",
    title: "**Rules apply only by a previewed run.**",
    date: "2026-11-12",
    answers: ["Backfill only"],
    sentences: [
      "ADR 0005 D4's post-upsert chain gains no Rule step.",
      "It says otherwise until a later board PR corrects it, and this row stands.",
    ],
    sources: ["ADR 0005 D4", "`domain/events.md` `rule.applied`"],
    lands: "B14/S5",
  },
  {
    id: "DS-191",
    title: "**The Inbox refuses HEIC and converts no image in-process.**",
    date: "2026-11-12",
    answers: ["Refuse HEIC"],
    sentences: [
      "B19/S3's mime allow-list refuses HEIC, as B09's `transactions_attach` does.",
      "The What line and S3 of `blocks/B19.md` convert HEIC to JPEG. They say otherwise until a later board PR corrects them, and this row stands.",
    ],
    sources: ["DS-63", "ADR 0018", "`blocks/B19.md` What and Session S3"],
    lands: "B19/S3",
  },
  {
    id: "DS-192",
    title: "**One staging cron runs: the nightly fake Salt Edge refresh.**",
    date: "2026-11-12",
    answers: ["Staging cron exception"],
    sentences: [
      "Every other staging cron stays off.",
      "In production the run finds no standing fake Connection, calls no Provider and ends green (ADR 0028 D1).",
    ],
    sources: ["DZ-93", "ADR 0028", "DF-90"],
    lands: "B16/S6",
  },
  {
    id: "DS-193",
    title: "**The disabled GB launch route needs no market-review citation.**",
    date: "2026-11-12",
    answers: ["Exempt the disabled row"],
    sentences: ["This row exempts only that disabled launch row from the market-review citation."],
    sources: ["`REVIEW.md` §2.1 Market routes", "issue #174"],
    lands: "B16",
  },
  {
    id: "DS-194",
    title: "**B14/S4 waits for B18/S1, and B18/S3 waits for B14/S5.**",
    date: "2026-11-12",
    answers: ["Add B18/S1 dependency", "B14/S5 widens it"],
    sentences: [
      "So B14 depends on B18/S1 before S4, and B18 unblocks B14/S4.",
      "B18/S3 only uses that path, so B18 depends on B14/S5 before S3, and B14 unblocks B18/S3.",
    ],
    sources: ["`programme.md` §5"],
    lands: "B14/S4, S5; B18/S1, S3",
  },
];

const DECIDER_LEGEND =
  "a critic and a judge (§6, DS-81 on) · **board (owner)** = the owner's own answer to a board question, recorded by the board (§6, DS-187 on). ADR numbers";

const STUB_SECTION = /`blocks\/B1[4-9]\.md` (?:Contracts|Session|Open question)/;

function checkDecisions({ current }: RecordInput): string[] {
  const log = current.get(LOG) ?? "";
  const problems: string[] = [];
  const ids = log
    .split("\n")
    .flatMap((line) => /^\| (DS-\d+) \|/.exec(line)?.[1] ?? [])
    .filter((id) => Number(id.slice(3)) >= 186);
  const expected = ["DS-186", ...OWNER_DECISIONS.map((spec) => spec.id)];
  if (ids.join(",") !== expected.join(",")) {
    problems.push(`${LOG} §6 ends with ${ids.join(", ")}, not ${expected.join(", ")}`);
  }
  if (!log.includes(DECIDER_LEGEND))
    problems.push(`${LOG} header defines no decider "board (owner)"`);
  for (const spec of OWNER_DECISIONS) {
    const row = tableRow(log, spec.id);
    if (row === undefined) {
      problems.push(`${LOG} §6 has no ${spec.id} row`);
      continue;
    }
    const [, decision = "", date, decider, recorded = "", lands] = row;
    if (!decision.startsWith(`${spec.title} `)) problems.push(`${spec.id} is not "${spec.title}"`);
    const quoted = spec.answers.map((answer) => `"${answer}"`).join(" and ");
    if (!decision.includes(`the owner answered ${quoted}.`)) {
      problems.push(`${spec.id} does not quote the owner's answer ${quoted}`);
    }
    for (const sentence of spec.sentences) {
      if (!decision.includes(sentence)) problems.push(`${spec.id} lacks "${sentence}"`);
    }
    if (date !== spec.date || decider !== "board (owner)" || lands !== spec.lands) {
      problems.push(
        `${spec.id} needs date ${spec.date}, decider board (owner) and Lands ${spec.lands}`,
      );
    }
    for (const source of [...spec.sources, "PR #450", "issue #391"]) {
      if (!recorded.includes(source))
        problems.push(`${spec.id}'s Recorded in does not cite ${source}`);
    }
    if (STUB_SECTION.test(recorded) || STUB_SECTION.test(decision)) {
      problems.push(`${spec.id} cites a section of a W2 stub brief that main lacks`);
    }
  }
  return problems;
}

type TicketSpec = {
  readonly id: string;
  readonly issue: string;
  readonly gates: string;
  readonly phrases: readonly string[];
};

export const TICKETS: readonly TicketSpec[] = [
  { id: "T42", issue: "#392", gates: "B19/S6, S7", phrases: ["(DS-188, ADR 0027)"] },
  {
    id: "T43",
    issue: "#451",
    gates: "B14/S3, B15/S2, B18/S3, B19/S5b",
    phrases: [
      "`triggerAfterCommit`",
      "It keeps the ADR 0005 D4 order for the consumers of `transaction.posted`",
    ],
  },
  { id: "T44", issue: "#452", gates: "B17/S8", phrases: ["`job_status`", "`connections.read`"] },
  { id: "T45", issue: "#453", gates: "B16/S8b, B18/S6", phrases: ["DS-131", "#371"] },
  { id: "T46", issue: "#454", gates: "B18/S5", phrases: ["`transactions_attach`", "DS-173"] },
];

const TICKET_ROW = "| T (task, owner/AFK) | ";

function ticketItems(text: string): readonly string[] {
  const row = text.split("\n").find((line) => line.startsWith(TICKET_ROW)) ?? "";
  return row.slice(TICKET_ROW.length, row.lastIndexOf(" | ")).split(" · ");
}

function checkTickets({ current, base }: RecordInput): string[] {
  const problems: string[] = [];
  const items = ticketItems(current.get(PROGRAMME) ?? "");
  const kept = ticketItems(base.get(PROGRAMME) ?? "");
  if (items.slice(0, kept.length).join(" · ") !== kept.join(" · ")) {
    problems.push(`${PROGRAMME} §6 changes a ticket item that the base holds`);
  }
  const added = items.slice(kept.length);
  if (added.map((item) => item.split(" ")[0]).join(",") !== TICKETS.map((t) => t.id).join(",")) {
    problems.push(`${PROGRAMME} §6 adds ${added.length} items, not T42 to T46 in order`);
  }
  for (const ticket of TICKETS) {
    const item = added.find((candidate) => candidate.startsWith(`${ticket.id} (${ticket.issue}) `));
    if (item === undefined) {
      problems.push(`${PROGRAMME} §6 has no item "${ticket.id} (${ticket.issue})"`);
      continue;
    }
    if (!item.endsWith(` → ${ticket.gates}`)) {
      problems.push(`${ticket.id} does not gate exactly ${ticket.gates}`);
    }
    for (const phrase of ticket.phrases) {
      if (!item.includes(phrase)) problems.push(`${ticket.id} lacks "${phrase}"`);
    }
  }
  return problems;
}

const OWNER_EDGES: Readonly<Record<string, readonly Edge[]>> = {
  B14: [{ kind: "session", on: "B18/S1", gates: ["S4"], qualified: true }],
  B18: [{ kind: "session", on: "B14/S5", gates: ["S3"], qualified: true }],
};
const OWNER_UNBLOCKS: Readonly<Record<string, string>> = { B14: "B18/S3", B18: "B14/S4" };

function ticketEdges(item: string, id: string): ReadonlyMap<string, readonly string[]> {
  const gates = new Map<string, string[]>();
  let block = "";
  for (const entry of (item.split(" → ")[1] ?? "").split(", ")) {
    const [owner, session] = entry.includes("/") ? entry.split("/") : [block, entry];
    block = owner ?? "";
    gates.set(block, [...(gates.get(block) ?? []), session ?? ""]);
  }
  return new Map([...gates].map(([owner, list]) => [`${owner} ${id}`, list]));
}

function expectedEdges(programme: string, block: string): readonly Edge[] {
  const items = ticketItems(programme);
  const tickets = TICKETS.flatMap((ticket) => {
    const item = items.find((candidate) => candidate.startsWith(`${ticket.id} (${ticket.issue}) `));
    const gates =
      item === undefined ? undefined : ticketEdges(item, ticket.id).get(`${block} ${ticket.id}`);
    return gates === undefined
      ? []
      : [{ kind: "ticket" as const, on: ticket.id, gates: [...gates], qualified: true }];
  });
  return [...tickets, ...(OWNER_EDGES[block] ?? [])];
}

function ledgerCells(text: string): ReadonlyMap<string, { dependsOn: string; unblocks: string }> {
  const where = `${PROGRAMME} §5`;
  const table = findTable(
    sectionAt(text, /^## 5\. Block ledger$/, where).lines,
    ["Block", "Depends on", "Unblocks"],
    where,
  );
  return new Map(
    table.rows.map((row) => [
      /^\[(B\d{2}[a-z]?)\]/.exec(cell(table, row, "Block", where))?.[1] ?? "",
      {
        dependsOn: cell(table, row, "Depends on", where),
        unblocks: cell(table, row, "Unblocks", where),
      },
    ]),
  );
}

function glanceCells(text: string, where: string): { dependsOn: string; unblocks: string } {
  const table = findTable(
    sectionAt(text, /^## At a glance$/, where).lines,
    ["Depends on", "Unblocks"],
    where,
  );
  const [row] = table.rows;
  if (row === undefined) throw new Error(`${where}: the At a glance table has no row`);
  return {
    dependsOn: cell(table, row, "Depends on", where),
    unblocks: cell(table, row, "Unblocks", where),
  };
}

const entries = (text: string) => dropParentheses(text).split(/; |, /);

function checkEdges({ current, base }: RecordInput): string[] {
  const problems: string[] = [];
  const programme = current.get(PROGRAMME) ?? "";
  try {
    const now = ledgerCells(programme);
    const then = ledgerCells(base.get(PROGRAMME) ?? "");
    for (const block of W2_BLOCKS) {
      const path = briefPath(block);
      const sessions = parseBriefSessions(block, current.get(path) ?? "");
      const edges = (text: string) => parseDependsOn(block, dropParentheses(text), sessions);
      const after = edges(now.get(block)?.dependsOn ?? "");
      const before = edges(then.get(block)?.dependsOn ?? "");
      const sorted = (list: readonly Edge[]) => list.map((edge) => JSON.stringify(edge)).sort();
      const wantedEdges = sorted(expectedEdges(programme, block));
      if (JSON.stringify(after.slice(0, before.length)) !== JSON.stringify(before)) {
        problems.push(`${PROGRAMME} §5 ${block} Depends on changes an edge that the base holds`);
      }
      if (JSON.stringify(sorted(after.slice(before.length))) !== JSON.stringify(wantedEdges)) {
        problems.push(
          `${PROGRAMME} §5 ${block} Depends on does not add exactly ${wantedEdges.join(" ")}`,
        );
      }
      const glance = glanceCells(current.get(path) ?? "", path);
      if (dropParentheses(glance.dependsOn) !== dropParentheses(now.get(block)?.dependsOn ?? "")) {
        problems.push(`${path} Depends on differs from ${PROGRAMME} §5`);
      }
      const added = OWNER_UNBLOCKS[block];
      const wanted = [
        ...entries(then.get(block)?.unblocks ?? ""),
        ...(added === undefined ? [] : [added]),
      ].sort();
      for (const [where, unblocks] of [
        [PROGRAMME, now.get(block)?.unblocks ?? ""],
        [path, glance.unblocks],
      ] as const) {
        if (JSON.stringify([...entries(unblocks)].sort()) !== JSON.stringify(wanted)) {
          problems.push(`${where} ${block} Unblocks is not ${wanted.join(", ")}`);
        }
      }
    }
  } catch (error) {
    problems.push(error instanceof Error ? error.message : String(error));
  }
  return problems;
}

const RESERVATION_ROW =
  "| `private.inbox_address_reservations` | `global`, delete · no export (a non-routing hash with no Space or email link, ADR 0027 D1) | T42 before B19/S6 |";
const GLOSSARY_SENTENCE =
  "A retired address stays reserved as a private non-routing hash (ADR 0027).";
const ACCESS_SENTENCE =
  "`inbox_slug` rotatable. Inbox address → a retired `inbox_slug` stays reserved as a non-routing hash in `private.inbox_address_reservations`, with no Space link (ADR 0027). T42 supplies the one allocator. The Space's";
const PAYLOADS: readonly (readonly [string, string])[] = [
  ["`space.created`", "— (Base currency and home country are null at sign-up, DZ-77)"],
  ["`inbox.address_rotated`", "`rotatedAt`"],
];

const ACCESS_TARGET = "`inbox_slug` rotatable. The Space's";

function rowChange(
  where: string,
  now: readonly string[] | undefined,
  then: readonly string[] | undefined,
  index: number,
  expected: (before: string) => string | undefined,
): string[] {
  if (now === undefined || then === undefined) return [`${where}: the row is missing`];
  const before = then[index];
  const wanted = before === undefined ? undefined : expected(before);
  const problems: string[] = [];
  if (wanted === undefined || now[index] !== wanted) {
    problems.push(`${where}: cell ${index} is not "${wanted ?? "its expected text"}"`);
  }
  const others = (cells: readonly string[]) => cells.filter((_, at) => at !== index);
  if (JSON.stringify(others(now)) !== JSON.stringify(others(then))) {
    problems.push(`${where}: a cell other than cell ${index} changes`);
  }
  return problems;
}

function checkAddressRows({ current, base }: RecordInput): string[] {
  const problems: string[] = [];
  const privacy = (current.get(PRIVACY) ?? "").split("\n");
  const settings = privacy.findIndex((line) => line.startsWith("| `private.platform_settings`, "));
  if (privacy[settings + 1] !== RESERVATION_ROW) {
    problems.push(`${PRIVACY} §3 lacks ${RESERVATION_ROW} after the platform settings row`);
  }
  if (privacy.length !== (base.get(PRIVACY) ?? "").split("\n").length + 1) {
    problems.push(`${PRIVACY} changes more than the one reservation row`);
  }
  const row = (path: string, key: string) => [
    tableRow(current.get(path) ?? "", key),
    tableRow(base.get(path) ?? "", key),
  ];
  const [inboxNow, inboxThen] = row(GLOSSARY, "**Inbox address**");
  problems.push(
    ...rowChange(
      `${GLOSSARY} Inbox address`,
      inboxNow,
      inboxThen,
      2,
      (before) => `${before} ${GLOSSARY_SENTENCE}`,
    ),
  );
  const [accessNow, accessThen] = row(CONTEXT_MAP, "**Access** (identity & tenancy)");
  problems.push(
    ...rowChange(`${CONTEXT_MAP} Access`, accessNow, accessThen, 2, (before) =>
      before.includes(ACCESS_TARGET) ? before.replace(ACCESS_TARGET, ACCESS_SENTENCE) : undefined,
    ),
  );
  for (const [event, payload] of PAYLOADS) {
    const [now, then] = row(EVENTS, event);
    problems.push(...rowChange(`${EVENTS} ${event}`, now, then, 2, () => payload));
  }
  return problems;
}

function lineDiff(base: string, current: string) {
  const left = new Map<string, number>();
  for (const line of base.split("\n")) left.set(line, (left.get(line) ?? 0) + 1);
  const added: string[] = [];
  for (const line of current.split("\n")) {
    const count = left.get(line) ?? 0;
    if (count > 0) left.set(line, count - 1);
    else added.push(line);
  }
  const removed = [...left].flatMap(([line, count]) => Array.from({ length: count }, () => line));
  return { added, removed };
}

type Restore = (line: string, base: string) => string;
type FileRule = {
  readonly edits: readonly (readonly [string, Restore])[];
  readonly newLines: readonly string[];
};

const swap =
  (pairs: readonly (readonly [string, string])[]): Restore =>
  (line) =>
    pairs.reduce((text, [now, then]) => text.replace(now, then), line);

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");

function restoreGlance(key: string, block: string, dependsAt: number, unblocksAt: number): Restore {
  return (line, base) => {
    const then = base.split("\n").find((candidate) => candidate.startsWith(key));
    if (then === undefined) return line;
    const cells = line.slice(2, -2).split(" | ");
    const baseDepends = then.slice(2, -2).split(" | ")[dependsAt] ?? "";
    const restored = cells.map((value, at) => {
      if (at === dependsAt && value.startsWith(`${baseDepends}; `)) return baseDepends;
      const entry = OWNER_UNBLOCKS[block];
      if (at !== unblocksAt || entry === undefined) return value;
      return value.replace(new RegExp(`${escapeRegExp(entry)}(?: \\([^()]*\\))?, `), "");
    });
    return `| ${restored.join(" | ")} |`;
  };
}

const RULES: Readonly<Record<string, FileRule>> = {
  [LOG]: {
    edits: [
      [
        "**What:** every product and programme decision",
        swap([
          ["The 93 settled decisions", "The 92 settled decisions"],
          [" DZ-93 is the owner's own decision of 2026-11-12.", ""],
        ]),
      ],
      [
        "Status values:",
        swap([
          [
            "2026-11-01 for DZ-91, 2026-11-03 for DZ-92, or 2026-11-12 for DZ-93.",
            "2026-11-01 for DZ-91, or 2026-11-03 for DZ-92.",
          ],
          [
            " · **board (owner)** = the owner's own answer to a board question, recorded by the board (§6, DS-187 on)",
            "",
          ],
        ]),
      ],
      ["Rows DZ-73…DZ-84", swap([[` ${LOG_HEADER_SENTENCES[3]}`, ""]])],
    ],
    newLines: ["| DZ-93 |", ...OWNER_DECISIONS.map((spec) => `| ${spec.id} |`)],
  },
  [PROGRAMME]: {
    edits: [
      ["| T (task, owner/AFK) |", (line) => line.replace(/ · T42 \(#392\) .*(?= \| — \|$)/, "")],
      ...W2_BLOCKS.map((block): readonly [string, Restore] => {
        const key = `| [${block}](./blocks/${block}.md) |`;
        return [key, restoreGlance(key, block, 4, 5)];
      }),
    ],
    newLines: [],
  },
  [ADR_INDEX]: {
    edits: [
      [
        "Reserved numbers:",
        swap([
          ["0001–0028 are allocated", "0001–0026 are allocated"],
          [
            " The W2 board takes 0027 for permanent Inbox-address reservation (DS-188). It also takes 0028 for DZ-93, which DS-192 applies. It amends ADR 0005 D4 as a new record because 0005 has a `Landed:` line (ADR 0010 D6), and 0005 carries `Amended by: 0028`.",
            "",
          ],
          ["**0029 is the next free number**", "**0027 is the next free number**"],
        ]),
      ],
    ],
    newLines: ["| [0027](./0027-", "| [0028](./0028-"],
  },
  [PRIVACY]: { edits: [], newLines: [RESERVATION_ROW] },
  [GLOSSARY]: {
    edits: [["| **Inbox address** |", swap([[` ${GLOSSARY_SENTENCE}`, ""]])]],
    newLines: [],
  },
  [CONTEXT_MAP]: {
    edits: [["| **Access** (identity & tenancy) |", swap([[ACCESS_SENTENCE, ACCESS_TARGET]])]],
    newLines: [],
  },
  [EVENTS]: {
    edits: [
      ["| `space.created` |", swap([["| — (Base currency", "| `inboxSlug` (Base currency"]])],
      [
        "| `inbox.address_rotated` |",
        swap([[" · B19 | `rotatedAt` |", " · B19 | `oldSlugHash`, `rotatedAt` |"]]),
      ],
    ],
    newLines: [],
  },
  ...Object.fromEntries(
    W2_BLOCKS.map((block) => [
      briefPath(block),
      { edits: [["| milestone `", restoreGlance("| milestone `", block, 5, 6)]], newLines: [] },
    ]),
  ),
};

function checkRule(path: string, rule: FileRule, base: string, current: string): string[] {
  const problems: string[] = [];
  const { added, removed } = lineDiff(base, current);
  const pool = [...removed];
  const seen = new Map<string, number>();
  for (const line of added) {
    const fresh = rule.newLines.find((prefix) => line.startsWith(prefix));
    if (fresh !== undefined) {
      seen.set(fresh, (seen.get(fresh) ?? 0) + 1);
      continue;
    }
    const edit = rule.edits.find(([prefix]) => line.startsWith(prefix));
    const restored = edit === undefined ? undefined : edit[1](line, base);
    const at = restored === undefined ? -1 : pool.indexOf(restored);
    if (at === -1)
      problems.push(
        `${path} adds or changes a line beyond its allowed edits: ${line.slice(0, 120)}`,
      );
    else pool.splice(at, 1);
  }
  for (const prefix of rule.newLines) {
    if (seen.get(prefix) !== 1) problems.push(`${path} does not add exactly one line "${prefix}…"`);
  }
  for (const line of pool)
    problems.push(`${path} drops a line it must keep: ${line.slice(0, 120)}`);
  return problems;
}

const GLANCE_KEPT = ["Issues", "ADRs", "Contexts", "Wave · lane", "Estimate", "Status"] as const;
const LEDGER_KEPT = ["Block", "Title", "Wave·lane", "Estimate (sessions)", "Status"] as const;

function keptCells(text: string, heading: RegExp, columns: readonly string[], where: string) {
  const table = findTable(sectionAt(text, heading, where).lines, columns, where);
  return table.rows.map((row) => columns.map((column) => cell(table, row, column, where)));
}

function checkPreserved({ current, base }: RecordInput): string[] {
  const problems: string[] = [];
  for (const [path, rule] of Object.entries(RULES)) {
    const before = base.get(path);
    const after = current.get(path);
    if (before === undefined || after === undefined) {
      problems.push(`${path} is missing at the base or in the candidate`);
      continue;
    }
    problems.push(...checkRule(path, rule, before, after));
  }
  const adrs = (texts: Texts) => [...texts.keys()].filter((path) => ADR_FILE.test(path));
  const allocated = /Reserved numbers: 0001–(\d{4}) are allocated/.exec(base.get(ADR_INDEX) ?? "");
  if (adrs(base).length !== Number(allocated?.[1])) {
    problems.push(
      `the control read ${adrs(base).length} base ADRs, not the ${allocated?.[1]} that the base index allocates`,
    );
  }
  for (const path of adrs(base)) {
    if (path !== ADR_0005 && current.get(path) !== base.get(path)) {
      problems.push(`${path} changed or is gone`);
    }
  }
  for (const path of adrs(current)) {
    if (!base.has(path) && path !== ADR_0027 && path !== ADR_0028) {
      problems.push(`${path} is an ADR that this PR does not hold`);
    }
  }
  const amended = (current.get(ADR_0005) ?? "")
    .split("\n")
    .filter((line) => !line.startsWith("- **Amended by:** 0028 "))
    .join("\n");
  if (amended !== base.get(ADR_0005)) {
    problems.push(`${ADR_0005} changes more than one Amended by line for 0028`);
  }
  try {
    const ledger = (text: string) =>
      keptCells(text, /^## 5\. Block ledger$/, LEDGER_KEPT, `${PROGRAMME} §5`);
    if (
      JSON.stringify(ledger(current.get(PROGRAMME) ?? "")) !==
      JSON.stringify(ledger(base.get(PROGRAMME) ?? ""))
    ) {
      problems.push(`${PROGRAMME} §5 changes a Block, Title, wave, estimate or status cell`);
    }
    for (const block of W2_BLOCKS) {
      const path = briefPath(block);
      const glance = (text: string) => keptCells(text, /^## At a glance$/, GLANCE_KEPT, path);
      if (
        JSON.stringify(glance(current.get(path) ?? "")) !==
        JSON.stringify(glance(base.get(path) ?? ""))
      ) {
        problems.push(`${path} changes an At a glance cell other than Depends on and Unblocks`);
      }
    }
  } catch (error) {
    problems.push(error instanceof Error ? error.message : String(error));
  }
  return problems;
}

const CHECKS: readonly (readonly [ControlId, (input: RecordInput) => readonly string[]])[] = [
  ["records-adr-0027", ({ current }) => checkAdr(ADR_0027_SPEC, current)],
  ["records-adr-0028", ({ current }) => checkAdr(ADR_0028_SPEC, current)],
  ["records-amendment", checkAmendment],
  ["records-decisions", checkDecisions],
  ["records-tickets", checkTickets],
  ["records-edges", checkEdges],
  ["records-address-rows", checkAddressRows],
  ["records-preserve", checkPreserved],
];

export function inspectRecords(input: RecordInput): Diagnostics {
  return CHECKS.flatMap(([control, check]) =>
    check(input).map((problem) => ({ control, problem })),
  );
}

function readCurrent(path: string): string | undefined {
  const full = join(ROOT, path);
  return existsSync(full) ? readFileSync(full, "utf8") : undefined;
}

export function readRecordInput(): RecordInput {
  const git = (args: readonly string[]) =>
    execFileSync("git", ["-C", ROOT, ...args], { encoding: "utf8", maxBuffer: 1 << 26 });
  const isAdr = (path: string) => ADR_FILE.test(path);
  const baseAdrs = git(["ls-tree", "--name-only", BASE, "docs/adr/"]).split("\n").filter(isAdr);
  const currentAdrs = readdirSync(join(ROOT, "docs/adr"))
    .map((name) => `docs/adr/${name}`)
    .filter(isAdr);
  const paths = [...new Set([...PATHS, ...baseAdrs, ...currentAdrs])];
  const listed = new Set(git(["ls-tree", "-r", "--name-only", BASE, "--", ...paths]).split("\n"));
  const readBase = (path: string) =>
    listed.has(path) ? git(["show", `${BASE}:${path}`]) : undefined;
  const texts = (read: (path: string) => string | undefined): Texts =>
    new Map(
      paths.flatMap((path) => {
        const text = read(path);
        return text === undefined ? [] : [[path, text] as const];
      }),
    );
  return { current: texts(readCurrent), base: texts(readBase) };
}

if (import.meta.main) {
  const findings = inspectRecords(readRecordInput());
  for (const [control, marker] of Object.entries(CONTROLS)) {
    const own = findings.filter((finding) => finding.control === control);
    console.log(`${marker} ${own.length === 0 ? "pass" : `fail (${own.length})`}`);
    for (const finding of own) console.log(`  ${finding.problem}`);
  }
  process.exitCode = findings.length === 0 ? 0 : 1;
}
