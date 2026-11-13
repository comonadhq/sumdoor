import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { cell, findTable, sectionAt } from "../../tooling/markdown";

const BASE = "71e73e76335475fd6913a81ad2a0cd0486eb1cb8";
const ROOT = resolve(import.meta.dir, "../..");

const CONTROLS = {
  "records-adr-0027": "[control:records-adr-0027]",
  "records-preserve": "[control:records-preserve]",
} as const;

type ControlId = keyof typeof CONTROLS;
export type Texts = ReadonlyMap<string, string>;
export type RecordInput = { readonly current: Texts; readonly base: Texts };
export type Finding = { readonly control: ControlId; readonly problem: string };
export type Diagnostics = readonly Finding[];

const ADR_0005 =
  "docs/adr/0005-trigger-jobs-over-api-services-one-migration-runner-per-runtime-secrets.md";
const ADR_0027 = "docs/adr/0027-inbox-addresses-remain-reserved-after-retirement.md";
const ADR_INDEX = "docs/adr/README.md";
const LOG = "docs/product/decision-log.md";
const PROGRAMME = "docs/product/programme.md";
const PRIVACY = "docs/PRIVACY.md";
const GLOSSARY = "docs/product/glossary.md";
const CONTEXT_MAP = "docs/product/domain/context-map.md";
const EVENTS = "docs/product/domain/events.md";
const SPACES_SQL = "packages/supabase/supabase/schemas/04_spaces.sql";
const PERSONAS_SQL = "packages/supabase/supabase/tests/personas.test.sql";
const W2_BLOCKS = ["B14", "B15", "B16", "B17", "B18", "B19"] as const;
const briefPath = (block: string) => `docs/product/blocks/${block}.md`;

const UNCHANGED_ADRS = [
  "docs/adr/0001-nech-is-original-code-with-no-upstream.md",
  "docs/adr/0009-rls-first-ladder-private-schema-roles-superadmin.md",
  "docs/adr/0010-adr-process.md",
  "docs/adr/0022-every-table-declares-its-retention-and-a-space-leaves-through-one-erasure-saga.md",
] as const;

export const PATHS: readonly string[] = [
  ADR_0005,
  ADR_0027,
  ADR_INDEX,
  LOG,
  PROGRAMME,
  PRIVACY,
  GLOSSARY,
  CONTEXT_MAP,
  EVENTS,
  SPACES_SQL,
  PERSONAS_SQL,
  ...UNCHANGED_ADRS,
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
  ],
  indexRow:
    "| [0027](./0027-inbox-addresses-remain-reserved-after-retirement.md) | Inbox addresses remain reserved after retirement without a Space or email link | Proposed | B19 | Access · Inbox & Documents |",
};

const FORBIDDEN_IN_ADR = ["formal/w2-briefs", "will be tested", "behavior"] as const;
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

function removedLines(base: string, current: string): readonly string[] {
  const kept = new Set(current.split("\n"));
  return base.split("\n").filter((line) => !kept.has(line));
}

const MAY_CHANGE: Readonly<Record<string, readonly string[]>> = {
  [LOG]: ["**What:** every product and programme decision", "Status values:", "Rows DZ-73…DZ-84"],
  [PROGRAMME]: [
    "| T (task, owner/AFK) |",
    ...W2_BLOCKS.map((block) => `| [${block}](./blocks/${block}.md) |`),
  ],
  [ADR_INDEX]: ["Reserved numbers:"],
  [PRIVACY]: [],
  [GLOSSARY]: ["| **Inbox address** |"],
  [CONTEXT_MAP]: ["| **Access** (identity & tenancy) |"],
  [EVENTS]: ["| `space.created` |", "| `inbox.address_rotated` |"],
  ...Object.fromEntries(W2_BLOCKS.map((block) => [briefPath(block), ["| milestone `"]])),
};

const GLANCE_KEPT = ["Issues", "ADRs", "Contexts", "Wave · lane", "Estimate", "Status"] as const;
const LEDGER_KEPT = ["Block", "Title", "Wave·lane", "Estimate (sessions)", "Status"] as const;

function keptCells(text: string, heading: RegExp, columns: readonly string[], where: string) {
  const table = findTable(sectionAt(text, heading, where).lines, columns, where);
  return table.rows.map((row) => columns.map((column) => cell(table, row, column, where)));
}

function checkPreserved({ current, base }: RecordInput): string[] {
  const problems: string[] = [];
  for (const [path, allowed] of Object.entries(MAY_CHANGE)) {
    const before = base.get(path);
    const after = current.get(path);
    if (before === undefined || after === undefined) {
      problems.push(`${path} is missing at the base or in the candidate`);
      continue;
    }
    for (const line of removedLines(before, after)) {
      if (!allowed.some((prefix) => line.startsWith(prefix))) {
        problems.push(`${path} changes or drops a line it must keep: ${line.slice(0, 120)}`);
      }
    }
  }
  for (const path of UNCHANGED_ADRS) {
    if (current.get(path) !== base.get(path)) problems.push(`${path} changed`);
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

const git = (args: readonly string[]) =>
  execFileSync("git", ["-C", ROOT, ...args], { encoding: "utf8", maxBuffer: 1 << 26 });

const BASE_PATHS = new Set(git(["ls-tree", "-r", "--name-only", BASE, "--", ...PATHS]).split("\n"));

function readBase(path: string): string | undefined {
  return BASE_PATHS.has(path) ? git(["show", `${BASE}:${path}`]) : undefined;
}

if (import.meta.main) {
  const texts = (read: (path: string) => string | undefined): Texts =>
    new Map(
      PATHS.flatMap((path) => {
        const text = read(path);
        return text === undefined ? [] : [[path, text] as const];
      }),
    );
  const findings = inspectRecords({ current: texts(readCurrent), base: texts(readBase) });
  for (const [control, marker] of Object.entries(CONTROLS)) {
    const own = findings.filter((finding) => finding.control === control);
    console.log(`${marker} ${own.length === 0 ? "pass" : `fail (${own.length})`}`);
    for (const finding of own) console.log(`  ${finding.problem}`);
  }
  process.exitCode = findings.length === 0 ? 0 : 1;
}
