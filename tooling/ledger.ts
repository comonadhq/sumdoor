import { execFileSync } from "node:child_process";
import type { Docs } from "./docs-check/read";
import { londonDate } from "./forecast/calendar";
import { ledgerBlocks, parseGraph } from "./forecast/graph";
import { mergedSubjects } from "./forecast/samples";
import { prose, sectionAt } from "./markdown";
import { gitEnv } from "./never-name";

export type Commit = { committed: string; subject: string };

const PROGRAMME = "docs/product/programme.md";
const BRIEF_FILE = /^docs\/product\/blocks\/(B\d{2}[a-z]?)\.md$/;
const ROW = /^### (S\d+[a-z]?) — \d{4}-\d{2}-\d{2} · PR #(\d+) · merged (\d{4}-\d{2}-\d{2}|—)$/;
const ROW_FORM = "### S<n> — <date> · PR #<n> · merged <date>";
const TOTALS =
  /^Totals: (W\d+ \d+(?: · W\d+ \d+)*) = \*\*(\d+) sessions\*\* \(W(\d+)–W(\d+) = (\d+)\)/;
const TOTALS_FORM = "Totals: W<n> <count> · … = **<n> sessions** (W<a>–W<b> = <n>)";

/** The subjects of `git log HEAD` with their committer dates, newest first. */
export function readLog(root: string): Commit[] {
  const out = execFileSync("git", ["-C", root, "log", "HEAD", "--format=%cI%x09%s"], {
    encoding: "utf8",
    env: gitEnv(),
    maxBuffer: 64 * 1024 * 1024,
  });
  return out
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => {
      const tab = line.indexOf("\t");
      return { committed: line.slice(0, tab), subject: line.slice(tab + 1) };
    });
}

type Row = { session: string; pull: number; merged: string; line: number };
type Log = { file: string; heading: number; rows: Row[] };
type Merge = { pull: number; date: string };

function readSessionLog(file: string, text: string, problems: string[]): Log | null {
  let found: ReturnType<typeof sectionAt>;
  try {
    found = sectionAt(prose(text), /^## Session log$/, file);
  } catch (error) {
    problems.push(error instanceof Error ? error.message : String(error));
    return null;
  }
  const rows: Row[] = [];
  for (const [index, line] of found.lines.entries()) {
    if (!line.startsWith("### ")) continue;
    const at = found.offset + index + 1;
    const match = ROW.exec(line);
    if (match === null) {
      problems.push(`${file}:${at}: "${line}" is not a session-log row "${ROW_FORM}"`);
      continue;
    }
    const [, session = "", pull = "", merged = ""] = match;
    const first = rows.find((row) => row.session === session);
    if (first !== undefined) {
      problems.push(
        `${file}:${at}: ${session} has a second row; the first is at line ${first.line}`,
      );
      continue;
    }
    rows.push({ session, pull: Number(pull), merged, line: at });
  }
  return { file, heading: found.offset, rows };
}

/**
 * Every squash of a session in log has a row in its brief's Session log with its PR and its London
 * merge date. Every row is such a squash, except the brief's last row, which waits for its merge.
 */
export function checkSessionLog(docs: Docs, log: readonly Commit[]): string[] {
  const problems: string[] = [];
  const merges = new Map<string, Merge[]>();
  for (const commit of log) {
    for (const { session, pull } of mergedSubjects(commit.subject).sessions) {
      const date = londonDate(Date.parse(commit.committed));
      merges.set(session, [...(merges.get(session) ?? []), { pull, date }]);
    }
  }
  const logs = new Map<string, Log>();
  for (const [file, text] of docs) {
    const block = BRIEF_FILE.exec(file)?.[1];
    if (block === undefined) continue;
    const read = readSessionLog(file, text, problems);
    if (read !== null) logs.set(block, read);
  }
  for (const [id, found] of merges) {
    const [block = "", name = ""] = id.split("/");
    const file = `docs/product/blocks/${block}.md`;
    const [merge, ...more] = found;
    if (merge === undefined) continue;
    if (more.length > 0) {
      const pulls = found.map((one) => `#${one.pull}`).join(", ");
      problems.push(`${file}: git log merges ${id} more than once (${pulls})`);
      continue;
    }
    const brief = logs.get(block);
    if (brief === undefined) {
      if (!docs.has(file)) {
        problems.push(`${file}: git log merged ${id} in #${merge.pull} and the brief is missing`);
      }
      continue;
    }
    const row = brief.rows.find((one) => one.session === name);
    if (row === undefined) {
      problems.push(
        `${file}:${brief.heading}: git log merged ${id} in #${merge.pull} on ${merge.date} and the Session log has no ${name} row`,
      );
    } else if (row.pull !== merge.pull) {
      problems.push(
        `${file}:${row.line}: ${id}'s row names PR #${row.pull}; git log merged it in #${merge.pull}`,
      );
    } else if (row.merged !== merge.date) {
      problems.push(
        `${file}:${row.line}: ${id}'s row says merged ${row.merged}; git log merged #${merge.pull} on ${merge.date} (Europe/London)`,
      );
    }
  }
  for (const [block, brief] of logs) {
    for (const [index, row] of brief.rows.entries()) {
      if (merges.has(`${block}/${row.session}`) || index === brief.rows.length - 1) continue;
      problems.push(
        `${brief.file}:${row.line}: git log holds no squash of ${block}/${row.session}; only the brief's last row may wait for its merge`,
      );
    }
  }
  return problems;
}

/** programme.md §5's `Totals:` line equals its sessions, counted by the wave each one runs in. */
export function checkTotals(docs: Docs): string[] {
  const programme = docs.get(PROGRAMME);
  if (programme === undefined) return [`${PROGRAMME}: the file is missing`];
  let found: ReturnType<typeof sectionAt>;
  const counted = new Map<number, number>();
  try {
    found = sectionAt(programme, /^## 5\. Block ledger$/, `${PROGRAMME} §5`);
    const briefs = new Map<string, string>();
    for (const block of ledgerBlocks(programme)) {
      const brief = docs.get(`docs/product/blocks/${block}.md`);
      if (brief !== undefined) briefs.set(block, brief);
    }
    for (const session of parseGraph(programme, briefs).sessions) {
      counted.set(session.wave, (counted.get(session.wave) ?? 0) + 1);
    }
  } catch (error) {
    return [`${PROGRAMME}: ${error instanceof Error ? error.message : String(error)}`];
  }
  const index = found.lines.findIndex((line) => line.startsWith("Totals:"));
  const line = found.lines[index];
  if (line === undefined) return [`${PROGRAMME}:${found.offset}: §5 has no "${TOTALS_FORM}" line`];
  const at = found.offset + index + 1;
  const match = TOTALS.exec(line);
  if (match === null) return [`${PROGRAMME}:${at}: the Totals line does not read "${TOTALS_FORM}"`];
  const [, figures = "", total = "", from = "", to = "", range = ""] = match;
  const listed = new Map(
    figures.split(" · ").map((figure) => {
      const [wave = "", count = ""] = figure.split(" ");
      return [Number(wave.slice(1)), Number(count)] as const;
    }),
  );
  const problems: string[] = [];
  const red = (sentence: string) => problems.push(`${PROGRAMME}:${at}: ${sentence}`);
  const waves = [...new Set([...listed.keys(), ...counted.keys()])].sort((a, b) => a - b);
  for (const wave of waves) {
    const says = listed.get(wave);
    const gives = counted.get(wave);
    if (says === undefined) red(`Totals has no W${wave}; §5's estimates give W${wave} ${gives}`);
    else if (gives === undefined) {
      red(`Totals says W${wave} ${says}; §5's estimates give no session in W${wave}`);
    } else if (says !== gives) {
      red(`Totals says W${wave} ${says}; §5's estimates give W${wave} ${gives}`);
    }
  }
  const sum = (keep: (wave: number) => boolean) =>
    [...counted].filter(([wave]) => keep(wave)).reduce((all, [, count]) => all + count, 0);
  const all = sum(() => true);
  if (Number(total) !== all) red(`Totals says ${total} sessions; §5's estimates give ${all}`);
  const part = sum((wave) => Number(from) <= wave && wave <= Number(to));
  if (Number(range) !== part) {
    red(`Totals says W${from}–W${to} = ${range}; §5's estimates give ${part}`);
  }
  return problems;
}
