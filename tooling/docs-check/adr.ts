import { isCalendarDate } from "../forecast/calendar";
import { cell, findTable, prose, sectionAt } from "../markdown";
import { DECISION_LOG, zeroDecisions } from "./decision-log";
import { isDocs } from "./forbidden-words";
import type { Docs } from "./read";

const ADR_INDEX = "docs/adr/README.md";
const ADR_FILE = /^docs\/adr\/(\d{4})-[a-z0-9-]+\.md$/;
const FIELD = /^- \*\*([^*]+):\*\* (\S.*)$/;
const DATE = String.raw`\d{4}-\d{2}-\d{2}`;
const BLOCK = String.raw`B\d{2}[a-z]?`;

// Source: ADR 0010 D2 (the order), D6 (Amends, Supersedes, Amended by and Superseded by) and
const ORDER: readonly (readonly string[])[] = [
  ["Status"],
  ["Date"],
  ["Deciders"],
  ["Implements"],
  ["Amends", "Supersedes"],
  ["Amended", "Amended by", "Superseded by"],
  ["Builds on"],
  ["Needs"],
  ["Landed"],
  ["Context"],
];
const REPEATABLE = ["Amended", "Amended by"];
const REQUIRED = ["Status", "Date", "Deciders", "Implements", "Context"];

type Field = { name: string; value: string; line: number };
type Adr = { path: string; number: string; text: string; fields: Field[]; decisions: Set<number> };

function adrsOf(docs: Docs): Adr[] {
  const adrs: Adr[] = [];
  for (const [path, text] of docs) {
    const number = ADR_FILE.exec(path)?.[1];
    if (number === undefined) continue;
    const lines = text.split("\n");
    const structure = prose(text).split("\n");
    const end = structure.findIndex((line) => line.startsWith("## "));
    const fields: Field[] = [];
    lines.slice(1, end === -1 ? lines.length : end).forEach((line, index) => {
      if (structure[index + 1]?.startsWith("- ") !== true) return;
      const match = FIELD.exec(line);
      if (match !== null)
        fields.push({ name: match[1] ?? "", value: match[2] ?? "", line: index + 2 });
      else if (line.startsWith("- ")) fields.push({ name: "", value: line, line: index + 2 });
    });
    const decisions = new Set<number>();
    for (const line of structure) {
      const decision = /^### D(\d+) — /.exec(line)?.[1];
      if (decision !== undefined) decisions.add(Number(decision));
    }
    adrs.push({ path, number, text, fields, decisions });
  }
  return adrs.sort((a, b) => a.path.localeCompare(b.path));
}

function field(adr: Adr, name: string): Field | undefined {
  return adr.fields.find((candidate) => candidate.name === name);
}

function indexValuesOf(status: string): { status: string; lands: string } | null {
  const proposed = new RegExp(String.raw`^Proposed · lands (${BLOCK}|W\d spine)\b`).exec(status);
  if (proposed !== null) return { status: "Proposed", lands: proposed[1] ?? "" };
  const accepted = new RegExp(String.raw`^Accepted · (${BLOCK}|docs PR)\b`).exec(status);
  if (accepted !== null) return { status: `Accepted · ${accepted[1]}`, lands: accepted[1] ?? "" };
  const superseded = /^Superseded by (\d{4})$/.exec(status);
  if (superseded !== null) return { status: `Superseded by ${superseded[1]}`, lands: "" };
  return null;
}

export function checkIndex(docs: Docs): string[] {
  const text = docs.get(ADR_INDEX);
  if (text === undefined) return [`${ADR_INDEX}: the file is missing`];
  const columns = ["#", "Claim", "Status", "Lands", "Contexts"];
  let found: { offset: number; table: ReturnType<typeof findTable> };
  try {
    const { offset, lines } = sectionAt(text, /^## Index$/, ADR_INDEX);
    found = { offset, table: findTable(lines, columns, ADR_INDEX) };
  } catch (error) {
    return [error instanceof Error ? error.message : String(error)];
  }
  const { offset, table } = found;
  const adrs = adrsOf(docs);
  const problems: string[] = [];
  for (const path of docs.keys()) {
    if (path.startsWith("docs/adr/") && path !== ADR_INDEX && !ADR_FILE.test(path)) {
      problems.push(`${path}:1: is neither the index nor an NNNN-<claim>.md record`);
    }
  }
  const rowed = new Map<string, number>();
  for (const row of table.rows) {
    const line = offset + row.index + 1;
    const red = (sentence: string) => problems.push(`${ADR_INDEX}:${line}: ${sentence}`);
    const link = cell(table, row, "#", ADR_INDEX);
    const match = /^\[(\d{4})\]\(\.\/((\d{4})-[a-z0-9-]+\.md)\)$/.exec(link);
    if (match === null || match[1] !== match[3]) {
      red(`"${link}" is not [NNNN](./NNNN-<claim>.md)`);
      continue;
    }
    const path = `docs/adr/${match[2]}`;
    const first = rowed.get(path);
    if (first !== undefined) red(`${match[1]} repeats the row of line ${first}`);
    rowed.set(path, line);
    const adr = adrs.find((candidate) => candidate.path === path);
    if (adr === undefined) {
      red(`the row for ${match[1]} links ./${match[2]}, which is not a file`);
      continue;
    }
    const status = field(adr, "Status");
    const expected = status === undefined ? null : indexValuesOf(status.value);
    if (expected === null) continue;
    const rowStatus = cell(table, row, "Status", ADR_INDEX);
    if (rowStatus !== expected.status) {
      red(`${adr.number}'s Status is "${rowStatus}" here and "${expected.status}" in its header`);
    }
    const lands = cell(table, row, "Lands", ADR_INDEX);
    if (expected.lands !== "" && lands !== expected.lands) {
      red(`${adr.number}'s Lands is "${lands}" here and "${expected.lands}" in its header`);
    }
  }
  for (const adr of adrs) {
    if (!rowed.has(adr.path)) problems.push(`${adr.path}:1: has no row in ${ADR_INDEX}'s Index`);
  }
  const highest = adrs.at(-1)?.number ?? "0000";
  const next = String(Number(highest) + 1).padStart(4, "0");
  const declarations = prose(text);
  const allocated = /Reserved numbers: 0001–(\d{4}) are allocated/.exec(declarations)?.[1];
  const free = /\*\*(\d{4}) is the next free number\*\*/.exec(declarations)?.[1];
  if (allocated !== highest || free !== next) {
    problems.push(
      `${ADR_INDEX}: the Reserved numbers sentence must say "0001–${highest} are allocated" and "**${next} is the next free number**"`,
    );
  }
  return problems;
}

type Clause = { form: string; block: string; text: string };

function clausesOf(landed: string): Clause[] {
  const opens = [
    ...landed.matchAll(new RegExp(`(?:^|; )((?:none yet|in part) · )?(${BLOCK}) — `, "g")),
  ];
  return opens.map((open, at) => ({
    form: open[1] ?? "",
    block: open[2] ?? "",
    text: landed.slice(open.index, opens[at + 1]?.index ?? landed.length),
  }));
}

function firstMerge(docs: Docs, block: string): { session: string; date: string } | null {
  let first: { session: string; date: string } | null = null;
  const file = `docs/product/blocks/${block}.md`;
  const text = prose(docs.get(file) ?? "");
  if (!/^## Session log$/m.test(text)) return null;
  const brief = sectionAt(text, /^## Session log$/, file).lines.join("\n");
  for (const row of brief.matchAll(
    new RegExp(String.raw`^### (S\S+) — .* · merged (${DATE})$`, "gm"),
  )) {
    const date = row[2] ?? "";
    if (first === null || date < first.date) first = { session: row[1] ?? "", date };
  }
  return first;
}

function landingDate(docs: Docs, landed: string): { block: string; date: string } | null {
  let earliest: { block: string; date: string } | null = null;
  for (const { block } of clausesOf(landed)) {
    const merge = firstMerge(docs, block);
    if (merge !== null && (earliest === null || merge.date < earliest.date)) {
      earliest = { block, date: merge.date };
    }
  }
  return earliest;
}

function checkHeader(adr: Adr, docs: Docs, zero: ReadonlySet<number>): string[] {
  const problems: string[] = [];
  const red = (line: number, sentence: string) => problems.push(`${adr.path}:${line}: ${sentence}`);
  if (!new RegExp(`^# ${adr.number} — \\S`).test(adr.text.split("\n")[0] ?? "")) {
    red(1, `the title does not open with "# ${adr.number} — "`);
  }
  let rank = -1;
  let previous = "";
  const seen = new Set<string>();
  for (const { name, value, line } of adr.fields) {
    const at = ORDER.findIndex((group) => group.includes(name));
    if (at === -1) {
      red(
        line,
        name === ""
          ? `"${value}" is not a header field`
          : `"${name}" is not a header field of ADR 0010 D2`,
      );
      continue;
    }
    if (seen.has(name) && !REPEATABLE.includes(name)) red(line, `the header repeats "${name}"`);
    seen.add(name);
    if (at < rank) red(line, `"${name}" follows "${previous}", and ADR 0010 D2 puts it before`);
    else {
      rank = at;
      previous = name;
    }
  }
  for (const name of REQUIRED) {
    if (!seen.has(name)) red(1, `the header has no "${name}" field`);
  }
  const status = field(adr, "Status");
  if (status !== undefined && indexValuesOf(status.value) === null) {
    red(status.line, `Status "${status.value}" is none of ADR 0010 D2's forms`);
  }
  const date = field(adr, "Date");
  if (
    date !== undefined &&
    !(new RegExp(`^${DATE}$`).test(date.value) && isCalendarDate(date.value))
  ) {
    red(date.line, `Date "${date.value}" is not a YYYY-MM-DD date`);
  }
  const landed = field(adr, "Landed");
  if (landed !== undefined) {
    const form = new RegExp(String.raw`^(none yet · |in part · )?${BLOCK} — \S`).exec(landed.value);
    const accepted = status?.value.startsWith("Accepted · ") === true;
    if (form === null || (form[1] === undefined && !accepted)) {
      red(
        landed.line,
        'Landed opens with neither "none yet · B<nn> — " nor "in part · B<nn> — " (a bare "B<nn> — " only on an Accepted record)',
      );
    }
    for (const clause of clausesOf(landed.value)) {
      if (clause.form === "in part · " && !/§D\d+/.test(clause.text)) {
        red(landed.line, 'the "in part" Landed clause names no §Dn (ADR 0010 D5)');
      }
    }
  }
  const landing = landed === undefined ? null : landingDate(docs, landed.value);
  for (const amended of adr.fields.filter((candidate) => candidate.name === "Amended")) {
    const entry = new RegExp(String.raw`^(${DATE}) by (DZ-\d+(?:(?:/| and |, )DZ-\d+)*) — \S`);
    for (const text of amended.value.split(new RegExp(`; (?=${DATE} by )`))) {
      const match = entry.exec(text);
      if (match === null) {
        red(
          amended.line,
          `the Amended entry "${text.slice(0, 40)}…" is not "<date> by DZ-<n> — <what>"`,
        );
        continue;
      }
      const on = match[1] ?? "";
      if (!isCalendarDate(on)) {
        red(amended.line, `Amended date "${on}" is not a YYYY-MM-DD date`);
        continue;
      }
      for (const id of (match[2] ?? "").matchAll(/DZ-(\d+)/g)) {
        if (!zero.has(Number(id[1]))) {
          red(
            amended.line,
            `the Amended entry of ${on} cites DZ-${id[1]}, which is no row of ${DECISION_LOG} §1`,
          );
        }
      }
      if (landing !== null && on > landing.date) {
        red(
          amended.line,
          `the Amended entry of ${on} is dated after ${landing.block}'s first merge on ${landing.date}: ADR 0010 D6 rewrites only an unbuilt record`,
        );
      }
    }
  }
  return problems;
}

export function checkHeaders(docs: Docs): string[] {
  const { rows } = zeroDecisions(docs.get(DECISION_LOG) ?? "");
  return adrsOf(docs).flatMap((adr) => checkHeader(adr, docs, rows));
}

export function checkLanded(docs: Docs): string[] {
  const problems: string[] = [];
  for (const adr of adrsOf(docs)) {
    const landed = field(adr, "Landed");
    const clauses = landed === undefined ? [] : clausesOf(landed.value);
    for (const { form, block, text } of clauses) {
      if (landed !== undefined && form === "none yet · " && !text.includes(`${block}/S`)) {
        problems.push(
          `${adr.path}:${landed.line}: the "none yet · ${block}" clause names no ${block}/S<n> it vouches for (ADR 0010 D5)`,
        );
      }
    }
    const status = field(adr, "Status");
    const lands = status === undefined ? null : indexValuesOf(status.value);
    if (status === undefined || lands?.status !== "Proposed") continue;
    const merge = firstMerge(docs, lands.lands);
    if (merge !== null && !clauses.some(({ block }) => block === lands.lands)) {
      problems.push(
        `${adr.path}:${status.line}: lands ${lands.lands}, whose ${merge.session} merged on ${merge.date}, and no Landed clause names ${lands.lands} (ADR 0010 D5)`,
      );
    }
  }
  return problems;
}

const ADR_CITE = /\bADR (\d{4})(?: D(\d+)(?:–D(\d+))?)?/g;
const SECTION_CITE = /§D(\d+)(?:–§?D(\d+))?/g;

function decisionRange(first: string | undefined, last: string | undefined) {
  const start = Number(first);
  const end = Number(last ?? first);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end) return null;
  return { start, end };
}

export function checkCitations(docs: Docs): string[] {
  const log = docs.get(DECISION_LOG);
  const { rows, planEnd } = zeroDecisions(log ?? "");
  const problems: string[] = [];
  if (planEnd === null) {
    problems.push(`${DECISION_LOG}: §1 does not say "the plan table ends at \`D<n>\`"`);
  }
  const adrs = adrsOf(docs);
  for (const [path, text] of docs) {
    if (!isDocs(path)) continue;
    const own = adrs.find((adr) => adr.path === path);
    prose(text)
      .split("\n")
      .forEach((line, index) => {
        const red = (sentence: string) => problems.push(`${path}:${index + 1}: ${sentence}`);
        for (const match of line.matchAll(ADR_CITE)) {
          const cited = adrs.find((adr) => adr.number === match[1]);
          if (cited === undefined) {
            red(`ADR ${match[1]} has no file in docs/adr`);
            continue;
          }
          if (match[2] === undefined) continue;
          const range = decisionRange(match[2], match[3]);
          if (range === null) {
            red(`${match[0]} is not an ascending range of safe decision numbers`);
            continue;
          }
          for (let decision = range.start; decision <= range.end; decision += 1) {
            if (!cited.decisions.has(decision)) {
              red(
                `ADR ${match[1]} D${decision} has no "### D${decision}" heading in ${cited.path}`,
              );
              break;
            }
          }
        }
        if (own !== undefined) {
          for (const match of line.matchAll(SECTION_CITE)) {
            const range = decisionRange(match[1], match[2]);
            if (range === null) {
              red(`${match[0]} is not an ascending range of safe decision numbers`);
              continue;
            }
            for (let decision = range.start; decision <= range.end; decision += 1) {
              if (!own.decisions.has(decision)) {
                red(`§D${decision} has no "### D${decision}" heading in this file`);
                break;
              }
            }
          }
        }
        const references = own === undefined ? line : line.replace(/^### D\d+ — /, "");
        const bare = references
          .replace(ADR_CITE, (cite) => " ".repeat(cite.length))
          .replace(SECTION_CITE, (cite) => " ".repeat(cite.length));
        for (const match of bare.matchAll(/(?<![§\w-])D(\d+)(?:–D(\d+))?(?![\w-])/g)) {
          if (planEnd === null) continue;
          const range = decisionRange(match[1], match[2]);
          if (range === null) {
            red(`${match[0]} is not an ascending range of safe decision numbers`);
            continue;
          }
          for (let decision = range.start; decision <= range.end; decision += 1) {
            if (!(decision <= planEnd && rows.has(decision))) {
              red(
                `D${decision} is not a plan decision of ${DECISION_LOG} §1, whose plan table ends at D${planEnd}`,
              );
              break;
            }
          }
        }
      });
  }
  return problems;
}
