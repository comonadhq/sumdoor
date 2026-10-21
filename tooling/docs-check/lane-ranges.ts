import { cell, findTable, sectionAt } from "../markdown";
import type { Docs } from "./read";

const PROGRAMME = "docs/product/programme.md";
const SCHEMAS = "packages/supabase/supabase/schemas/";
const SCHEMA_FILE = /^(\d{2})_[a-z0-9_]+\.sql$/;

type Band = { from: number; to: number; text: string; line: number };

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
    const from = Number(match[1]);
    return { from, to: Number(match[2] ?? match[1]), text: band, line };
  });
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
