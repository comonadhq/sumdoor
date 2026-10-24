import { cell, findTable, sectionAt } from "../markdown";
import type { Docs } from "./read";

export const DECISION_LOG = "docs/product/decision-log.md";
const COLUMNS = ["#", "Decision", "Date", "Decided by", "Recorded in", "Lands"] as const;
// Source: the decision log's header, "Deciders: **owner** … **owner (delegated)**".
const ZERO_DECIDERS = ["owner", "owner via grilling", "evidence", "owner (delegated)"] as const;
const ZERO_HEADING = /^## 1\. /;
// Source: decision-log.md §6, "Rows DS-81…DS-100 are the board's own", and pending/README.md, Id blocks.
const DS_DECIDER = /^(?:session (?:B\d{2}[a-z]?\/S\d+[a-z]?|S0 — [^()]+?)|board)(?: \([^()]+\))?$/;

type Part = {
  heading: RegExp;
  name: string;
  prefix: "DZ" | "DS";
  decider: (value: string) => boolean;
  deciders: string;
  gapFree: boolean;
};

const PARTS: readonly Part[] = [
  {
    heading: ZERO_HEADING,
    name: "§1",
    prefix: "DZ",
    decider: (value) => ZERO_DECIDERS.some((decider) => decider === value),
    deciders: ZERO_DECIDERS.map((decider) => `"${decider}"`).join(", "),
    gapFree: true,
  },
  {
    heading: /^## 6\. /,
    name: "§6",
    prefix: "DS",
    decider: (value) => DS_DECIDER.test(value),
    deciders:
      '"session B<nn>/S<n>", "session S0 — <slug>" or "board", with an optional parenthesis',
    gapFree: false,
  },
];

/** The numbers of the DZ rows of §1 and the last plan decision, from "the plan table ends at `D<n>`". */
export function zeroDecisions(text: string): { rows: ReadonlySet<number>; planEnd: number | null } {
  const { lines } = sectionAt(text, ZERO_HEADING, DECISION_LOG);
  const rows = new Set<number>();
  for (const line of lines) {
    const id = /^\| DZ-(\d+) \|/.exec(line)?.[1];
    if (id !== undefined) rows.add(Number(id));
  }
  const end = /the plan table ends at `D(\d+)`/.exec(lines.join("\n"))?.[1];
  return { rows, planEnd: end === undefined ? null : Number(end) };
}

function resolves(name: string, files: readonly string[]): boolean {
  return files.some((file) => file === name || file.endsWith(`/${name}`));
}

function checkPart(text: string, part: Part, files: readonly string[]): string[] {
  const where = `${DECISION_LOG} ${part.name}`;
  let found: { offset: number; table: ReturnType<typeof findTable> };
  try {
    const { offset, lines } = sectionAt(text, part.heading, where);
    found = { offset, table: findTable(lines, COLUMNS, where) };
  } catch (error) {
    return [error instanceof Error ? error.message : String(error)];
  }
  const { offset, table } = found;
  const problems: string[] = [];
  const seen = new Map<number, number>();
  let previous: number | null = null;
  for (const row of table.rows) {
    const line = offset + row.index + 1;
    const red = (sentence: string) => problems.push(`${DECISION_LOG}:${line}: ${sentence}`);
    const idCell = cell(table, row, "#", where);
    const number = new RegExp(`^${part.prefix}-(\\d+)$`).exec(idCell)?.[1];
    const label = number === undefined ? `"${idCell}"` : `${part.prefix}-${number}`;
    if (number === undefined) {
      red(`"${idCell}" is not a ${part.prefix}-<n> id`);
    } else {
      const id = Number(number);
      const first = seen.get(id);
      if (first !== undefined) red(`${label} repeats the id of line ${first}`);
      else seen.set(id, line);
      const expected = previous === null ? 1 : previous + 1;
      if (part.gapFree && first === undefined && id !== expected) {
        red(
          `${label} follows ${previous === null ? "the header" : `${part.prefix}-${previous}`}: the ids skip ${part.prefix}-${expected}`,
        );
      }
      if (!part.gapFree && previous !== null && id <= previous) {
        red(`${label} follows ${part.prefix}-${previous}: the rows are not in id order`);
      }
      previous = Math.max(previous ?? 0, id);
    }
    const decider = cell(table, row, "Decided by", where);
    if (decider === "") red(`${label} has no decider`);
    else if (!part.decider(decider)) {
      red(`${label}'s decider "${decider}" is not ${part.deciders}`);
    }
    const recorded = cell(table, row, "Recorded in", where);
    if (recorded === "") red(`${label} has no Recorded in value`);
    for (const match of recorded.matchAll(/\bADR (\d{4})\b/g)) {
      const adr = match[1] ?? "";
      if (!files.some((file) => file.startsWith(`docs/adr/${adr}-`))) {
        red(`${label}'s Recorded in cites ADR ${adr}, which has no file in docs/adr`);
      }
    }
    for (const match of recorded.matchAll(/(?<![\w./-])([\w./-]+\.md)\b/g)) {
      const name = match[1] ?? "";
      if (!resolves(name, files)) red(`${label}'s Recorded in names ${name}, which is no file`);
    }
    if (cell(table, row, "Lands", where) === "") red(`${label} has no Lands value`);
  }
  if (table.rows.length === 0) problems.push(`${where}: the table has no row`);
  return problems;
}

export function checkDecisionLog(docs: Docs, files: readonly string[]): string[] {
  const text = docs.get(DECISION_LOG);
  if (text === undefined) return [`${DECISION_LOG}: the file is missing`];
  return PARTS.flatMap((part) => checkPart(text, part, files));
}
