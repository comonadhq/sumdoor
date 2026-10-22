import { cell, findTable, sectionAt } from "../markdown";
import { dropParentheses } from "./briefs";
import type { Docs } from "./read";

const PROGRAMME = "docs/product/programme.md";
const CONTEXT_MAP = "docs/product/domain/context-map.md";
const SCHEMAS = "packages/supabase/supabase/schemas/";
const SCHEMA_FILE = /^(\d{2})_[a-z0-9_]+\.sql$/;

type Band = {
  from: number;
  to: number;
  text: string;
  line: number;
  contexts: string[];
  writer: string;
};
type Mirror = { owner: string; text: string; line: number };

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

function bandsOf(text: string): Band[] {
  const where = `${PROGRAMME} §3 rule 3`;
  const { offset, lines } = sectionAt(text, /^## 3\. Coordination rules$/, where);
  const table = findTable(lines, ["Band", "Context", "Tables", "Writer"], where);
  return table.rows.map((row) => {
    const band = cell(table, row, "Band", where);
    const line = offset + row.index + 1;
    const match = /^`(\d{2})(?:–(\d{2}))?`$/.exec(band);
    if (match === null) throw new Error(`${PROGRAMME}:${line}: "${band}" is not a band \`NN–NN\``);
    const head = cell(table, row, "Context", where).split(" — ")[0] ?? "";
    const contexts = head
      .replace(/^Spine: /, "")
      .split(" · ")
      .map((context) => context.trim())
      .filter((context) => context !== "");
    const from = Number(match[1]);
    const writer = cell(table, row, "Writer", where);
    return { from, to: Number(match[2] ?? match[1]), text: band, line, contexts, writer };
  });
}

function mirrorOf(text: string, heading: RegExp, columns: [string, string]): Mirror[] {
  const { offset, lines } = sectionAt(text, heading, CONTEXT_MAP);
  const table = findTable(lines, columns, CONTEXT_MAP);
  return table.rows.map((row) => ({
    owner: dropParentheses(cell(table, row, columns[0], CONTEXT_MAP).replaceAll("**", "")),
    text: dropParentheses(cell(table, row, columns[1], CONTEXT_MAP)),
    line: offset + row.index + 1,
  }));
}

function tokensOf(text: string): { from: number; to: number; text: string }[] {
  return [...text.matchAll(/(in )?`(\d{2})(?:–(\d{2}))?`/g)].flatMap((match) =>
    match[1] === undefined
      ? [{ from: Number(match[2]), to: Number(match[3] ?? match[2]), text: match[0] }]
      : [],
  );
}

function checkMirror(docs: Docs, bands: readonly Band[]): string[] {
  const text = docs.get(CONTEXT_MAP);
  if (text === undefined) return [`${CONTEXT_MAP}: the file is missing`];
  let contexts: Mirror[];
  let lanes: Mirror[];
  try {
    contexts = mirrorOf(text, /^## 1\. The contexts$/, ["Context", "`NN_` band"]);
    lanes = mirrorOf(text, /^## 6\. Lane reservations/, ["Lane", "Schema bands written"]);
  } catch (error) {
    return [error instanceof Error ? error.message : String(error)];
  }
  const problems: string[] = [];
  const inside = (token: { from: number; to: number }, band: Band) =>
    band.from <= token.from && token.to <= band.to;
  for (const band of bands) {
    if (band.contexts.length === 0) {
      problems.push(`${PROGRAMME}:${band.line}: the band ${band.text} names no context`);
    }
    for (const name of band.contexts.filter((context) => context !== "Reserved")) {
      const mirror = contexts.find((context) => context.owner === name);
      if (mirror === undefined) {
        problems.push(
          `${PROGRAMME}:${band.line}: the band ${band.text} names ${name}, which is no context of ${CONTEXT_MAP} §1`,
        );
      } else if (!tokensOf(mirror.text).some((token) => token.text === band.text)) {
        problems.push(
          `${CONTEXT_MAP}:${mirror.line}: ${name}'s \`NN_\` band does not list ${band.text}, which programme.md §3 rule 3 gives it`,
        );
      }
    }
  }
  for (const context of contexts) {
    for (const token of tokensOf(context.text)) {
      const owners = bands.filter((band) => inside(token, band)).flatMap((band) => band.contexts);
      if (!owners.includes(context.owner) && !owners.includes("Reserved")) {
        problems.push(
          `${CONTEXT_MAP}:${context.line}: ${context.owner} lists ${token.text}, which programme.md §3 rule 3 gives to no band of ${context.owner}`,
        );
      }
    }
  }
  for (const lane of lanes) {
    const writes =
      lane.owner === "spine" ? /\bspine\b/ : new RegExp(String.raw`\b${lane.owner}·W\d`);
    for (const token of tokensOf(lane.text)) {
      if (!bands.some((band) => inside(token, band) && writes.test(band.writer))) {
        problems.push(
          `${CONTEXT_MAP}:${lane.line}: lane ${lane.owner} writes ${token.text}, and no band of programme.md §3 rule 3 that holds it names ${lane.owner} as its Writer`,
        );
      }
    }
  }
  return problems;
}

export function checkLaneRanges(docs: Docs, files: readonly string[]): string[] {
  const text = docs.get(PROGRAMME);
  if (text === undefined) return [`${PROGRAMME}: the file is missing`];
  let bands: Band[];
  try {
    bands = bandsOf(text);
  } catch (error) {
    return [error instanceof Error ? error.message : String(error)];
  }
  const problems: string[] = [];
  let next = 0;
  for (const band of bands) {
    const red = (sentence: string) => problems.push(`${PROGRAMME}:${band.line}: ${sentence}`);
    if (band.to < band.from) {
      red(`the band ${band.text} runs backwards`);
      continue;
    }
    if (band.from < next) red(`the band ${band.text} overlaps the band above it`);
    else if (band.from > next) red(`no band holds ${pad(next)}–${pad(band.from - 1)}`);
    next = Math.max(next, band.to + 1);
  }
  if (next <= 99) problems.push(`${PROGRAMME}: no band of §3 rule 3 holds ${pad(next)}–99`);
  problems.push(...checkMirror(docs, bands));
  for (const file of files) {
    if (!file.startsWith(SCHEMAS)) continue;
    const name = file.slice(SCHEMAS.length);
    const number = SCHEMA_FILE.exec(name)?.[1];
    if (number === undefined) {
      problems.push(`${file}:1: is not named NN_<name>.sql (programme.md §3 rule 3)`);
    } else if (!bands.some((band) => band.from <= Number(number) && Number(number) <= band.to)) {
      problems.push(`${file}:1: ${number}_ lies in no band of programme.md §3 rule 3`);
    }
  }
  return problems;
}
