import { workingDaysBetween } from "../forecast/calendar";
import {
  type LedgerRow,
  parseBriefSessions,
  parseDependsOn,
  parseLedger,
  parseSpans,
} from "../forecast/graph";
import { cell, findTable, prose, sectionAt } from "../markdown";
import type { Docs } from "./read";

const PROGRAMME = "docs/product/programme.md";
const SESSIONS = "docs/product/sessions.md";
const BRIEF_FILE = /^docs\/product\/blocks\/(B\d{2}[a-z]?)\.md$/;
const BLOCK = String.raw`B\d{2}[a-z]?`;
const NAME = String.raw`S\d+[a-z]?`;
const LIST = `${NAME}(?:–${NAME})?(?:(?:, | and )${NAME}(?:–${NAME})?)*`;
// Source: B03.md Contracts, "Docs legs (S1)": the sections of a full brief, in this order.
const HEADINGS = [
  { name: "At a glance", pattern: /^## At a glance$/ },
  { name: "Goal", pattern: /^## Goal$/ },
  { name: "Contracts to honour", pattern: /^## Contracts to honour\b/ },
  { name: "Sessions", pattern: /^## Sessions$/ },
  { name: "Open questions", pattern: /^## Open questions$/ },
  { name: "Session log", pattern: /^## Session log$/ },
] as const;
const BULLETS = ["Scope", "Files", "Gate", "Hand-off"] as const;
// Source: programme.md §2 and sessions.md §1 item 2, "at least 5 working days before".
const STUB_LEAD = 5;

type Glance = {
  line: number;
  waveLane: string;
  estimate: string;
  dependsOn: string;
  unblocks: string;
};
type Brief = { block: string; path: string; text: string };
type LedgerCells = Omit<Glance, "line"> & { block: string; line: number };

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function dropParentheses(text: string): string {
  let out = text;
  for (let next = out.replace(/\s*\([^()]*\)/g, ""); next !== out; ) {
    out = next;
    next = out.replace(/\s*\([^()]*\)/g, "");
  }
  return out.replace(/\s+/g, " ").trim();
}

function waveLaneOf(text: string): string {
  return dropParentheses(text).replace(/\s*·\s*/g, "·");
}

function briefsOf(docs: Docs): Brief[] {
  const briefs: Brief[] = [];
  for (const [path, text] of docs) {
    const block = BRIEF_FILE.exec(path)?.[1];
    if (block !== undefined) briefs.push({ block, path, text });
  }
  return briefs.sort((a, b) => a.path.localeCompare(b.path));
}

function glanceOf(brief: Brief): Glance {
  const { offset, lines } = sectionAt(brief.text, /^## At a glance$/, brief.path);
  const columns = ["Wave · lane", "Estimate", "Depends on", "Unblocks"];
  const table = findTable(lines, columns, `${brief.path} At a glance`);
  const [row, extra] = table.rows;
  if (row === undefined || extra !== undefined) {
    throw new Error(`${brief.path}: the At a glance table has ${table.rows.length} rows, not one`);
  }
  const value = (column: string) => cell(table, row, column, brief.path);
  return {
    line: offset + row.index + 1,
    waveLane: value("Wave · lane"),
    estimate: value("Estimate"),
    dependsOn: value("Depends on"),
    unblocks: value("Unblocks"),
  };
}

function ledgerCellsOf(programme: string): LedgerCells[] {
  const where = `${PROGRAMME} §5`;
  const { offset, lines } = sectionAt(programme, /^## 5\. Block ledger$/, where);
  const columns = ["Block", "Wave·lane", "Estimate (sessions)", "Depends on", "Unblocks"];
  const table = findTable(lines, columns, where);
  return table.rows.map((row) => {
    const link = cell(table, row, "Block", where);
    const block = new RegExp(`^\\[(${BLOCK})\\]`).exec(link)?.[1];
    if (block === undefined) throw new Error(`${where}: "${link}" names no block`);
    return {
      block,
      line: offset + row.index + 1,
      waveLane: cell(table, row, "Wave·lane", where),
      estimate: cell(table, row, "Estimate (sessions)", where),
      dependsOn: cell(table, row, "Depends on", where),
      unblocks: cell(table, row, "Unblocks", where),
    };
  });
}

function sessionsOf(brief: Brief | undefined): string[] {
  if (brief === undefined) return [];
  try {
    return parseBriefSessions(brief.block, brief.text);
  } catch {
    return [];
  }
}

export function checkBriefsProgramme(docs: Docs): string[] {
  const programme = docs.get(PROGRAMME);
  if (programme === undefined) return [`${PROGRAMME}: the file is missing`];
  let ledger: LedgerCells[];
  try {
    ledger = ledgerCellsOf(programme);
  } catch (error) {
    return [message(error)];
  }
  const briefs = briefsOf(docs);
  const problems: string[] = [];
  for (const brief of briefs) {
    if (!ledger.some((row) => row.block === brief.block)) {
      problems.push(`${brief.path}:1: ${brief.block} has no row in ${PROGRAMME} §5`);
    }
  }
  for (const row of ledger) {
    const brief = briefs.find((candidate) => candidate.block === row.block);
    if (brief === undefined) {
      problems.push(
        `${PROGRAMME}:${row.line}: §5 lists ${row.block}, which has no brief docs/product/blocks/${row.block}.md`,
      );
      continue;
    }
    let glance: Glance;
    let listed: string[];
    try {
      glance = glanceOf(brief);
      listed = parseBriefSessions(brief.block, brief.text);
    } catch (error) {
      problems.push(message(error));
      continue;
    }
    const red = (sentence: string) => problems.push(`${brief.path}:${glance.line}: ${sentence}`);
    const waveLane = waveLaneOf(glance.waveLane);
    if (waveLane !== waveLaneOf(row.waveLane)) {
      red(`Wave · lane reads "${waveLane}" and §5 reads "${row.waveLane}" (parentheses dropped)`);
    }
    const estimate = /^(≤ ?)?(\d+) [Ss]essions?$/.exec(dropParentheses(glance.estimate));
    if (estimate === null) {
      red(`Estimate "${glance.estimate}" is not "<n> sessions" or "≤<n> sessions"`);
    } else {
      const capped = estimate[1] !== undefined;
      const count = Number(estimate[2]);
      const written = `${capped ? "≤" : ""}${count}`;
      if (written !== row.estimate) {
        red(`Estimate reads "${written}" and §5 reads "${row.estimate}"`);
      }
      if (capped ? listed.length > count : listed.length !== count) {
        red(
          `Estimate reads "${written}" and the Sessions section lists ${listed.length} sessions (a lettered one counts as one)`,
        );
      }
    }
    const dependsOn = dropParentheses(glance.dependsOn);
    if (dependsOn !== dropParentheses(row.dependsOn)) {
      red(`Depends on reads "${dependsOn}" and §5 reads "${row.dependsOn}" (parentheses dropped)`);
    }
    try {
      parseDependsOn(row.block, dropParentheses(row.dependsOn), listed);
    } catch (error) {
      problems.push(`${PROGRAMME}:${row.line}: ${message(error)}`);
    }
  }
  return problems;
}

function stepNamesOf(text: string): Map<number, string> {
  const where = `${SESSIONS} §4`;
  const { lines } = sectionAt(text, /^## 4\. Step order inside a session$/, where);
  const table = findTable(lines, ["Step", "What"], where);
  const names = new Map<number, string>();
  for (const row of table.rows) {
    const step = /^(\d+) (\S.*)$/.exec(cell(table, row, "Step", where));
    if (step === null) throw new Error(`${where}: "${row.text}" opens with no step number`);
    names.set(Number(step[1]), step[2] ?? "");
  }
  return names;
}

function waveStartsOf(programme: string): Map<number, string> {
  const where = `${PROGRAMME} §2`;
  const lines = sectionAt(programme, /^## 2\. Waves × lanes$/, where).lines;
  const window = "Window (forecast start → committed exit)";
  const table = findTable(lines, ["Wave", window], where);
  const starts = new Map<number, string>();
  for (const row of table.rows) {
    const wave = /\bW(\d)\b/.exec(cell(table, row, "Wave", where))?.[1];
    const start = /\d{4}-\d{2}-\d{2}/.exec(cell(table, row, window, where))?.[0];
    if (wave === undefined || start === undefined) {
      throw new Error(`${where}: "${row.text}" names no wave and no start date`);
    }
    starts.set(Number(wave), start);
  }
  return starts;
}

type Heading = { text: string; line: number };

function headingsOf(text: string, level: "## " | "### "): Heading[] {
  const raw = text.split("\n");
  return prose(text)
    .split("\n")
    .flatMap((line, index) =>
      line.startsWith(level) ? [{ text: raw[index] ?? "", line: index + 1 }] : [],
    );
}

function checkSession(
  path: string,
  lines: readonly string[],
  start: number,
  steps: ReadonlyMap<number, string>,
): string[] {
  const head = lines[0] ?? "";
  const name = /^### (\S+)/.exec(head)?.[1] ?? head;
  const problems: string[] = [];
  for (const bullet of BULLETS) {
    if (!lines.some((line) => line.startsWith(`- **${bullet}:**`))) {
      problems.push(`${path}:${start}: ${name} has no "- **${bullet}:**" bullet`);
    }
  }
  let previous: { key: number; id: string } | null = null;
  let boxes = 0;
  lines.forEach((line, index) => {
    const box = /^- \[[ x]\] (.*)$/.exec(line)?.[1];
    if (box === undefined) return;
    boxes += 1;
    const red = (sentence: string) => problems.push(`${path}:${start + index}: ${sentence}`);
    const step = /^(\d+)([a-z]?) (.+?)(?: — |: |$)/.exec(box);
    const number = Number(step?.[1]);
    const expected = steps.get(number);
    if (step === null || expected === undefined) {
      red(`the step "${box}" opens with no step number of ${SESSIONS} §4`);
      return;
    }
    const id = `${step[1]}${step[2]}`;
    if (step[3] !== expected) {
      red(
        `step ${id} is called "${step[3]}", and ${SESSIONS} §4 calls step ${number} "${expected}"`,
      );
    }
    const key = number * 27 + (step[2] === "" ? 0 : (step[2] ?? "a").charCodeAt(0) - 96);
    if (previous !== null && key <= previous.key) {
      red(`step ${id} follows step ${previous.id}: ${SESSIONS} §4 orders the steps 1 to 12`);
    }
    previous = { key, id };
  });
  if (boxes === 0) problems.push(`${path}:${start}: ${name} has no checkbox step`);
  return problems;
}

export function checkBriefShape(docs: Docs, today: string): string[] {
  const programme = docs.get(PROGRAMME);
  const sessions = docs.get(SESSIONS);
  if (programme === undefined) return [`${PROGRAMME}: the file is missing`];
  if (sessions === undefined) return [`${SESSIONS}: the file is missing`];
  let steps: Map<number, string>;
  let starts: Map<number, string>;
  let ledger: LedgerRow[];
  try {
    steps = stepNamesOf(sessions);
    starts = waveStartsOf(programme);
    ledger = parseLedger(programme);
  } catch (error) {
    return [message(error)];
  }
  const problems: string[] = [];
  for (const brief of briefsOf(docs)) {
    const red = (line: number, sentence: string) =>
      problems.push(`${brief.path}:${line}: ${sentence}`);
    const headings = headingsOf(brief.text, "## ");
    const intro = brief.text.split("\n").slice(0, headings[0]?.line ?? 0);
    for (const part of ["What", "Why", "How"]) {
      if (!intro.some((line) => line.includes(`**${part}:**`))) {
        red(1, `the paragraph above the first section has no "**${part}:**"`);
      }
    }
    const lines = brief.text.split("\n");
    const at = (pattern: RegExp) => headings.find((heading) => pattern.test(heading.text));
    const contracts = at(/^## Contracts to honour\b/);
    const sessionsAt = at(/^## Sessions$/);
    const sessionsEnd =
      sessionsAt === undefined
        ? undefined
        : headings.find((candidate) => candidate.line > sessionsAt.line)?.line;
    const sessionHeadings =
      sessionsAt === undefined
        ? []
        : headingsOf(brief.text, "### ").filter(
            (heading) =>
              heading.line > sessionsAt.line &&
              (sessionsEnd === undefined || heading.line < sessionsEnd) &&
              new RegExp(`^### ${NAME}(?:–${NAME})? — `).test(heading.text),
          );
    const stub = contracts === undefined || sessionHeadings.length === 0;
    let rank = 0;
    let previous = "";
    for (const { name, pattern } of HEADINGS) {
      if (stub && name === "Contracts to honour") continue;
      const found = at(pattern);
      if (found === undefined) {
        red(1, `${stub ? "the stub" : "the brief"} has no "## ${name}" section`);
        continue;
      }
      if (found.line < rank) red(found.line, `"## ${name}" comes before "## ${previous}"`);
      else {
        rank = found.line;
        previous = name;
      }
    }
    if (!stub) {
      sessionHeadings.forEach((heading, index) => {
        const end = sessionHeadings[index + 1]?.line ?? sessionsEnd ?? lines.length + 1;
        problems.push(
          ...checkSession(brief.path, lines.slice(heading.line - 1, end - 1), heading.line, steps),
        );
      });
      continue;
    }
    const wave = ledger.find((row) => row.block === brief.block)?.placement.wave;
    if (typeof wave !== "number") continue;
    const start = starts.get(wave);
    if (start === undefined) {
      red(1, `W${wave} has no Window in ${PROGRAMME} §2`);
      continue;
    }
    try {
      const days = workingDaysBetween(today, start);
      if (days <= STUB_LEAD) {
        red(
          1,
          `is a stub, and its wave W${wave} starts on ${start}, ${days} working days after ${today}: the board expands a stub at least ${STUB_LEAD} working days before its wave (programme.md §2)`,
        );
      }
    } catch (error) {
      red(1, message(error));
    }
  }
  return problems;
}

const BLOCK_ENTRY = new RegExp(`^${BLOCK}(?:/${NAME})?$`);
const WAITER_ENTRY = /^(?:M\d|P\d+)$/;

function entriesOf(text: string): string[] {
  const value = dropParentheses(text);
  if (value === "—") return [];
  return value
    .split(/; |, /)
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "");
}

function expand(spans: ReturnType<typeof parseSpans>, listed: readonly string[]): string[] {
  const names: string[] = [];
  for (const { from, to } of spans ?? []) {
    const first = listed.indexOf(from);
    const last = listed.indexOf(to);
    if (first === -1 || last < first) names.push(from === to ? from : `${from}–${to}`);
    else names.push(...listed.slice(first, last + 1));
  }
  return names;
}

/** Each block's inverse edges: the dependant, or `<dependant>/S<k>` when a qualifier on that same reference names S<k>. */
function inverseOf(
  ledger: readonly LedgerCells[],
  briefs: readonly Brief[],
): Map<string, string[]> {
  const inverse = new Map<string, string[]>();
  const item = new RegExp(`^(${BLOCK}(?:/${BLOCK})*)(?:/${NAME})?(?: (?:before|for) (${LIST}))?$`);
  for (const row of ledger) {
    const listed = sessionsOf(briefs.find((brief) => brief.block === row.block));
    const text = dropParentheses(row.dependsOn);
    if (text === "—") continue;
    for (const part of text.split(/; |, /)) {
      const match = item.exec(part.trim());
      if (match === null) continue;
      const gates = match[2] === undefined ? [] : expand(parseSpans(match[2]), listed);
      const entries =
        gates.length === 0 ? [row.block] : gates.map((gate) => `${row.block}/${gate}`);
      for (const on of (match[1] ?? "").split("/")) {
        const list = inverse.get(on) ?? [];
        for (const entry of entries) if (!list.includes(entry)) list.push(entry);
        inverse.set(on, list);
      }
    }
  }
  return inverse;
}

function edge(block: string, entry: string): { dependant: string; named: string } {
  const [dependant = entry, session] = entry.split("/");
  return { dependant, named: session === undefined ? block : `${block} for ${session}` };
}

export function checkDepsSymmetry(docs: Docs): string[] {
  const programme = docs.get(PROGRAMME);
  if (programme === undefined) return [`${PROGRAMME}: the file is missing`];
  let ledger: LedgerCells[];
  try {
    ledger = ledgerCellsOf(programme);
  } catch (error) {
    return [message(error)];
  }
  const briefs = briefsOf(docs);
  const inverse = inverseOf(ledger, briefs);
  const catalogue = programme.split(/^## 6\./m)[1]?.split(/^## /m)[0] ?? "";
  const taskRow = catalogue.split("\n").find((line) => line.startsWith("| T ("));
  const tasks = new Set((taskRow ?? "").match(/\bT\d+\b/g) ?? []);
  const waiter = (entry: string) => WAITER_ENTRY.test(entry) || tasks.has(entry);
  const problems: string[] = [];
  const compare = (where: string, owner: string, block: string, listed: readonly string[]) => {
    const expected = inverse.get(block) ?? [];
    for (const entry of listed.filter((one) => !BLOCK_ENTRY.test(one) && !waiter(one))) {
      problems.push(
        `${where}: ${owner} Unblocks lists "${entry}", which is no block, B<nn>/S<m>, milestone or prototype ticket`,
      );
    }
    for (const entry of listed.filter((one) => BLOCK_ENTRY.test(one))) {
      if (expected.includes(entry)) continue;
      const { dependant, named } = edge(block, entry);
      problems.push(
        `${where}: ${owner} Unblocks lists ${entry}, and ${dependant}'s Depends on does not name ${named}`,
      );
    }
    for (const entry of expected.filter((one) => !listed.includes(one))) {
      const { dependant, named } = edge(block, entry);
      problems.push(
        `${where}: ${dependant}'s Depends on names ${named}, and ${owner} Unblocks does not list ${entry}`,
      );
    }
  };
  const others = (entries: string[]) => entries.filter(waiter);
  for (const row of ledger) {
    const fromLedger = entriesOf(row.unblocks);
    compare(`${PROGRAMME}:${row.line}`, `§5 ${row.block}'s`, row.block, fromLedger);
    const brief = briefs.find((candidate) => candidate.block === row.block);
    if (brief === undefined) continue;
    let glance: Glance;
    try {
      glance = glanceOf(brief);
    } catch (error) {
      problems.push(message(error));
      continue;
    }
    const fromBrief = entriesOf(glance.unblocks);
    const where = `${brief.path}:${glance.line}`;
    compare(where, "the brief's", row.block, fromBrief);
    for (const entry of others(fromBrief).filter((one) => !others(fromLedger).includes(one))) {
      problems.push(`${where}: the brief's Unblocks lists "${entry}", and §5's does not`);
    }
    for (const entry of others(fromLedger).filter((one) => !others(fromBrief).includes(one))) {
      problems.push(`${where}: §5's Unblocks lists "${entry}", and the brief's does not`);
    }
  }
  return problems;
}
