// The milestone forecast (programme.md §1 and §2, DZ-83; ticket T25): P50 · P85 per milestone, the
// critical chain and a need-by date per open wayfinder ticket, from docs/product/programme.md, the
// briefs and the sessions merged so far. Advisory, never a gate.
//   bun run forecast [--as-of YYYY-MM-DD] [--json] [--write]    reads GitHub through `gh` (GH_TOKEN)
//   bun run forecast --graph                                     the parsed graph as JSON, no GitHub
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { SOURCE_LOCALE } from "@sumdoor/i18n/locales";

import { CALENDAR, isCalendarDate, londonDate, workingDaysBetween } from "./forecast/calendar";
import { type Graph, ledgerBlocks, parseGraph } from "./forecast/graph";
import {
  basisOf,
  commandIn,
  measure,
  mergedBy,
  readRecords,
  type Records,
  type Run,
  type Sample,
  samplesInUse,
  type SpineSample,
  ticketStates,
  type Unsampled,
} from "./forecast/samples";
import { type Basis, forecast, type MilestoneForecast, RUNS, SEED } from "./forecast/schedule";

const ROOT = resolve(import.meta.dir, "..");
const PROGRAMME = "docs/product/programme.md";
// Source: programme.md §1 ("A P85 more than 2 working days after its commitment, or 5 or more before it").
export const TOLERANCE = { after: 2, before: 5 } as const;

export type Options = { asOf: string | null; json: boolean; graph: boolean; write: boolean };
export type MilestoneLine = MilestoneForecast & {
  /** Working days from the commitment to the P85; positive when the P85 is later. */
  distance: number | null;
  outside: "after" | "before" | null;
};
export type NeedByLine = {
  ticket: string;
  date: string | null;
  session: string | null;
  note: string | null;
};
export type Report = {
  asOf: string;
  basis: string;
  runs: number;
  seed: number;
  milestones: MilestoneLine[];
  needBy: NeedByLine[];
  unsampled: Unsampled[];
  unknownTickets: string[];
  samples: (Sample & { used: boolean })[];
  spine: SpineSample[];
};

export function parseArguments(args: readonly string[]): Options {
  const options: Options = { asOf: null, json: false, graph: false, write: false };
  for (let at = 0; at < args.length; at += 1) {
    const flag = args[at];
    if (flag === "--json") options.json = true;
    else if (flag === "--graph") options.graph = true;
    else if (flag === "--write") options.write = true;
    else if (flag === "--as-of") {
      const date = args[at + 1];
      if (date === undefined) throw new Error("--as-of needs a date (YYYY-MM-DD)");
      if (!isCalendarDate(date)) throw new Error(`"${date}" is not a calendar date`);
      if (date < CALENDAR.from || date > CALENDAR.to) {
        throw new Error(
          `--as-of ${date} is outside the working calendar (${CALENDAR.from} to ${CALENDAR.to})`,
        );
      }
      options.asOf = date;
      at += 1;
    } else {
      throw new Error(`unknown argument "${flag}"`);
    }
  }
  if (options.graph && args.length > 1) throw new Error("--graph takes no other argument");
  return options;
}

export function basisText(basis: Basis): string {
  if (basis.kind === "prior") return "prior";
  return `measured, ${basis.pairs.length} samples, overhead ×${basis.overhead.toFixed(2)}`;
}

/** The forecast as of `asOf`: merges after that London date are left out and the runs start that day. */
export function buildReport(
  graph: Graph,
  records: Records,
  asOf: string,
  options: { runs?: number; seed?: number } = {},
): Report {
  const upTo = mergedBy(records, asOf);
  const { samples, unsampled, spine } = measure(upTo);
  const basis = basisOf(samples, spine);
  const used = basis.kind === "measured" ? samplesInUse(samples) : [];
  const merged = new Set(
    upTo.sessions
      .map((record) => record.session)
      .filter((session) => !graph.outside.includes(session.split("/")[0] ?? "")),
  );
  const result = forecast(graph, merged, basis, asOf, options);
  const states = ticketStates(
    records.tickets,
    graph.tickets.map((ticket) => ticket.code),
  );
  const needBy = result.needBy
    .filter((one) => states.open.includes(one.ticket))
    .map((one) => {
      const gates = graph.tickets.find((ticket) => ticket.code === one.ticket)?.gates ?? [];
      const idle =
        gates.length === 0
          ? "gates no session inside the forecast"
          : "every session it gates has merged";
      return { ...one, note: one.date === null ? idle : null };
    });
  const dated = needBy.filter((one) => one.date !== null);
  dated.sort((a, b) => (a.date ?? "").localeCompare(b.date ?? ""));
  return {
    asOf,
    basis: basisText(basis),
    runs: options.runs ?? RUNS,
    seed: options.seed ?? SEED,
    milestones: result.milestones.map((one) => {
      const distance = one.p85 === null ? null : workingDaysBetween(one.commitment, one.p85);
      const after = distance !== null && distance > TOLERANCE.after;
      const before = distance !== null && distance <= -TOLERANCE.before;
      return { ...one, distance, outside: after ? "after" : before ? "before" : null };
    }),
    needBy: [...dated, ...needBy.filter((one) => one.date === null)],
    unsampled,
    unknownTickets: states.unknown,
    samples: samples.map((sample) => ({ ...sample, used: used.includes(sample) })),
    spine,
  };
}

function against(line: MilestoneLine): string {
  if (line.distance === null) return "";
  const days = Math.abs(line.distance);
  const words = `${days} working day${days === 1 ? "" : "s"}`;
  const text =
    line.p85 === line.commitment
      ? "on the day"
      : `${words} ${line.distance > 0 ? "after" : "before"}`;
  if (line.outside === "after") {
    return `${text} — outside the tolerance (more than ${TOLERANCE.after} after)`;
  }
  if (line.outside === "before") {
    return `${text} — outside the tolerance (${TOLERANCE.before} or more before)`;
  }
  return text;
}

function table(rows: string[][]): string[] {
  const widths = rows.reduce<number[]>(
    (most, row) => row.map((value, column) => Math.max(most[column] ?? 0, value.length)),
    [],
  );
  return rows.map((row) =>
    row
      .map((value, column) => value.padEnd(widths[column] ?? 0))
      .join("  ")
      .trimEnd(),
  );
}

export function renderReport(report: Report): string {
  const open = report.milestones.filter((one) => !one.reached);
  return [
    `Milestone forecast as of ${report.asOf} — ${report.basis} — ${report.runs.toLocaleString(SOURCE_LOCALE)} runs, seed ${report.seed}`,
    "Advisory, never a gate (DZ-83).",
    "",
    ...table([
      ["Milestone", "Commitment", "P50", "P85", "P85 against the commitment"],
      ...report.milestones.map((one) =>
        one.reached
          ? [one.id, one.commitment, "reached", "reached", "every session has merged"]
          : [one.id, one.commitment, one.p50 ?? "", one.p85 ?? "", against(one)],
      ),
    ]),
    "",
    "Critical chain",
    ...(open.length === 0 ? ["none"] : table(open.map((one) => [one.id, one.chain ?? ""]))),
    "",
    "Need-by per open ticket, earliest first",
    ...(report.needBy.length === 0
      ? ["none"]
      : table(
          report.needBy.map((one) => [
            one.date ?? "—",
            one.ticket,
            one.note ?? `before ${one.session}`,
          ]),
        )),
    "",
    "Merged sessions that gave no sample",
    ...(report.unsampled.length === 0
      ? ["none"]
      : report.unsampled.map((one) => `${one.session} (#${one.pull}): ${one.reason}`)),
    "",
    "Tickets the ledger names that have no issue",
    report.unknownTickets.length === 0 ? "none" : report.unknownTickets.join(", "),
    "",
  ].join("\n");
}

/**
 * programme.md with §4's Forecast column restated: the leading `P50 · P85` of each unreached
 * milestone's cell, the rest of the cell kept, and the `Forecast column:` line.
 */
export function rewriteForecastColumn(
  programme: string,
  report: Pick<Report, "asOf" | "basis" | "milestones">,
): string {
  const lines = programme.split("\n");
  const heading = lines.flatMap((line, index) => (/^## 4\. Milestones$/.test(line) ? [index] : []));
  const [from] = heading;
  if (from === undefined || heading.length !== 1) {
    throw new Error(
      `programme.md: expected one "## 4. Milestones" heading, found ${heading.length}`,
    );
  }
  const next = lines.findIndex((line, index) => index > from && line.startsWith("## "));
  const to = next === -1 ? lines.length : next;
  const inSection = (index: number) => index > from && index < to;
  const split = (line: string) => line.split(/(?<!\\)\|/);
  const header = lines.findIndex(
    (line, index) => inSection(index) && split(line).some((cell) => cell.trim() === "Milestone"),
  );
  const column = split(lines[header] ?? "").findIndex(
    (cell) => cell.trim() === "Forecast (P50 · P85)",
  );
  if (column === -1) throw new Error("programme.md §4: no Forecast (P50 · P85) column");
  for (const milestone of report.milestones) {
    if (milestone.reached) continue;
    const row = lines.findIndex(
      (line, index) =>
        inSection(index) && split(line)[1]?.trim().startsWith(`**${milestone.id} — `),
    );
    const cells = split(lines[row] ?? "");
    const cell = cells[column];
    if (row === -1 || cell === undefined) {
      throw new Error(`programme.md §4: no row for ${milestone.id}`);
    }
    const dates = /^(\s*)\d{4}-\d{2}-\d{2} · \d{4}-\d{2}-\d{2}/;
    if (!dates.test(cell) || milestone.p50 === null || milestone.p85 === null) {
      throw new Error(
        `§4 ${milestone.id} Forecast: "${cell.trim()}" does not start with two dates`,
      );
    }
    cells[column] = cell.replace(dates, `$1${milestone.p50} · ${milestone.p85}`);
    lines[row] = cells.join("|");
  }
  const notes = lines.flatMap((line, index) =>
    inSection(index) && line.startsWith("Forecast column:") ? [index] : [],
  );
  const [note] = notes;
  if (note === undefined || notes.length !== 1) {
    throw new Error(`programme.md §4: expected one "Forecast column:" line, found ${notes.length}`);
  }
  lines[note] =
    `Forecast column: as of ${report.asOf}, ${report.basis} — written by \`bun run forecast --write\`.`;
  return lines.join("\n");
}

/** What the command reaches outside itself; `read` and `write` take a path inside the repository. */
export type Edges = {
  run: Run;
  now: () => number;
  read: (path: string) => string;
  write: (path: string, text: string) => void;
  print: (text: string) => void;
};

/** The command's own edges: `git` and `gh` run in `root`, the clock, the files under `root`, stdout. */
export function edgesOf(root: string): Edges {
  return {
    run: commandIn(root),
    now: () => Date.now(),
    read: (path) => readFileSync(join(root, path), "utf8"),
    write: (path, text) => writeFileSync(join(root, path), text),
    print: (text) => {
      process.stdout.write(text);
    },
  };
}

export function readGraphOf(read: Edges["read"]): Graph {
  const programme = read(PROGRAMME);
  const briefs = new Map(
    ledgerBlocks(programme).map((block) => [block, read(`docs/product/blocks/${block}.md`)]),
  );
  return parseGraph(programme, briefs);
}

export function main(args: readonly string[], edges: Edges): void {
  const options = parseArguments(args);
  const graph = readGraphOf(edges.read);
  if (options.graph) {
    edges.print(`${JSON.stringify(graph, null, 2)}\n`);
    return;
  }
  const records = readRecords(edges.run);
  const report = buildReport(graph, records, options.asOf ?? londonDate(edges.now()));
  if (options.write) {
    edges.write(PROGRAMME, rewriteForecastColumn(edges.read(PROGRAMME), report));
  }
  edges.print(options.json ? `${JSON.stringify(report, null, 2)}\n` : renderReport(report));
}

if (import.meta.main) {
  try {
    main(process.argv.slice(2), edgesOf(ROOT));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
